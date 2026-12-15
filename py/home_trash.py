"""Linux home Trash. Review and execution use the same bounded, descriptor-relative walk.

Input is an optional prior digest, never a path. Leave unpaired metadata, expunged
items and directory size caches to the file manager. Never descend through a link.
"""
import hashlib
import json
import os
from pathlib import Path
import stat
import sys
from contextlib import contextmanager, ExitStack

FLAGS = os.O_RDONLY | os.O_NOFOLLOW | os.O_DIRECTORY
MAX_ENTRIES = 50000


class Refused(Exception):
    pass


def mount_id(fd):
    with open(f"/proc/self/fdinfo/{fd}", encoding="ascii") as info:
        for line in info:
            if line.startswith("mnt_id:"):
                return int(line.split()[1])
    raise Refused()


@contextmanager
def directory(parent, name, mount):
    fd = os.open(name, FLAGS, dir_fd=parent)
    try:
        if mount_id(fd) != mount:
            raise Refused()
        yield fd
    finally:
        os.close(fd)


def stamp(st):
    return (st.st_dev, st.st_ino, st.st_mode, st.st_size, st.st_mtime_ns, st.st_ctime_ns, st.st_nlink)


def identity(parent, name):
    return stamp(os.stat(name, dir_fd=parent, follow_symlinks=False))


def snapshot(parent, name, mount, budget, depth=0):
    budget[0] -= 1
    if budget[0] < 0 or depth > 100:
        raise Refused()
    st = os.stat(name, dir_fd=parent, follow_symlinks=False)
    if st.st_uid != os.geteuid():
        raise Refused()
    children = []
    if stat.S_ISDIR(st.st_mode):
        with directory(parent, name, mount) as fd:
            if stamp(os.fstat(fd)) != stamp(st):
                raise Refused()
            for child in sorted(os.listdir(fd)):
                children.append(snapshot(fd, child, mount, budget, depth + 1))
            if stamp(os.fstat(fd)) != stamp(st):
                raise Refused()
    elif not (stat.S_ISREG(st.st_mode) or stat.S_ISLNK(st.st_mode)):
        raise Refused()
    return name, stamp(st), st.st_blocks * 512 + sum(item[2] for item in children), children


def remove(parent, item, mount):
    name, expected, _, children = item
    if identity(parent, name) != expected:
        raise Refused()
    if stat.S_ISDIR(expected[2]):
        with directory(parent, name, mount) as fd:
            if stamp(os.fstat(fd)) != expected:
                raise Refused()
            for child in children:
                remove(fd, child, mount)
            if identity(parent, name)[:3] != expected[:3]:
                raise Refused()
            os.rmdir(name, dir_fd=parent)
    else:
        os.unlink(name, dir_fd=parent)


def inspect_trash(approved=None):
    home = Path.home()
    data = Path(os.environ.get("XDG_DATA_HOME") or home / ".local/share")
    parts = data.relative_to(home).parts
    if not parts or ".." in parts:
        raise Refused()
    with ExitStack() as stack:
        fd = os.open(home, FLAGS)
        stack.callback(os.close, fd)
        mount = mount_id(fd)
        try:
            for name in (*parts, "Trash", "files"):
                parent = fd
                fd = stack.enter_context(directory(parent, name, mount))
        except FileNotFoundError:
            if approved is not None:
                raise Refused()
            return {"items": 0, "bytes": 0}
        files = fd
        root = parent
        names = sorted(os.listdir(files))
        if not names and approved is None:
            return {"items": 0, "bytes": 0}
        if not names or len(names) > MAX_ENTRIES:
            raise Refused()
        info = stack.enter_context(directory(root, "info", mount))
        roots = [stamp(os.fstat(d)) for d in (root, files, info)]
        budget = [MAX_ENTRIES]
        entries = []
        for name in names:
            item = snapshot(files, name, mount, budget)
            metadata = snapshot(info, name + ".trashinfo", mount, budget)
            if not stat.S_ISREG(metadata[1][2]):
                raise Refused()
            entries.append((item, metadata))
        if roots != [stamp(os.fstat(d)) for d in (root, files, info)]:
            raise Refused()
        digest = hashlib.sha256(json.dumps([roots, entries], ensure_ascii=True).encode()).hexdigest()
        if approved is None:
            return {"items": len(names), "bytes": sum(item[2] for item, _ in entries), "review": digest}
        if digest != approved or os.geteuid() == 0:
            raise Refused()
        for item, metadata in entries:
            remove(files, item, mount)
            remove(info, metadata, mount)
        if os.listdir(files):
            raise Refused()
        return {"items": 0, "bytes": 0}


if __name__ == "__main__":
    try:
        if len(sys.argv) not in (1, 2):
            raise Refused()
        print(json.dumps(inspect_trash(*sys.argv[1:])))
    except (OSError, Refused, ValueError, RecursionError):
        sys.exit(1)

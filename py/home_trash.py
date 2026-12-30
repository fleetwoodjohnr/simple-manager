"""Linux home Trash: counted for the page, reviewed, then emptied. Every walk is descriptor-relative, never goes
through a link or onto another mount, and touches only this user's files.

  home_trash.py count           {"items": n}: the top-level items only, cheap
  home_trash.py review          every entry walked; {"items", "bytes", "review", "list", "left"}
  home_trash.py empty           reads {"review", "list"} on stdin; {"removed", "bytes", "left"}
  home_trash.py delete PATH     a cache or build folder in home deleted for good; {"deleted": entries}

The review gives each top-level item a digest of every entry under it and of its info file, worked out while
walking (nothing is kept per entry, so a Trash of millions of files fits in memory). "review" is the digest of the
list. Emptying checks the list against it, walks each item again, and removes it only if it still matches: an item
added or changed since the review stays in the Trash, named in "left" with the reason. Progress lines
({"progress": n}) come first on stdout; a Trash that can't be read safely exits 1 with {"refused": reason}.
"""
import hashlib
import json
import os
from pathlib import Path
import re
import stat
import sys
from contextlib import contextmanager, ExitStack

FLAGS = os.O_RDONLY | os.O_NOFOLLOW | os.O_DIRECTORY
MAX_ENTRIES = 5_000_000
MAX_DEPTH = 200
REASONS = {
    "changed": "it changed since the review",
    "not-yours": "something in it isn't yours",
    "odd": "there's a device file in it",
    "mount": "another drive is mounted inside it",
    "deep": "it's nested too deep",
    "no-info": "it has no Trash information file",
    "gone": "it's no longer in the Trash",
    "error": "it couldn't be read",
}


class Refused(Exception):
    def __init__(self, reason="error"):
        super().__init__(reason)
        self.reason = reason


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
            raise Refused("mount")
        yield fd
    finally:
        os.close(fd)


def removable(mode):
    """Files, links, and the sockets and pipes programs leave behind. Not device files."""
    return stat.S_ISREG(mode) or stat.S_ISLNK(mode) or stat.S_ISSOCK(mode) or stat.S_ISFIFO(mode)


def stamp(st):
    return (st.st_dev, st.st_ino, st.st_mode, st.st_size, st.st_mtime_ns, st.st_ctime_ns, st.st_nlink)


class Progress:
    def __init__(self, out):
        self.n = 0
        self.out = out

    def tick(self):
        self.n += 1
        if self.n > MAX_ENTRIES:
            raise Refused("too-many")
        if self.out and self.n % 5000 == 0:
            print(json.dumps({"progress": self.n}), file=self.out, flush=True)


def walk(parent, name, mount, h, progress, depth=0):
    """Feeds every entry under parent/name into h; returns the space they use."""
    if depth > MAX_DEPTH:
        raise Refused("deep")
    st = os.stat(name, dir_fd=parent, follow_symlinks=False)
    if st.st_uid != os.geteuid():
        raise Refused("not-yours")
    progress.tick()
    h.update(repr((depth, name, stamp(st))).encode("utf-8", "surrogateescape"))
    size = st.st_blocks * 512
    if stat.S_ISDIR(st.st_mode):
        with directory(parent, name, mount) as fd:
            if stamp(os.fstat(fd)) != stamp(st):
                raise Refused("changed")
            for child in sorted(os.listdir(fd)):
                size += walk(fd, child, mount, h, progress, depth + 1)
    elif not removable(st.st_mode):
        raise Refused("odd")
    return size


def item_digest(trash, name, progress):
    h = hashlib.sha256()
    try:
        info = os.stat(name + ".trashinfo", dir_fd=trash["info"], follow_symlinks=False)
    except FileNotFoundError:
        raise Refused("no-info")
    if not stat.S_ISREG(info.st_mode) or info.st_uid != os.geteuid():
        raise Refused("odd")
    h.update(repr(stamp(info)).encode())
    try:
        size = walk(trash["files"], name, trash["mount"], h, progress)
    except FileNotFoundError:
        raise Refused("gone")
    return h.hexdigest(), size + info.st_blocks * 512


def remove(parent, name, mount, depth=0, progress=None, any_kind=False):
    """Removes parent/name: links and files unlinked, folders emptied then removed, never followed. A device file stops
    it, except in a cache (any_kind)."""
    if depth > MAX_DEPTH:
        raise Refused("deep")
    st = os.stat(name, dir_fd=parent, follow_symlinks=False)
    if st.st_uid != os.geteuid():
        raise Refused("not-yours")
    if progress:
        progress.tick()
    if stat.S_ISDIR(st.st_mode):
        with directory(parent, name, mount) as fd:
            if not st.st_mode & stat.S_IWUSR:  # Go keeps its modules read-only
                os.fchmod(fd, stat.S_IMODE(st.st_mode) | stat.S_IWUSR)
            for child in os.listdir(fd):
                remove(fd, child, mount, depth + 1, progress, any_kind)
        os.rmdir(name, dir_fd=parent)
    elif any_kind or removable(st.st_mode):
        os.unlink(name, dir_fd=parent)
    else:
        raise Refused("odd")


def mount_points():
    """Every mount point, from /proc/self/mountinfo (its octal escapes undone)."""
    with open("/proc/self/mountinfo", encoding="utf-8", errors="surrogateescape") as f:
        for line in f:
            field = line.split(" ")[4]
            yield re.sub(r"\\([0-7]{3})", lambda m: chr(int(m.group(1), 8)), field)


def delete(path, out=None):
    """One folder or file in home, deleted for good: opened from home one folder at a time without following a link,
    refused before anything goes if another drive is mounted inside it."""
    home = Path.home()
    target = Path(path)
    if not target.is_absolute():
        raise Refused()
    parts = target.relative_to(home).parts
    if not parts or ".." in parts or "." in parts:
        raise Refused()
    inside = str(target) + "/"
    if any(m == str(target) or m.startswith(inside) for m in mount_points()):
        raise Refused("mount")
    progress = Progress(out)
    with ExitStack() as stack:
        fd = os.open(home, FLAGS)
        stack.callback(os.close, fd)
        mount = mount_id(fd)
        for name in parts[:-1]:
            fd = stack.enter_context(directory(fd, name, mount))
        remove(fd, parts[-1], mount, progress=progress, any_kind=True)
    return {"deleted": progress.n}


def list_digest(entries):
    return hashlib.sha256(json.dumps(entries, ensure_ascii=True).encode()).hexdigest()


@contextmanager
def open_trash():
    """The home Trash's files and info folders, opened from home without following a link; None if there's none."""
    home = Path.home()
    data = Path(os.environ.get("XDG_DATA_HOME") or home / ".local/share")
    try:
        parts = data.relative_to(home).parts
    except ValueError:
        raise Refused()
    if not parts or ".." in parts:
        raise Refused()
    with ExitStack() as stack:
        fd = os.open(home, FLAGS)
        stack.callback(os.close, fd)
        mount = mount_id(fd)
        try:
            for name in (*parts, "Trash"):
                fd = stack.enter_context(directory(fd, name, mount))
            files = stack.enter_context(directory(fd, "files", mount))
            info = stack.enter_context(directory(fd, "info", mount))
        except FileNotFoundError:
            yield None
            return
        yield {"files": files, "info": info, "mount": mount}


def count():
    with open_trash() as trash:
        return {"items": len(os.listdir(trash["files"])) if trash else 0}


def review(out=None):
    progress = Progress(out)
    with open_trash() as trash:
        if trash is None:
            return {"items": 0, "bytes": 0, "review": list_digest([]), "list": [], "left": []}
        entries, left, total = [], [], 0
        for name in sorted(os.listdir(trash["files"])):
            try:
                digest, size = item_digest(trash, name, progress)
            except Refused as e:
                if e.reason == "too-many":
                    raise
                left.append([name, REASONS.get(e.reason, REASONS["error"])])
                continue
            except OSError:
                left.append([name, REASONS["error"]])
                continue
            entries.append([name, digest, size])
            total += size
        return {"items": len(entries), "bytes": total, "review": list_digest(entries), "list": entries, "left": left}


def empty(reviewed, out=None):
    entries = reviewed.get("list") if isinstance(reviewed, dict) else None
    if (not isinstance(entries, list) or not all(isinstance(e, list) and len(e) == 3 and isinstance(e[0], str) and "/" not in e[0]
                                                  and e[0] not in ("", ".", "..") and isinstance(e[2], int) for e in entries)
            or reviewed.get("review") != list_digest(entries) or os.geteuid() == 0):
        raise Refused()
    progress = Progress(out)
    removed, freed, left = 0, 0, []
    with open_trash() as trash:
        if trash is None:
            raise Refused()
        for name, digest, size in entries:
            try:
                if item_digest(trash, name, progress)[0] != digest:
                    raise Refused("changed")
                remove(trash["files"], name, trash["mount"])
                os.unlink(name + ".trashinfo", dir_fd=trash["info"])
            except Refused as e:
                if e.reason == "too-many":
                    raise
                left.append([name, REASONS.get(e.reason, REASONS["error"])])
                continue
            except OSError:
                left.append([name, REASONS["error"]])
                continue
            removed += 1
            freed += size
            if out:
                print(json.dumps({"removed": removed}), file=out, flush=True)
    return {"removed": removed, "bytes": freed, "left": left}


if __name__ == "__main__":
    try:
        command = sys.argv[1] if len(sys.argv) in (2, 3) else None
        if command == "delete" and len(sys.argv) == 3:
            result = delete(sys.argv[2], sys.stdout)
        elif len(sys.argv) != 2:
            raise Refused()
        elif command == "count":
            result = count()
        elif command == "review":
            result = review(sys.stdout)
        elif command == "empty":
            result = empty(json.loads(sys.stdin.read()), sys.stdout)
        else:
            raise Refused()
        print(json.dumps(result))
    except Refused as e:
        print(json.dumps({"refused": e.reason}))
        sys.exit(1)
    except (OSError, ValueError, RecursionError):
        print(json.dumps({"refused": "error"}))
        sys.exit(1)

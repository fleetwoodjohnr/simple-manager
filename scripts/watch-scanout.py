#!/usr/bin/env python3
"""Whose picture is on the screen: the desktop's, or an app's window alone, put there without the dock and the island?

GNOME may send a window that covers a whole display straight to the screen. Whatever the shell shows over it has to stop
that (drawOver in packaging/gnome-extension/studio/smFeatures/islandUi.js), or it flashes. A headless shell never does
this, so the container tests can't see it: run this on a real desktop, maximize a window and use the dock.

    scripts/watch-scanout.py [seconds, default 30] [/dev/dri/card0]

It only reads, and changes nothing. A picture's kind is its size and format; the kinds that take turns are the desktop
and a window. One kind for the whole time, with a window maximized and the dock in use, is what it should say. (A window
whose pictures have the desktop's own size and format would not be told apart.)
"""
import ctypes
import fcntl
import os
import struct
import sys
import time

seconds = float(sys.argv[1]) if len(sys.argv) > 1 else 30
card = os.open(sys.argv[2] if len(sys.argv) > 2 else "/dev/dri/card0", os.O_RDWR | os.O_CLOEXEC)


def ask(number, data, write_only=False):
    """One of the kernel's display questions (drm.h, drm_mode.h)."""
    fcntl.ioctl(card, (1 if write_only else 3) << 30 | len(data) << 16 | ord("d") << 8 | number, data)
    return data


ask(0x0D, bytearray(struct.pack("QQ", 2, 1)), True)  # SET_CLIENT_CAP: list every layer, for this program only
count = struct.unpack("QII", ask(0xB5, bytearray(16)))[1]
layers = (ctypes.c_uint32 * count)()
ask(0xB5, bytearray(struct.pack("QII", ctypes.addressof(layers), count, 0)))


def picture(layer):
    """The number of the picture a layer shows now, or 0."""
    _, crtc, fb = struct.unpack_from("III", ask(0xB6, bytearray(struct.pack("IIIIIIQ", layer, 0, 0, 0, 0, 0, 0))))
    return fb if crtc else 0


def kind(fb):
    """Its size and format, or None if it is gone already."""
    data = bytearray(104)
    struct.pack_into("I", data, 0, fb)
    try:
        ask(0xCE, data)
    except OSError:
        return None
    _, width, height, code = struct.unpack_from("IIII", data)
    return f"{width}x{height} {struct.pack('I', code).decode('latin1')}"


start, last, kinds, turns = time.monotonic(), {}, {}, {}
while (now := time.monotonic() - start) < seconds:
    for layer in layers:
        fb = picture(layer)
        if not fb:
            continue
        if last.get(layer) != fb:
            what = kind(fb)
            if not what:
                continue
            last[layer], kinds[layer] = fb, what
        if int(kinds[layer].split("x")[0]) < 600:
            continue  # the pointer has a layer of its own
        turns.setdefault(layer, [])
        if not turns[layer] or turns[layer][-1][1] != kinds[layer]:
            turns[layer].append((now, kinds[layer]))
    time.sleep(0.003)

for layer, seen in turns.items():
    print(f"layer {layer}: {len(seen) - 1} changes of kind in {seconds:.0f} s")
    for (at, what), (end, _) in list(zip(seen, [*seen[1:], (seconds, "")]))[:60]:
        print(f"  {at:7.2f} s  {what} for {1000 * (end - at):6.0f} ms")
sys.exit(any(len(seen) > 1 for seen in turns.values()))

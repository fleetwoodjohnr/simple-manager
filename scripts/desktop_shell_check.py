"""The steps of scripts/test-desktop-shell-container.sh, run as the test user inside the container, never on a desktop.

Settings are changed with py/desktop.py, the code behind the Desktop page. Windows are GTK 4 test windows. The pointer
and keyboard are virtual devices made in the shell (Clutter), so a drag is a real drag: the window's own title bar
starts the move, as when a person does it. Positions are read back from the shell with Eval.
"""
import json
import math
import os
import subprocess
import sys
import time

sys.dont_write_bytecode = True
sys.path[:0] = ["/src/py", "/src/py/vendor"]

from gi.repository import Gio, GLib  # noqa: E402

UUID = "simple-manager@fleetwoodjohnr.github.io"
GAP = 6
HOME = os.environ["HOME"]
ONLY = os.environ.get("SM_ONLY", "")
bus = Gio.bus_get_sync(Gio.BusType.SESSION)
clients = []


def ev(js):
    ok, out = bus.call_sync("org.gnome.Shell", "/org/gnome/Shell", "org.gnome.Shell", "Eval", GLib.Variant("(s)", (js,)),
                            GLib.VariantType("(bs)"), 0, 20000, None).unpack()
    if not ok:
        raise RuntimeError(f"Eval failed: {out}\n  in: {js[:300]}")
    return json.loads(out) if out else None


def until(what, check, timeout=15.0):
    end = time.monotonic() + timeout
    while True:
        value = check()
        if value:
            return value
        if time.monotonic() > end:
            raise AssertionError(f"timed out: {what}")
        time.sleep(0.2)


def ok(text):
    print(f"ok   {text}", flush=True)


def fail(text):
    raise AssertionError(text)


# -- the shell -----------------------------------------------------------------------------------------------------

PRELUDE = r"""
global._sm ??= {grabs: 0};
Promise.all([import('gi://Clutter'), import('gi://GLib')]).then(([C, G]) => {
    const s = global._sm, Clutter = C.default, GLib = G.default;
    const seat = (global.stage.context?.get_backend?.() ?? Clutter.get_default_backend()).get_default_seat();
    s.ptr ??= seat.create_virtual_device(Clutter.InputDeviceType.POINTER_DEVICE);
    s.kbd ??= seat.create_virtual_device(Clutter.InputDeviceType.KEYBOARD_DEVICE);
    s.move = (x, y) => s.ptr.notify_absolute_motion(GLib.get_monotonic_time(), x, y);
    s.button = down => s.ptr.notify_button(GLib.get_monotonic_time(), Clutter.BUTTON_PRIMARY,
        down ? Clutter.ButtonState.PRESSED : Clutter.ButtonState.RELEASED);
    s.key = (keyval, down) => s.kbd.notify_keyval(GLib.get_monotonic_time(), keyval,
        down ? Clutter.KeyState.PRESSED : Clutter.KeyState.RELEASED);
    s.win = title => global.get_window_actors().map(a => a.meta_window).find(w => w.get_title() === title);
    s.frame = title => { const r = s.win(title)?.get_frame_rect(); return r ? [r.x, r.y, r.width, r.height] : null; };
    s.studio = () => Main.extensionManager.lookup('UUID').stateObj?._studio ?? null;
    s.module = name => s.studio()?._desktopSettings?.module(name) ?? null;
    if (!s.watching) {
        s.watching = true;
        global.display.connect('grab-op-begin', () => { s.grabs++; });
    }
    s.ready = true;
}).catch(e => { global._sm.error = `${e}\n${e.stack}`; });
true
""".replace("UUID", UUID)


def frame(title):
    return ev(f"global._sm.frame({json.dumps(title)})")


def work_area():
    return ev("(a => [a.x, a.y, a.width, a.height])(Main.layoutManager.getWorkAreaForMonitor(0))")


def snap_rect(zone, area, gap=GAP):
    """tilingLogic.js snapRect, with JavaScript's rounding."""
    x, y, w, h = area
    rnd = lambda v: math.floor(v + 0.5)  # noqa: E731
    half_w, half_h = (w - 3 * gap) / 2, (h - 3 * gap) / 2
    left, right, top, bottom = x + gap, x + 2 * gap + half_w, y + gap, y + 2 * gap + half_h

    def rect(a, b, c, d):
        return [rnd(a), rnd(b), max(1, rnd(a + c) - rnd(a)), max(1, rnd(b + d) - rnd(b))]
    return {"left": rect(left, top, half_w, h - 2 * gap), "right": rect(right, top, half_w, h - 2 * gap),
            "top-left": rect(left, top, half_w, half_h), "top-right": rect(right, top, half_w, half_h),
            "bottom-left": rect(left, bottom, half_w, half_h), "bottom-right": rect(right, bottom, half_w, half_h),
            "maximize": rect(left, top, w - 2 * gap, h - 2 * gap)}[zone]


def near(a, b, slack=2):
    return a is not None and all(abs(p - q) <= slack for p, q in zip(a, b))


def settle(title, quiet=0.6, timeout=6.0):
    """Wait until a window stops moving (tiling glides, apps answer late)."""
    last, since, end = None, time.monotonic(), time.monotonic() + timeout
    while time.monotonic() < end:
        now = frame(title)
        if now != last:
            last, since = now, time.monotonic()
        elif time.monotonic() - since >= quiet:
            return now
        time.sleep(0.1)
    return last


def activate(title):
    if ev("Main.overview.visible"):
        ev("Main.overview.hide(); true")
        until("the overview closed", lambda: ev("!Main.overview.visible && !Main.overview.animationInProgress"))
    ev(f"global._sm.win({json.dumps(title)}).activate(global.get_current_time())")
    until(f"{title} focused", lambda: ev(f"global.display.focus_window?.get_title() === {json.dumps(title)}"))


def drag(title, to, hold=0.3):
    """Press on the window's title bar, move to `to` in steps, wait there, release."""
    activate(title)
    x, y, w, _h = frame(title)
    start = (x + w // 2, y + 14)
    grabs = ev("global._sm.grabs")
    ev(f"global._sm.move({start[0]}, {start[1]})")
    time.sleep(0.15)
    ev("global._sm.button(true)")
    time.sleep(0.1)
    for i in range(1, 16):
        ev(f"global._sm.move({start[0] + (to[0] - start[0]) * i / 15}, {start[1] + (to[1] - start[1]) * i / 15})")
        time.sleep(0.03)
    time.sleep(hold)
    ev("global._sm.button(false)")
    if ev("global._sm.grabs") == grabs:
        fail(f"dragging {title}'s title bar did not start a move")
    time.sleep(0.2)
    return settle(title)


KEYS = {"Super": 0xffeb, "Left": 0xff51, "Up": 0xff52, "Right": 0xff53, "Down": 0xff54}


def press(title, *keys):
    activate(title)
    for k in keys:
        ev(f"global._sm.key({KEYS[k]}, true)")
        time.sleep(0.05)
    for k in reversed(keys):
        ev(f"global._sm.key({KEYS[k]}, false)")
        time.sleep(0.05)
    time.sleep(0.3)
    return settle(title)


def windows(*titles):
    clients.append(subprocess.Popen([sys.executable, "-I", "-c", WINDOWS, *titles], env={**os.environ, "GSK_RENDERER": "cairo"}))
    for t in titles:
        until(f"window {t}", lambda t=t: frame(t))
        settle(t)


WINDOWS = r"""
import sys, gi
gi.require_version('Gtk', '4.0')
from gi.repository import Gtk
app = Gtk.Application(application_id='org.sm.Test' + sys.argv[1])
def show(app):
    for title in sys.argv[1:]:
        w = Gtk.ApplicationWindow(application=app, title=title)
        w.set_default_size(520, 380)
        w.present()
app.connect('activate', show)
app.run([])
"""


# -- the settings, as the Desktop page changes them ----------------------------------------------------------------

import desktop  # noqa: E402


def same(module, values):
    """JavaScript that is true when a module of the shell has these values (compared there: 1.0 is 1)."""
    return f"JSON.stringify(global._sm.module('{module}')?._values ?? null) === JSON.stringify({json.dumps(values)})"


def setting(values):
    """Change settings the way the page does, then wait until the shell's snap and tiling modules have them."""
    for key, value in values.items():
        desktop.set_value(key, value)
    with open(desktop._get()[0].desktop.path, encoding="utf-8") as f:
        stored = json.load(f)
    js = " && ".join(same(group, stored[group]) for group in ("snap", "tiling"))
    until(f"the shell has {values}", lambda: ev(js))


def tiled(title):
    return ev(f"!!global._sm.module('tiling')?.tiles(global._sm.win({json.dumps(title)}))")


# -- the steps -----------------------------------------------------------------------------------------------------

EDGE = {}


def start():
    desktop.prepare()
    EDGE["before"] = desktop._get()[0].get("snap.edge_tiling")
    open(os.path.join(HOME, ".config/simple-manager-shell/desktop"), "w").close()
    ev(PRELUDE)
    until("the test helpers", lambda: ev("!!global._sm.ready || global._sm.error || false"))
    if ev("global._sm.error ?? ''"):
        fail(f"the test helpers failed: {ev('global._sm.error')}")
    until("the desktop parts", lambda: ev("!!global._sm.module('snap')"))
    # A new virtual pointer's first move lands on the top bar: move it twice before anything is clicked.
    for _ in range(2):
        ev("global._sm.move(640, 400)")
        time.sleep(0.3)
    if ev("global.get_pointer().slice(0, 2).join()") != "640,400":
        fail(f"the virtual pointer is at {ev('global.get_pointer()')}")
    ev("Main.overview.hide(); true")  # a new session starts in the overview
    until("the overview closed", lambda: ev("!Main.overview.visible && !Main.overview.animationInProgress"))
    ok("the desktop parts run")


def snapping_alone():
    """Snapping on, tiling off: drags and keys put one window where snapRect says."""
    setting({"tiling.enabled": False, "snap.quarters": True, "snap.gaps": GAP})
    if desktop._get()[0].get("snap.edge_tiling") is not False:
        fail("GNOME's edge tiling should be off while ours is on")
    windows("W1")
    area = work_area()
    before = frame("W1")
    for zone, point in (("left", (1, 400)), ("right", (1278, 400)), ("top-left", (1, 40)), ("bottom-right", (1278, 790)),
                        ("maximize", (640, 1))):
        got = drag("W1", point)
        if not near(got, snap_rect(zone, area)):
            fail(f"dragged to {zone}: {got}, wanted {snap_rect(zone, area)}")
        ok(f"tiling off: dragged to {zone}, it fills {got}")
    got = drag("W1", (640, 420))
    if not near(got[2:], before[2:], 4):
        fail(f"dragged off the edge: size {got[2:]}, wanted {before[2:]} back")
    ok("tiling off: dragged away from the edge, it gets its size back")
    for keys, zone in ((("Super", "Left"), "left"), (("Super", "Right"), "right")):
        got = press("W1", *keys)
        if not near(got, snap_rect(zone, area)):
            fail(f"{'+'.join(keys)}: {got}, wanted {snap_rect(zone, area)}")
        ok(f"tiling off: {'+'.join(keys)} snaps it {zone}, with the gaps")
    got = press("W1", "Super", "Right")
    if not near(got[2:], before[2:], 4):
        fail(f"Super+Right again: {got}, wanted its size {before[2:]} back")
    ok("tiling off: Super+Right again gives it back its size")
    press("W1", "Super", "Left")
    got = press("W1", "Super", "Down")
    if not near(got[2:], before[2:], 4):
        fail(f"Super+Down: {got}, wanted its size {before[2:]} back")
    ok("tiling off: Super+Down gives a snapped window its size back")


def snapping_tiled():
    """Tiling on (master): a tiled window dragged to an edge leaves tiling and snaps; dropped on another, they swap."""
    setting({"tiling.enabled": True, "tiling.layout": "master"})
    windows("W2", "W3")
    for t in ("W1", "W2", "W3"):
        until(f"{t} tiled", lambda t=t: tiled(t))
        settle(t)
    area = work_area()
    got = drag("W3", (1, 400))
    if not near(got, snap_rect("left", area)) or tiled("W3"):
        fail(f"tiled W3 dragged to the left edge: {got} (tiled: {tiled('W3')}), wanted {snap_rect('left', area)}, untiled")
    ok(f"tiling on: a tiled window dragged to the left edge leaves tiling and fills {got}")
    one, two = settle("W1"), settle("W2")
    if not (tiled("W1") and tiled("W2")) or one[0] + one[2] > two[0]:
        fail(f"the other two should close up side by side: W1 {one}, W2 {two}")
    ok("tiling on: the other two close up")
    w1 = frame("W1")
    drag("W2", (w1[0] + w1[2] // 2, w1[1] + w1[3] // 2))
    if not near(settle("W2"), w1, 4):
        fail(f"W2 dropped on W1 should take its place {w1}: {frame('W2')}")
    ok("tiling on: dropped on another tiled window, the two swap")
    drag("W3", (640, 420))
    until("W3 tiled again", lambda: tiled("W3"))
    ok("tiling on: the snapped window dragged off the edge rejoins tiling")
    for t in ("W1", "W2", "W3"):
        settle(t)
    got = press("W1", "Super", "Right")
    if not near(got, snap_rect("right", area)) or tiled("W1"):
        fail(f"Super+Right on tiled W1: {got} (tiled: {tiled('W1')}), wanted {snap_rect('right', area)}")
    ok("tiling on: Super+Right snaps a tiled window right")
    press("W1", "Super", "Right")
    until("W1 tiled again", lambda: tiled("W1"))
    ok("tiling on: Super+Right again puts it back in tiling")
    press("W2", "Super", "Left")
    if tiled("W2"):
        fail("Super+Left on tiled W2 should take it out of tiling")
    press("W2", "Super", "Down")
    until("W2 tiled again", lambda: tiled("W2"))
    ok("tiling on: Super+Left then Super+Down puts it back in tiling")


def snapping_off():
    """All of it off: GNOME's own edge tiling and keys again."""
    setting({"tiling.enabled": False, "snap.quarters": False, "snap.gaps": 0})
    if desktop._get()[0].get("snap.edge_tiling") is not EDGE["before"]:
        fail(f"GNOME's edge tiling should be back as it was ({EDGE['before']})")
    ok(f"all off: GNOME's edge tiling is back as it was ({EDGE['before']})")
    area = work_area()
    for t in ("W2", "W3"):
        ev(f"global._sm.win('{t}').minimize()")
    got = press("W1", "Super", "Left")
    x, y, w, h = area
    if not near(got, [x, y, w // 2, h], 4):
        fail(f"GNOME's Super+Left: {got}, wanted the left half {[x, y, w // 2, h]}")
    ok("all off: Super+Left is GNOME's own again")


PRESET_CHECKS = r"""
(() => {
    const s = global._sm, v = VALUES, out = [];
    const want = (what, got, wanted) => { if (JSON.stringify(got) !== JSON.stringify(wanted)) out.push(`${what}: ${JSON.stringify(got)}, wanted ${JSON.stringify(wanted)}`); };
    const close = (what, got, wanted) => { if (Math.abs(got - wanted) > 0.01) out.push(`${what}: ${got}, wanted ${wanted}`); };
    // top bar
    want('top bar height', Main.panel.height, v['chrome.top_bar.height']);
    want('Activities shown', Main.panel.statusArea.activities.container.visible, v['top_bar.show_activities']);
    const clock = Main.panel.statusArea.dateMenu.container.get_parent();
    want('clock position', clock === Main.panel._leftBox ? 'left' : clock === Main.panel._rightBox ? 'right' : 'center', v['top_bar.clock_position']);
    const margin = v['top_bar.floating'] ? v['top_bar.margin'] : 0;
    want('top bar width (floating)', Main.panel.width, Main.layoutManager.primaryMonitor.width - 2 * margin);
    want('top bar blur', !!s.module('top-bar')?._blur, v['top_bar.blur']);
    // animations and banners
    close('animation speed', 1 / St.Settings.get().slow_down_factor, v['animations.speed']);
    want('banner position', Main.messageTray.bannerAlignment, {left: 1, center: 2, right: 3}[v['notifications.position']]);
    want('banner opacity', Main.messageTray._bannerBin.opacity, Math.round(v['notifications.opacity'] * 255));
    // window corners, borders and see-through: the focused window and one behind it
    const effects = s.module('window-effects');
    const focused = global.display.focus_window;
    const other = ['W1', 'W2', 'W3'].map(s.win).find(w => w && w !== focused);
    for (const [w, on] of [[focused, v['windows.corner_radius'] > 0 || v['windows.border_width'] > 0 || v['windows.active_opacity'] < 1],
                           [other, v['windows.corner_radius'] > 0 || v['windows.inactive_border_width'] > 0 || v['windows.inactive_opacity'] < 1 || v['windows.dim_inactive'] > 0]]) {
        const tracked = effects?._tracked.get(w);
        want(`${w.get_title()} styled`, !!tracked?.effect, on);
        if (tracked?.effect) {
            const style = effects._style(w, tracked.actor);
            want(`${w.get_title()} corners`, style.radius, v['windows.corner_radius']);
            close(`${w.get_title()} opacity`, style.alpha, w === focused ? v['windows.active_opacity'] : v['windows.inactive_opacity']);
        }
    }
    // tiling: every test window tiled, none on top of another
    const tiling = s.module('tiling');
    const wins = ['W1', 'W2', 'W3'].map(s.win);
    want('windows tiled', wins.filter(w => tiling?.tiles(w)).length, v['tiling.enabled'] ? 3 : 0);
    if (v['tiling.enabled']) {
        const r = wins.map(w => w.get_frame_rect());
        for (let i = 0; i < r.length; i++) for (let j = i + 1; j < r.length; j++)
            if (r[i].intersect(r[j])[0]) out.push(`${wins[i].get_title()} and ${wins[j].get_title()} overlap`);
    }
    return out;
})()
"""


def presets():
    """Each built-in preset tried and kept the way the page does it, then the shell checked for every part of it."""
    for t in ("W1", "W2", "W3"):
        ev(f"global._sm.win('{t}').unminimize()")
    ev("import('gi://St').then(m => { globalThis.St = m.default; }); true")
    until("St", lambda: ev("typeof St !== 'undefined'"))
    dock = desktop._get()[0].dock.dock()
    for p in desktop.state()["profiles"]:
        if not p["builtin"]:
            continue
        desktop.preview(p["id"])
        desktop.keep()
        values = {x["id"]: x["value"] for x in desktop.state()["settings"]}
        with open(desktop._get()[0].desktop.path, encoding="utf-8") as f:
            stored = json.load(f)
        js = " && ".join(same(name, stored[group])
                         for name, group in (("tiling", "tiling"), ("snap", "snap"), ("window-effects", "windows")))
        until(f"{p['name']}: the shell has its settings", lambda: ev(js))
        activate("W1")
        for t in ("W1", "W2", "W3"):
            settle(t)
        end = time.monotonic() + 8
        while True:
            problems = ev(PRESET_CHECKS.replace("VALUES", json.dumps(values)))
            if not problems or time.monotonic() > end:
                break
            time.sleep(0.3)
        # Dash to Dock reads its own settings: what the page wrote is what it has
        if dock is None or ev("Main.extensionManager.lookup('dash-to-dock@micxgx.gmail.com')?.state") != 1:
            problems.append("Dash to Dock isn't running")
        else:
            for key in ("dock.position", "dock.extend", "dock.transparency", "dock.indicator", "dock.shrink"):
                setting = desktop.BY_ID[key]
                got = desktop._get()[0].gsettings.get(setting)
                if got != values[key]:
                    problems.append(f"{key}: Dash to Dock has {got!r}, wanted {values[key]!r}")
        if problems:
            fail(f"{p['name']}: " + "; ".join(problems))
        ok(f"preset {p['name']}: top bar, animations, banners, windows, tiling and dock as it says")


def terminal():
    """A Terminal card gets its window from Simple Manager's terminal_widget.py (Desktop Studio's program is gone)."""
    import widgets

    widgets.change("add", {"type": "terminal"})
    up = "[...global._sm.studio()._terminals._terminals.values()].find(r => r.window && !r.cancelWait)"
    until("the terminal card has its window", lambda: ev(f"!!{up}"), timeout=30)
    pid = int(ev(f"{up}.client.get_subprocess().get_identifier()"))
    with open(f"/proc/{pid}/cmdline", "rb") as f:
        argv = f.read().split(b"\0")
    if b"/opt/Simple Manager/resources/py/terminal_widget.py" not in argv:
        fail(f"the terminal runs {argv!r}")
    if not ev(f"{up}.window.is_skip_taskbar()"):
        fail("the terminal window shows in the window list")
    ok("terminal card: its window from terminal_widget.py, out of the window list")


STEPS = [start, snapping_alone, snapping_tiled, snapping_off, presets, terminal]

if __name__ == "__main__":
    try:
        for step in STEPS:
            if step is start or not ONLY or step.__name__ in ONLY.split(","):
                step()
    finally:
        for c in clients:
            c.terminate()

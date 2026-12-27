"""The steps of scripts/test-desktop-shell-container.sh, run as the test user inside the container, never on a desktop.

Settings are changed with py/desktop.py, the code behind the Desktop page. Windows are GTK 4 test windows. The pointer
and keyboard are virtual devices made in the shell (Clutter), so a drag is a real drag: the window's own title bar
starts the move, as when a person does it. Positions are read back from the shell with Eval.
"""
import json
import math
import os
import shutil
import subprocess
import sys
import tempfile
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
        // Who draws over a window that covers a display has to hold this, or GNOME shows that window's picture alone. No
        // headless shell ever does that, so what is looked at is the hold itself: the dock's and the island's own, because
        // the shell takes one too for as long as anything moves.
        const compositor = s.compositor = global.compositor;
        s.drawn = {dock: 0, island: 0};
        for (const [name, step] of [['disable_unredirect', 1], ['enable_unredirect', -1]]) {
            const real = compositor[name];
            compositor[name] = () => {
                const [, caller, ...above] = new Error().stack.split('\n');
                if (caller.includes('/simple-manager@')) // not GNOME's banners, which our code only passes on
                    s.drawn[above.slice(0, 2).join().includes('/dockBar.js') ? 'dock' : 'island'] += step;
                real.call(compositor);
            };
        }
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
        until(f"window {t}", lambda t=t: (f := frame(t)) and f[2] > 0)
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

    def answers():
        try:
            return ev("true")
        except RuntimeError:  # the extension that allows Eval isn't on yet: the shell is still starting
            return False
    until("the shell answers", answers, 40)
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
    // top bar, whose buttons may be in the dock
    const gone = v['dock.status'], bar = s.module('top-bar');
    want('bar in the dock', !!bar?._dockBar?.active, gone);
    want('top bar height', Main.panel.height, v['chrome.top_bar.height']);
    want('Activities shown', Main.panel.statusArea.activities.container.visible, v['top_bar.show_activities']);
    const clock = Main.panel.statusArea.dateMenu.container.get_parent();
    if (!gone) want('clock position', clock === Main.panel._leftBox ? 'left' : clock === Main.panel._rightBox ? 'right' : 'center', v['top_bar.clock_position']);
    const margin = v['top_bar.floating'] && !v['top_bar.island'] ? v['top_bar.margin'] : 0;
    want('top bar width (floating)', Main.panel.width, Main.layoutManager.primaryMonitor.width - 2 * margin);
    want('top bar blur', [Main.panel, Main.panel._rightBox].some(a => s.module('top-bar')?._blurs.has(a)), v['top_bar.blur'] && !gone);
    want('dynamic island', !!s.module('top-bar')?.island, v['top_bar.island']);
    want('see-through bar', Main.panel.get_theme_node().get_background_color().alpha === 0, v['top_bar.island'] && !gone);
    // the dock's background: its color and opacity as set, unless Dash to Dock is told to choose
    const find = (a, c) => a.has_style_class_name?.(c) ? a : a.get_children().map(x => find(x, c)).find(x => x);
    const back = bar?._dockBar?.background ?? find(Main.layoutManager.uiGroup.get_children().find(a => a.name === 'dashtodockContainer'), 'dash-background');
    if (v['dock.transparency'] === 'DEFAULT' && back.mapped) close('dock opacity', back.get_theme_node().get_background_color().alpha / 255, v['chrome.dock.opacity']);
    // animations and banners
    close('animation speed', 1 / St.Settings.get().slow_down_factor, v['animations.speed']);
    want('banner position', Main.messageTray.bannerAlignment, {left: 1, center: 2, right: 3}[v['notifications.position']]);
    want('banner opacity', s.module('notifications')._opacity, Math.round(v['notifications.opacity'] * 255));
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
        if values["notifications.opacity"] < 1:
            ev("Main.notify('See-through', 'A test'); true")
            until("a see-through banner", lambda: ev("Main.messageTray._banner?.opacity") == round(values["notifications.opacity"] * 255))
        ok(f"preset {p['name']}: top bar, animations, banners, windows, tiling and dock as it says")


PLAYER = r"""
import gi
from gi.repository import Gio, GLib
V = GLib.Variant
XML = '''<node><interface name='org.mpris.MediaPlayer2'><property name='Identity' type='s' access='read'/><property name='DesktopEntry' type='s' access='read'/>
<property name='CanRaise' type='b' access='read'/></interface><interface name='org.mpris.MediaPlayer2.Player'><method name='PlayPause'/><method name='Next'/><method name='Previous'/><method name='SetPosition'><arg type='o' direction='in'/><arg type='x' direction='in'/></method>
<property name='Position' type='x' access='read'/><property name='Volume' type='d' access='readwrite'/><property name='CanSeek' type='b' access='read'/>
<property name='PlaybackStatus' type='s' access='read'/><property name='Metadata' type='a{sv}' access='read'/>
<property name='CanPlay' type='b' access='read'/><property name='CanGoNext' type='b' access='read'/><property name='CanGoPrevious' type='b' access='read'/></interface></node>'''
state = {'status': 'Playing', 'at': 83000000, 'volume': 0.6}
def get(_c, _s, _p, _i, name):
    return {'Identity': V('s', 'Test player'), 'DesktopEntry': V('s', ''), 'PlaybackStatus': V('s', state['status']), 'Position': V('x', state['at']), 'Volume': V('d', state['volume']),
            'Metadata': V('a{sv}', {'mpris:length': V('x', 240000000), 'mpris:trackid': V('o', '/test/1'), 'xesam:title': V('s', 'Northern Lights'), 'xesam:artist': V('as', ['The Test Tones']),
                                    'mpris:artUrl': V('s', 'file:///src/py/vendor/desktop_studio/assets/island-dark.svg')})}.get(name, V('b', name != 'CanRaise'))
def call(conn, _s, path, iface, method, a, inv):
    inv.return_value(None)
    if method == 'SetPosition':
        state['at'] = a.unpack()[1]
    if method == 'PlayPause':
        state['status'] = 'Paused' if state['status'] == 'Playing' else 'Playing'
        conn.emit_signal(None, path, 'org.freedesktop.DBus.Properties', 'PropertiesChanged', V('(sa{sv}as)', (iface, {'PlaybackStatus': V('s', state['status'])}, [])))
def ready(conn, _n):
    for i in Gio.DBusNodeInfo.new_for_xml(XML).interfaces:
        conn.register_object('/org/mpris/MediaPlayer2', i, call, get, None)
Gio.bus_own_name(Gio.BusType.SESSION, 'org.mpris.MediaPlayer2.smtest', 0, ready, None, None)
GLib.MainLoop().run()
"""

ISLAND = r"""
(() => {
    const p = Main.panel, module = global._sm.module('top-bar'), menu = p.statusArea.dateMenu, i = module.island;
    const css = a => a.get_theme_node();
    const box = a => { const [x, y] = a.get_transformed_position(); const [w, h] = a.get_transformed_size(); return [x, y, w, h].map(Math.round); };
    const dock = Main.layoutManager.uiGroup.get_children().find(a => a.name === 'dashtodockContainer');
    const all = a => [a, ...a.get_children().flatMap(all)];
    const back = dock && all(dock).find(a => a.has_style_class_name?.('dash-background'));
    const blurs = [...module._blurs].map(([a, b]) => [box(a), box(b._host), b._host.visible, a === back]);
    return {bar: css(p).get_background_color().alpha, blurs, clock: menu.container.opacity, clockReactive: menu.reactive, banner: Main.messageTray._banner?.has_style_class_name('sm-isl-banner') ?? null,
        menuAlpha: css(menu.menu.box).get_background_color().alpha, menuRadius: css(menu.menu.box).get_border_radius(0),
        dock: back ? box(back) : null, dockRadius: back ? css(back).get_border_radius(0) : null, chrome: Main.layoutManager.uiGroup.get_children().filter(a => a.name === 'smIsland').length,
        style: [menu.menu.box, p._centerBox, p, back].map(a => a ? [css(a).get_background_color().to_string(), css(a).get_border_radius(0)] : null),
        island: i ? {box: box(i._body), shape: [i._shape.width, i._shape.height].map(Math.round), moving: !!i._move, open: i.isOpen, tab: i._current?.id ?? null, kind: i._kind, glass: !!i._glass,
            canvas: box(i._canvas), song: i._title.visible ? i._title.text : null, time: i._time.text, badge: i._badge.visible ? i._badge.text : null, hover: i._body.hover, tabs: i.tabs.map(t => t.id)} : null};
})()
"""


def shot(name):
    """A picture of the whole screen in /shots, when the container has that folder (SM_SHOTS)."""
    if os.path.isdir("/shots"):
        time.sleep(0.8)
        bus.call_sync("org.gnome.Shell", "/org/gnome/Shell/Screenshot", "org.gnome.Shell.Screenshot", "Screenshot",
                      GLib.Variant("(bbs)", (False, False, f"/tmp/xdg/{name}.png")), None, 0, 20000, None)
        subprocess.run(["cp", f"/tmp/xdg/{name}.png", "/shots/"], check=True)


def click(js):
    """A real click in the middle of an actor of the shell."""
    x, y = ev(f"(a => {{ const [x, y] = a.get_transformed_position(), [w, h] = a.get_transformed_size(); return [x + w / 2, y + h / 2]; }})({js})")
    ev(f"global._sm.move({x}, {y})")
    time.sleep(0.2)
    ev("global._sm.button(true)")
    time.sleep(0.05)
    ev("global._sm.button(false)")


def use(preset):
    desktop.preview(preset)
    desktop.keep()


def type_text(text):
    """Typed on the virtual keyboard, key by key."""
    for c in text:
        ev(f"global._sm.key({ord(c)}, true); global._sm.key({ord(c)}, false); true")
        time.sleep(0.02)


def tap(keyval):
    ev(f"global._sm.key({keyval}, true); global._sm.key({keyval}, false); true")


FILES = r"""
import sys, gi
gi.require_version('Gtk', '4.0')
from gi.repository import Gdk, Gio, GLib, Gtk
app = Gtk.Application(application_id='test.smdrag')
def start(a):
    w = Gtk.ApplicationWindow(application=a, title='Files to drag', default_width=300, default_height=200)
    b = Gtk.Label(label='drag me')
    d = Gtk.DragSource(actions=Gdk.DragAction.COPY)
    data = Gdk.ContentProvider.new_for_bytes('text/uri-list', GLib.Bytes(''.join(f'file://{p}\r\n' for p in sys.argv[1:]).encode()))
    d.connect('prepare', lambda *_: data)
    b.add_controller(d)
    w.set_child(b)
    w.present()
app.connect('activate', start)
app.run([])
"""
AWAY = (300, 640)


def state():
    return ev(ISLAND)["island"]


def still(what, check):
    """Waits until the island has come to rest as `check` wants it."""
    last = []

    def twice():
        """Two equal readings: without animations a new place is set at once, but drawn only in the next frame."""
        s = state()
        last.append(s and s["box"])
        return s and not s["moving"] and None not in s["box"] and last[-2:] == [s["box"]] * 2 and check(s) and s
    try:
        return until(what, twice)
    except AssertionError as error:
        fail(f"{error}; it is {state()}, the pointer at {ev('global.get_pointer().slice(0, 2)')}, on {ev('`${global.stage.get_actor_at_pos(1, ...global.get_pointer().slice(0, 2))}`')}")


def quiet():
    until("no banner", lambda: ev("Main.messageTray.getSources().forEach(s => s.destroy()); !Main.messageTray._banner"))


def begin_island():
    use("preset-island")
    desktop.set_value("dock.status", False)
    desktop.set_value("chrome.top_bar.visibility", "always")
    desktop.set_value("dock.visibility", "always")  # nothing has to hide while it is looked at
    ev(f"global._sm.move({AWAY[0]}, {AWAY[1]})")
    still("the island", lambda s: not s["open"])


def island():
    """The Island preset: the notch and everything in it, used with a real pointer and keyboard; another preset takes it all away."""
    background = Gio.Settings.new("org.gnome.desktop.background")
    for key, name in (("picture-uri", "light"), ("picture-uri-dark", "dark")):
        background.set_string(key, f"file:///src/py/vendor/desktop_studio/assets/island-{name}.svg")
    Gio.Settings.new("org.gnome.desktop.interface").set_string("color-scheme", "prefer-dark")
    Gio.Settings.sync()
    use("preset-minimal")  # the look to come back to
    desktop.set_value("chrome.top_bar.visibility", "always")
    desktop.set_value("dock.visibility", "always")
    ev(f"global._sm.move({AWAY[0]}, {AWAY[1]})")
    time.sleep(1.5)
    before = until("Minimal's own dock", lambda: (b := ev(ISLAND))["dockRadius"] == 18 and b)
    use("preset-island")
    desktop.set_value("dock.status", False)  # the bar stays behind the island here; dock_bar has it in the dock
    desktop.set_value("dock.visibility", "always")  # nothing has to hide while it is looked at
    # closed
    now = still("the island", lambda s: s["kind"] == "clock")
    x, y, w, h = now["box"]
    if y != 0 or abs(x + w / 2 - 640) > 1 or not 140 <= w <= 260 or not 28 <= h <= 44 or not now["glass"]:
        fail(f"the closed island: {now}")
    try:
        until("the look", lambda: (w := ev(ISLAND))["bar"] == 0 and w["clock"] == 0 and w["dockRadius"] == 24 and 200 < w["menuAlpha"] < 255)
    except AssertionError:
        fail(f"the bar, the clock, the dock and the menus: {ev(ISLAND)}")
    ok(f"island: a notch at the screen's edge, {w}×{h}, with the time {now['time']}; the bar around it is see-through")
    shot("closed")
    clients.append(subprocess.Popen([sys.executable, "-I", "-c", PLAYER]))
    now = still("the song in it", lambda s: s["song"])
    if now["song"] != "Northern Lights · The Test Tones" or now["box"][2] <= w:
        fail(f"the song: {now}")
    shot("closed-song")

    # pointed at, it opens; left alone, it closes
    ev("global._sm.move(640, 200)")
    time.sleep(0.2)
    ev("global._sm.move(640, 12)")
    now = still("it opens when pointed at", lambda s: s["open"])
    if now["tab"] != "music" or now["shape"] not in ([660, 326], [660, 232]) or now["box"][1] != 0:
        fail(f"the open island: {now}")
    until("the song's place", lambda: ev("global._sm.module('top-bar').island._current._length") == 240)
    ok("island: shows the song; pointed at, it opens on the music tab")
    shot("tab-music")
    # the song's tab is lower than the others: the island follows at once, so that nothing is cut off
    for name, height in (("calendar", 326), ("music", 232)):
        click(f"global._sm.module('top-bar').island.tabs.find(t => t.id === '{name}').button")
        still(f"{name}, {height} high", lambda s, n=name, h=height: s["tab"] == n and s["shape"] == [660, h])
    ev("const t = global._sm.module('top-bar').island._current; t._seek(120); true")
    until("a jump in the song", lambda: ev("Math.round(global._sm.module('top-bar').island._current._position)") >= 120)
    click("global._sm.module('top-bar').island._current._play")
    until("paused with the island's button", lambda: ev("global._sm.module('top-bar').island._current._player.status") == "Paused")
    ev(f"global._sm.move({AWAY[0]}, {AWAY[1]})")
    still("it closes again", lambda s: not s["open"] and s["kind"] == "clock")
    ok("island: jumping in the song and pausing work; it closes when the pointer leaves, and the song is gone")

    # every tab builds and shows, with a real click on its icon
    ev("Main.notify('Backup finished', 'Everything is saved.'); true")
    still("GNOME's banner inside it", lambda s: s["shape"][1] > 60)
    if not ev(ISLAND)["banner"]:
        fail("the banner is not drawn in the island")
    shot("banner")
    bannerbox = ev("(a => [...a.get_transformed_position(), ...a.get_transformed_size()].map(Math.round))(Main.messageTray._banner)")
    bx, by, bw, bh = state()["box"]
    if not (bx <= bannerbox[0] and bannerbox[0] + bannerbox[2] <= bx + bw and bannerbox[1] >= 0 and bannerbox[1] + bannerbox[3] <= by + bh + 1):
        fail(f"the banner {bannerbox} is not inside the island {[bx, by, bw, bh]}")
    still("the banner gone, one new message counted", lambda s: s["shape"][1] < 50 and s["badge"] == "1")
    ok("island: GNOME's notification appears inside it, then a count stays")
    ev("import('gi://Gio').then(m => Main.osdWindowManager.showOne(0, m.default.ThemedIcon.new('audio-volume-high-symbolic'), 'Speakers', 0.6, 1)); true")
    still("the volume in it", lambda s: s["shape"] == [268, 44])
    if ev("Main.osdWindowManager._osdWindows[0].visible"):
        fail("GNOME's own volume display shows as well")
    shot("level")
    still("the volume gone", lambda s: s["shape"][0] < 260)
    ok("island: volume shows inside it, once")
    use("preset-minimal")
    desktop.set_value("chrome.top_bar.visibility", "always")
    desktop.set_value("dock.visibility", "always")
    keys = ("bar", "blurs", "clock", "clockReactive", "style", "dockRadius", "chrome", "island")
    try:
        until("everything as before the island", lambda: all(ev(ISLAND)[k] == before[k] for k in keys))
    except AssertionError:
        after = ev(ISLAND)
        fail(f"left behind: {[(k, before[k], after[k]) for k in keys if before[k] != after[k]]}")
    ok("island: another preset takes all of it away again")


def island_tabs():
    """Every tab, with real clicks and typing."""
    begin_island()
    now = state()
    names = ["music", "search", "ai", "calendar", "notes", "todo", "widgets", "wallpapers", "tools", "shelf", "tasks", "screentime", "clipboard", "notifications", "cast", "controls"]
    if now["tabs"] != names:
        fail(f"the tabs: {now['tabs']}")
    ev("import('gi://St').then(m => m.default.Clipboard.get_default().set_text(1, 'https://example.org/a-copy')); true")
    windows("Island")
    time.sleep(1)
    quiet()  # GNOME says that a window is ready
    ev("Main.notify('Backup finished', 'Everything is saved.'); Main.messageTray.bannerBlocked = true; Main.messageTray.bannerBlocked = false; true")
    still("its banner", lambda s: s["shape"][1] > 60)
    ev(f"global._sm.move({AWAY[0] + 20}, {AWAY[1]})")  # GNOME keeps a banner until somebody is there
    Gio.bus_get_sync(Gio.BusType.SESSION).call_sync("org.freedesktop.Notifications", "/org/freedesktop/Notifications", "org.freedesktop.Notifications", "Notify",
        GLib.Variant("(susssasa{sv}i)", ("Backups", 0, "", "Backup finished", "Everything is <b>saved</b>.", ["show", "Show it"], {}, -1)), None, 0, -1, None)
    still("an app's banner", lambda s: s["shape"][1] > 60)
    ev(f"global._sm.move({AWAY[0]}, {AWAY[1]})")
    # A slider and a switch, as another extension or a device adds them
    ev("import('resource:///org/gnome/shell/ui/quickSettings.js').then(q => { const m = Main.panel.statusArea.quickSettings.menu;"
       "global._sm.slider = new q.QuickSlider({icon_name: 'display-brightness-symbolic'}); global._sm.slider.slider.value = 0.5; global._sm.slider.slider.accessible_name = 'Brightness'; m.addItem(global._sm.slider, 2);"
       "global._sm.toggle = new q.QuickMenuToggle({title: 'Wi-Fi', subtitle: 'Home', icon_name: 'network-wireless-signal-excellent-symbolic', toggle_mode: true, checked: true}); m.addItem(global._sm.toggle, 1); }); true")
    still("and gone", lambda s: s["shape"][1] < 50)
    ev("global._sm.move(640, 200)")
    time.sleep(0.2)
    ev("global._sm.move(640, 12)")
    still("open", lambda s: s["open"])
    for name in names:
        click(f"global._sm.module('top-bar').island.tabs.find(t => t.id === '{name}').button")
        still(f"the {name} tab", lambda s, n=name: s["open"] and s["tab"] == n)
        shape = until(f"{name} has something to show", lambda: ev(f"(t => t.actor?.mapped && t.actor.get_n_children() > 0 && [...t.actor.get_transformed_size()].map(Math.round))(global._sm.module('top-bar').island.tabs.find(t => t.id === '{name}'))"))
        if shape[0] > 622 or shape[1] > 290:
            fail(f"the {name} tab does not fit: {shape}")
        if name in ("tasks", "wallpapers"):
            time.sleep(4.5)  # two readings; pictures
        shot(f"tab-{name}")
    ok(f"island: all {len(names)} tabs open with a click and fit")
    os.makedirs(f"{HOME}/.local/share/backgrounds", exist_ok=True)
    for name in ("one.svg", "two.svg"):
        shutil.copy("/src/py/vendor/desktop_studio/assets/island-dark.svg", f"{HOME}/.local/share/backgrounds/{name}")
    background = Gio.Settings.new("org.gnome.desktop.background")
    background.set_string("picture-uri", f"file://{HOME}/.local/share/backgrounds/one.svg")
    Gio.Settings.sync()
    os.makedirs(f"{HOME}/.local/share/simple-manager-desktop/island", mode=0o700, exist_ok=True)
    with open(f"{HOME}/.local/share/simple-manager-desktop/island/wallpaper.json", "w", encoding="utf-8") as f:
        json.dump({"version": 1, "daily": True, "day": "2026-01-01"}, f)
    ev("const i = global._sm.module('top-bar').island; i.tabs.find(t => t.id === 'wallpapers')._checked = ''; i.select('music'); i._tick(); true")
    until("the next wallpaper on a new day", lambda: background.get_string("picture-uri").endswith("/two.svg"))
    ev("global._sm.module('top-bar').island.select('controls'); true")
    time.sleep(0.5)
    if not ev("global._sm.module('top-bar').island.tabs.find(t => t.id === 'clipboard')._items.some(i => i.kind === 'link' && i.text === 'https://example.org/a-copy')"):
        fail("the clipboard tab missed a copy")
    # With as many switches as a laptop has, all are there without scrolling, in low rows
    ev("import('resource:///org/gnome/shell/ui/quickSettings.js').then(q => { const m = Main.panel.statusArea.quickSettings.menu, n = m._grid.get_children().filter(i => i instanceof q.QuickToggle || i instanceof q.QuickMenuToggle).filter(i => i.visible).length;"
       "global._sm.more = Array.from({length: 12 - n}, (_x, i) => new (i % 2 ? q.QuickToggle : q.QuickMenuToggle)({title: `Switch number ${i} with a long name`, icon_name: 'weather-clear-night-symbolic', checked: i % 3 === 0})); global._sm.more.forEach(t => m.addItem(t, 1));"
       "const island = global._sm.module('top-bar').island; island.select('music'); island.select('controls'); }); true")
    rows = "(g => ({n: g.get_n_children(), high: Math.max(...g.get_children().map(t => t.height)), all: g.height, seen: g.get_parent().get_parent().height}))(global._sm.module('top-bar').island._current._grid)"
    try:
        until("twelve quick controls in low rows, without scrolling", lambda: (r := ev(rows))["n"] == 12 and 30 <= r["high"] <= 40 and r["all"] <= r["seen"])
    except AssertionError as error:
        fail(f"{error}: {ev(rows)}")
    time.sleep(0.4)
    shot("controls-full")
    ev("global._sm.more.forEach(t => t.destroy()); const island = global._sm.module('top-bar').island; island.select('music'); island.select('controls'); true")
    time.sleep(0.5)
    face = "[...global._sm.module('top-bar').island._current._grid.get_children()].flatMap(t => t.get_children()).find(b => b.accessible_name === 'Wi-Fi, Home')"
    click(face)
    until("a quick setting switched from the island", lambda: ev("global._sm.toggle.checked") is False)
    click("global._sm.module('top-bar').island._current._left.get_children()[0].get_children()[1]")
    ev("global._sm.module('top-bar').island._current._left.get_children()[0].get_children()[1].value = 0.8; true")
    until("a level set from the island", lambda: ev("global._sm.slider.slider.value") == 0.8)
    ev("global._sm.slider.destroy(); global._sm.toggle.destroy(); true")
    ok("island: quick controls work GNOME's own switches and sliders")

    # typing: a reminder in words, a note that is saved, a search
    click("global._sm.module('top-bar').island.tabs.find(t => t.id === 'calendar').button")
    click("global._sm.module('top-bar').island.tabs.find(t => t.id === 'calendar').entry")
    until("the keyboard is in the island", lambda: ev("global._sm.module('top-bar').island._hasFocus()"))
    type_text("call mum tomorrow 6pm")
    time.sleep(0.3)
    shot("reminder")
    ev(f"global._sm.move({AWAY[0]}, {AWAY[1]})")
    time.sleep(1)
    if not state()["open"]:
        fail("it closed while something was being typed")
    tap(0xFF0D)
    path = f"{HOME}/.local/share/simple-manager-desktop"
    stored = until("the reminder is stored", lambda: os.path.exists(f"{path}/reminders.json") and json.load(open(f"{path}/reminders.json", encoding="utf-8"))["reminders"])
    if stored[0]["text"] != "call mum" or not stored[0]["due"].endswith("T18:00:00"):
        fail(f"the reminder: {stored}")
    tap(0xFF1B)
    still("Escape closes it", lambda s: not s["open"])
    until("the keyboard is back with the windows", lambda: ev("!global.stage.key_focus"))
    ev("global._sm.key(0xffeb, true); global._sm.key(0x69, true); global._sm.key(0x69, false); global._sm.key(0xffeb, false); true")
    still("Super+I opens the search", lambda s: s["open"] and s["tab"] == "search")
    type_text("bogus words nobody has")
    until("a result", lambda: ev("global._sm.module('top-bar').island._current._rows.length") >= 1)
    tap(0xFF1B)
    still("closed", lambda s: not s["open"])
    ev("global._sm.module('top-bar').island.open('notes'); true")
    click("global._sm.module('top-bar').island.tabs.find(t => t.id === 'notes').entry")
    type_text("milk and eggs")
    tap(0xFF1B)
    note = until("the note is saved", lambda: os.path.exists(f"{path}/island/notes.json") and json.load(open(f"{path}/island/notes.json", encoding="utf-8"))["notes"])
    if note[0]["text"] != "milk and eggs" or os.stat(f"{path}/island").st_mode & 0o077:
        fail(f"the note, or who can read it: {note}, {oct(os.stat(f'{path}/island').st_mode)}")
    ok("island: a reminder in words, a note and a search, typed on the keyboard; Escape closes it")


# Stand-ins for what casts: the service of GNOME Network Displays (its program finds two screens after a moment), the user's
# systemd and firewalld. What they are asked is kept in ~/cast.log. The names and types are those of 0.99. cast_sender.py's
# part, the Google Cast device "Attic", is played by the same program (py/tests/test_cast_sender.py has the real one).
CASTER = r"""#!/usr/bin/python3 -I
import os, signal, sys
from gi.repository import Gio, GLib
V = GLib.Variant
LOG = os.path.expanduser('~/cast.log')
def log(text):
    with open(LOG, 'a') as f:
        f.write(text + '\n')
def own(bus, name, objects):  # objects: {path: (xml, call, get)}
    def ready(conn, _n):
        for path, (xml, call, get) in objects.items():
            for i in Gio.DBusNodeInfo.new_for_xml(xml).interfaces:
                conn.register_object(path, i, call, get, None)
    Gio.bus_own_name(bus, name, 0, ready, None, None)
if sys.argv[0].endswith('daemon'):
    XML = "<node><interface name='org.gnome.NetworkDisplays.Manager'><property name='Displays' type='aa{sv}' access='read'/><method name='StartStream'><arg type='s' direction='in'/><arg type='s' direction='out'/></method></interface></node>"
    NAME, PATH, found = 'org.gnome.NetworkDisplays.Manager', '/org/gnome/NetworkDisplays/Manager', []
    uris = {'u-tv': ('Living room', 'protocol=5&ip=192.168.1.20&name=Living%20room'), 'u-beamer': ('Beamer', 'peer=/b/7&protocol=3&device=/org/freedesktop/NetworkManager/Devices/3')}
    def displays():
        return V('aa{sv}', [{'uuid': V('s', u), 'display-name': V('s', uris[u][0]), 'priority': V('u', 100), 'state': V('u', 0), 'protocol': V('u', 0)} for u in found])
    def call(conn, _s, _p, _i, _m, args, inv):
        uuid = args.unpack()[0]
        unit = f'gnome-network-displays-stream-{uuid}.service'
        log(f'start {uuid}')
        conn.call_sync('org.freedesktop.systemd1', '/test', 'test.Units', 'Add', V('(sss)', (unit, uris[uuid][0], 'gnome-network-displays://sink?' + uris[uuid][1])), None, 0, -1, None)
        inv.return_value(V('(s)', (unit,)))
    def more():
        found.extend(uris)
        Gio.bus_get_sync(Gio.BusType.SESSION).emit_signal(None, PATH, 'org.freedesktop.DBus.Properties', 'PropertiesChanged', V('(sa{sv}as)', (NAME, {'Displays': displays()}, [])))
    log('search')
    signal.signal(signal.SIGTERM, lambda *_: (log('search ended'), os._exit(0)))
    own(Gio.BusType.SESSION, NAME, {PATH: (XML, call, lambda *_: displays())})
    GLib.timeout_add(700, more)
    GLib.timeout_add(100, lambda: True)  # lets Python see the signal
elif sys.argv[1:] == ['find']:
    log('find')
    print('[]\n[{"id": "c-attic", "name": "Attic", "ip": "192.168.1.30", "port": 8009}]', flush=True)
else:
    units, fw = {}, {'ports': [('47645', 'tcp')], 'services': ['mdns'], 'refuse': False}
    UNITS = "<node><interface name='org.freedesktop.systemd1.Manager'><method name='ListUnitsByPatterns'><arg type='as' direction='in'/><arg type='as' direction='in'/><arg type='a(ssssssouso)' direction='out'/></method><method name='GetUnit'><arg type='s' direction='in'/><arg type='o' direction='out'/></method><method name='StopUnit'><arg type='s' direction='in'/><arg type='s' direction='in'/><arg type='o' direction='out'/></method><method name='ResetFailedUnit'><arg type='s' direction='in'/></method><method name='StartTransientUnit'><arg type='s' direction='in'/><arg type='s' direction='in'/><arg type='a(sv)' direction='in'/><arg type='a(sa(sv))' direction='in'/><arg type='o' direction='out'/></method></interface></node>"
    TEST = "<node><interface name='test.Units'><method name='Add'><arg type='s' direction='in'/><arg type='s' direction='in'/><arg type='s' direction='in'/></method><method name='End'><arg type='s' direction='in'/></method><method name='Answer'><arg type='s' direction='in'/></method><method name='Zone'><arg type='s' direction='in'/><arg type='b' direction='in'/></method><method name='Services'><arg type='as' direction='in'/></method></interface></node>"
    SERVICE = "<node><interface name='org.freedesktop.systemd1.Service'><property name='ExecStart' type='a(sasbttttuii)' access='read'/></interface></node>"
    def call(conn, _s, _p, _i, method, args, inv):
        a = args.unpack()
        if method == 'ListUnitsByPatterns':
            return inv.return_value(V('(a(ssssssouso))', ([(u, n if n.startswith('Casting to') else f'GNOME Network Displays stream for {n}', 'loaded', s, s, '', '/unit', 0, '', '/') for u, (n, s, _x) in units.items()],)))
        if method == 'GetUnit':
            return inv.return_value(V('(o)', ('/unit',)))
        if method == 'Add':
            if a[0] in units:
                return inv.return_dbus_error('org.freedesktop.systemd1.UnitExists', 'it is there already')
            units[a[0]] = [a[1], 'active', a[2]]
        elif method == 'StartTransientUnit':
            p = dict(a[2])
            log(f"run {' '.join(p['ExecStart'][0][1][-3:])} {p['Type']}")
            units[a[0]] = [p['Description'], 'activating', '']
            return inv.return_value(V('(o)', ('/job',)))
        elif method == 'Answer':
            units[a[0]][1] = 'active'
        elif method == 'End':
            units.pop(a[0]) if a[0] in units else units.clear()
        elif method == 'Services':
            fw['services'] = a[0]
        elif method == 'Zone':
            fw.update(ports=[(a[0], 'tcp')], refuse=a[1])
        else:
            log(f'{method} {a[0]}')
            if method == 'StopUnit':
                units[a[0]][1] = 'deactivating'  # and then it crashes, as 0.99 does when it is stopped
                GLib.timeout_add(700, lambda: units[a[0]].__setitem__(1, 'failed') if a[0] in units else None)
                return inv.return_value(V('(o)', ('/job',)))
            units.pop(a[0], None)
        inv.return_value(None)
    own(Gio.BusType.SESSION, 'org.freedesktop.systemd1', {'/org/freedesktop/systemd1': (UNITS, call, None), '/test': (TEST, call, None),
        '/unit': (SERVICE, None, lambda *_: V('a(sasbttttuii)', [('/usr/libexec/x', ['/usr/libexec/x', next((u[2] for u in units.values()), '')], False, 0, 0, 0, 0, 0, 0, 0)]))})
    F = 'org.fedoraproject.FirewallD1'
    ZONES = f"<node><interface name='{F}.zone'><method name='getZoneOfInterface'><arg type='s' direction='in'/><arg type='s' direction='out'/></method><method name='getZoneSettings2'><arg type='s' direction='in'/><arg type='a{{sv}}' direction='out'/></method><method name='addService'><arg type='s' direction='in'/><arg type='s' direction='in'/><arg type='i' direction='in'/><arg type='s' direction='out'/></method><method name='addRichRule'><arg type='s' direction='in'/><arg type='s' direction='in'/><arg type='i' direction='in'/><arg type='s' direction='out'/></method></interface></node>"
    def zone(_c, _s, _p, _i, method, args, inv):
        a = args.unpack()
        if method == 'getZoneSettings2':
            return inv.return_value(V('(a{sv})', ({'target': V('s', 'default'), 'ports': V('a(ss)', fw['ports']), 'services': V('as', fw['services'])},)))
        log(' '.join([method, *map(str, a)]))
        if method == 'addService':
            fw['services'].append(a[1])
        if method == 'addRichRule' and fw['refuse']:
            return inv.return_dbus_error('org.freedesktop.DBus.Python.dbus.exceptions.DBusException', 'NotAuthorizedException')
        inv.return_value(V('(s)', ('home',)))
    own(Gio.BusType.SYSTEM, F, {'/org/fedoraproject/FirewallD1': (ZONES, zone, None)})
GLib.MainLoop().run()
"""


SHARED, SHARING = [], "org.gnome.Mutter.ScreenCast"


def share():
    """GNOME starts to share the screen, as when it was chosen what to show."""
    SHARED.append(bus.call_sync(SHARING, "/org/gnome/Mutter/ScreenCast", SHARING, "CreateSession", GLib.Variant("(a{sv})", ({},)), None, 0, -1, None).unpack()[0])
    bus.call_sync(SHARING, SHARED[-1], f"{SHARING}.Session", "Start", None, None, 0, -1, None)


def unshare():
    while SHARED:
        bus.call_sync(SHARING, SHARED.pop(), f"{SHARING}.Session", "Stop", None, None, 0, -1, None)


def cast():
    """Casting from the island and from quick settings: finding, starting, stopping, ending by itself, sound and the firewall."""
    begin_island()
    log, program = f"{HOME}/cast.log", f"{HOME}/bin/gnome-network-displays-daemon"
    said = lambda: [x for x in open(log, encoding="utf-8").read().splitlines() if not x.startswith("getZone")] if os.path.exists(log) else []
    test = lambda method, types, *a: bus.call_sync("org.freedesktop.systemd1", "/test", "test.Units", method, GLib.Variant(types, a), None, 0, -1, None)
    # The one `cast` of the shell, a mixer that writes down what it is told, and the text the tab shows
    ev(f"import(Main.extensionManager.lookup('{UUID}').dir.get_child('studio/smFeatures/cast.js').get_uri()).then(m => {{ global._sm.cast = m.cast; }}); true")
    until("the shell's cast", lambda: ev("!!global._sm.cast?._on"))
    ev("""(c => { const sinks = [{name: 'speakers'}, {name: 'headset'}]; let now = sinks[0]; c._mixer.disconnectObject(c);
        c._mixer = global._sm.mixer = {sinks, get_sinks: () => sinks, get_default_sink: () => now, set_default_sink: s => { now = s; }, disconnectObject() {}}; })(global._sm.cast); true""")
    words = lambda: ev("(function all(a) { return a.get_children().flatMap(c => [c.text ?? c.label ?? '', ...all(c)]); })(global._sm.module('top-bar').island.tabs.find(t => t.id === 'cast').actor).filter(Boolean).join(' | ')")
    tab = "global._sm.module('top-bar').island._current._page"
    find = lambda name: f"(function all(a) {{ return a.get_children().flatMap(c => [c, ...all(c)]); }})({tab}).find(c => c.accessible_name === '{name}' || c.label === '{name}')"
    toggle = "Main.panel.statusArea.quickSettings.menu._grid.get_children().find(i => i.islandTab === 'cast')"

    def there(name):
        """The button is drawn and stays where it is: just made anew it has no place yet."""
        last = []

        def twice():
            last.append(ev(f"(b => b?.get_transformed_position() ?? null)({find(name)})"))
            return last[-1] and None not in last[-1] and last[-2:] == [last[-1]] * 2
        return twice
    current = lambda: ev("global._sm.cast.current")

    def show():
        ev("global._sm.module('top-bar').island.open('cast'); true")
        still("the cast tab", lambda s: s["open"] and s["tab"] == "cast")
        ev("global._sm.move(640, 60)")

    # not set up: no button, and the tab says where to do it
    if ev(f"{toggle}.visible"):
        fail("a Cast button although nothing can cast")
    show()
    until("how to set it up", lambda: "Set this up once" in words())
    shot("cast-setup")
    ev("global._sm.module('top-bar').island.close(); true")
    os.makedirs(f"{HOME}/bin", exist_ok=True)
    for path in (program, f"{HOME}/bin/units"):
        with open(path, "w", encoding="utf-8") as f:
            f.write(CASTER)
        os.chmod(path, 0o755)
    clients.append(subprocess.Popen([f"{HOME}/bin/units"]))
    until("the stand-ins", lambda: bus.call_sync("org.freedesktop.DBus", "/org/freedesktop/DBus", "org.freedesktop.DBus", "NameHasOwner", GLib.Variant("(s)", ("org.freedesktop.systemd1",)), None, 0, -1, None).unpack()[0])

    # a search for as long as the list is open, and no longer
    show()
    until("looking", lambda: "Looking for screens" in words())
    until("both screens", lambda: "Beamer" in words() and "Living room" in words())
    shot("cast-list")
    ev(f"global._sm.move({AWAY[0]}, {AWAY[1]}); global._sm.module('top-bar').island.close(); true")
    until("the search ended with the list", lambda: said() == ["search", "search ended"])
    ok("cast: the island lists the screens, and searches only while it does")

    # a screen on the home network: the firewall lets it in, alone and for five minutes
    show()
    until("both screens again", there("Cast to Living room"))
    click(find("Cast to Living room"))
    until("the cast started", lambda: (current() or {}).get("name") == "Living room")
    if current()["chosen"] or "search ended" in said()[2:]:
        fail(f"before it is chosen what to show, the search has to go on: {current()}, {said()}")
    adapter = subprocess.run(["ip", "route", "get", "192.168.1.20"], capture_output=True, text=True).stdout.split(" dev ")[1].split()[0]
    until("the firewall was asked", lambda: any(x.startswith("addRichRule") for x in said()))
    if f"getZoneOfInterface {adapter}" not in open(log, encoding="utf-8").read().splitlines() or 'addRichRule home rule family="ipv4" source address="192.168.1.20" port port="1025-65535" protocol="tcp" accept 300' not in said():
        fail(f"the firewall: {said()}")
    show()
    until("what to do now", lambda: "Choose what to show" in words())
    ev("global._sm.module('top-bar').island.close(); true")
    # GNOME starts to share: from Mutter's own interface, as its portal does
    ev("global._sm.mixer.sinks.push({name: 'gnome_network_displays_0123abcd'}); true")
    share()
    until("it is known that something is shown", lambda: current()["chosen"])
    until("the search ended", lambda: said().count("search ended") == 2)
    until("the sound went there", lambda: ev("global._sm.mixer.get_default_sink().name") == "gnome_network_displays_0123abcd")
    if not ev(f"{toggle}.visible && {toggle}.checked && {toggle}.subtitle === 'Living room'"):
        fail("the Cast button doesn't show the cast")
    show()
    until("Stop", lambda: "Stop casting" in words() and "Casting to Living room" in words())
    shot("cast-running")
    click(find("Stop casting"))
    until("stopped", lambda: current() is None and "StopUnit gnome-network-displays-stream-u-tv.service" in said())
    until("what is left of its crash is cleared away", lambda: "ResetFailedUnit gnome-network-displays-stream-u-tv.service" in said(), 4)
    if ev("global._sm.mixer.get_default_sink().name") != "speakers":
        fail("the sound didn't come back")
    until("the list is back", there("Cast to Beamer"))
    if "has ended" in words():
        fail("a cast that was stopped here is reported as if it had failed")
    ok("cast: started, sound there and back, stopped; the firewall let one screen in for five minutes")

    # Wi-Fi Direct has a zone of its own; and one that ends by itself is told
    ev("global._sm.cast._activated = async device => { global._sm.asked = device; return !!global._sm.answers; }; true")  # NetworkManager isn't here
    before = len(said())
    click(find("Cast to Beamer"))
    until("the second cast", lambda: (current() or {}).get("name") == "Beamer")
    time.sleep(1)
    if any("Zone" in x or "Rule" in x for x in said()[before:]):
        fail(f"the firewall was touched for a screen that needs nothing: {said()[before:]}")
    test("End", "(s)", "all")  # Cancel in GNOME's window
    until("cancelled", lambda: current() is None)
    if ev("global._sm.cast.note"):
        fail("cancelling is no failure")
    ok("cast: Wi-Fi Direct leaves the firewall alone, and cancelling says nothing")

    # a screen that hasn't answered yet: no search in its way, no "Casting", no sound sent into nothing; and one that never does
    for answers in (False, True):
        ev(f"global._sm.answers = false; global._sm.asked = null; global._sm.module('top-bar').island.close(); true")
        show()
        until("the beamer", there("Cast to Beamer"))
        click(find("Cast to Beamer"))
        until("a cast to it", lambda: (current() or {}).get("name") == "Beamer")
        ends = said().count("search ended")
        share()
        until("the search is out of the way at once", lambda: said().count("search ended") == ends + 1, 1)
        show()
        until("connecting", lambda: "Connecting to Beamer" in words() and "Cancel" in words())
        shot("cast-connecting")
        until("NetworkManager was asked", lambda: ev("global._sm.asked") == "/org/freedesktop/NetworkManager/Devices/3")
        if ev("global._sm.mixer.get_default_sink().name") != "speakers":
            fail("the sound went to a screen that hasn't answered")
        if answers:
            ev("global._sm.answers = true")
            until("casting", lambda: "Casting to Beamer" in words() and ev("global._sm.mixer.get_default_sink().name").startswith("gnome_network_displays"))
            click(find("Stop casting"))
            until("stopped again", lambda: current() is None)
        else:
            test("End", "(s)", "all")
            until("it is told that it didn't connect", lambda: "Beamer didn’t connect" in ev("global._sm.cast.note"))
            quiet()
    ok("cast: a screen that hasn't answered is shown as connecting, without a search in its way; one that never does is told")

    # a Google Cast device: through Simple Manager's own program, without the firewall
    ev(f"global._sm.module('top-bar').island.close(); global._sm.sender = global._sm.cast._sender; global._sm.cast._sender = ['{HOME}/bin/units']; true")
    if not ev("global._sm.sender.at(-1).endsWith('/studio/cast_sender.py') && imports.gi.GLib.file_test(global._sm.sender.at(-1), 1 << 4)"):
        fail(f"the program that casts isn't where it is looked for: {ev('global._sm.sender')}")
    time.sleep(1.5)  # the last search ends with the list
    show()
    until("the device in the list, and the service's screens, which come later", lambda: all(n in words() for n in ("Attic", "Beamer", "Living room")))
    until("the device in the list", there("Cast to Attic"))
    shot("cast-devices")
    before = len(said())
    click(find("Cast to Attic"))
    until("the cast to it", lambda: (current() or {}).get("name") == "Attic")
    until("the search ended, which it doesn't need", lambda: "search ended" in said()[before:])
    share()
    show()
    until("connecting to it", lambda: "Connecting to Attic" in words())
    ev("global._sm.mixer.sinks.push({name: 'simple_manager_cast'}); global._sm.mixer.sinks.splice(global._sm.mixer.sinks.findIndex(s => s.name.startsWith('gnome_network')), 1); true")
    time.sleep(1)
    if ev("global._sm.mixer.get_default_sink().name") != "speakers":
        fail("the sound went to a device that hasn't answered")
    test("Answer", "(s)", "simple-manager-cast.service")
    until("casting to it", lambda: "Casting to Attic" in words() and ev("global._sm.mixer.get_default_sink().name") == "simple_manager_cast")
    click(find("Stop casting"))
    until("stopped too", lambda: current() is None and "StopUnit simple-manager-cast.service" in said())
    until("all of it gone", lambda: not ev("global._sm.cast.leaving"))
    if [x for x in said()[before:] if x.startswith(("run", "add"))] != ["run cast 192.168.1.30 8009 notify"] or ev("global._sm.mixer.get_default_sink().name") != "speakers":
        fail(f"a cast to a Google Cast device: {said()[before:]}")
    ev("global._sm.mixer.sinks.push({name: 'gnome_network_displays_0123abcd'}); global._sm.cast._sender = ['/bin/false']; global._sm.cast._devices = null; true")
    ok("cast: a Google Cast device goes through Simple Manager's own program; the firewall isn't asked")

    # a firewall that hides the screens of the home network
    ev("global._sm.module('top-bar').island.close(); true")
    test("Services", "(as)", ["cockpit"])
    show()
    until("it says so", there("Let screens on your home network be found for five minutes"))
    shot("cast-hidden")
    searches = said().count("search")
    click(find("Let screens on your home network be found for five minutes"))
    until("mDNS let in for five minutes", lambda: "addService home mdns 300" in said())
    until("and a new search", lambda: said().count("search") > searches)
    until("nothing hidden any more", lambda: "hides" not in words())
    ok("cast: a firewall that hides Chromecasts is told, and lets them be found for five minutes")

    # from quick settings; the firewall says no; the screen goes away
    ev("global._sm.module('top-bar').island.close(); true")
    test("Zone", "(sb)", "22", True)
    ev(f"Main.panel.statusArea.quickSettings.menu.open(); {toggle}.menu.open(); true")
    rows = f"{toggle}._list._getMenuItems()"
    until("the screens in the menu", lambda: ev(f"{rows}.map(i => i.label.text)") == ["Beamer", "Living room"])
    time.sleep(0.6)
    shot("cast-menu")
    click(f"{rows}[1]")
    until("cast from the menu", lambda: (current() or {}).get("name") == "Living room")
    until("the menu out of the way of GNOME's question", lambda: ev("!Main.panel.statusArea.quickSettings.menu.isOpen"))
    until("the firewall said no", lambda: current().get("shut"))
    ev("Object.assign(global._sm.cast.current, {chosen: true, linked: true}); true")
    test("End", "(s)", "all")
    until("the end is told", lambda: "firewall" in ev("global._sm.cast.note"))
    until("as a notification too", lambda: ev("Main.messageTray.getSources().flatMap(s => s.notifications).some(n => n.title === 'Casting to Living room has ended')"))
    quiet()
    # a zone that is open already needs no password
    before = len(said())
    test("Zone", "(sb)", "1025-65535", False)
    show()
    until("the list once more", there("Cast to Living room"))
    click(find("Cast to Living room"))
    until("it runs", lambda: (current() or {}).get("name") == "Living room")
    time.sleep(1)
    if any("addRichRule" in x for x in said()[before:]):
        fail("a password for a firewall that is open already")
    ok("cast: from quick settings too; a refusal and an end by itself are told, an open firewall is left alone")

    # it goes on without the island and the button, as behind the lock screen, and is found again
    ev("(s => { s._stop('cast'); global._sm.cast.current = null; })(global._sm.studio()._desktopSettings); true")
    if ev(f"!!{toggle}"):
        fail("the button outlived its module")
    ev("global._sm.studio()._desktopSettings._reload(); true")
    until("found again", lambda: (current() or {}).get("name") == "Living room" and current()["chosen"])
    test("End", "(s)", "all")
    until("over", lambda: current() is None)
    desktop.set_value("cast.button", False)
    until("no button", lambda: ev(f"!{toggle}"))
    desktop.set_value("cast.button", True)
    until("the button again", lambda: ev(f"!!{toggle}"))
    os.remove(program)
    unshare()
    ev("global._sm.module('top-bar').island.close(); true")
    quiet()
    ok("cast: goes on without the shell's buttons; the setting takes the button away")


def cast_picture():
    """cast_sender.py with GNOME's own window that asks what to show, and the real picture of the screen, to a stand-in device."""
    sys.path.insert(0, "/src/py")
    from tests import test_cast_sender as cast_test  # its Device
    env = {**os.environ, "XDG_CURRENT_DESKTOP": "GNOME", "XDG_SESSION_TYPE": "wayland", "GSK_RENDERER": "cairo"}
    for program in ("/usr/bin/pipewire", "/usr/bin/wireplumber", "/usr/bin/pipewire-pulse", "/usr/libexec/xdg-desktop-portal-gnome", "/usr/libexec/xdg-desktop-portal"):
        clients.append(subprocess.Popen([program, *["-r"] * ("portal" in program)], env=env, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL))
        time.sleep(1)
    names = lambda: bus.call_sync("org.freedesktop.DBus", "/org/freedesktop/DBus", "org.freedesktop.DBus", "ListNames", None, None, 0, -1, None).unpack()[0]
    until("the portal", lambda: "org.freedesktop.portal.Desktop" in names())
    asking = "global.get_window_actors().map(a => a.meta_window).find(w => /portal/.test(w.get_wm_class() ?? ''))"

    def begin(folder):
        device = cast_test.Device(folder, codec="vp8", lose=0)
        return device, subprocess.Popen([sys.executable, "-I", "-B", cast_test.PROGRAM, "cast", "127.0.0.1", str(device.port)], env=env, stderr=subprocess.PIPE, text=True)
    with tempfile.TemporaryDirectory() as folder:
        device, sender = begin(folder)
        until("GNOME asks what to show", lambda: ev(f"!!{asking}?.has_focus()"))
        time.sleep(1)
        shot("cast-asks")
        tap(0xFF1B)  # Escape
        if sender.wait(10) or device.said:
            fail(f"cancelled, but: {sender.returncode}, {device.said}, {sender.stderr.read()}")
        until("the window is gone", lambda: ev(f"!{asking}"))
        ok("cast: nothing is asked of the device before it is chosen what to show; cancelling ends it")

        def choose():
            until("GNOME asks again", lambda: ev(f"!!{asking}?.has_focus()"))
            time.sleep(1)
            x, y = ev(f"(r => [r.x, r.y])({asking}.get_frame_rect())")
            for dx, dy in ((237, 254), (616, 23)):  # the first display, then Share
                ev(f"global._sm.move({x + dx}, {y + dy})")
                time.sleep(0.3)
                ev("global._sm.button(true)")
                time.sleep(0.05)
                ev("global._sm.button(false)")
                time.sleep(0.5)
        device, sender = begin(folder)
        ev("global.backend.get_remote_access_controller().connect('new-handle', (_c, handle) => { global._sm.handle = handle; }); true")
        choose()
        try:
            until("pictures and sound there", lambda: len(device.frames.get("vp8", [])) > 5 and len(device.frames.get("opus", [])) > 50)
        except AssertionError:
            shot("cast-nothing")
            sender.terminate()
            fail(f"nothing arrives: {({k: len(v) for k, v in device.frames.items()})}, {device.said}, {sender.communicate()[1]}")
        if "simple_manager_cast" not in subprocess.run(["pw-cli", "ls", "Node"], env=env, capture_output=True, text=True).stdout:
            fail("no output of its own for the sound")
        sent = len(device.frames["vp8"])
        time.sleep(11)  # nothing moves on this screen: that is no reason to end, or to stop telling the device
        if sender.poll() is not None or len(device.frames["vp8"]) < sent + 15:
            fail(f"a screen that stands still: {sender.poll()}, {len(device.frames['vp8']) - sent} pictures")
        bus.call_sync("org.gnome.Shell", "/org/gnome/Shell/Screenshot", "org.gnome.Shell.Screenshot", "Screenshot",
                      GLib.Variant("(bbs)", (False, False, "/tmp/xdg/here.png")), None, 0, 20000, None)
        sender.terminate()
        if sender.wait(8) or not device.stopped.is_set():
            fail(f"stopped, but: {sender.returncode}, {sender.stderr.read()}")
        Gst = cast_test.Gst

        def last(pipeline, *frames):
            """The last picture of a pipeline: its width, height and pixels."""
            play, sample = Gst.parse_launch(f"{pipeline} ! videoconvert ! video/x-raw,format=RGB ! appsink name=out sync=false"), None
            play.set_state(Gst.State.PLAYING)
            for data in frames:
                play.get_by_name("in").emit("push-buffer", Gst.Buffer.new_wrapped(data))
            if frames:
                play.get_by_name("in").emit("end-of-stream")
            while found := play.get_by_name("out").emit("pull-sample"):
                sample = found
            play.set_state(Gst.State.NULL)
            size = sample.get_caps().get_structure(0)
            return size.get_value("width"), size.get_value("height"), sample.get_buffer().extract_dup(0, sample.get_buffer().get_size())
        width, height, pixels = last("appsrc name=in caps=video/x-vp8 ! vp8dec", *device.frames["vp8"])
        wide, _high, here = last("filesrc location=/tmp/xdg/here.png ! pngdec")
        with open("/tmp/xdg/there.ppm", "wb") as f:
            f.write(b"P6 %d %d 255\n" % (width, height) + pixels)
        if os.path.isdir("/shots"):
            shutil.copy("/tmp/xdg/there.ppm", "/shots/cast-there.ppm")
        stride = -(-wide * 3 // 4) * 4  # GStreamer's rows end on a multiple of 4
        border = (width - 1280 * height // 800) // 2  # the first display is 1280x800: black beside it on 16:9
        off = [(x, y) for x in range(40, 1280, 80) for y in range(40, 800, 40)
               if max(abs(a - b) for a, b in zip(here[y * stride + x * 3:][:3], pixels[(y * height // 800 * width + border + x * height // 800) * 3:][:3])) > 40]
        if border != 96 or max(pixels[height // 2 * width * 3:][:3]) > 20 or len(off) > 30:  # of 304; text and edges differ a little
            fail(f"another picture than this screen's: {width}x{height}, border {border}, {len(off)} of 304 points: {off[:8]}")
        ok("cast: GNOME's own window asks, and the device has this screen's picture, in its shape, and the sound")

        device, sender = begin(folder)
        choose()
        until("pictures again", lambda: len(device.frames.get("vp8", [])) > 5)
        ev("global._sm.handle.stop(); true")  # what GNOME's own orange sign does
        if sender.wait(8) or not device.stopped.is_set():
            fail(f"GNOME's sign ended it, but: {sender.returncode}, {sender.stderr.read()}")
        if "simple_manager_cast" in subprocess.run(["pw-cli", "ls", "Node"], env=env, capture_output=True, text=True).stdout:
            fail("the output for the sound was left behind")
        ok("cast: GNOME's own sign ends it, there too, and the output for the sound goes with it")


def island_settings():
    """The island's settings, a window in its place, fullscreen and accessibility."""
    begin_island()
    windows("Covering")
    time.sleep(1)
    quiet()
    ev("global._sm.module('top-bar').island.startTimer(5); true")
    still("the timer in it", lambda s: s["kind"] == "timer")
    shot("timer")
    # A locked screen: nothing of the island is there, and nothing is lost
    ev("import('gi://St').then(m => m.default.Clipboard.get_default().set_text(1, 'copied before locking')); true")
    copies = "global._sm.module('top-bar').island.tabs.find(t => t.id === 'clipboard')._items.map(i => i.text)"
    until("the copy is remembered", lambda: "copied before locking" in ev(copies))
    ev("Main.sessionMode.pushMode('unlock-dialog'); true")
    until("no island on the lock screen", lambda: not ev("Main.layoutManager.uiGroup.get_children().some(a => a.name === 'smIsland')"))
    ev("global._sm.key(0xffeb, true); global._sm.key(0x69, true); global._sm.key(0x69, false); global._sm.key(0xffeb, false); true")
    time.sleep(1.5)
    if ev("Main.layoutManager.uiGroup.get_children().some(a => a.name === 'smIsland')"):
        fail("the island came up on the lock screen")
    ev("Main.sessionMode.popMode('unlock-dialog'); true")
    until("the island after unlocking", lambda: ev("!!global._sm.module('top-bar')?.island"))
    still("the timer still runs", lambda s: s["kind"] == "timer")
    if "copied before locking" not in ev(copies):
        fail(f"the copies after unlocking: {ev(copies)}")
    ok("island: gone while the screen is locked; the timer and the copies are there again after it")
    ev("global._sm.module('top-bar').island.stopTimer(); true")
    still("the timer stopped", lambda s: s["kind"] == "clock")

    # settings, a window in its place, and accessibility
    desktop.set_value("island.open", "click")
    desktop.set_value("island.tab_ai", False)
    until("a tab switched off", lambda: "ai" not in state()["tabs"])
    ev("global._sm.move(640, 12)")
    time.sleep(1)
    if state()["open"]:
        fail("it opened without a click")
    ev("global._sm.button(true)")
    ev("global._sm.button(false)")
    still("a click opens it", lambda s: s["open"])
    ev(f"global._sm.move({AWAY[0]}, {AWAY[1]})")
    still("closed", lambda s: not s["open"])
    desktop.set_value("chrome.top_bar.visibility", "auto")
    ev("global._sm.win('Covering').maximize(); true")
    still("a thin line over a maximized window", lambda s: s["kind"] == "line" and s["shape"][1] <= 6)
    shot("line")
    ev("global._sm.win('Covering').make_fullscreen(); true")
    still("nothing to see in fullscreen", lambda s: s["kind"] == "hidden")
    desktop.set_value("island.over_fullscreen", False)
    until("gone in fullscreen", lambda: not ev("global._sm.module('top-bar').island._root.visible"))
    desktop.set_value("island.over_fullscreen", True)
    until("there again", lambda: ev("global._sm.module('top-bar').island._root.visible"))
    ev("global._sm.win('Covering').unmake_fullscreen(); global._sm.win('Covering').unmaximize(); true")
    desktop.set_value("chrome.top_bar.visibility", "always")
    still("the clock again", lambda s: s["kind"] == "clock")
    ok("island: opens on a click if set so; a thin line over a maximized window, nothing in fullscreen; not there at all if set so")
    a11y = Gio.Settings.new("org.gnome.desktop.a11y.interface")
    a11y.set_boolean("high-contrast", True)
    Gio.Settings.sync()
    until("no glass with high contrast", lambda: (s := ev(ISLAND))["blurs"] == [] and s["bar"] > 100 and not s["island"]["glass"])
    ev("global._sm.module('top-bar').island.open('controls'); true")
    still("open", lambda s: s["open"])
    shot("high-contrast")
    ev("global._sm.module('top-bar').island.close(); true")
    a11y.set_boolean("high-contrast", False)
    Gio.Settings.sync()
    until("the glass back", lambda: (s := ev(ISLAND))["island"]["glass"] and any(d for *_x, d in s["blurs"]))
    ok("island: high contrast gets solid surfaces, and the glass comes back after it")
    Gio.Settings.new("org.gnome.desktop.interface").set_string("color-scheme", "prefer-light")
    Gio.Settings.sync()
    time.sleep(1)
    ev("Main.notify('A light desktop', 'The island stays dark, so its text stays readable.'); true")
    still("a banner in the light style", lambda s: s["shape"][1] > 60)
    ev(f"global._sm.move({AWAY[0] + 20}, {AWAY[1]})")
    shot("banner-light")
    Gio.Settings.new("org.gnome.desktop.interface").set_string("color-scheme", "prefer-dark")
    Gio.Settings.sync()
    still("the banner gone", lambda s: s["shape"][1] < 50)


def island_drag():
    """A file dragged out of a real window and dropped on the island lands on its shelf."""
    begin_island()
    with open(f"{HOME}/dragged file.txt", "w", encoding="utf-8") as f:
        f.write("x")
    clients.append(subprocess.Popen([sys.executable, "-I", "-c", FILES, f"{HOME}/dragged%20file.txt"]))
    until("the window to drag from", lambda: (f := frame("Files to drag")) and f[2] > 0)
    settle("Files to drag")
    time.sleep(1)
    quiet()
    x, y, w, h = frame("Files to drag")
    ev(f"global._sm.move({x + w / 2}, {y + h / 2})")
    time.sleep(0.2)
    ev("global._sm.button(true)")
    for i in range(1, 25):
        ev(f"global._sm.move({x + w / 2 + (640 - x - w / 2) * i / 24}, {y + h / 2 + (10 - y - h / 2) * i / 24})")
        time.sleep(0.03)
    still("it opens for the file", lambda s: s["open"] and s["tab"] == "shelf")
    time.sleep(0.4)
    ev("global._sm.move(640, 150)")
    time.sleep(0.2)
    shot("drag")
    ev("global._sm.button(false)")
    until("the file is on the shelf", lambda: ev("global._sm.module('top-bar').island.tabs.find(t => t.id === 'shelf')._uris") == [f"file://{HOME}/dragged%20file.txt"])
    shot("shelf")
    ev("global._sm.win('Files to drag').delete(global.get_current_time()); true")
    ok("island: a file dragged from a window lands on the shelf")


DOCK = r"""
(() => {
    const p = Main.panel, area = p.statusArea, m = global._sm.module('top-bar'), d = m?._dockBar;
    const box = a => { const [x, y] = a.get_transformed_position(); const [w, h] = a.get_transformed_size(); return [x, y, w, h].map(Math.round); };
    const names = b => b.get_children().map(c => Object.entries(area).find(([, i]) => i.container === c)?.[0] ?? '?');
    const home = area.dateMenu.container.get_parent(), menu = [area.quickSettings, area.dateMenu].find(i => i.menu.isOpen)?.menu;
    const dock = Main.layoutManager.uiGroup.get_children().find(a => a.name === 'dashtodockContainer');
    return {active: d?.active ?? false, bar: Main.layoutManager.panelBox.visible, right: names(p._rightBox), clockIn: home === p._centerBox ? 'bar' : home?.name ?? null,
        clockSeen: area.dateMenu.container.mapped && area.dateMenu.container.opacity === 255, status: d?._status ? names(d._status).filter(n => n !== '?') : null,
        glass: d?.background ? box(d.background) : null, blurs: [...(m?._blurs ?? [])].map(([a]) => a === d?.background), slide: dock?._slider?.slide_x ?? null,
        tiles: dock?.dash._box.get_children().map(i => i.child?.icon?.icon?.name ?? i.child?.icon?._iconBin?.child?.style_class ?? '') ?? [],
        menu: menu ? box(menu.box) : null, menuName: menu ? (menu === area.dateMenu.menu ? 'clock' : 'quick') : null, area: (a => [a.x, a.y, a.width, a.height])(Main.layoutManager.getWorkAreaForMonitor(0))};
})()
"""


def dock(what, check):
    try:
        return until(what, lambda: (d := ev(DOCK)) and check(d) and d)
    except AssertionError as error:
        fail(f"{error}; it is {ev(DOCK)}")


def begin_dock():
    """The bar as it was, and whether the dock has all of it, or the bar has it back."""
    use("preset-minimal")
    desktop.set_value("chrome.top_bar.visibility", "always")
    before = dock("the bar as GNOME has it", lambda d: d["bar"] and d["clockIn"] == "bar" and d["area"][1] > 0)

    def moved(d):
        return d["active"] and not d["bar"] and d["area"][1] == 0 and d["clockSeen"] and d["right"] == [] and \
            d["status"] == [*before["right"], "dateMenu"] and d["blurs"].count(True) == 1

    def home(d):
        return not d["active"] and d["right"] == before["right"] and d["clockIn"] == "bar"
    use("preset-island")
    dock("the bar in the dock", lambda d: moved(d) and abs(d["glass"][0] + d["glass"][2] / 2 - 640) <= 2 and 60 <= d["glass"][3] <= 90)
    return before, moved, home


def push(dx, dy, times, pause=0.02):
    """Moves the pointer on in small steps, as a hand does."""
    ev(f"let n = 0; imports.gi.GLib.timeout_add(0, {int(pause * 1000)}, () => {{ global._sm.ptr.notify_relative_motion(imports.gi.GLib.get_monotonic_time(), {dx}, {dy}); return ++n < {times}; }}); true")
    time.sleep(times * pause + 0.1)


def dock_bar():
    """The top bar's buttons in the dock: their menus, by pointer and keyboard, and a dock that hides."""
    begin_dock()
    ok("dock: the bar is gone and its space free; tray, quick settings and clock are in the dock, on one sheet of glass")
    shot("dock")

    # GNOME's sign that the screen is shared is as big as the other icons, not the size it has without the bar's own rules
    share()
    sizes = """(() => {
        const {screenSharing: sign, quickSettings} = Main.panel.statusArea, all = a => [a, ...a.get_children().flatMap(all)];
        const icons = a => all(a).filter(i => i instanceof imports.gi.St.Icon && i.mapped).map(i => Math.round(i.get_theme_node().get_length('icon-size')));
        return sign.mapped && {sign: icons(sign), tray: icons(quickSettings), height: sign.height, dock: global._sm.module('top-bar')._dockBar.background.height};
    })()"""
    until("the sharing sign as small as the tray's icons", lambda: (s := ev(sizes)) and len(s["sign"]) == 2 and {*s["sign"]} == {*s["tray"]} and s["height"] <= s["dock"] / 2 + 2)
    shot("dock-sharing")
    unshare()
    until("the sign gone", lambda: not ev(sizes), 10)
    ok("dock: the sign that the screen is shared fits in with the tray")

    # -- menus, by pointer and by keyboard
    def menu(name):
        d = dock(f"the {name} menu", lambda d: d["menuName"] == name)
        time.sleep(0.6)
        d = ev(DOCK)
        top, bottom = d["menu"][1], d["menu"][1] + d["menu"][3]
        if top < 0 or bottom > d["glass"][1] + 2 or d["menu"][0] + d["menu"][2] > 1280:
            fail(f"the {name} menu isn't above the dock: {d}")
    for name, button in (("quick", "quickSettings"), ("clock", "dateMenu")):
        click(f"Main.panel.statusArea.{button}")
        menu(name)
        shot(f"dock-{name}")
        tap(0xff1b)
        dock("closed", lambda d: not d["menu"])

    def combo(key):
        ev(f"global._sm.key(0xffeb, true); global._sm.key({key}, true); global._sm.key({key}, false); global._sm.key(0xffeb, false); true")
    for name, key in (("quick", 0x73), ("clock", 0x76)):
        combo(key)
        menu(name)
        combo(key)
        dock("closed", lambda d: not d["menu"])
    ok("dock: quick settings and the calendar open above it, by click and with Super+S and Super+V")

    # -- three notifications of one app are a pile: the newest covers the others
    ev("for (const n of ['First', 'Second', 'Third']) Main.notify(`${n} letter`, `What the ${n.toLowerCase()} letter says, in some words.`); true")
    cards = """(() => {
        const all = a => [a, ...a.get_children().flatMap(all)], menu = Main.panel.statusArea.dateMenu.menu;
        const pile = all(menu.actor).filter(a => a.mapped && a.has_style_class_name?.('message-notification-group')).find(g => g._notificationToMessage.size > 2);
        return pile ? [...pile._notificationToMessage.values()].map(m => m.get_theme_node().get_background_color()).map(c => [c.red, c.green, c.blue, c.alpha]) : [];
    })()"""
    time.sleep(1)
    click("Main.panel.statusArea.dateMenu")
    menu("clock")
    try:
        until("a pile of solid cards, each another shade", lambda: (c := ev(cards)) and all(x[3] == 255 for x in c) and len({tuple(x) for x in c}) == 3)
    except AssertionError as error:
        fail(f"{error}: {ev(cards)}")
    shot("dock-pile")
    tap(0xff1b)
    dock("closed", lambda d: not d["menu"])
    ev("Main.messageTray.getSources().flatMap(s => [...s.notifications]).forEach(n => n.destroy()); true")
    ok("dock: piled notifications don't show through each other")

    # -- a maximized window has the whole screen
    windows("Wide")
    ev("global._sm.move(640, 300); global._sm.win('Wide').maximize(); true")
    dock("the dock hidden", lambda d: d["slide"] == 0)
    if settle("Wide") != [0, 0, 1280, 800]:
        fail(f"the maximized window: {frame('Wide')}")
    combo(0x73)
    dock("the dock with the menu", lambda d: d["slide"] == 1 and d["menuName"] == "quick")
    menu("quick")
    combo(0x73)
    dock("hidden again", lambda d: d["slide"] == 0 and not d["menu"])
    ev("global._sm.win('Wide').unmaximize(); true")
    dock("the dock back", lambda d: d["slide"] == 1)
    ok("dock: hides behind a maximized window, which gets the whole screen; Super+S brings it with its menu")

    # -- by pointer, over a maximized and then a full-screen window, sliding as on a real screen
    slides = ev("const S = imports.gi.St.Settings.get(), was = S.enable_animations; if (!was) S.uninhibit_animations(); was")

    for state in ("maximize", "make_fullscreen"):
        ev(f"global._sm.move(640, 300); global._sm.win('Wide').{state}(); true")
        dock(f"hidden after {state}", lambda d: d["slide"] == 0)
        time.sleep(0.5)
        for turn in range(2):
            ev("global._sm.move(640, 790); true")
            push(0, 2, 40)  # gently: about 100 px a second
            dock(f"{state}: the dock after a gentle push", lambda d: d["slide"] == 1)
            for what, moves in (("resting", (0, 0, 60)), ("up onto the icons", (0, -4, 10)), ("over the clock", (12, 0, 14)), ("off its end", (12, 0, 14))):
                push(*moves)
                time.sleep(0.5)
                if (d := ev(DOCK))["slide"] != 1:
                    fail(f"{state}: the dock went while the pointer was {what}: {d}, the pointer at {ev('global.get_pointer().slice(0, 2)')}")
            ev("global._sm.move(640, 300); true")
            dock(f"{state}: hidden when the pointer leaves", lambda d: d["slide"] == 0)
    ev("global._sm.win('Wide').unmake_fullscreen(); global._sm.win('Wide').unmaximize(); true")
    dock("the dock back", lambda d: d["slide"] == 1)
    if not slides:
        ev("imports.gi.St.Settings.get().inhibit_animations(); true")
    ok("dock: a gentle push brings it over a maximized and a full-screen window; it stays while the pointer is there, then goes")


DOCK_LOG = r"""(() => {
    const s = global._sm, d = s.module('top-bar')._dockBar._dock, names = ['hidden', 'coming', 'out', 'going'];
    s.dockLog = [];
    if (s.logged !== d) {
        s.logged = d;
        d.connect('notify::dock-state', () => s.dockLog.push(names[d.dockState]));
        d.connect('destroy', () => s.dockLog.push('destroyed'));
    }
    return true;
})()"""


def dock_stays():
    """A dock over a window that fills the screen comes once and goes once, however the pointer got onto it. Every change
    is written down as it happens: looking now and then missed a dock that went and came back at once."""
    begin_dock()
    slides = ev("const S = imports.gi.St.Settings.get(), was = S.enable_animations; if (!was) S.uninhibit_animations(); was")
    windows("Filled")
    area, on, beside = "Main.panel.statusArea.quickSettings", (640, 770), (30, 795)
    app = "global._sm.module('top-bar')._dockBar._dock.dash._showAppsIcon"
    faults = []

    def go(at):
        ev(f"global._sm.move({at[0]}, {at[1]}); true")
        time.sleep(0.25)

    def middle(js):
        return ev(f"(a => {{ const [x, y] = a.get_transformed_position(); return [x + a.width / 2, y + a.height / 2]; }})({js})")

    def come():
        go((640, 700))
        push(0, 25, 20, 0.01)
        # Seen to be out, and the menus to be open or closed: on a busy computer a fixed wait clicked beside a dock that still slid in.
        until("the dock out", lambda: ev("global._sm.module('top-bar')._dockBar._dock.dockState === 2"))
        time.sleep(0.2)

    def along():
        for at in (on, beside, on):
            go(at)
        push(0, -14, 8, 0.01)  # off its top for a moment, as a hand does
        push(0, 14, 8, 0.01)
        time.sleep(0.6)

    def bar_menu():
        come()
        click(area)
        until("the menu open", lambda: ev(f"{area}.menu.isOpen && {area}.menu.box.mapped"))
        time.sleep(0.4)
        go(middle(f"{area}.menu.box"))
        time.sleep(0.6)
        click(area)
        until("the menu closed", lambda: ev(f"!{area}.menu.isOpen"))
        time.sleep(0.7)

    def app_menu():
        come()
        at = middle(app)
        go(at)
        ev(f"{app}.popupMenu(); true")
        time.sleep(0.4)
        go((at[0], at[1] - 130))
        time.sleep(0.6)
        go(at)
        tap(0xff1b)
        time.sleep(0.7)

    def visit(what, begin, expected, fill="maximize"):
        ev(f"global._sm.move(640, 300); global._sm.win('Filled').{fill}(); true")
        dock(f"{what}: hidden at first", lambda d: d["slide"] == 0)
        time.sleep(0.3)
        ev(DOCK_LOG)
        begin()
        along()
        here = ev("global._sm.dockLog")
        go((640, 300))
        time.sleep(1)
        log = ev("global._sm.dockLog")
        if here != expected or log != [*expected, "going", "hidden"]:
            faults.append(f"{what}: {here} with the pointer there, {log} in all")

    def already_out():
        ev("global._sm.win('Filled').unmake_fullscreen(); global._sm.win('Filled').unmaximize(); true")
        dock("the dock back", lambda d: d["slide"] == 1)
        time.sleep(0.3)
        go(on)
        ev(DOCK_LOG)
        ev("global._sm.win('Filled').maximize(); true")
        time.sleep(0.8)
    shown = ["coming", "out"]
    # As after an update from 1.3.0, whose look didn't set these two, and as the look sets them now.
    for push_needed, full in ((100.0, False), (15.0, True)):
        desktop.set_value("dock.push", push_needed)
        desktop.set_value("dock.over_fullscreen", full)
        visit(f"push {push_needed:.0f}", come, shown)
        visit(f"push {push_needed:.0f}, a window that fills the screen under a dock in use", already_out, [])
    visit("full screen", come, shown, "make_fullscreen")
    ev("global._sm.win('Filled').unmake_fullscreen(); true")
    visit("back from quick settings", bar_menu, shown)
    visit("back from an app's menu", app_menu, shown)
    ev("global._sm.win('Filled').unmaximize(); true")
    if not slides:
        ev("imports.gi.St.Settings.get().inhibit_animations(); true")
    if faults:
        fail("the dock:\n     " + "\n     ".join(faults))
    ok("dock: comes once and goes once, also after its menus, and when a window fills the screen while the pointer is on it")


def scale_primary(factor):
    """The first screen at this scale, as Settings -> Displays does it; the others stay beside it."""
    name, path = "org.gnome.Mutter.DisplayConfig", "/org/gnome/Mutter/DisplayConfig"
    serial, monitors, _logical, _props = bus.call_sync(name, path, name, "GetCurrentState", None, None, 0, 5000, None).unpack()
    logical, x = [], 0
    for i, ((connector, *_), modes, _) in enumerate(monitors):
        mode = next(m for m in modes if m[6].get("is-current"))
        chosen = min(mode[5], key=lambda v: abs(v - (factor if i == 0 else 1.0)))
        logical.append((x, 0, chosen, 0, i == 0, [(connector, mode[0], {})]))
        x += round(mode[1] / chosen)
    bus.call_sync(name, path, name, "ApplyMonitorsConfig",
                  GLib.Variant("(uua(iiduba(ssa{sv}))a{sv})", (serial, 1, logical, {})), None, 0, 10000, None)
    time.sleep(2)


def dock_holds():
    """A dock that hides, on every display and in both ways of hiding, the first display scaled as a laptop's: once
    brought up it stays while the pointer is along the bottom under it, past its ends and in the gap below it."""
    begin_dock()
    desktop.set_value("dock.push", 15.0)
    desktop.set_value("dock.over_fullscreen", True)
    desktop.set_value("dock.all_monitors", True)
    slides = ev("const S = imports.gi.St.Settings.get(), was = S.enable_animations; if (!was) S.uninhibit_animations(); was")
    scale_primary(1.25)
    windows("Held")
    screens = ev("Main.layoutManager.monitors.map(m => [m.x, m.y, m.width, m.height])")
    if len(screens) < 2:
        fail(f"this step wants two screens (SM_SCREENS): {screens}")
    faults = []
    for monitor, (x, y, w, h) in enumerate(screens):
        for mode in ("auto", "intelligent"):
            desktop.set_value("dock.visibility", mode)
            of = f"Main.layoutManager.uiGroup.get_children().find(a => a.name === 'dashtodockContainer' && a.monitorIndex === {monitor})"
            until(f"a dock on display {monitor}", lambda: ev(f"!!{of}"))
            ev(f"global._sm.move({x + w / 2}, {y + h / 2}); global._sm.win('Held').unmaximize(); global._sm.win('Held').move_to_monitor({monitor}); global._sm.win('Held').maximize(); true")
            until(f"display {monitor}, {mode}: hidden", lambda: ev(f"{of}.dockState === 0"), 20)
            time.sleep(0.5)
            ev(f"""(() => {{ const d = {of}; global._sm.holdLog = [];
                if (!d._smLogged) {{ d._smLogged = true; d.connect('notify::dock-state', () => global._sm.holdLog.push(['hidden', 'coming', 'out', 'going'][d.dockState])); }}
                return true; }})()""")
            ev(f"global._sm.move({x + w / 2}, {y + h - 8}); true")
            time.sleep(0.2)
            push(0, 2, 40)
            until(f"display {monitor}, {mode}: it comes", lambda: ev(f"{of}.dockState === 2"))
            time.sleep(0.5)
            for at in ((x + 3, y + h - 1), (x + w / 2, y + h - 1), (x + w - 3, y + h - 20), (x + w / 2, y + h - 40)):
                ev(f"global._sm.move({at[0]}, {at[1]}); true")
                time.sleep(0.8)
            here, drawn = ev("global._sm.holdLog"), ev("global._sm.drawn.dock")
            ev(f"global._sm.move({x + w / 2}, {y + h / 2}); true")
            time.sleep(1.5)
            log, left = ev("global._sm.holdLog"), ev("global._sm.drawn.dock")
            # With intelligent hide the other display's dock is out: no window is over there.
            others = ev("+Main.layoutManager.uiGroup.get_children().some(a => a.name === 'dashtodockContainer' && a.dockState !== 0)")
            if (drawn, left) != (1, others) or (mode == "auto" and others):
                faults.append(f"display {monitor}, {mode}: GNOME has to draw the dock over the window: held {drawn} times while it is out, {left} once it is gone")
            if here != ["coming", "out"] or log != ["coming", "out", "going", "hidden"]:
                faults.append(f"display {monitor}, {mode}: {here} with the pointer along the bottom, {log} in all")
    ev("global._sm.win('Held').delete(global.get_current_time()); true")
    scale_primary(1.0)
    desktop.set_value("dock.all_monitors", False)
    if not slides:
        ev("imports.gi.St.Settings.get().inhibit_animations(); true")
    if faults:
        fail("the dock:\n     " + "\n     ".join(faults))
    ok("dock: on every display, hidden either way, it stays while the pointer is along the bottom under it, drawn over the window, then goes")


def dock_back():
    """The bar's buttons go back whenever the dock can't hold them, without losing one."""
    before, moved, home = begin_dock()
    # -- Dash to Dock makes a new dock, moves it, goes away
    desktop.set_value("dock.position", "LEFT")
    dock("the bar again with a dock at the side", lambda d: home(d) and d["bar"] and d["area"][1] > 0)
    desktop.set_value("dock.position", "BOTTOM")
    dock("back in the dock", moved)
    for extend in (True, False):
        desktop.set_value("dock.extend", extend)
        dock("a stretched dock" if extend else "back in the dock", home if extend else moved)
    ev("Main.extensionManager.disableExtension('dash-to-dock@micxgx.gmail.com'); true")
    dock("the bar again without Dash to Dock", lambda d: home(d) and d["bar"])
    ev("Main.extensionManager.enableExtension('dash-to-dock@micxgx.gmail.com'); true")
    dock("back in the new dock", moved)
    ok("dock: at the side, stretched or without Dash to Dock, the normal bar is back with every button; then the dock has them again")

    # -- the lock screen, a tray icon that comes later, high contrast, the light style
    ev("Main.sessionMode.pushMode('unlock-dialog'); true")
    dock("the bar on the lock screen", lambda d: d["bar"] and not d["active"] and "quickSettings" in d["right"])
    ev("Main.sessionMode.popMode('unlock-dialog'); true")
    dock("the dock after unlocking", moved)
    # An app that is started later is put at 1 of the bar's right end, as the AppIndicator extension does
    def tray(name):
        ev(f"import('resource:///org/gnome/shell/ui/panelMenu.js').then(m => {{ const b = new m.Button(0, '{name}'); b.add_child(new imports.gi.St.Icon({{icon_name: 'mail-unread-symbolic', style_class: 'system-status-icon'}})); Main.panel.addToStatusArea('{name}', b, 1); }}); true")
    icons = ["sm-tray-1", "sm-tray-2", "sm-tray-3"]
    for i in (0, 1):
        tray(icons[i])
        dock("a tray icon that comes later is beside the others", lambda d, i=i: d["right"] == [] and d["status"] == [*icons[:i + 1], *before["right"], "dateMenu"])
    desktop.set_value("dock.position", "LEFT")
    dock("the bar with the same order", lambda d: d["right"] == [*icons[:2], *before["right"]] and d["clockIn"] == "bar")
    tray(icons[2])
    dock("one more while they are in the bar", lambda d: icons[2] in d["right"])
    desktop.set_value("dock.position", "BOTTOM")
    dock("all tray icons side by side in the dock", lambda d: d["active"] and sorted(d["status"][:3]) == icons and d["status"][3:] == [*before["right"], "dateMenu"])
    shot("dock-tray")
    ev("Main.sessionMode.pushMode('unlock-dialog'); true")
    dock("the bar on the lock screen", lambda d: d["bar"] and not d["active"])
    ev("Main.sessionMode.popMode('unlock-dialog'); true")
    dock("side by side after unlocking", lambda d: d["active"] and sorted(d["status"][:3]) == icons and d["status"][3:] == [*before["right"], "dateMenu"])
    ev(f"for (const n of {json.dumps(icons)}) Main.panel.statusArea[n].destroy(); true")
    dock("without them", moved)
    a11y = Gio.Settings.new("org.gnome.desktop.a11y.interface")
    a11y.set_boolean("high-contrast", True)
    Gio.Settings.sync()
    dock("high contrast", lambda d: d["active"] and d["blurs"] == [])
    shot("dock-high-contrast")
    a11y.set_boolean("high-contrast", False)
    Gio.Settings.new("org.gnome.desktop.interface").set_string("color-scheme", "prefer-light")
    Gio.Settings.sync()
    dock("the light style", moved)
    shot("dock-light")
    Gio.Settings.new("org.gnome.desktop.interface").set_string("color-scheme", "prefer-dark")
    Gio.Settings.sync()
    ok("dock: the lock screen has the normal bar; late tray icons, high contrast and the light style work")

    # -- off again
    use("preset-minimal")
    desktop.set_value("chrome.top_bar.visibility", "always")
    after = dock("everything as before", lambda d: home(d) and d["bar"] and d["area"] == before["area"])
    if [after[k] for k in ("right", "clockSeen")] != [before[k] for k in ("right", "clockSeen")]:
        fail(f"after: {after}, before: {before}")
    if ev("global._sm.drawn.dock") != 0:
        fail(f"drawing the dock over windows is still held, {ev('global._sm.drawn.dock')} times")
    ok("dock: switched off, the bar is as it was")


def look():
    """The one button: everything of the look at once, in colors of one's own, and the desktop from before exactly back."""
    use("preset-minimal")
    desktop.set_value("chrome.top_bar.visibility", "always")
    background = Gio.Settings.new("org.gnome.desktop.background")
    before = dock("the bar", lambda d: d["bar"] and not d["active"])
    values = {s["id"]: s["value"] for s in desktop.state()["settings"]}
    desktop.use_look("#12304d", "#5cc8ff", True, True)
    dock("the dock has the bar", lambda d: d["active"] and not d["bar"])
    if "simple-manager-hills-12304d" not in background.get_string("picture-uri-dark"):
        fail(f"the wallpaper: {background.get_string('picture-uri-dark')}")
    glass = until("the colors on every surface", lambda: ev("""(() => {
        const color = a => a.get_theme_node().get_background_color().to_string().slice(0, 7), m = global._sm.module('top-bar');
        const w = global._sm.studio()._widgets[0].widget;
        const got = {dock: color(m._dockBar.background), widget: w._style.background, accent: w._style.accent, island: m.island._values.background,
            overview: Main.layoutManager.overviewGroup.get_first_child()?.name, tinted: [...m._blurs.values()].every(b => b._tinted)};
        return got.dock === '#12304d' && got.widget === '#12304d' && got.accent === '#5cc8ff' && got.island === '#12304d' && got.overview === 'smOverviewGlass' && got.tinted ? got : null;
    })()"""))
    shot("look-ocean")
    # a picture is behind all of it, at the corners too: nothing of the blur outside the glass
    desktop.use_look("#ffffff", "#000000", False, False)  # the worst choice there is: still dark enough for white text
    until("a readable glass", lambda: ev("""(() => {
        const c = global._sm.module('top-bar')._dockBar?.background?.get_theme_node().get_background_color();
        return c && Math.max(c.red, c.green, c.blue) < 110;
    })()"""))
    desktop.undo_look()
    after = dock("the bar again", lambda d: d["bar"] and not d["active"] and d["area"] == before["area"])
    if after["right"] != before["right"] or {s["id"]: s["value"] for s in desktop.state()["settings"]} != values:
        fail(f"after: {after}, before: {before}")
    until("no blurred overview", lambda: not ev("Main.layoutManager.overviewGroup.get_children().some(a => a.name === 'smOverviewGlass')"))
    ok(f"look: one button changes dock, island, widgets, overview, wallpaper and app colors ({glass['dock']}); another puts everything back")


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


def island_over_windows():
    """The island by pointer, over a maximized and then a full-screen window: it comes, stays while it is used, and goes."""
    use("preset-island")
    dock("the bar in the dock", lambda d: d["active"])
    desktop.set_value("island.open", "hover")
    ev("global._sm.move(640, 300); true")
    windows("Under")
    quiet()
    slides = ev("const S = imports.gi.St.Settings.get(), was = S.enable_animations; if (!was) S.uninhibit_animations(); was")
    faults, drawn = [], {}
    for what in ("maximize", "make_fullscreen"):
        ev(f"global._sm.move(640, 300); global._sm.win('Under').{what}(); true")
        time.sleep(1.5)
        drawn[what] = ev("global._sm.drawn.island")
        for start in (640, 560):
            ev(f"global._sm.move({start}, 40); true")
            push(0, -2, 30)
            time.sleep(0.8)
            if not (ev(ISLAND)["island"] or {}).get("open"):
                faults.append(f"{what}: pushed up at {start}, it stays closed")
                continue
            drawn[f"{what}, open"] = ev("global._sm.drawn.island")
            for how, moves in (("resting", (0, 0, 40)), ("down onto it", (0, 8, 12)), ("across it", (12, 0, 14)), ("back to the edge", (0, -8, 16)), ("along the edge", (-14, 0, 14))):
                push(*moves)
                time.sleep(0.5)
                if not state()["open"]:
                    faults.append(f"{what}: from {start}, it closed while the pointer was {how}, at {ev('global.get_pointer().slice(0, 2)')}")
                    break
            shot(f"over-{what}")
            ev("global._sm.move(640, 600); true")
            still(f"{what}: closed when the pointer leaves", lambda s: not s["open"])
    # Nothing of it shows over a full-screen app, which may then draw straight to the screen; everywhere else GNOME draws both.
    if drawn != {"maximize": 1, "maximize, open": 1, "make_fullscreen": 0, "make_fullscreen, open": 1}:
        faults.append(f"GNOME has to draw the island over the window, its thin line too: held {drawn}")
    ev("global._sm.win('Under').unmake_fullscreen(); global._sm.win('Under').unmaximize(); global._sm.win('Under').delete(1); true")
    if not slides:
        ev("imports.gi.St.Settings.get().inhibit_animations(); true")
    if faults:
        fail("\n".join(faults))
    ok("island: a gentle push brings it over a maximized and a full-screen window; it stays while the pointer is on it, then goes")


DING = "/usr/share/gnome-shell/extensions/ding@rastersoft.com"


def icon_spacing():
    """Desktop Icons NG with its cells closer together: every icon keeps its column and row, there and back."""
    if not os.path.isdir(DING):
        ok("icon spacing: skipped, no Desktop Icons NG here (SM_DING)")
        return
    folder = subprocess.run(["xdg-user-dir", "DESKTOP"], capture_output=True, text=True).stdout.strip() if shutil.which("xdg-user-dir") else ""
    folder = folder if folder and folder != HOME else os.path.join(HOME, "Desktop")
    os.makedirs(folder, exist_ok=True)
    os.makedirs(os.path.join(HOME, ".config"), exist_ok=True)
    with open(os.path.join(HOME, ".config/user-dirs.dirs"), "w", encoding="utf-8") as f:
        f.write('XDG_DESKTOP_DIR="$HOME/Desktop"\n')
    ev("imports.gi.GLib.reload_user_special_dirs_cache(); true")
    names = [f"{i:02} " + ("Garden V2 Watering Schedule Estimates.txt" if i % 2 else "Holiday-Trip-Packing-Checklist-Draft.md") for i in range(14)]
    for n in names:
        open(os.path.join(folder, n), "w").close()

    # a full first column, then one with holes that must stay holes
    def places():
        out = {}
        for n in names:
            info = Gio.File.new_for_path(os.path.join(folder, n)).query_info("metadata::nautilus-icon-position2", 0, None)
            value = info.get_attribute_string("metadata::nautilus-icon-position2")
            if value:
                out[n] = tuple(round(float(v)) for v in value.split(","))
        return out

    def ding(js):
        return ev(f"const d = Main.extensionManager.lookup('ding@rastersoft.com')?.stateObj, own = global._sm.studio()._panelController.iconSpacing; {js}")

    def shown(what, spacing):
        def check():
            return ding("(d?.data?.currentProcess?.subprocess ? own.running ?? 'normal' : null)") == spacing and \
                ev("global.get_window_actors().some(a => a.meta_window.get_gtk_application_id() === 'com.rastersoft.ding' || a.meta_window.title?.startsWith('Desktop Icons'))")
        until(f"{what}: the icons", check, 30)
        time.sleep(2.5)

    def order(p):
        """Each icon's column and row, by the distinct positions in use."""
        xs, ys = (sorted({v[i] for v in p.values()}) for i in (0, 1))
        return {n: (xs.index(v[0]), ys.index(v[1])) for n, v in p.items()}

    def step(p):
        return [min(b - a for a, b in zip(v, v[1:])) for v in (sorted({q[i] for q in p.values()}) for i in (0, 1))]
    use("preset-island")
    dock("the bar in the dock", lambda d: d["active"])
    desktop.set_value("desktop.icon_spacing", "normal")
    subprocess.run(["gsettings", "--schemadir", DING + "/schemas", "set", "org.gnome.shell.extensions.ding", "icon-size", "small"], check=True)
    ev("Main.extensionManager.enableExtension('ding@rastersoft.com'); true")
    shown("the first start", "normal")
    # It learns the room for the bar only after its first start: place them again now that it is known.
    until("the room for the bar", lambda: ding("d.getDesktopGeometry().recursiveUnpack()[0].marginTop") > 0)
    ev("Main.extensionManager.disableExtension('ding@rastersoft.com'); true")
    until("the icons gone", lambda: ding("d.data.currentProcess?.subprocess ?? null") is None)
    for n in names:
        subprocess.run(["gio", "set", "-d", os.path.join(folder, n), "metadata::nautilus-icon-position2"], check=True)
    ev("Main.extensionManager.enableExtension('ding@rastersoft.com'); true")
    shown("as it comes", "normal")
    before = until("every icon has a place", lambda: (p := places()) and len(p) == len(names) and p)
    if ding("Object.hasOwn(d, 'launchDesktop')"):
        fail("with normal spacing Desktop Icons NG should be left alone")
    shot("icons-normal")
    steps = {"normal": step(before)}
    for spacing in ("closer", "much-closer"):
        desktop.set_value("desktop.icon_spacing", spacing)
        shown(spacing, spacing)
        now = places()
        steps[spacing] = step(now)
        if order(now) != order(before):
            fail(f"{spacing}: the icons changed places: {order(before)} -> {order(now)}")
        shot(f"icons-{spacing}")
    if not all(a > b > c for a, b, c in zip(*(steps[s] for s in ("normal", "closer", "much-closer")))):
        fail(f"the steps between icons: {steps}")
    ok(f"icon spacing: closer and much closer, every icon in its column and row; steps {steps}")

    pid = "d.data.currentProcess?.subprocess?.get_identifier() ?? null"
    # -- other settings, Desktop Icons NG off and on, and one that stops at once
    was = ding(pid)
    desktop.set_value("desktop.grid", 10)
    time.sleep(1)
    if ding(pid) != was:
        fail("another setting started the icons again")
    ev("Main.extensionManager.disableExtension('ding@rastersoft.com'); true")
    until("the icons gone", lambda: ding(pid) is None)
    ev("Main.extensionManager.enableExtension('ding@rastersoft.com'); true")
    shown("switched on again", "much-closer")
    tight = places()
    if tight != now:
        fail(f"off and on moved the icons: {now} -> {tight}")
    ev("Main.sessionMode.pushMode('unlock-dialog'); true")
    time.sleep(2)
    ev("Main.sessionMode.popMode('unlock-dialog'); true")
    shown("after unlocking", "much-closer")
    if places() != now:
        fail(f"locking moved the icons: {now} -> {places()}")
    desktop.set_value("desktop.icon_spacing", "normal")
    shown("back to normal", "normal")
    if order(places()) != order(before) or step(places()) != steps["normal"]:
        fail(f"back to normal: {before} -> {places()}")
    ok("icon spacing: other settings don't restart the icons; off and on, and a locked screen, keep them; back to normal, each is where it was")
    enums = DING + "/app/enums.js"
    if os.access(enums, os.W_OK):
        with open(enums, encoding="utf-8") as f:
            text = f.read()
        with open(enums, "w", encoding="utf-8") as f:
            f.write(text.replace("ICON_WIDTH = {", "ICON_WIDTH = 0 || {"))
        desktop.set_value("desktop.icon_spacing", "closer")
        time.sleep(3)
        got = ding("own.running")
        with open(enums, "w", encoding="utf-8") as f:
            f.write(text)
        if got not in ("normal", None):
            fail(f"an unknown version should run as it is, not {got}")
        ok("icon spacing: a version with other files is left as it is")
    ev("Main.extensionManager.disableExtension('ding@rastersoft.com'); true")
    desktop.set_value("desktop.icon_spacing", "normal")


STEPS = [start, snapping_alone, snapping_tiled, snapping_off, presets, island, island_tabs, cast, cast_picture, island_settings, island_drag, island_over_windows, dock_bar, dock_stays, dock_holds, dock_back, look, icon_spacing, terminal]

if __name__ == "__main__":
    try:
        for step in STEPS:
            if step is start or not ONLY or step.__name__ in ONLY.split(","):
                step()
    finally:
        for c in clients:
            c.terminate()

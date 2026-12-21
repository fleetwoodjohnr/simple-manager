import GLib from 'gi://GLib';
import Meta from 'gi://Meta';
import Shell from 'gi://Shell';
import St from 'gi://St';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import {snapRect, zoneAt} from '../tilingLogic.js';
import {isAppWindow, unmaximizeAny} from '../windowInfo.js';

const POLL_MS = 40;
// How long a dropped window is held where it snapped.
const SETTLE_MS = 500;
const MOVE_OPS = new Set([Meta.GrabOp.MOVING, Meta.GrabOp.MOVING_UNCONSTRAINED]);
// GNOME's own keys for halves and for putting a window back (Super+arrows), taken over while snapping is on, so they
// use the gaps and take a window out of tiling instead of fighting it. Given back to GNOME when off.
const KEYS = {
    'toggle-tiled-left': snap => snap.snapFocused('left'),
    'toggle-tiled-right': snap => snap.snapFocused('right'),
    'unmaximize': snap => snap.restoreFocused(),
};

/**
 * Snapping with gaps and to quarters, replacing GNOME's edge tiling while on
 * (the app switches GNOME's off in the same change, so the two never fight).
 * Tiling switches GNOME's off too, so dragging snaps then as well.
 *
 * Dragging a window to a screen edge or corner shows where it will go and
 * puts it there on release; dragging it away again gives back its size. A
 * tiled window snapped this way leaves tiling, and comes back to its place
 * when dragged away again; dropped on another tiled window, away from the
 * edges, the two swap places as before (tiling.js). Super+Left and
 * Super+Right snap to the halves the same way; the same key again, or
 * Super+Down, puts the window back. The snap shortcuts work whether or not
 * dragging is on.
 *
 * Simple Manager (local change): tiled windows snap too, and GNOME's
 * Super+arrow keys are taken over while on.
 */
export class Snapping {
    constructor(tiling = () => null) {
        this._tiling = tiling;
        this._values = {};
        this._tilingOn = false;
        this._keysOn = false;
        this._dragging = null;
        this._zone = null;
        this._pollId = 0;
        this._preview = null;
        this._restore = new WeakMap();  // window -> its frame before it was snapped
        this._zones = new WeakMap();    // window -> where it is snapped
        this._settling = null;  // {window, token, timeoutId}: a dropped window held where it snapped
        global.display.connectObject(
            'grab-op-begin', (_display, window, op) => this._begin(window, op),
            'grab-op-end', () => this._end(), this);
    }

    update({snap = {}, tiling = {}}) {
        this._values = snap;
        this._tilingOn = tiling.enabled === true;
        this._keys(this._active);
    }

    _keys(on) {
        if (on === this._keysOn)
            return;
        this._keysOn = on;
        for (const [name, action] of Object.entries(KEYS)) {
            if (!on) {
                Meta.keybindings_set_custom_handler(name, null);
                continue;
            }
            Main.wm.setCustomKeybindingHandler(name, Shell.ActionMode.NORMAL, () => {
                try {
                    action(this);
                } catch (error) {
                    logError(error, `desktop-studio: ${name} failed`);
                }
            });
        }
    }

    /** A tiled window leaves tiling before it is snapped. */
    _take(window) {
        const tiling = this._tiling();
        if (tiling?.tiles(window))
            tiling.release(window);
    }

    get _active() {
        return this._values.quarters === true || (this._values.gaps ?? 0) > 0 || this._tilingOn;
    }

    get _gap() {
        return Number.isFinite(this._values.gaps) ? Math.max(0, Math.min(32, this._values.gaps)) : 0;
    }

    /** Snap the focused window (keyboard shortcuts); the same zone again puts it back. */
    snapFocused(zone) {
        const window = global.display.focus_window;
        if (!isAppWindow(window) || window.is_fullscreen())
            return;
        if (this._zones.get(window) === zone) {
            this._unsnap(window);
            return;
        }
        this._take(window);
        this._snap(window, zone);
    }

    /** Super+Down: a snapped window goes back as it was; any other is unmaximized, as GNOME does. */
    restoreFocused() {
        const window = global.display.focus_window;
        if (!window)
            return;
        if (this._zones.has(window))
            this._unsnap(window);
        else
            unmaximizeAny(window);
    }

    /** Back to its size and place before snapping, or to its tile if it came from one. */
    _unsnap(window) {
        this._stopSettling();
        const before = this._restore.get(window);
        this._restore.delete(window);
        this._zones.delete(window);
        if (before) {
            unmaximizeAny(window);
            window.move_resize_frame(true, before.x, before.y, before.width, before.height);
        }
        // Back in tiling, its tile decides where it goes.
        this._tiling()?.rejoin(window);
    }

    centerFocused() {
        this._stopSettling();
        const window = global.display.focus_window;
        if (!isAppWindow(window) || this._tiling()?.tiles(window) || window.is_fullscreen())
            return;
        unmaximizeAny(window);
        const area = window.get_work_area_current_monitor();
        const frame = window.get_frame_rect();
        window.move_frame(true, area.x + Math.round((area.width - frame.width) / 2),
            area.y + Math.round((area.height - frame.height) / 2));
    }

    /** Returns where the window was sent, or null. */
    _snap(window, zone) {
        this._stopSettling();
        const area = window.get_work_area_current_monitor();
        if (zone === 'maximize' && this._gap === 0) {
            window.maximize();
            return null;
        }
        const target = snapRect(zone, area, this._gap);
        if (!target)
            return null;
        if (!this._restore.has(window)) {
            const {x, y, width, height} = window.get_frame_rect();
            this._restore.set(window, {x, y, width, height});
        }
        this._zones.set(window, zone);
        unmaximizeAny(window);
        window.move_resize_frame(true, target.x, target.y, target.width, target.height);
        return target;
    }

    /**
     * Hold a dropped window where it snapped for a moment. Most apps start
     * their own moves from their title bars, and a step of that move can land
     * after the drop, putting the window back where the pointer left it:
     * mostly off the screen's edge.
     */
    _settle(window, target) {
        const token = {};
        let tries = 2;  // a constraint Mutter keeps applying is not fought
        window.connectObject(
            'position-changed', () => {
                const frame = window.get_frame_rect();
                if (this._tiling()?.tiles(window)) {
                    this._stopSettling();
                } else if ((frame.x !== target.x || frame.y !== target.y) && tries-- > 0) {
                    console.log(`desktop-studio: a late move undid a snap to ${target.x},${target.y}; redoing it`);
                    window.move_resize_frame(true, target.x, target.y, target.width, target.height);
                }
            },
            'unmanaged', () => this._stopSettling(), token);
        const timeoutId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, SETTLE_MS, () => {
            this._settling.timeoutId = 0;
            this._stopSettling();
            return GLib.SOURCE_REMOVE;
        });
        this._settling = {window, token, timeoutId};
    }

    _stopSettling() {
        if (!this._settling)
            return;
        const {window, token, timeoutId} = this._settling;
        this._settling = null;
        window.disconnectObject(token);
        if (timeoutId)
            GLib.source_remove(timeoutId);
    }

    _begin(window, op) {
        this._stopSettling();
        if (!this._active || !isAppWindow(window) || !MOVE_OPS.has(op))
            return;
        this._dragging = window;
        this._zone = null;
        // A snapped window dragged away gets its own size back.
        const size = this._restore.get(window);
        this._zones.delete(window);
        if (size) {
            this._restore.delete(window);
            const [px] = global.get_pointer();
            const frame = window.get_frame_rect();
            const offset = (px - frame.x) / Math.max(1, frame.width);
            window.move_resize_frame(true, Math.round(px - offset * size.width), frame.y,
                size.width, size.height);
        }
        if (this._pollId)
            GLib.source_remove(this._pollId);
        this._pollId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, POLL_MS, () => {
            this._track();
            return GLib.SOURCE_CONTINUE;
        });
    }

    _track() {
        const window = this._dragging;
        if (!window)
            return;
        const [px, py] = global.get_pointer();
        const index = global.display.get_current_monitor();
        const monitor = Main.layoutManager.monitors[index];
        const zone = zoneAt(px, py, monitor, {quarters: this._values.quarters === true});
        if (zone === this._zone)
            return;
        this._zone = zone;
        if (!zone) {
            this._hidePreview();
            return;
        }
        const area = Main.layoutManager.getWorkAreaForMonitor(index);
        const target = snapRect(zone, area, this._gap);
        if (!this._preview) {
            this._preview = new St.Widget({style_class: 'df-snap-preview', reactive: false});
            global.window_group.add_child(this._preview);
        }
        global.window_group.set_child_below_sibling(this._preview, window.get_compositor_private());
        this._preview.set_position(target.x, target.y);
        this._preview.set_size(target.width, target.height);
        this._preview.show();
    }

    _hidePreview() {
        this._preview?.hide();
    }

    _end() {
        if (this._pollId) {
            GLib.source_remove(this._pollId);
            this._pollId = 0;
        }
        const zone = this._zone;
        const dragged = this._dragging;
        this._dragging = null;
        this._zone = null;
        this._hidePreview();
        if (!dragged)
            return;
        // Dropped away from the edges: a window snapping took out of tiling goes back to it.
        if (!zone) {
            this._tiling()?.rejoin(dragged);
            return;
        }
        // The drag's own window: Mutter may name another (a dialog's parent).
        this._take(dragged);
        const target = this._snap(dragged, zone);
        if (target)
            this._settle(dragged, target);
    }

    destroy() {
        this._keys(false);
        this._stopSettling();
        global.display.disconnectObject(this);
        if (this._pollId) {
            GLib.source_remove(this._pollId);
            this._pollId = 0;
        }
        this._preview?.destroy();
        this._preview = null;
    }
}

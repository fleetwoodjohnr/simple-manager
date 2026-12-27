import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import GnomeDesktop from 'gi://GnomeDesktop';
import Meta from 'gi://Meta';
import St from 'gi://St';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import {pointerInPanelCorridor} from '../chromeLogic.js';
import {iconShape, tileColors, tileFit} from '../dockLogic.js';
import {button, clockTexts, drawOver, hbox, icon, label, vbox} from './islandUi.js';

const {CENTER, FILL} = Clutter.ActorAlign;
/** The name Dash to Dock gives each of its docks. */
const DOCK = 'dashtodockContainer';
/** Dash to Dock's State.HIDDEN. */
const HIDDEN = 0;
/** Space between the glass dock and the screen's edge, as in chromeLogic.js. */
export const DOCK_GAP = 12;
const WATCH_MS = 100;
/** How many looks in a row must find the dock out of use before it may go. */
const GONE_AFTER = 4;

const docks = () => Main.layoutManager.uiGroup.get_children().filter(a => a.name === DOCK && a.dash && a._box);

/**
 * The whole top bar inside Dash to Dock's dock (Simple Manager): a search button before the apps; GNOME's own tray icons,
 * quick settings and clock after them.
 *
 * The buttons are GNOME's, moved and not copied, so their menus, shortcuts and updates are the ones that always were
 * there. Dash to Dock throws its dock away and makes a new one whenever some of its settings change: everything that
 * was moved leaves the old one before it is destroyed, and goes into the new one.
 */
export class DockBar {
    /** @param {() => void} search - what the search button does @param {() => void} changed - the buttons moved in or out */
    constructor(search, changed) {
        this._search = search;
        this._changed = changed;
        this._home = Main.panel._rightBox;
        this._laterId = 0;
        this._dock = this._told = null;
        this._holds = new DockHolds(dock => dock === this._dock && !!this._openMenu());
        this._home.connectObject('child-added', () => this._queue(), this); // a tray icon that comes later
        Main.layoutManager.connectObject('monitors-changed', () => this.sync(), this);
        Main.layoutManager.uiGroup.connectObject('child-added', (_g, actor) => actor.name === DOCK && this._queue(), this);
        this._interface = new Gio.Settings({schema_id: 'org.gnome.desktop.interface'});
        this._interface.connectObject('changed', (_s, key) => key.startsWith('clock-') && this._tick(), this);
        this._wall = new GnomeDesktop.WallClock();
        this._wall.connectObject('notify::clock', () => this._tick(), this);
        this.sync();
    }

    /** Whether the bar's buttons are in the dock now. */
    get active() {
        return !!this._dock;
    }

    /** The actor that spans the whole dock, for the glass behind it. */
    get background() {
        return this._background ?? null;
    }

    /** Just before the next frame: Dash to Dock is still building its dock, or GNOME the bar, when they tell of it. */
    _queue() {
        this._laterId ||= global.compositor.get_laters().add(Meta.LaterType.BEFORE_REDRAW, () => {
            this._laterId = 0;
            this.sync();
            return GLib.SOURCE_REMOVE;
        });
    }

    /** The dock that can hold the bar: along the bottom of the main display, and not stretched over its full width. */
    _find() {
        return docks().find(d => d.position === St.Side.BOTTOM && d.monitorIndex === Main.layoutManager.primaryIndex &&
            !d.has_style_class_name('extended')) ?? null;
    }

    sync() {
        this._holds.sync();
        const dock = this._find();
        if (dock !== this._dock) {
            this._leave();
            if (dock)
                this._enter(dock);
        } else if (dock) {
            this._collect();
        }
        if (this._told !== this._dock) {
            this._told = this._dock;
            this._changed();
        }
    }

    // -- in and out ----------------------------------------------------------------------------------------------------

    _enter(dock) {
        this._dock = dock;
        const box = dock._box, scale = St.ThemeContext.get_for_stage(global.stage).scale_factor;
        // Spans the dock from inside a holder without a size of its own, so it changes nothing about the layout.
        this._holder = new St.Widget({name: 'smDockHolder', width: 0, height: 0});
        this._background = new St.Widget({name: 'smDockGlass', style_class: 'sm-dock-glass'});
        this._background.add_constraint(new Clutter.BindConstraint({source: box, coordinate: Clutter.BindCoordinate.WIDTH}));
        this._background.add_constraint(new Clutter.BindConstraint({source: box, coordinate: Clutter.BindCoordinate.HEIGHT, offset: -DOCK_GAP * scale}));
        this._holder.add_child(this._background);
        this._holder.y_align = Clutter.ActorAlign.START;
        this._start = button(icon('system-search-symbolic', 22), 'sm-dock-button', () => this._search(), 'Search');
        this._status = hbox({name: 'smDockStatus', style_class: 'sm-dock-status', y_align: FILL, y_expand: true},
            new St.Widget({style_class: 'sm-dock-line', y_align: CENTER}));
        box.insert_child_at_index(this._holder, 0);
        box.insert_child_at_index(this._start, 1);
        box.add_child(this._status);
        box.connectObject('destroy', () => {
            this._leave();
            this._queue();
        }, this);
        dock.connectObject('notify::allocation', () => this._fit(), this);
        dock._slider.connectObject('notify::slide-x', () => this._follow(), this);
        // Dash to Dock makes its icons fit the display's width: they share it with these buttons now.
        const dash = dock.dash;
        this._maxSize = [dash._maxWidth, dash._maxHeight];
        dash.setMaxSize = (width, height) => {
            this._maxSize = [width, height];
            const taken = this._start.width + this._status.width;
            Object.getPrototypeOf(dash).setMaxSize.call(dash, width === -1 ? -1 : Math.max(200, width - taken), height);
        };
        this._status.connectObject('notify::width', () => this._fitLater(), this);
        this._moved = [];
        this._takeClock();
        this._collect();
        this._tick();
        global.focus_manager.add_group(this._status);
        Main.ctrlAltTabManager.addGroup(this._status, 'Status', 'emblem-system-symbolic', {
            focusCallback: () => {
                this._hold(true);
                this._status.navigate_focus(null, St.DirectionType.TAB_FORWARD, false);
                this._hold(false);
            },
        });
    }

    _fitLater() {
        this._fitId ||= global.compositor.get_laters().add(Meta.LaterType.BEFORE_REDRAW, () => {
            this._fitId = 0;
            this._fit();
            return GLib.SOURCE_REMOVE;
        });
    }

    _fit() {
        if (this._dock)
            this._dock.dash.setMaxSize(...this._maxSize);
    }

    /** Everything in the bar's right end that isn't here yet. The apps' tray icons stay together, before GNOME's own. */
    _collect() {
        for (const container of this._home.get_children())
            this._take(container, this._home);
        const own = [...Main.sessionMode.panel.right, 'dateMenu'].map(role => Main.panel.statusArea[role]?.container).filter(c => c?.get_parent() === this._status);
        own.forEach(container => this._status.set_child_above_sibling(container, null));
        const order = this._status.get_children(); // and the same in the bar, once they go back
        this._moved.sort((a, b) => order.indexOf(a.container) - order.indexOf(b.container));
        this._moved.filter(m => !own.includes(m.container)).forEach(m => m.container.child?.add_style_class_name('sm-dock-tray'));
    }

    _take(container, home) {
        home.remove_child(container);
        this._status.add_child(container);
        const menu = container.child?.menu, record = {container, home, menu: menu?._boxPointer ? menu : null};
        this._moved = this._moved.filter(m => m.container !== container);
        this._moved.push(record);
        if (!record.menu)
            return;
        // Upwards, and no taller than what is left above the dock.
        menu._boxPointer._userArrowSide = St.Side.BOTTOM;
        menu._boxPointer.add_style_class_name('sm-dock-menu');
        menu.connectObject('open-state-changed', (_m, open) => {
            this._hold(open);
            if (open)
                this._limit(menu);
        }, this);
    }

    /** The clock on two lines, in GNOME's own clock button. */
    _takeClock() {
        const menu = Main.panel.statusArea.dateMenu;
        if (!menu)
            return;
        const home = menu.container.get_parent();
        this._clockHome = home;
        this._clockIndex = home?.get_children().indexOf(menu.container) ?? 0;
        this._clockFace = menu.get_first_child();
        this._clockFace.hide();
        this._time = label('', 'sm-dock-time', {x_align: Clutter.ActorAlign.END});
        this._date = label('', 'sm-dock-date', {x_align: Clutter.ActorAlign.END});
        const news = new St.Widget({style_class: 'sm-dock-news', y_align: CENTER});
        menu._indicator?.bind_property('visible', news, 'visible', 2 /* SYNC_CREATE */);
        this._clock = hbox({style_class: 'sm-dock-clock', y_align: FILL}, vbox({y_align: CENTER}, this._time, this._date), news);
        menu.insert_child_at_index(this._clock, 0);
        if (home)
            this._take(menu.container, home);
    }

    _tick() {
        if (this._time)
            [this._time.text, this._date.text] = clockTexts(this._interface, '%a %-d %b');
    }

    /** Puts everything back where GNOME had it. Also called while Dash to Dock destroys the dock it is in. */
    _leave() {
        const dock = this._dock;
        if (!dock)
            return;
        this._dock = null;
        if (this._fitId)
            global.compositor.get_laters().remove(this._fitId);
        this._fitId = 0;
        dock._box.disconnectObject(this);
        dock.disconnectObject(this);
        dock._slider.disconnectObject(this);
        this._status.disconnectObject(this);
        delete dock.dash.setMaxSize;
        Main.ctrlAltTabManager.removeGroup(this._status);
        global.focus_manager.remove_group(this._status);
        let index = 0;
        for (const {container, home, menu} of this._moved) {
            if (menu) {
                menu.disconnectObject(this);
                menu._boxPointer._userArrowSide = St.Side.TOP;
                menu._boxPointer.remove_style_class_name('sm-dock-menu');
                menu.close({animate: false});
            }
            // GNOME takes the buttons itself when the screen locks; what it took stays there.
            if (container.get_parent() !== this._status)
                continue;
            this._status.remove_child(container);
            home.insert_child_at_index(container, home === this._home ? index++ : Math.max(0, Math.min(this._clockIndex, home.get_n_children())));
        }
        this._moved = [];
        this._clock?.destroy();
        this._clock = this._time = this._date = null;
        this._clockFace?.show();
        this._clockFace = null;
        for (const actor of [this._holder, this._start, this._status])
            actor.destroy();
        this._holder = this._background = this._start = this._status = null;
        if (docks().includes(dock)) {
            dock.dash.setMaxSize(...this._maxSize);
            dock.dash.requiresVisibility = false;
        }
    }

    // -- menus over a dock that hides ----------------------------------------------------------------------------------

    /** Super+S or Super+V over a maximized window: the dock comes first, and stays for as long as the menu is open. */
    reveal() {
        this._hold(true);
        this._hold(false);
    }

    _hold(open) {
        const dash = this._dock?.dash;
        if (!dash)
            return;
        if (open) {
            dash.requiresVisibility = true;
            return;
        }
        if (this._releaseId)
            return;
        this._releaseId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 400, () => {
            this._releaseId = 0;
            if (this._dock && !this._openMenu())
                this._dock.dash.requiresVisibility = false;
            return GLib.SOURCE_REMOVE;
        });
    }

    _openMenu() {
        return this._moved?.find(m => m.menu?.isOpen)?.menu ?? null;
    }

    /** A menu opened while the dock still slides in goes along with it. */
    _follow() {
        this._openMenu()?._boxPointer.queue_relayout();
    }

    _limit(menu) {
        const area = Main.layoutManager.getWorkAreaForMonitor(Main.layoutManager.primaryIndex);
        const scale = St.ThemeContext.get_for_stage(global.stage).scale_factor;
        const {margin_top: a, margin_bottom: b} = menu.actor;
        menu.actor.style = `max-height: ${Math.round((area.height - this._status.height - a - b) / scale) - 8}px;`;
    }

    destroy() {
        // First: the buttons going home would otherwise count as new ones, and be taken again.
        for (const object of [this._home, Main.layoutManager, Main.layoutManager.uiGroup, this._interface, this._wall])
            object.disconnectObject(this);
        if (this._laterId)
            global.compositor.get_laters().remove(this._laterId);
        if (this._releaseId)
            GLib.source_remove(this._releaseId);
        this._laterId = this._releaseId = 0;
        this._leave();
        this._holds.destroy();
    }
}

/**
 * Keeps a dock that hides out for as long as it is in use, on every display: while the pointer is along the bottom
 * under it, or a menu of it is open. Dash to Dock alone lets go when the pointer slips off one of its ends, and in
 * "auto-hide" even while its dock is asked to stay: it went and came back with the next push. However Dash to Dock
 * decides to hide a dock, it ends in _animateOut, so that is where it is refused.
 */
class DockHolds {
    /** @param {(dock: object) => boolean} menuOpen - whether one of the bar's menus is open over this dock */
    constructor(menuOpen) {
        this._menuOpen = menuOpen;
        this._docks = new Set();
        this._waiting = new Map();
        this._drawOver = drawOver();
    }

    sync() {
        for (const dock of docks()) {
            if (this._docks.has(dock) || dock.position !== St.Side.BOTTOM)
                continue;
            this._docks.add(dock);
            dock._animateOut = (time, delay) => {
                if (this._waiting.has(dock) || this._inUse(dock))
                    this._wait(dock);
                else
                    Object.getPrototypeOf(dock)._animateOut.call(dock, time, delay);
            };
            dock._box.connectObject('notify::hover', () => dock._box.hover && this._wait(dock), this);
            dock.connectObject('destroy', () => this._drop(dock), 'notify::dock-state', () => this._draw(), 'notify::visible', () => this._draw(), this);
        }
        this._draw();
    }

    /**
     * Dash to Dock asks for this only over full-screen windows.
     * ponytail: also on for a dock that is out over nothing, so a full-screen video on another display isn't put straight
     * on the screen then; look at Dash to Dock's _intellihide if that ever costs too much.
     */
    _draw() {
        this._drawOver([...this._docks].some(d => d.visible && d.dockState !== HIDDEN && (d.autohideEnabled || d.intellihideEnabled)));
    }

    _inUse(dock) {
        const monitor = Main.layoutManager.monitors[dock.monitorIndex], [x, y] = global.get_pointer();
        return !!dock._menuOpened || this._menuOpen(dock) ||
            (!!monitor && pointerInPanelCorridor('bottom', monitor, {y: monitor.y + monitor.height - dock._box.height}, x, y));
    }

    /** Once it has been out of use for a moment, Dash to Dock decides again. */
    _wait(dock) {
        if (this._waiting.has(dock))
            return;
        let gone = 0;
        this._waiting.set(dock, GLib.timeout_add(GLib.PRIORITY_DEFAULT, WATCH_MS, () => {
            gone = this._inUse(dock) ? 0 : gone + 1;
            if (gone < GONE_AFTER)
                return GLib.SOURCE_CONTINUE;
            this._waiting.delete(dock);
            dock.updateDashVisibility();
            return GLib.SOURCE_REMOVE;
        }));
    }

    _drop(dock) {
        if (this._waiting.has(dock))
            GLib.source_remove(this._waiting.get(dock));
        this._waiting.delete(dock);
        this._docks.delete(dock);
        this._draw();
    }

    destroy() {
        for (const dock of [...this._docks]) {
            this._drop(dock);
            dock._box.disconnectObject(this);
            dock.disconnectObject(this);
            delete dock._animateOut;
            dock.updateDashVisibility();
        }
    }
}

const PICTURE = 64;
/** What each icon looks like, by its name: looked at once. While that goes on, a list of what waits for it. */
const shapes = new Map();

/** Every app's own icon in the dock on a rounded tile, all of one size (Simple Manager). */
export class DockTiles {
    constructor() {
        this._icons = new Map();
        Main.layoutManager.uiGroup.connectObject('child-added', (_g, actor) => {
            if (actor.name === DOCK)
                this._later ??= GLib.idle_add(GLib.PRIORITY_DEFAULT, () => {
                    this._later = null;
                    this.sync();
                    return GLib.SOURCE_REMOVE;
                });
        }, this);
        this.sync();
    }

    sync() {
        for (const {dash} of docks()) {
            dash._box.connectObject('child-added', (_b, item) => this._add(item), this);
            dash._box.get_children().forEach(item => this._add(item));
        }
    }

    _add(item) {
        const app = item.child?.app, base = item.child?.icon;
        if (!app || !base?.createIcon || this._icons.has(base))
            return;
        const make = base.createIcon;
        this._icons.set(base, make);
        base.connectObject('destroy', () => this._icons.delete(base), this);
        base.createIcon = size => this._tile(app, size, s => make.call(base, s), () => this._icons.has(base) && base.update());
        base.update();
    }

    _tile(app, size, make, again) {
        const gicon = app.icon, key = gicon?.to_string() ?? app.id, shape = shapes.get(key);
        if (!shape?.color) {
            // Not looked at yet, or being looked at for another icon: this one waits along.
            if (shape)
                shape.push(again);
            else
                read(gicon, key, again);
            return make(size);
        }
        const {radius, inner} = tileFit(shape, size), [top, bottom] = tileColors(shape);
        const picture = make(inner), scale = St.ThemeContext.get_for_stage(global.stage).scale_factor;
        const tile = new St.Widget({style_class: 'sm-dock-tile', width: size * scale, height: size * scale});
        // By position, not alignment: an icon with an empty edge is drawn larger than its tile, so that the edge falls outside.
        const at = Math.round((size - inner) / 2 * scale);
        picture.set_position(at, at);
        tile.add_child(picture);
        if (!shape.full)
            tile.style = `border-radius: ${radius}px; background-gradient-direction: vertical; background-gradient-start: ${top}; background-gradient-end: ${bottom}; box-shadow: inset 0 0 0 1px rgba(255,255,255,0.10);`;
        return tile;
    }

    destroy() {
        if (this._later)
            GLib.source_remove(this._later);
        Main.layoutManager.uiGroup.disconnectObject(this);
        for (const {dash} of docks())
            dash._box.disconnectObject(this);
        for (const [base, make] of [...this._icons]) {
            this._icons.delete(base);
            base.disconnectObject(this);
            base.createIcon = make;
            base.update();
        }
    }
}

/** Reads an icon's pixels, small, without holding up the desktop. */
function read(gicon, key, again) {
    const waiting = [again];
    shapes.set(key, waiting);
    try {
        const info = new St.IconTheme().lookup_by_gicon(gicon, PICTURE, St.IconLookupFlags.FORCE_SIZE);
        if (!info)
            return;
        info.load_icon_async(null, (_i, result) => {
            try {
                const pixbuf = info.load_icon_finish(result);
                const shape = iconShape(pixbuf.get_pixels(), pixbuf.get_width(), pixbuf.get_height(), pixbuf.get_rowstride(), pixbuf.get_n_channels());
                if (!shape)
                    return;
                shapes.set(key, shape);
                waiting.forEach(act => act());
            } catch (error) {
                console.warn(`simple-manager: the icon ${gicon?.to_string?.()} could not be read: ${error.message}`);
            }
        });
    } catch (error) {
        console.warn(`simple-manager: no tile for ${gicon?.to_string?.()}: ${error.message}`);
    }
}

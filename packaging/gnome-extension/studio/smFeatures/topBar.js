import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Meta from 'gi://Meta';
import St from 'gi://St';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import {systemIsDark} from '../themeLogic.js';
import {ISLAND_END_RADIUS} from '../chromeLogic.js';
import {WallpaperGlass} from '../widgetBackground.js';
import {DockBar, DockTiles} from './dockBar.js';
import {Island} from './island.js';
import {NowPlaying} from './nowPlaying.js';
import {OverviewGlass} from './overviewGlass.js';

/** The name Dash to Dock gives each of its docks. */
const DOCK = 'dashtodockContainer';

/**
 * Top bar extras that belong to the user session: the clock's position, the
 * workspace indicator, what is playing, the dynamic island in the clock's
 * place, and blurred wallpaper behind the bar and the dock.
 *
 * The floating shape is passed through to the PanelController, which keeps
 * it across the lock screen (it changes the work area); destroying this
 * module leaves it in place on purpose.
 */
export class TopBarExtras {
    constructor(panelController) {
        this._controller = panelController;
        this._panel = Main.panel;
        this._clock = this._panel.statusArea.dateMenu?.container ?? null;
        this._clockHome = this._clock?.get_parent() ?? null;
        this._clockIndex = this._clockHome ? this._clockHome.get_children().indexOf(this._clock) : -1;
        this._activities = this._panel.statusArea.activities?.container ?? null;
        this._blurs = new Map();
        if (this._controller)
            this._controller.lookChanged = () => this._updateIsland();
        this._values = {};
        this._look = {};
        // High contrast asks for solid surfaces with clear edges: no glass then.
        this._settings = St.Settings.get();
        this._settings.connectObject('notify::high-contrast', () => this._sync(), this);
        // Dash to Dock makes its docks anew when its settings or the displays change.
        Main.layoutManager.uiGroup.connectObject('child-added', (_group, actor) => {
            if (actor.name === DOCK)
                this._syncBlur();
        }, this);
    }

    update({top_bar: values = {}, look = {}, island = {}, dock = {}}) {
        this._values = values;
        this._dockValues = dock;
        this._islandValues = island;
        this._look = look;
        this._sync();
    }

    _sync() {
        const values = this._values;
        const glass = !this._settings.high_contrast, island = values.island === true;
        // The bar's buttons go into the dock first: only once they are there does the bar go away.
        if (this._dockValues?.status === true) {
            this._dockBar ??= new DockBar(() => this._search(), () => this._dockBar && this._sync());
        } else {
            this._dockBar?.destroy();
            this._dockBar = null;
        }
        const gone = this._dockBar?.active === true;
        if (this._controller)
            this._controller.dockReveal = gone ? () => this._dockBar.reveal() : null;
        if (this._dockValues?.tiles === true) {
            this._tiles ??= new DockTiles();
        } else {
            this._tiles?.destroy();
            this._tiles = null;
        }
        if (this._look.glass_overview === true && glass) {
            this._overview ??= new OverviewGlass();
        } else {
            this._overview?.destroy();
            this._overview = null;
        }
        this._controller?.setExtras({
            // Beside the island the bar is only the room it leaves: flat, and see-through between its two ends.
            floating: values.floating === true && !island && !gone, margin: values.margin, radius: values.radius, island, gone,
            accent: this._look.accent, color: this._look.color,
            blurred: glass ? [(island || values.blur === true) && 'top_bar', this._look.glass_dock === true && 'dock'].filter(Boolean) : [],
            glass: glass ? {
                island: island && !gone, menus: this._look.glass_menus === true,
                dock: this._look.glass_dock === true, accent: this._look.accent, overview: this._look.glass_overview === true,
            } : {},
        });
        if (this._activities)
            this._activities.visible = values.show_activities !== false;
        if (!gone)
            this._placeClock(island ? 'center' : values.clock_position ?? 'center');
        this._syncBlur();
        if (island) {
            if (this._island && this._island.overClock === gone) {
                this._island.destroy();
                this._island = null;
            }
            this._island ??= new Island(!gone);
            this._updateIsland();
        } else {
            this._island?.destroy();
            this._island = null;
        }
        if (values.now_playing === true && !island && !gone) {
            this._playing ??= new NowPlaying();
        } else {
            this._playing?.destroy();
            this._playing = null;
        }
    }

    /** The dock's search button: the island's search, or without an island GNOME's own. */
    _search() {
        if (this._island?.tabs?.some(t => t.id === 'search'))
            this._island.open('search', true);
        else
            Main.overview.focusSearch();
    }

    _updateIsland() {
        this._island?.update({...this._islandValues, song: this._values.now_playing === true, ...this._controller?.barLook});
    }

    _placeClock(position) {
        if (!this._clock || !this._clockHome)
            return;
        const target = {left: this._panel._leftBox, right: this._panel._rightBox}[position] ?? this._clockHome;
        if (this._clock.get_parent() === target)
            return;
        this._clock.get_parent()?.remove_child(this._clock);
        if (target === this._clockHome)
            target.insert_child_at_index(this._clock, Math.max(0, this._clockIndex));
        else if (target === this._panel._leftBox)
            target.add_child(this._clock);
        else
            target.insert_child_at_index(this._clock, 0);
    }

    get island() {
        return this._island ?? null;
    }

    /** What gets blurred wallpaper behind it now, and how round. */
    _blurred() {
        const v = this._values, wanted = new Map();
        if (this._settings.high_contrast)
            return wanted;
        const radius = v.island ? ISLAND_END_RADIUS : v.floating ? v.radius ?? 12 : 0;
        const whole = this._dockBar?.background; // the dock with the bar's buttons in it
        if (v.blur === true && !whole) {
            for (const actor of v.island ? [this._panel._leftBox, this._panel._rightBox] : [this._panel])
                wanted.set(actor, radius);
        }
        if (this._look.glass_dock === true) {
            for (const dock of Main.layoutManager.uiGroup.get_children().filter(a => a.name === DOCK)) {
                const actor = whole && dock.contains(whole) ? whole : find(dock, a => a.has_style_class_name?.('dash-background'));
                if (actor)
                    wanted.set(actor, dock.has_style_class_name('extended') ? 0 : 24);
            }
        }
        return wanted;
    }

    _syncBlur() {
        const wanted = this._blurred();
        for (const [actor, blur] of this._blurs) {
            if (!wanted.has(actor)) {
                blur.destroy();
                this._blurs.delete(actor);
            }
        }
        for (const [actor, radius] of wanted) {
            // A radius slider moves in small steps: reshape, do not rebuild.
            if (this._blurs.has(actor)) {
                this._blurs.get(actor).setLook(radius, !!this._look.color);
                continue;
            }
            try {
                this._blurs.set(actor, new SurfaceBlur(actor, radius, !!this._look.color, () => this._blurs.delete(actor)));
            } catch (error) {
                logError(error, 'desktop-studio: blur unavailable');
            }
        }
    }

    destroy() {
        if (this._controller)
            this._controller.lookChanged = this._controller.dockReveal = null;
        this._settings.disconnectObject(this);
        Main.layoutManager.uiGroup.disconnectObject(this);
        for (const blur of this._blurs.values())
            blur.destroy();
        this._blurs.clear();
        this._island?.destroy();
        this._island = null;
        this._playing?.destroy();
        this._overview?.destroy();
        this._tiles?.destroy();
        const dockBar = this._dockBar;
        this._dockBar = null;
        dockBar?.destroy();
        if (this._activities)
            this._activities.visible = true;
        this._placeClock('center');
    }
}

/** Depth first: the first actor inside `actor` that matches. */
function find(actor, matches) {
    for (const child of actor.get_children()) {
        const found = matches(child) ? child : find(child, matches);
        if (found)
            return found;
    }
    return null;
}

/**
 * Wallpaper glass kept exactly under a surface (the bar, an island, a dock)
 * as it moves and hides.
 *
 * It sits below the overview and the lock screen, which cover it, and
 * above the windows; only the surface's own rectangle is drawn.
 */
class SurfaceBlur {
    constructor(surface, radius, tinted, gone) {
        this._surface = surface;
        this._tinted = tinted;
        this._host = new St.Widget({layout_manager: new Clutter.BinLayout(), reactive: false});
        Main.layoutManager.uiGroup.insert_child_below(this._host, Main.layoutManager.overviewGroup);
        this._interface = new Gio.Settings({schema_id: 'org.gnome.desktop.interface'});
        const entry = {get monitor() {
            // Which display it is on can change; look it up each time.
            return Main.layoutManager.findIndexForActor(surface);
        }};
        this._glass = new WallpaperGlass(this._host, entry,
            {blur_radius: 24, corner_radius: radius, dark: this._dark(), tinted});
        this._host.add_child(this._glass);
        this._interface.connectObject('changed::color-scheme',
            () => this._glass.setAppearance({dark: this._dark(), tinted: this._tinted}), this);
        this._laterId = 0;
        // A bar or dock slides by moving one of its containers.
        this._chain = [];
        for (let a = surface; a && a !== Main.layoutManager.uiGroup; a = a.get_parent())
            this._chain.push(a);
        for (const actor of this._chain) {
            actor.connectObject(
                'notify::allocation', () => this._queueSync(),
                'notify::translation-y', () => this._queueSync(),
                'notify::mapped', () => this._queueSync(), this);
        }
        surface.connectObject('destroy', () => {
            this.destroy();
            gone();
        }, this);
        this._queueSync();
    }

    _dark() {
        return systemIsDark(this._interface.get_string('color-scheme'), Main.getStyleVariant?.());
    }

    setLook(radius, tinted) {
        this._tinted = tinted;
        this._glass.setAppearance({dark: this._dark(), tinted, corner_radius: radius});
    }

    /**
     * Follow the surface just before the next frame: moving or resizing the
     * glass from inside its allocation would re-lay out mid-allocation.
     */
    _queueSync() {
        if (this._laterId)
            return;
        this._laterId = global.compositor.get_laters().add(Meta.LaterType.BEFORE_REDRAW, () => {
            this._laterId = 0;
            this._sync();
            return GLib.SOURCE_REMOVE;
        });
    }

    _sync() {
        // Waiting to be laid out, it would answer with the size it would like to have.
        if (this._surface.mapped && !this._surface.has_allocation()) {
            this._queueSync();
            return;
        }
        const [x, y] = this._surface.get_transformed_position();
        const [width, height] = this._surface.get_transformed_size();
        const shown = this._surface.mapped && [x, y, width, height].every(Number.isFinite) && width > 0 && height > 0;
        if (shown) {
            this._host.set_position(x, y);
            this._host.set_size(width, height);
        }
        this._host.visible = shown;
    }

    destroy() {
        if (this._laterId) {
            global.compositor.get_laters().remove(this._laterId);
            this._laterId = 0;
        }
        for (const actor of this._chain)
            actor.disconnectObject(this);
        this._interface.disconnectObject(this);
        this._host.destroy();
    }
}

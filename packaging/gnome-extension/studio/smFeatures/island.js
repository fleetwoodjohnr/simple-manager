import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import GnomeDesktop from 'gi://GnomeDesktop';
import GObject from 'gi://GObject';
import Meta from 'gi://Meta';
import St from 'gi://St';

import {InjectionManager} from 'resource:///org/gnome/shell/extensions/extension.js';
import {BarLevel} from 'resource:///org/gnome/shell/ui/barLevel.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import {rectsIntersect} from '../chromeLogic.js';
import {OPEN, SHOULDER, clockText, closedKind, shownTabs, spring} from '../islandLogic.js';
import {fragmentEffect} from '../shader.js';
import {WallpaperGlass} from '../widgetBackground.js';
import {isAppWindow} from '../windowInfo.js';
import {createTabs} from './islandTabs.js';
import {mediaSource, playing} from './nowPlaying.js';
import {button, clockTexts, cover, hbox, icon, label, vbox} from './islandUi.js';

/** Room around the notch for its curved shoulders and its shadow. */
const PAD = 36;
/** How wide the edge reacts while only the thin line is there, or nothing over a full-screen app. */
const REACH = 240;
const LEVEL = {width: 268, height: 44, radius: 20};
const OPEN_DELAY = 130, CLOSE_DELAY = 320, LEVEL_TIME = 1600, MOVE_TIME = 430;

// One shader cuts the notch out of the glass: round corners below, hollow shoulders where it meets the screen's edge, and
// a soft shadow outside. Only these numbers change while it moves, so opening it lays nothing out again.
const Notch = fragmentEffect('IslandNotch', 'uniform vec2 area; uniform vec4 shape; uniform float shade;', `
            vec2 p = cogl_tex_coord_in[0].xy * area;
            p.x = abs(p.x - area.x * 0.5);
            float half_width = shape.x * 0.5;
            vec2 q = vec2(p.x - half_width + shape.z, p.y - shape.y + shape.z);
            float outline = length(max(q, vec2(0.0))) + min(max(q.x, q.y), 0.0) - shape.z;
            float edge = outline;
            vec2 c = vec2(p.x - half_width, p.y);
            if (shape.w > 0.5 && c.x >= 0.0 && c.x <= shape.w && c.y <= shape.w)
                edge = min(edge, shape.w - length(c - vec2(shape.w)));
            float inside = 1.0 - smoothstep(-0.5, 0.5, edge);
            float fade = clamp(1.0 - max(outline, 0.0) / 28.0, 0.0, 1.0);
            cogl_color_out = cogl_color_out * inside + vec4(0.0, 0.0, 0.0, shade * fade * fade * (1.0 - inside));
            `);
const NotchEffect = GObject.registerClass(class SimpleManagerIslandNotchEffect extends Notch {});

/**
 * The dynamic island (Simple Manager): a notch at the middle of the screen's top edge, in the clock's place. Closed it shows
 * the time, the song that plays or a running timer. Pointed at, it opens into tabs (islandTabs.js). GNOME's own
 * notification banners and its volume and brightness display appear inside it.
 *
 * Banners stay GNOME's: their buttons, sounds, Do Not Disturb and timing work as always; the notch only grows behind them.
 */
export class Island {
    /** @param {boolean} overClock - the bar and its clock are behind the island; otherwise they are in the dock */
    constructor(overClock = true) {
        this.overClock = overClock;
        this._values = {};
        this._shape = {width: 150, height: 32, radius: 16, shoulder: SHOULDER};
        this._sources = new Map();
        this._isOpen = false;
        this._fresh = new Set();
        this._buildActors();
        if (overClock)
            this._hideClock();

        this._st = St.Settings.get();
        this._st.connectObject('notify::high-contrast', () => this._syncGlass(), this);
        Main.layoutManager.connectObject('monitors-changed', () => this._place(), this);
        Main.overview.connectObject('showing', () => this.close(), this);
        global.stage.connectObject('notify::key-focus', () => this._maybeClose(), this);
        global.display.connectObject(
            'restacked', () => this._windowsChanged(), 'notify::focus-window', () => this._windowsChanged(),
            'grab-op-end', () => this._windowsChanged(), 'workareas-changed', () => this._windowsChanged(),
            'in-fullscreen-changed', () => this._windowsChanged(), this);
        global.window_manager.connectObject(
            'size-changed', () => this._windowsChanged(), 'minimize', () => this._windowsChanged(),
            'unminimize', () => this._windowsChanged(), 'destroy', () => this._windowsChanged(), this);
        global.workspace_manager.connectObject('active-workspace-changed', () => this._windowsChanged(), this);

        this._interface = new Gio.Settings({schema_id: 'org.gnome.desktop.interface'});
        this._interface.connectObject('changed', (_s, key) => key.startsWith('clock-') && this._tick(), this);
        this._wall = new GnomeDesktop.WallClock();
        this._wall.connectObject('notify::clock', () => this._tick(), this);
        this._media = mediaSource();
        this._media?.connectObject(
            'player-added', (_s, player) => this._watchPlayer(player),
            'player-removed', (_s, player) => {
                player.disconnectObject(this);
                this._syncSong();
            }, this);
        for (const player of this._media?.players ?? [])
            this._watchPlayer(player);

        this._watchBanners();
        this._watchDrags();
        this._place();
        this._tick();
        timer.changed = () => this._timerChanged();
    }

    /** @param {object} values - the "island" settings, with `song`, `barHeight`, `background` and `opacity` from the bar's */
    update(values) {
        const before = JSON.stringify(shownTabs(this._values).map(([id]) => id));
        const first = !this._tabs;
        this._values = values;
        const over = values.over_fullscreen !== false;
        if (over !== this._over) {
            this._over = over;
            Main.layoutManager.untrackChrome(this._root);
            this._root.show();
            Main.layoutManager.trackChrome(this._root, {trackFullscreen: !over});
        }
        this._syncGlass();
        if (first || before !== JSON.stringify(shownTabs(values).map(([id]) => id))) {
            this.close();
            this._tabs?.forEach(tab => tab.destroy());
            this._panel.destroy_all_children();
            this._current = null;
            this._buildTabs();
        }
        this._syncSong();
        this._windowsChanged();
    }

    get isOpen() {
        return this._isOpen;
    }

    get tabs() {
        return this._tabs;
    }

    // -- actors ------------------------------------------------------------------------------------------------------

    _buildActors() {
        this._root = new St.Widget({name: 'smIsland', reactive: false});
        this._canvas = new St.Widget({style_class: 'sm-isl-canvas', reactive: false, layout_manager: new Clutter.BinLayout()});
        this._notch = new NotchEffect();
        this._canvas.add_effect_with_name('sm-island-notch', this._notch);
        this._tint = new St.Widget({x_expand: true, y_expand: true});
        this._canvas.add_child(this._tint);
        this._root.add_child(this._canvas);

        this._body = new St.Widget({style_class: 'sm-isl', reactive: true, track_hover: true, clip_to_allocation: true,
            accessible_name: 'Island'});
        this._root.add_child(this._body);
        this._body.connectObject(
            'notify::hover', () => this._hoverChanged(),
            'button-press-event', () => {
                if (!this._isOpen)
                    this.open();
                return Clutter.EVENT_PROPAGATE;
            },
            'touch-event', (_a, event) => {
                if (!this._isOpen && event.type() === Clutter.EventType.TOUCH_BEGIN)
                    this.open();
                return Clutter.EVENT_PROPAGATE;
            },
            'key-press-event', (_a, event) => {
                if (event.get_key_symbol() !== Clutter.KEY_Escape)
                    return Clutter.EVENT_PROPAGATE;
                this.close();
                return Clutter.EVENT_STOP;
            }, this);

        // Closed: what plays or the timer, then always the time (the bar's own clock is behind the island).
        this._cover = cover(22, 'sm-isl-cover');
        this._title = label('', 'sm-isl-song');
        this._bell = icon('alarm-symbolic', 15, 'sm-isl-accent');
        this._count = label('', 'sm-isl-count');
        this._time = label('', 'sm-isl-time');
        this._date = label('', 'sm-isl-date');
        this._badge = label('', 'sm-isl-badge sm-isl-on');
        this._closed = hbox({style_class: 'sm-isl-closed'}, this._cover, this._title, this._bell, this._count, this._time, this._date, this._badge);
        this._body.add_child(this._closed);

        this._levelIcon = icon(null, 18);
        this._levelLabel = label('', 'sm-isl-level-label');
        this._levelBar = new BarLevel({style_class: 'sm-isl-level', x_expand: true, y_align: Clutter.ActorAlign.CENTER});
        this._level = hbox({style_class: 'sm-isl-level-row', visible: false}, this._levelIcon,
            vbox({x_expand: true, y_align: Clutter.ActorAlign.CENTER}, this._levelLabel, this._levelBar));
        this._body.add_child(this._level);

        this._panel = vbox({style_class: 'sm-isl-open', visible: false, opacity: 0});
        this._body.add_child(this._panel);

        Main.layoutManager.addChrome(this._root, {trackFullscreen: true});
        // Under the banners, which appear on it, and above the bar and the windows.
        Main.layoutManager.uiGroup.set_child_below_sibling(this._root, Main.messageTray);
        global.focus_manager.add_group(this._body);
        Main.ctrlAltTabManager.addGroup(this._body, 'Island', 'view-more-symbolic', {
            focusCallback: () => this.open(null, true),
        });
    }

    _buildTabs() {
        this._tabs = createTabs(this, shownTabs(this._values));
        this._row = hbox({style_class: 'sm-isl-tabs', x_align: Clutter.ActorAlign.CENTER});
        this._page = new St.Widget({style_class: 'sm-isl-page', layout_manager: new Clutter.BinLayout(), x_expand: true, y_expand: true});
        for (const tab of this._tabs) {
            const dot = new St.Widget({style_class: 'sm-isl-dot', x_align: Clutter.ActorAlign.CENTER, opacity: 0});
            tab.button = button(vbox({}, icon(tab.icon, 17), dot), 'sm-isl-tab', () => this.select(tab.id), tab.name);
            tab.dot = dot;
            this._row.add_child(tab.button);
        }
        this._panel.add_child(this._row);
        this._panel.add_child(this._page);
    }

    _syncGlass() {
        const solid = this._st.high_contrast;
        if (solid && this._glass) {
            this._glass.destroy();
            this._glass = null;
        } else if (!solid && !this._glass) {
            try {
                this._glass = new WallpaperGlass(this._canvas, {monitor: 0}, {blur_radius: 30, corner_radius: 0, dark: true, tinted: this._values.tinted});
                this._canvas.insert_child_at_index(this._glass, 0);
            } catch (error) {
                logError(error, 'desktop-studio: blur unavailable');
            }
        }
        const {background = '#15131f', opacity = 0.62, tinted} = this._values;
        this._glass?.setAppearance({dark: true, tinted});
        const [r, g, b] = [1, 3, 5].map(i => parseInt(background.slice(i, i + 2), 16));
        const at = extra => solid || !this._glass ? 1 : Math.min(0.96, opacity + extra);
        this._tint.style = `background-gradient-direction: vertical; background-gradient-start: rgba(${r},${g},${b},${at(0.14)}); background-gradient-end: rgba(${r},${g},${b},${at(0)});`;
    }

    /** The bar keeps its clock, so Super+V still opens GNOME's calendar there; the island covers it. */
    _hideClock() {
        const menu = Main.panel.statusArea.dateMenu;
        if (!menu)
            return;
        this._clock = {menu, reactive: menu.reactive, focus: menu.can_focus};
        menu.container.opacity = 0;
        menu.reactive = false;
        menu.can_focus = false;
    }

    // -- size and place ----------------------------------------------------------------------------------------------

    _place() {
        const monitor = Main.layoutManager.primaryMonitor;
        if (!monitor)
            return;
        this._monitor = monitor;
        this._root.set_position(monitor.x, monitor.y);
        this._root.set_size(monitor.width, OPEN.height + PAD);
        this._panel.set_size(OPEN.width, OPEN.height);
        this._apply(this._shape);
        this._fitCanvas(this._shape);
    }

    get _closedHeight() {
        return Math.max(28, Math.min(44, this._values.barHeight ?? 36));
    }

    /** What the island shows now, as a size. */
    _target() {
        if (this._isOpen)
            return {...OPEN, height: this._current?.height ?? OPEN.height, shoulder: 16};
        if (this._banner)
            return {width: this._banner[0], height: this._banner[1], radius: 26, shoulder: 14};
        if (this._levelId)
            return {...LEVEL, shoulder: SHOULDER};
        const height = this._closedHeight;
        if (this._kind === 'line' || this._kind === 'hidden')
            return {width: 120, height: this._kind === 'line' ? 5 : 2, radius: 2.5, shoulder: 0};
        const [, natural] = this._closed.get_preferred_width(-1);
        return {width: Math.max(150, Math.ceil(natural)), height, radius: height / 2, shoulder: SHOULDER};
    }

    _apply(shape) {
        this._shape = shape;
        const {width, height, radius, shoulder} = shape, middle = this._monitor.width / 2;
        const [cw, ch] = this._canvasSize ?? [0, 0];
        this._notch.setVector('area', [Math.max(1, cw), Math.max(1, ch)]);
        this._notch.setVector('shape', [width, height, Math.min(radius, width / 2, height), shoulder]);
        this._notch.setVector('shade', [this._kind === 'line' && !this._isOpen ? 0.12 : 0.34]);
        const reach = this._covered || this._full ? Math.max(REACH, width) : width;
        this._body.set_position(Math.round(middle - reach / 2), 0);
        this._body.set_size(Math.round(reach), Math.max(2, Math.round(height)));
        this._panel.set_position(Math.round((reach - OPEN.width) / 2), 0);
        const [, closed] = this._closed.get_preferred_width(-1);
        this._closed.height = this._closedHeight; // its width follows what it shows
        this._closed.set_position(Math.round((reach - closed) / 2), 0);
        this._level.set_size(LEVEL.width, LEVEL.height);
        this._level.set_position(Math.round((reach - LEVEL.width) / 2), 0);
    }

    /** The glass only as large as it has to be: at rest a small notch costs next to nothing to draw. */
    _fitCanvas({width, height}) {
        this._canvasSize = [2 * Math.ceil(width / 2) + 2 * PAD, Math.ceil(height) + PAD];
        this._canvas.set_size(...this._canvasSize);
        this._canvas.set_position(Math.round((this._monitor.width - this._canvasSize[0]) / 2), 0);
        this._apply(this._shape);
    }

    /** A full-screen app may draw straight to the screen; while the island is open over it, GNOME has to draw both. */
    _drawOver(on) {
        if (on === !!this._drawing)
            return;
        this._drawing = on;
        if (on)
            global.compositor.disable_unredirect();
        else
            global.compositor.enable_unredirect();
    }

    _sync() {
        if (!this._monitor)
            return;
        this._drawOver(this._isOpen);
        const open = this._isOpen, level = !open && !this._banner && !!this._levelId;
        const covered = this._kind === 'line' || this._kind === 'hidden';
        const target = this._target(), hidden = !open && !this._banner && !level && this._kind === 'hidden';
        fade(this._panel, open, open ? 220 : 90);
        fade(this._level, level);
        fade(this._closed, !open && !this._banner && !level && !covered);
        this._canvas.ease({opacity: hidden ? 0 : 255, duration: 160, mode: Clutter.AnimationMode.EASE_OUT_QUAD});
        const key = JSON.stringify(target);
        if (key === this._targetKey)
            return;
        this._targetKey = key;
        this._move?.stop();
        this._move = null;
        const from = this._shape;
        const duration = this._st.enable_animations && this._body.mapped ? MOVE_TIME * this._st.slow_down_factor : 0;
        if (duration < 1) {
            this._shape = target;
            this._fitCanvas(target);
            return;
        }
        this._fitCanvas({width: Math.max(from.width, target.width) * 1.05, height: Math.max(from.height, target.height) * 1.05});
        const move = new Clutter.Timeline({actor: this._root, duration});
        this._move = move;
        move.connect('new-frame', () => {
            const at = spring(move.get_progress());
            this._apply(Object.fromEntries(Object.keys(target).map(k => [k, Math.max(0, from[k] + (target[k] - from[k]) * at)])));
        });
        move.connect('completed', () => {
            if (this._move !== move)
                return;
            this._move = null;
            this._shape = target;
            this._fitCanvas(target);
        });
        move.start();
    }

    // -- open and close ----------------------------------------------------------------------------------------------

    /** `id`: the tab to show, otherwise the song's while one plays, or the last one. `keyboard`: opened with a key. */
    open(id = null, keyboard = false) {
        this._cancel('open', 'close');
        if (!this._tabs?.length || !this._root.visible)
            return;
        const wanted = [id, keyboard ? 'search' : null, this._song ? 'music' : null, this._last, 'calendar'].find(w => this._tabs.some(t => t.id === w));
        const was = this._isOpen;
        this._isOpen = true;
        this._byKey = keyboard;
        this.select(wanted ?? this._tabs[0].id, keyboard);
        if (!was)
            Main.messageTray._bannerBin.translation_y = OPEN.height;
        this._sync();
    }

    close() {
        this._cancel('open', 'close');
        if (!this._isOpen)
            return;
        this._isOpen = false;
        this._byKey = false;
        this._held = false;
        Main.messageTray._bannerBin.translation_y = 0;
        this._current?.hidden();
        if (this._hasFocus())
            global.stage.set_key_focus(null);
        this._sync();
    }

    toggle() {
        if (this._isOpen)
            this.close();
        else
            this.open(null, true);
    }

    select(id, focus = false) {
        const tab = this._tabs.find(t => t.id === id);
        if (!tab)
            return;
        if (tab !== this._current) {
            this._current?.hidden();
            if (this._current) {
                this._current.actor?.hide();
                this._current.dot.opacity = 0;
                this._current.button.remove_style_pseudo_class('checked');
            }
            this._current = tab;
        }
        this._last = id;
        tab.dot.opacity = 255;
        tab.button.add_style_pseudo_class('checked');
        try {
            if (!tab.actor) {
                tab.actor = tab.build();
                tab.actor.set({x_expand: true, y_expand: true});
                this._page.add_child(tab.actor);
            }
            tab.actor.show();
            tab.shown();
        } catch (error) {
            // One tab that fails must not take the clock and the others with it.
            logError(error, `desktop-studio: the island's ${id} tab failed`);
        }
        if (focus)
            (tab.entry ?? tab.button).grab_key_focus();
        if (this._isOpen)
            this._sync(); // the song's tab is lower than the others
    }

    /** Keeps it open while something outside belongs to it: files dragged over, a file dialog. */
    hold(on) {
        this._held = on;
        this._maybeClose();
    }

    _hasFocus() {
        const focus = global.stage.key_focus;
        return !!focus && this._body.contains(focus);
    }

    _hoverChanged() {
        if (this._body.hover) {
            this._cancel('close');
            this._byKey = false;
            if (!this._isOpen && this._values.open !== 'click')
                this._later('open', OPEN_DELAY, () => this._body.hover && !this._banner && this.open());
        } else {
            this._cancel('open');
            this._maybeClose();
        }
    }

    _maybeClose() {
        const typing = this._hasFocus() && global.stage.key_focus instanceof Clutter.Text;
        if (!this._isOpen || this._body.hover || this._held || typing || (this._byKey && this._hasFocus())) {
            this._cancel('close');
            return;
        }
        this._later('close', CLOSE_DELAY, () => this.close());
    }

    // -- the closed island -------------------------------------------------------------------------------------------

    _watchPlayer(player) {
        player.disconnectObject(this);
        player.connectObject('changed', () => this._syncSong(), this);
        this._syncSong();
    }

    _syncSong() {
        this._song = playing(this._media);
        const artist = this._song?.trackArtists?.[0];
        this._title.text = this._song ? artist ? `${this._song.trackTitle} · ${artist}` : this._song.trackTitle : '';
        if (this._song?.trackCoverUrl !== this._coverUrl) {
            this._coverUrl = this._song?.trackCoverUrl;
            this._cover.show_cover(this._coverUrl);
        }
        this._syncClosed();
    }

    _tick() {
        [this._time.text, this._dateText] = clockTexts(this._interface, '%a %-d %b');
        this._syncClosed();
        this._tabs?.forEach(tab => tab.minute?.());
    }

    _syncClosed() {
        const song = this._values.song !== false && !!this._song;
        this._kind = closedKind({idle: this._values.idle, covered: this._covered, full: this._full, song, timer: timer.left > 0});
        this._cover.visible = this._title.visible = this._kind === 'song';
        this._bell.visible = this._count.visible = this._kind === 'timer';
        this._date.visible = this._kind === 'clock';
        this._date.text = this._dateText ?? '';
        this._badge.visible = this._fresh.size > 0;
        this._badge.text = `${this._fresh.size}`;
        this._sync();
    }

    _windowsChanged() {
        this._later('windows', 120, () => {
            const m = this._monitor;
            if (!m)
                return;
            const strip = {x: m.x + m.width / 2 - 90, y: m.y, width: 180, height: this._closedHeight};
            const workspace = global.workspace_manager.get_active_workspace();
            const covered = global.get_window_actors().some(({meta_window: w}) => isAppWindow(w) && !w.minimized &&
                w.located_on_workspace(workspace) && rectsIntersect(w.get_frame_rect(), strip));
            const full = m.inFullscreen;
            if (covered !== this._covered || full !== this._full) {
                this._covered = covered;
                this._full = full;
                this._apply(this._shape); // the reach can change while the shape stays
                this._syncClosed();
            }
        });
    }

    // -- the timer ---------------------------------------------------------------------------------------------------

    get timerLeft() {
        return timer.left;
    }

    startTimer(minutes) {
        timer.start(minutes);
    }

    stopTimer() {
        timer.stop();
    }

    _timerChanged() {
        this._count.text = clockText(timer.left);
        if (!timer.left !== (this._kind !== 'timer'))
            this._syncClosed();
        this._current?.second?.();
    }

    // -- GNOME's banners and levels inside it ------------------------------------------------------------------------

    _watchBanners() {
        const island = this, tray = Main.messageTray;
        this._injections = new InjectionManager();
        this._trayPlace = tray.get_constraints().find(c => 'work_area' in c) ?? null;
        this._injections.overrideMethod(tray, '_showNotification', original => function (...args) {
            const inside = island._takesBanners();
            // Inside, it starts at the screen's edge; otherwise below the bar, as GNOME places it.
            if (island._trayPlace)
                island._trayPlace.work_area = !inside && Main.layoutManager.panelBox.visible;
            original.apply(this, args);
            if (inside && this._banner)
                island._bannerShown(this._banner);
        });
        this._injections.overrideMethod(tray, '_hideNotification', original => function (...args) {
            original.apply(this, args);
            island._bannerGone();
        });
        const osd = Main.osdWindowManager;
        if (osd._showOsdWindow) {
            this._injections.overrideMethod(osd, '_showOsdWindow', original => function (monitor, gicon, text, level, most) {
                if (monitor !== Main.layoutManager.primaryIndex || !island._showLevel(gicon, text, level, most))
                    original.call(this, monitor, gicon, text, level, most);
            });
        }
        tray.connectObject(
            'source-added', (_t, source) => this._watchSource(source),
            'source-removed', () => this._countFresh(), this);
        for (const source of tray.getSources())
            this._watchSource(source, false);
    }

    _takesBanners() {
        return this._values.popups !== false && this._root.visible && !this._full && !this._isOpen && !!this._trayPlace &&
            Main.messageTray.bannerAlignment === Clutter.ActorAlign.CENTER;
    }

    _bannerShown(banner) {
        banner.add_style_class_name('sm-isl-banner');
        const bin = Main.messageTray._bannerBin;
        const follow = () => {
            const [, width] = bin.get_preferred_width(-1), [, height] = bin.get_preferred_height(width);
            this._banner = [Math.ceil(width) + 8, Math.ceil(height) + 6];
            this._sync();
        };
        this._bannerActor = banner;
        // It grows when pointed at. The size is read after the layout that this belongs to.
        banner.connectObject('notify::height', () => this._later('banner', 0, () => this._bannerActor === banner && follow()),
            'destroy', () => this._bannerActor === banner && this._bannerGone(), this);
        follow();
    }

    _bannerGone() {
        this._bannerActor = null;
        this._banner = null;
        this._sync();
    }

    _showLevel(gicon, text, level, most) {
        if (this._values.popups === false || !this._root.visible || this._full || this._isOpen || this._banner || !gicon)
            return false;
        this._levelIcon.gicon = gicon;
        this._levelLabel.text = text ?? '';
        this._levelLabel.visible = !!text;
        this._levelBar.visible = level !== null && level !== undefined;
        if (this._levelBar.visible) {
            this._levelBar.maximum_value = most > 0 ? most : 1;
            this._levelBar.value = level;
        }
        this._levelId = true;
        this._later('level', LEVEL_TIME, () => {
            this._levelId = false;
            this._sync();
        });
        this._sync();
        return true;
    }

    _watchSource(source, count = true) {
        source.connectObject(
            'notification-added', (_s, n) => {
                this._fresh.add(n);
                this._countFresh();
            },
            'notification-removed', (_s, n) => {
                this._fresh.delete(n);
                this._countFresh();
            }, this);
        if (count)
            source.notifications.forEach(n => this._fresh.add(n));
        this._countFresh();
    }

    _countFresh() {
        const there = new Set(Main.messageTray.getSources().flatMap(s => s.notifications));
        for (const n of this._fresh) {
            if (!there.has(n))
                this._fresh.delete(n);
        }
        this._syncClosed();
        this._current?.notificationsChanged?.();
    }

    /** The notifications were looked at: the count on the closed island goes. */
    seen() {
        this._fresh.clear();
        this._syncClosed();
    }

    // -- files dragged onto it ---------------------------------------------------------------------------------------

    /**
     * The shell gets no events of a drag between apps, but it can see that one goes on and what it carries. So the
     * pointer is looked at while files are being dragged, and only then.
     */
    _watchDrags() {
        this._selection = global.display.get_selection();
        const DND = Meta.SelectionType.SELECTION_DND;
        this._selection.connectObject('owner-changed', (_s, type, source) => {
            if (type !== DND)
                return;
            this._cancel('drag');
            if (source && this._tabs?.some(t => t.id === 'shelf') && this._selection.get_mimetypes(DND).includes('text/uri-list')) {
                this._dragged = null;
                this._sources.set('drag', GLib.timeout_add(GLib.PRIORITY_DEFAULT, 60, () => this._dragMoved()));
            } else if (!source && this._dragOver) {
                this._dragOver = false;
                if (this._under(global.get_pointer()) && this._dragged?.length)
                    this._tabs.find(t => t.id === 'shelf').add(this._dragged);
                this._dragged = null;
                this.hold(false);
            }
        }, this);
    }

    _under([x, y], slack = 0) {
        const [bx, by] = this._body.get_transformed_position(), [w, h] = this._body.get_size();
        return x >= bx - slack && x < bx + w + slack && y >= by && y < by + h + slack;
    }

    _dragMoved() {
        const over = this._root.visible && this._under(global.get_pointer(), this._isOpen ? 0 : 14);
        if (over && !this._dragOver) {
            this._dragOver = true;
            this._held = true;
            this.open('shelf');
            if (!this._dragged) {
                this._dragged = [];
                const out = Gio.MemoryOutputStream.new_resizable();
                this._selection.transfer_async(Meta.SelectionType.SELECTION_DND, 'text/uri-list', 1 << 20, out, null, (selection, result) => {
                    try {
                        selection.transfer_finish(result);
                        out.close(null);
                        this._dragged = new TextDecoder().decode(out.steal_as_bytes().toArray()).split(/\r?\n/).filter(l => /^file:\/\//.test(l));
                    } catch (error) {
                        console.warn(`simple-manager: the dragged files could not be read: ${error.message}`);
                    }
                });
            }
        } else if (!over && this._dragOver) {
            this._dragOver = false;
            this.hold(false);
        }
        return GLib.SOURCE_CONTINUE;
    }

    // -- timeouts ----------------------------------------------------------------------------------------------------

    _later(name, delay, act) {
        this._cancel(name);
        this._sources.set(name, GLib.timeout_add(GLib.PRIORITY_DEFAULT, delay, () => {
            this._sources.delete(name);
            act();
            return GLib.SOURCE_REMOVE;
        }));
    }

    _cancel(...names) {
        for (const name of names) {
            if (this._sources.has(name))
                GLib.source_remove(this._sources.get(name));
            this._sources.delete(name);
        }
    }

    destroy() {
        this._isOpen = false;
        this._drawOver(false);
        this._cancel(...this._sources.keys());
        this._move?.stop();
        this._move = null;
        this._injections.clear();
        const tray = Main.messageTray;
        tray._bannerBin.translation_y = 0;
        tray._banner?.remove_style_class_name('sm-isl-banner');
        tray._banner?.disconnectObject(this);
        if (this._trayPlace)
            this._trayPlace.work_area = Main.layoutManager.panelBox.visible;
        for (const source of tray.getSources())
            source.disconnectObject(this);
        this._media?.disconnectObject(this);
        for (const player of this._media?.players ?? [])
            player.disconnectObject(this);
        for (const object of [tray, this._selection, this._st, this._wall, this._interface, Main.layoutManager, Main.overview, global.stage,
            global.display, global.window_manager, global.workspace_manager])
            object.disconnectObject(this);
        if (this._hasFocus())
            global.stage.set_key_focus(null);
        const tabs = this._tabs;
        this._tabs = null;
        this._current = null;
        tabs?.forEach(tab => tab.destroy());
        timer.changed = null;
        if (!Main.sessionMode.isLocked)
            timer.stop();
        Main.ctrlAltTabManager.removeGroup(this._body);
        global.focus_manager.remove_group(this._body);
        Main.layoutManager.removeChrome(this._root);
        this._root.destroy();
        if (this._clock) {
            this._clock.menu.container.opacity = 255;
            this._clock.menu.reactive = this._clock.reactive;
            this._clock.menu.can_focus = this._clock.focus;
        }
    }
}

/** The timer outlives the island, which is gone while the screen is locked: it still rings then. */
const timer = {
    changed: null,

    get left() {
        return this._end ? Math.max(0, (this._end - GLib.get_monotonic_time()) / 1e6) : 0;
    },

    start(minutes) {
        this.stop();
        this._end = GLib.get_monotonic_time() + minutes * 60e6;
        this._source = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 1000, () => {
            if (this.left > 0) {
                this.changed?.();
                return GLib.SOURCE_CONTINUE;
            }
            this._source = 0;
            this.stop();
            global.display.get_sound_player().play_from_theme('complete', 'Timer', null);
            Main.notify('Timer', `${minutes} minutes are over.`);
            return GLib.SOURCE_REMOVE;
        });
        this.changed?.();
    },

    stop() {
        if (this._source)
            GLib.source_remove(this._source);
        this._source = this._end = 0;
        this.changed?.();
    },
};

function fade(actor, shown, duration = 140) {
    if (shown === actor._smShown)
        return;
    actor._smShown = shown;
    if (shown)
        actor.show();
    actor.ease({opacity: shown ? 255 : 0, duration, mode: Clutter.AnimationMode.EASE_OUT_QUAD, onComplete: () => {
        if (!shown)
            actor.hide();
    }});
}

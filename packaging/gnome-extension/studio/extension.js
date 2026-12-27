import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Meta from 'gi://Meta';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import {Extension} from 'resource:///org/gnome/shell/extensions/extension.js';

import {EditMode} from './editMode.js';
import {DesktopBridge} from './desktopBridge.js';
import {DesktopSettings} from './desktopSettings.js';
import {WindowAnimations} from './smFeatures/animations.js';
import {BackgroundEffects} from './smFeatures/background.js';
import {CastButton} from './smFeatures/cast.js';
import {ClipboardFocus} from './smFeatures/clipboard.js';
import {Gestures} from './smFeatures/gestures.js';
import {Keybindings} from './smFeatures/keybindings.js';
import {NotificationStyle} from './smFeatures/notifications.js';
import {Scratchpad} from './smFeatures/scratchpad.js';
import {Snapping} from './smFeatures/snap.js';
import {Tiling} from './smFeatures/tiling.js';
import {TopBarExtras} from './smFeatures/topBar.js';
import {WindowEffects} from './smFeatures/windowEffects.js';
import {WindowRules} from './smFeatures/windowRules.js';
import {WidgetGrid, WorkspaceWrap} from './smFeatures/workspaces.js';
import {PanelController} from './panelController.js';
import {
    migrateMonitorChoices, monitorForEntry, preferredMonitor, settlePosition,
    workAreaForEntry,
} from './geometry.js';
import {avoidOverlap, displayPlacement} from './layoutLogic.js';
import {CONFIG_PATH, STATE_DIR, isOwnWrite, readJson, resolvePaths, watchJson, writeJson} from './store.js';
import {glassColor, readableAccent} from './chromeLogic.js';
import {TerminalHost} from './terminalHost.js';
import {systemIsDark} from './themeLogic.js';
import {newsOptions, rectanglesOverlap, widgetLayer} from './widgetLogic.js';

import {DesktopWidget} from './smWidgets/base.js';
import {CalendarWidget} from './smWidgets/calendar.js';
import {ClockWidget} from './smWidgets/clock.js';
import {NewsWidget} from './smWidgets/news.js';
import {RemindersWidget} from './smWidgets/reminders.js';
import {StocksWidget} from './smWidgets/stocks.js';
import {SystemWidget} from './smWidgets/system.js';
import {TodosWidget} from './smWidgets/todos.js';
import {WeatherWidget} from './smWidgets/weather.js';

const WIDGET_CLASSES = {
    clock: ClockWidget,
    weather: WeatherWidget,
    stocks: StocksWidget,
    calendar: CalendarWidget,
    news: NewsWidget,
    reminders: RemindersWidget,
    todos: TodosWidget,
    system: SystemWidget,
    // An empty card: the terminal window (terminalHost.js) sits over it.
    terminal: DesktopWidget,
};

/** Which provider each widget type renders. Mirrors config.WIDGET_TYPES. */
const WIDGET_PROVIDER = {
    clock: null,
    weather: 'weather',
    stocks: 'stocks',
    calendar: 'calendar',
    news: 'news',
    reminders: 'reminders',
    todos: 'todos',
    system: 'system',
    terminal: null,
};

const DEFAULT_STYLE = {
    opacity: 0.58,
    corner_radius: 24,
    accent: '#0a84ff',
    font_scale: 1.0,
    theme_mode: 'system',
    colorful_accents: true,
    blur_radius: 24,
};

const LIGHT_GLASS = {
    background: '#f8fbff',
    text_color: '#172033',
    glass_highlight: '#ffffff',
    dark: false,
};

const DARK_GLASS = {
    background: '#18202c',
    text_color: '#f7faff',
    glass_highlight: '#ffffff',
    dark: true,
};

const WIDGET_ACCENTS = {
    clock: '#bf5af2',
    weather: '#32ade6',
    stocks: '#0a84ff',
    calendar: '#ff9f0a',
    reminders: '#ff375f',
    todos: '#5e5ce6',
    news: '#af52de',
    system: '#30d158',
    terminal: '#64d2ff',
};

// Long enough to coalesce a burst of writes from the settings app, short
// enough that a change still feels immediate.
const REBUILD_DELAY_MS = 400;
const SAVE_DELAY_MS = 300;

export default class DesktopStudioExtension extends Extension {
    enable() {
        resolvePaths();
        this._sessionActive = false;
        this._sessionStartId = 0;
        this._wasLocked = false;
        this._disabling = false;
        this._interfaceSettings = new Gio.Settings({
            schema_id: 'org.gnome.desktop.interface',
        });
        // The panel controller outlives the lock screen (metadata lists the
        // unlock-dialog session mode): tearing it down at every lock would
        // toggle the bar's strut and resize every window behind the shield.
        this._panelController = new PanelController(this.uuid);
        // Also outlives the lock screen, so the shells in the terminal
        // widgets keep running behind it. Created before the feature modules
        // so it claims its windows before they see them.
        this._terminals = new TerminalHost(id => this._terminalStatus(id));
        this._interfaceSettings.connectObject(
            'changed::color-scheme', () => {
                this._syncShellTheme();
                if (!this._sessionActive)
                    return;
                if (this._editMode)
                    this._rebuildPending = true;
                else
                    this._scheduleRebuild();
            }, this);
        this._syncShellTheme();
        Main.sessionMode.connectObject('updated', () => this._syncSessionMode(), this);
        this._syncSessionMode();
    }

    disable() {
        Main.sessionMode.disconnectObject(this);
        this._cancelSessionStart();
        this._stopSession();
        this._interfaceSettings?.disconnectObject(this);
        this._interfaceSettings = null;
        this._clearShellTheme();
        this._terminals?.destroy();
        this._terminals = null;
        this._panelController?.destroy();
        this._panelController = null;
    }

    /**
     * Everything but the panel controller runs only in the user session.
     *
     * The lock screen gets no desktop cards, no edit mode and no
     * D-Bus bridge: nothing interactive or personal belongs on it.
     */
    _syncSessionMode() {
        const locked = !!Main.sessionMode.isLocked;
        this._panelController?.setLocked(locked);
        this._cancelSessionStart();
        if (locked) {
            this._stopSession();
        } else if (this._wasLocked) {
            // Shell is still leaving the lock screen when it emits 'updated';
            // cards built now join a stage that has not been laid out yet.
            this._sessionStartId = GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
                this._sessionStartId = 0;
                this._startSession();
                return GLib.SOURCE_REMOVE;
            });
        } else {
            this._startSession();
        }
        this._wasLocked = locked;
    }

    _cancelSessionStart() {
        if (this._sessionStartId) {
            GLib.source_remove(this._sessionStartId);
            this._sessionStartId = 0;
        }
    }

    _startSession() {
        if (this._sessionActive)
            return;
        this._sessionActive = true;
        this._widgets = [];
        this._stateMonitors = new Map();
        this._configMonitor = null;
        this._builtConfig = null;
        this._rebuildId = 0;
        this._saveId = 0;
        this._pendingGeometry = new Map();
        this._editMode = null;
        this._rebuildPending = false;
        this._fingerprint = null;
        this._chromeFingerprint = null;
        this._disabling = false;
        this._interactionId = 0;
        this._windowActors = new Map();
        this._pendingWindows = new Set();
        this._desktopSettings = new DesktopSettings(this._featureSpecs());
        this._desktopBridge = new DesktopBridge(() => ({
            version: this.metadata.version,
            modules: this._featureSpecs().map(spec => spec.name),
            active: this._desktopSettings?.active ?? [],
            failed: this._desktopSettings?.failed ?? [],
        }));

        this._watchConfig();
        this._setupInteractionTracking();
        this._build();

        // Widgets are positioned per monitor, so plugging in the HDMI output
        // (or unplugging it) has to re-place every one of them or they end up
        // stranded off-screen.
        Main.layoutManager.connectObject(
            'monitors-changed', () => {
                this._onConfigChanged(true);
                this._positionAll();
            }, this);
    }

    _stopSession() {
        if (!this._sessionActive)
            return;
        this._sessionActive = false;
        // Set before anything else: closing edit mode calls back into
        // _onEditDone(), which would otherwise schedule a rebuild that fires
        // after the session is gone.
        this._disabling = true;
        Main.layoutManager.disconnectObject(this);
        global.display.disconnectObject(this);
        global.workspace_manager.disconnectObject(this);
        global.window_group.disconnectObject(this);
        Main.overview.disconnectObject(this);
        for (const record of this._windowActors.values())
            this._untrackWindow(record);
        for (const window of this._pendingWindows)
            window.disconnectObject(this);
        this._pendingWindows.clear();

        // Leaving edit mode first returns the cards to the desktop, so
        // _destroyWidgets() finds them where it expects them.
        this._editMode?.close();
        this._editMode = null;

        // A drag that ended in the last few hundred milliseconds still has its
        // position sitting in a pending write.
        if (this._saveId) {
            GLib.source_remove(this._saveId);
            this._saveId = 0;
            this._flushGeometry();
        }
        if (this._rebuildId) {
            GLib.source_remove(this._rebuildId);
            this._rebuildId = 0;
        }
        if (this._interactionId) {
            global.compositor.get_laters().remove(this._interactionId);
            this._interactionId = 0;
        }

        this._desktopBridge?.destroy();
        this._desktopBridge = null;
        this._desktopSettings?.destroy();
        this._desktopSettings = null;

        this._configMonitor?.cancel();
        this._configMonitor = null;

        for (const monitor of this._stateMonitors.values())
            monitor.cancel();
        this._stateMonitors.clear();

        this._destroyWidgets();
    }

    /**
     * The customization modules, each fed its groups of desktop.json. They
     * exist only in the user session: none of them runs on the lock screen.
     */
    _featureSpecs() {
        return [
            {name: 'notifications', groups: ['notifications'], create: () => new NotificationStyle()},
            {name: 'background', groups: ['wallpaper'], create: () => new BackgroundEffects()},
            {name: 'top-bar', groups: ['top_bar', 'look', 'island', 'dock'], create: () => new TopBarExtras(this._panelController)},
            {name: 'widget-look', groups: ['look'], create: () => new WidgetLook(look => {
                this._widgetLook = look;
                // The first time is before the widgets are built, the last is while they are taken away.
                if (this._builtConfig && !this._disabling)
                    this._editMode ? this._rebuildPending = true : this._scheduleRebuild();
            })},
            {name: 'cast', groups: ['cast'], create: () => new CastButton()},
            {name: 'animations', groups: ['animations'], create: () => new WindowAnimations()},
            {name: 'window-effects', groups: ['windows', 'rules'], create: () => new WindowEffects()},
            {name: 'window-rules', groups: ['rules'], create: () => new WindowRules()},
            {name: 'workspaces', groups: ['workspaces'], create: () => new WorkspaceWrap()},
            {name: 'widget-grid', groups: ['desktop'], create: () => new WidgetGrid()},
            {name: 'icon-spacing', groups: ['desktop'], create: () => ({
                update: ({desktop}) => this._panelController?.iconSpacing.set(desktop.icon_spacing),
                destroy() {}, // the icons stay as they are behind the lock screen
            })},
            {name: 'tiling', groups: ['tiling', 'rules'], create: () => new Tiling()},
            // Snapping takes tiled windows out of tiling (Simple Manager, local change).
            {name: 'snap', groups: ['snap', 'tiling'], create: () =>
                new Snapping(() => this._desktopSettings?.module('tiling') ?? null)},
            {name: 'scratchpad', groups: [], create: () => new Scratchpad()},
            {name: 'clipboard', groups: [], create: () => new ClipboardFocus()},
            {name: 'gestures', groups: ['gestures'], create: () => new Gestures(this._featureContext())},
            {name: 'keybindings', groups: [], create: () =>
                new Keybindings(this.getSettings(), this._featureContext())},
        ];
    }

    /** What shortcuts and gestures act on. */
    _featureContext() {
        return {
            tiling: () => this._desktopSettings?.module('tiling') ?? null,
            snap: () => this._desktopSettings?.module('snap') ?? null,
            scratchpad: () => this._desktopSettings?.module('scratchpad') ?? null,
            panel: () => this._panelController,
            island: () => this._desktopSettings?.module('top-bar')?.island ?? null,
        };
    }

    // -- construction ------------------------------------------------------

    _build() {
        const config = this._readWidgetConfig() ?? {widgets: [], style: {}};
        this._fingerprint = widgetFingerprint(config);
        this._builtConfig = config;
        this._chromeFingerprint = chromeFingerprint(config);
        this._syncShellTheme(config);
        const baseStyle = {...resolveStyle(config.style ?? {}, this._interfaceSettings), ...this._widgetLook};

        for (const entry of config.widgets ?? []) {
            if (entry.enabled === false)
                continue;
            const WidgetClass = WIDGET_CLASSES[entry.type];
            if (!WidgetClass)
                continue;

            const widgetStyle = {...baseStyle};
            if (baseStyle.colorful_accents)
                widgetStyle.accent = WIDGET_ACCENTS[entry.type] ?? baseStyle.accent;
            Object.assign(widgetStyle, entry.style ?? {});
            const widget = new WidgetClass(entry, widgetStyle);
            if (entry.type === 'news')
                widget.setNewsFilter(newsOptions(config));
            widget.connect('geometry-changed', (_w, x, y, width, height) => {
                // In edit mode the overlay snaps the result first and saves
                // it itself, so this would only write an unsnapped duplicate.
                if (this._editMode)
                    return;
                this._settleAndSave(widget, entry, x, y, width, height);
            });

            const record = {widget, entry, layer: null};
            this._widgets.push(record);
            this._setWidgetLayer(record, 'background');

            const provider = WIDGET_PROVIDER[entry.type];
            if (provider)
                this._watchState(provider);
        }

        this._terminals.sync((config.widgets ?? [])
            .filter(entry => entry.type === 'terminal' && entry.enabled !== false)
            .map(entry => ({id: entry.id,
                theme: entry.style?.theme_mode ?? config.style?.theme_mode ?? 'system'})));
        for (const {widget, entry} of this._widgets) {
            if (entry.type === 'terminal')
                this._terminals.bindWidget(entry.id, widget);
        }

        this._positionAll();
        this._updateInteractionLayers();
        this._refreshAll();

        if (config.edit_layout)
            this._enterEditMode();
    }

    /**
     * Put an actor on the desktop.
     *
     * _backgroundGroup is the layer between the wallpaper and the windows, so
     * a widget added there behaves like part of the desktop -- visible when
     * windows are moved aside, never floating over them. It is a private
     * field of the layout manager, but it is the only way to reach that layer
     * and is what every mature desktop-widget extension uses.
     *
     * Interactive cards move into regular chrome only while their rectangle is
     * clear. Shell 50 no longer builds an input region for trackChrome(), so a
     * reactive actor left inside _backgroundGroup cannot receive pointer input.
     * Moving a covered card back here keeps it visually behind applications.
     */
    _setWidgetLayer(record, layer) {
        if (record.layer === layer && record.widget.get_parent())
            return;
        if (layer === 'background')
            record.widget.clearDesktopInteraction();
        this._removeFromDesktop(record.widget);
        if (layer === 'chrome') {
            Main.layoutManager.addChrome(record.widget);
            // Keep desktop interactions below Shell's transient overlay plane.
            // Dash-to-Dock labels and popup menus are uiGroup children and
            // must remain above a temporarily interactive desktop card.
            const uiGroup = Main.uiGroup ?? Main.layoutManager.uiGroup;
            const panelBox = Main.layoutManager.panelBox;
            if (record.widget.get_parent() === uiGroup &&
                panelBox?.get_parent() === uiGroup)
                uiGroup.set_child_below_sibling(record.widget, panelBox);
        } else {
            Main.layoutManager._backgroundGroup.add_child(record.widget);
        }
        record.widget.show();
        record.layer = layer;
    }

    _syncShellTheme(config = null) {
        const uiGroup = Main.uiGroup ?? Main.layoutManager.uiGroup;
        if (!uiGroup)
            return;
        const colorScheme = this._interfaceSettings?.get_string('color-scheme');
        const dark = systemIsDark(colorScheme, Main.getStyleVariant?.());
        uiGroup.remove_style_class_name(dark ? 'df-shell-light' : 'df-shell-dark');
        uiGroup.add_style_class_name(dark ? 'df-shell-dark' : 'df-shell-light');
        const current = config ?? readJson(CONFIG_PATH) ?? {};
        this._panelController?.apply(current.chrome ?? {}, dark);
    }

    _clearShellTheme() {
        const uiGroup = Main.uiGroup ?? Main.layoutManager.uiGroup;
        uiGroup?.remove_style_class_name('df-shell-light');
        uiGroup?.remove_style_class_name('df-shell-dark');
    }

    _removeFromDesktop(widget) {
        const parent = widget.get_parent();
        if (!parent)
            return;
        if (parent === Main.layoutManager.uiGroup)
            Main.layoutManager.removeChrome(widget);
        else
            parent.remove_child(widget);
    }

    _destroyWidgets() {
        for (const record of this._widgets ?? []) {
            const {widget} = record;
            if (record.entry.type === 'terminal')
                this._terminals.unbindWidget(record.entry.id);
            widget.clearDesktopInteraction();
            this._removeFromDesktop(widget);
            record.layer = null;
            widget.destroy();
        }
        this._widgets = [];
    }

    _positionAll() {
        const placements = [];
        for (const {entry, widget} of this._widgets) {
            const preferred = preferredMonitor(entry);
            const monitor = preferred ?? Main.layoutManager.primaryMonitor;
            const bounds = workAreaForEntry(entry);
            if (!monitor || !bounds || bounds.width <= 0 || bounds.height <= 0)
                continue;
            const card = displayPlacement(entry, monitor, bounds, !preferred);
            placements.push({entry, widget, card, bounds, monitor});
        }
        // Reserve all undisturbed cards first, including intentional overlaps.
        placements.sort((a, b) => Number(a.card.displaced) - Number(b.card.displaced));
        const occupied = new Map();
        for (const {entry, widget, card, bounds, monitor} of placements) {
            const peers = occupied.get(monitor) ?? [];
            const rect = card.displaced ? avoidOverlap(card, bounds, peers) : card;
            peers.push(rect);
            occupied.set(monitor, peers);
            widget.set_size(rect.width, rect.height);
            widget.set_position(rect.x, rect.y);
            if (entry.type === 'terminal')
                this._terminals.place(entry.id, rect);
        }
        this._queueInteractionUpdate();
    }

    // -- desktop-only interaction -----------------------------------------

    _setupInteractionTracking() {
        global.display.connectObject(
            'window-created', (_display, window) => {
                // A newly-created window may not have an allocated actor yet.
                // Put every interactive card somewhere unquestionably safe
                // until the before-redraw pass can inspect the live actor list.
                this._pendingWindows.add(window);
                window.connectObject('unmanaged', () => {
                    this._pendingWindows.delete(window);
                    this._queueInteractionUpdate();
                }, this);
                this._demoteInteractiveWidgets();
                this._syncWindowActors();
            },
            'restacked', () => {
                this._syncWindowActors();
                this._queueInteractionUpdate();
            },
            'in-fullscreen-changed', () => {
                this._demoteInteractiveWidgets();
                this._queueInteractionUpdate();
            },
            'workareas-changed', () => this._positionAll(), this);
        global.workspace_manager.connectObject(
            'active-workspace-changed', () => {
                this._demoteInteractiveWidgets();
                this._positionAll();
                this._syncWindowActors();
            }, this);
        Main.overview.connectObject(
            'showing', () => {
                this._demoteInteractiveWidgets();
                this._queueInteractionUpdate();
            },
            'hidden', () => this._queueInteractionUpdate(), this);
        this._syncWindowActors();
    }

    _syncWindowActors() {
        if (this._disabling)
            return;
        const actors = new Set(global.get_window_actors());
        for (const record of this._windowActors.values()) {
            if (!actors.has(record.actor))
                this._untrackWindow(record);
        }
        for (const actor of actors) {
            if (this._windowActors.has(actor))
                continue;
            const metaWindow = actor.meta_window;
            this._pendingWindows.delete(metaWindow);
            const record = {actor, window: metaWindow};
            this._windowActors.set(actor, record);
            actor.connectObject(
                'destroy', () => {
                    this._untrackWindow(record);
                    this._queueInteractionUpdate();
                },
                'notify::allocation', () => this._queueInteractionUpdate(),
                'notify::visible', () => this._queueInteractionUpdate(),
                'notify::x', () => this._queueInteractionUpdate(),
                'notify::y', () => this._queueInteractionUpdate(),
                'notify::width', () => this._queueInteractionUpdate(),
                'notify::height', () => this._queueInteractionUpdate(), this);
            metaWindow?.connectObject(
                'notify::minimized', () => this._queueInteractionUpdate(),
                'notify::fullscreen', () => this._queueInteractionUpdate(),
                'position-changed', () => this._queueInteractionUpdate(),
                'size-changed', () => this._queueInteractionUpdate(),
                'workspace-changed', () => this._queueInteractionUpdate(),
                'unmanaged', () => {
                    this._pendingWindows.delete(metaWindow);
                    metaWindow.disconnectObject(this);
                    record.window = null;
                    this._queueInteractionUpdate();
                }, this);
        }
        this._queueInteractionUpdate();
    }

    _untrackWindow(record) {
        if (!this._windowActors.delete(record.actor))
            return;
        record.actor.disconnectObject(this);
        // Never read actor.meta_window here: the destroy signal may already
        // have disposed the window. Unmanaged cleared our saved reference.
        record.window?.disconnectObject(this);
        this._pendingWindows.delete(record.window);
        record.window = null;
    }

    _queueInteractionUpdate() {
        if (this._interactionId || this._disabling)
            return;
        // Nothing to move between layers: skip the per-frame work while
        // windows are dragged.
        if (!this._editMode && !this._widgets.some(record =>
            record.widget.interactive || record.layer === 'chrome'))
            return;
        const laters = global.compositor.get_laters();
        this._interactionId = laters.add(Meta.LaterType.BEFORE_REDRAW, () => {
            this._interactionId = 0;
            this._updateInteractionLayers();
            return GLib.SOURCE_REMOVE;
        });
    }

    _demoteInteractiveWidgets() {
        if (this._editMode || this._disabling)
            return;
        for (const record of this._widgets) {
            if (record.widget.interactive)
                this._setWidgetLayer(record, 'background');
        }
    }

    _updateInteractionLayers() {
        if (this._editMode || this._disabling)
            return;
        for (const record of this._widgets) {
            const interactive = record.widget.interactive;
            const layer = widgetLayer(interactive, interactive && this._widgetIsCovered(record));
            this._setWidgetLayer(record, layer);
        }
    }

    _widgetIsCovered(record) {
        if (Main.overview.visible)
            return true;
        const {widget, entry} = record;
        const monitor = monitorForEntry(entry);
        if (monitor?.inFullscreen)
            return true;
        const [x, y] = widget.get_position();
        const [width, height] = widget.get_size();
        const widgetRect = {x, y, width, height};
        const active = global.workspace_manager.get_active_workspace();
        const actors = global.get_window_actors();
        for (const actor of actors)
            this._pendingWindows.delete(actor.meta_window);
        if (this._pendingWindows.size)
            return true;

        // Do not trust the signal-maintained cache for correctness. In
        // particular, newly-created Wayland actors can arrive between the
        // window-created and restacked signals. The live list is the source of
        // truth; the cache exists only to subscribe to geometry changes.
        for (const actor of actors) {
            const window = actor.meta_window;
            if (!window || window.minimized)
                continue;
            const type = window.get_window_type();
            if (type === Meta.WindowType.DESKTOP || type === Meta.WindowType.DOCK)
                continue;
            if (!window.is_on_all_workspaces()) {
                const workspace = window.get_workspace();
                if (!workspace || workspace.index() !== active.index())
                    continue;
            }
            if (!window.showing_on_its_workspace())
                continue;
            const frame = window.get_frame_rect();
            if (rectanglesOverlap(widgetRect, frame))
                return true;
        }
        return false;
    }

    // -- edit mode ---------------------------------------------------------

    _enterEditMode() {
        if (this._editMode)
            return;
        // Edit mode pushes its own modal grab; a card still holding the
        // keyboard would sit underneath it with its typing cue stuck on.
        for (const {widget} of this._widgets)
            widget.clearDesktopInteraction();
        this._terminals.setEditing(true);
        this._editMode = new EditMode({
            // Simple Manager (local change): a locked card keeps its place
            entries: this._widgets.filter(record => !record.entry.locked),
            onDetach: widget => {
                const record = this._widgets.find(item => item.widget === widget);
                if (record) {
                    this._removeFromDesktop(widget);
                    record.layer = null;
                }
            },
            onGeometry: (entry, x, y, width, height) =>
                this._saveGeometry(entry, x, y, width, height),
            onDone: () => this._onEditDone(),
        });
        this._editMode.open();
    }

    _onEditDone() {
        this._editMode = null;

        // The overlay handed the cards back unparented; put them where they
        // normally live and re-apply the layout they now have.
        for (const record of this._widgets)
            this._setWidgetLayer(record, 'background');
        this._positionAll();
        this._terminals.setEditing(false);
        this._updateInteractionLayers();

        if (this._disabling)
            return;

        this._writeConfig(config => {
            config.edit_layout = false;
        });

        if (this._rebuildPending) {
            this._rebuildPending = false;
            this._scheduleRebuild();
        }
    }

    // -- data --------------------------------------------------------------

    _watchState(provider) {
        if (this._stateMonitors.has(provider))
            return;
        let monitor;
        try {
            monitor = watchJson(GLib.build_filenamev([STATE_DIR, `${provider}.json`]),
                () => this._refreshProvider(provider));
        } catch {
            return;
        }
        this._stateMonitors.set(provider, monitor);
    }

    _refreshAll() {
        for (const provider of new Set(Object.values(WIDGET_PROVIDER).filter(p => p)))
            this._refreshProvider(provider);
        // Providerless widgets (the clock) still need one update to leave the
        // "waiting for the daemon" state they start in.
        for (const {widget, entry} of this._widgets) {
            if (!WIDGET_PROVIDER[entry.type])
                widget.setStatus(entry.type === 'terminal' ? this._terminals.status(entry.id) : null, false);
        }
    }

    _terminalStatus(id) {
        const record = this._widgets?.find(item => item.entry.id === id);
        record?.widget.setStatus(this._terminals.status(id), false);
    }

    _refreshProvider(provider) {
        const state = readJson(GLib.build_filenamev([STATE_DIR, `${provider}.json`]));
        for (const {widget, entry} of this._widgets) {
            if (WIDGET_PROVIDER[entry.type] === provider)
                widget.update(state);
        }
    }

    // -- config ------------------------------------------------------------

    _watchConfig() {
        try {
            this._configMonitor = watchJson(CONFIG_PATH, () => this._onConfigChanged());
        } catch {
            return;
        }
    }

    _readWidgetConfig() {
        const config = readJson(CONFIG_PATH);
        if (config && migrateMonitorChoices(config))
            writeJson(CONFIG_PATH, config);
        return config;
    }

    _onConfigChanged(topologyChanged = false) {
        // Our own geometry writes come straight back through this monitor.
        // Rebuilding on them would destroy and recreate the very card the user
        // is dragging, so the write is recognised and ignored.
        if (!topologyChanged && isOwnWrite(CONFIG_PATH))
            return;

        const config = this._readWidgetConfig();
        if (!config)
            return;

        const changed = widgetFingerprint(config) !== this._fingerprint;
        const chromeChanged = chromeFingerprint(config) !== this._chromeFingerprint;

        if (chromeChanged) {
            this._chromeFingerprint = chromeFingerprint(config);
            this._syncShellTheme(config);
            // Moving or resizing the panel changes the desktop work area.
            GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
                this._positionAll();
                return GLib.SOURCE_REMOVE;
            });
        }

        // Filtering must take effect before a deferred layout rebuild, and
        // must discard pending hover data from the previous request.
        for (const {widget, entry} of this._widgets) {
            if (entry.type === 'news')
                widget.setNewsFilter(newsOptions(config));
        }
        this._refreshProvider('news');

        if (config.edit_layout && !this._editMode) {
            this._enterEditMode();
            this._rebuildPending = changed;
            return;
        }
        if (!config.edit_layout && this._editMode) {
            this._rebuildPending = changed;
            this._editMode.close();
            return;
        }

        if (!changed)
            return;
        if (this._editMode) {
            // A rebuild now would destroy actors the overlay is holding.
            this._rebuildPending = true;
            return;
        }
        if (this._moveOnly(config))
            return;
        this._scheduleRebuild();
    }

    /**
     * When only positions and sizes changed (a saved widget layout was
     * chosen), move the cards instead of rebuilding them all.
     */
    _moveOnly(config) {
        if (this._rebuildId || shapeFingerprint(config) !== shapeFingerprint(this._builtConfig))
            return false;
        for (const {entry} of this._widgets) {
            const stored = config.widgets?.find(w => w.id === entry.id);
            if (stored)
                Object.assign(entry, {monitor: stored.monitor, x: stored.x, y: stored.y,
                    width: stored.width, height: stored.height});
        }
        this._fingerprint = widgetFingerprint(config);
        this._builtConfig = config;
        this._positionAll();
        return true;
    }

    _scheduleRebuild() {
        // Debounce: the GTK app writes the whole file on every keystroke in
        // the settings, and rebuilding every actor per keystroke is both
        // visibly janky and wasteful.
        if (this._rebuildId)
            GLib.source_remove(this._rebuildId);
        this._rebuildId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, REBUILD_DELAY_MS, () => {
            this._rebuildId = 0;
            this._destroyWidgets();
            this._build();
            return GLib.SOURCE_REMOVE;
        });
    }

    // -- config writes -----------------------------------------------------

    /** Snap a card dragged outside edit mode, then persist where it landed. */
    _settleAndSave(widget, entry, x, y, width, height) {
        const monitor = monitorForEntry(entry);
        const bounds = workAreaForEntry(entry);
        if (!monitor || !bounds)
            return;
        const peers = [];
        for (const other of this._widgets) {
            if (other.widget === widget || monitorForEntry(other.entry) !== monitor)
                continue;
            const [px, py] = other.widget.get_position();
            const [pwidth, pheight] = other.widget.get_size();
            peers.push({x: px, y: py, width: pwidth, height: pheight});
        }
        const [sx, sy] = settlePosition(bounds, x, y, width, height, peers);
        widget.set_position(sx, sy);
        this._saveGeometry(entry, sx, sy, width, height);
    }

    /**
     * Persist a widget's position and size.
     *
     * Coalesced, because a resize drag settles once per gesture but a monitor
     * change can settle every card at once.
     */
    _saveGeometry(entry, x, y, width, height) {
        const monitor = monitorForEntry(entry);
        entry.x = Math.round(x - (monitor?.x ?? 0));
        entry.y = Math.round(y - (monitor?.y ?? 0));
        entry.width = Math.round(width);
        entry.height = Math.round(height);
        this._pendingGeometry.set(entry.id, {
            x: entry.x, y: entry.y, width: entry.width, height: entry.height,
        });

        if (this._saveId)
            GLib.source_remove(this._saveId);
        this._saveId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, SAVE_DELAY_MS, () => {
            this._saveId = 0;
            this._flushGeometry();
            return GLib.SOURCE_REMOVE;
        });
    }

    _flushGeometry() {
        this._writeConfig(config => {
            for (const stored of config.widgets) {
                const edit = this._pendingGeometry.get(stored.id);
                if (edit)
                    Object.assign(stored, edit);
            }
        });
        this._pendingGeometry.clear();
    }

    /**
     * Read-modify-write config.json.
     *
     * Re-reading the file first and changing only what this extension owns
     * means a drag never clobbers a setting the GTK app wrote in the meantime.
     */
    _writeConfig(mutate) {
        const config = readJson(CONFIG_PATH);
        if (!config?.widgets)
            return;
        mutate(config);
        this._fingerprint = widgetFingerprint(config);
        this._builtConfig = config;
        this._chromeFingerprint = chromeFingerprint(config);
        writeJson(CONFIG_PATH, config);
    }
}

/** The desktop's glass and highlight colors on every widget (Simple Manager); null leaves widgets their own. */
class WidgetLook {
    constructor(changed) {
        this._changed = changed;
        this._key = 'null';
    }

    update({look}) {
        const {glass_widgets: on, color, accent} = look, opacity = 0.45;
        const values = on === true ? {
            ...DARK_GLASS, tinted: true, opacity, background: glassColor(color || '#2a2344', opacity), corner_radius: 24,
            ...accent ? {accent: readableAccent(accent, '#2a2838'), colorful_accents: false} : {},
        } : null;
        const key = JSON.stringify(values);
        if (key === this._key)
            return;
        this._key = key;
        this._changed(values);
    }

    destroy() {
        if (this._key !== 'null')
            this._changed(null);
    }
}

/**
 * Everything about a config that requires rebuilding the widgets.
 *
 * edit_layout is excluded: entering and leaving edit mode moves the existing
 * actors around, and rebuilding them would throw away the cards mid-edit.
 */
function widgetFingerprint(config) {
    const {edit_layout: _editLayout, chrome: _chrome, layouts: _layouts, ...rest} = config ?? {};
    return JSON.stringify(rest);
}

/** The widget fingerprint without where each widget is. */
function shapeFingerprint(config) {
    const {edit_layout: _editLayout, chrome: _chrome, layouts: _layouts, widgets = [], ...rest} = config ?? {};
    const shapes = (Array.isArray(widgets) ? widgets : []).map(
        ({monitor: _m, x: _x, y: _y, width: _w, height: _h, ...widget}) => widget);
    return JSON.stringify({...rest, widgets: shapes});
}

function chromeFingerprint(config) {
    return JSON.stringify(config?.chrome ?? {});
}

function resolveStyle(configured, interfaceSettings) {
    const requestedMode = configured.theme_mode ?? DEFAULT_STYLE.theme_mode;
    const themeMode = ['system', 'light', 'dark'].includes(requestedMode)
        ? requestedMode : 'system';
    const systemDark = systemIsDark(
        interfaceSettings?.get_string('color-scheme'), Main.getStyleVariant?.());
    const dark = themeMode === 'dark' || (themeMode === 'system' && systemDark);

    // Before schema v2, setting accent meant a single global accent. Keep that
    // behavior unless colorful_accents is explicitly present.
    const hasAccentOverride = Object.hasOwn(configured, 'accent');
    const colorfulAccents = Object.hasOwn(configured, 'colorful_accents')
        ? !!configured.colorful_accents : !hasAccentOverride;

    return {
        ...DEFAULT_STYLE,
        ...(dark ? DARK_GLASS : LIGHT_GLASS),
        ...configured,
        theme_mode: themeMode,
        colorful_accents: colorfulAccents,
        dark,
    };
}

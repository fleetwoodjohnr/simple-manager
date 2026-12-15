// Simple Manager's GNOME Shell extension (GPL-3.0-or-later). Each part is a module of its own: the firewall shield in
// the top bar, and Desktop Studio's widgets, tiling and effects (studio/).
//
// The app says what is wanted with two files in ~/.config/simple-manager-shell: `desktop` (run the desktop parts) and
// `no-shield`. The desktop parts stay off while Desktop Studio's own extension is on, however that came about: two of
// them would tile the same windows and fight over its keyboard shortcuts and D-Bus name.
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import {Extension, InjectionManager} from 'resource:///org/gnome/shell/extensions/extension.js';
import {ExtensionState} from 'resource:///org/gnome/shell/misc/extensionUtils.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import {FirewallIndicator} from './firewall.js';

const STUDIO_UUID = 'desktop-studio@jrf.local';

export default class SimpleManagerExtension extends Extension {
    enable() {
        const dir = GLib.build_filenamev([GLib.get_user_config_dir(), 'simple-manager-shell']);
        GLib.mkdir_with_parents(dir, 0o700);
        this._dir = Gio.File.new_for_path(dir);
        this._monitor = this._dir.monitor_directory(Gio.FileMonitorFlags.NONE, null);
        this._monitor.connect('changed', () => this._later());
        this._shell = new Gio.Settings({schema_id: 'org.gnome.shell'});
        // Switched back on, Desktop Studio fails until the next login if the desktop parts still hold its D-Bus name, so
        // they let go just before GNOME starts it, whoever asked (Extensions, its own app, "Give back").
        this._injections = new InjectionManager();
        const host = this;
        this._injections.overrideMethod(Main.extensionManager, '_callExtensionEnable', original => function (uuid) {
            if (uuid === STUDIO_UUID)
                host._setStudio(false);
            return original.call(this, uuid);
        });
        this._shell.connectObject(
            'changed::enabled-extensions', () => this._sync(),
            'changed::disabled-extensions', () => this._sync(), this);
        Main.extensionManager.connectObject('extension-state-changed', () => this._later(), this);
        // Stays enabled behind the lock screen (metadata), for the desktop parts; the shield does not.
        Main.sessionMode.connectObject('updated', () => this._sync(), this);
        this._sync();
    }

    disable() {
        if (this._laterId)
            GLib.source_remove(this._laterId);
        this._laterId = 0;
        this._injections.clear();
        this._injections = null;
        Main.sessionMode.disconnectObject(this);
        Main.extensionManager.disconnectObject(this);
        this._shell.disconnectObject(this);
        this._shell = null;
        this._monitor.cancel();
        this._monitor = null;
        this._setShield(false);
        this._setStudio(false);
    }

    _later() {
        this._laterId ||= GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
            this._laterId = 0;
            this._sync();
            return GLib.SOURCE_REMOVE;
        });
    }

    _asked(name) {
        return this._dir.get_child(name).query_exists(null);
    }

    _desktopStudioIsOn() {
        const installed = [GLib.get_user_data_dir(), ...GLib.get_system_data_dirs()].some(data =>
            GLib.file_test(GLib.build_filenamev([data, 'gnome-shell', 'extensions', STUDIO_UUID]), GLib.FileTest.IS_DIR));
        const listed = this._shell.get_strv('enabled-extensions').includes(STUDIO_UUID) &&
            !this._shell.get_strv('disabled-extensions').includes(STUDIO_UUID);
        return (installed && listed) || Main.extensionManager.lookup(STUDIO_UUID)?.state === ExtensionState.ACTIVE;
    }

    _sync() {
        this._setShield(!this._asked('no-shield') && !Main.sessionMode.isLocked);
        this._setStudio(this._asked('desktop') && !this._desktopStudioIsOn());
    }

    _setShield(on) {
        if (on && !this._firewall) {
            this._firewall = new FirewallIndicator();
            Main.panel.statusArea.quickSettings.addExternalIndicator(this._firewall);
        } else if (!on && this._firewall) {
            this._firewall.destroy();
            this._firewall = null;
        }
    }

    _setStudio(on) {
        this._studioWanted = on;
        if (on && !this._studio) {
            this._startStudio().catch(error => logError(error, 'simple-manager: the desktop parts failed'));
        } else if (!on && this._studio) {
            const studio = this._studio;
            this._studio = null;
            try {
                studio.disable();
            } catch (error) {
                logError(error, 'simple-manager: the desktop parts failed to stop');
            }
        }
    }

    // Loaded only when wanted: an error there leaves the shield alone, and nothing of it exists in the shell until then.
    async _startStudio() {
        const {default: Studio} = await import('./studio/extension.js');
        if (!this._studioWanted || this._studio)
            return;
        // Desktop Studio's version number: CLIVE and its app read it from the extension's D-Bus bridge.
        const studio = new Studio({...this.metadata, version: 13,
            'settings-schema': 'org.gnome.shell.extensions.desktop-studio'});
        studio.enable();
        this._studio = studio;
    }
}

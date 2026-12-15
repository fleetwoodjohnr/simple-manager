// The firewall shield: shown beside the Wi-Fi, sound and battery icons while the firewall is on. It reads firewalld's
// state over the system bus and changes nothing. firewalld starts the firewall before it takes its bus name, so "name
// present and state RUNNING" means on; the name goes when it stops, and a reload is signalled.
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import {SystemIndicator} from 'resource:///org/gnome/shell/ui/quickSettings.js';

const NAME = 'org.fedoraproject.FirewallD1';
const PATH = '/org/fedoraproject/FirewallD1';

export const FirewallIndicator = GObject.registerClass(
class FirewallIndicator extends SystemIndicator {
    _init() {
        super._init();
        this._icon = this._addIndicator();
        this._icon.icon_name = 'security-high-symbolic';
        this._icon.accessible_name = 'Firewall on';
        this._icon.visible = false;
        this._cancel = new Gio.Cancellable();
        this._bus = Gio.DBus.system;
        this._reloaded = this._bus.signal_subscribe(NAME, NAME, 'Reloaded', PATH, null, Gio.DBusSignalFlags.NONE,
            () => this._read());
        this._watch = Gio.bus_watch_name_on_connection(this._bus, NAME, Gio.BusNameWatcherFlags.NONE,
            () => this._read(), () => (this._icon.visible = false));
    }

    _read() {
        this._bus.call(NAME, PATH, 'org.freedesktop.DBus.Properties', 'Get',
            new GLib.Variant('(ss)', [NAME, 'state']), new GLib.VariantType('(v)'),
            Gio.DBusCallFlags.NONE, 5000, this._cancel, (bus, result) => {
                let on = false;
                try {
                    on = bus.call_finish(result).recursiveUnpack()[0] === 'RUNNING';
                } catch (e) {
                    if (e.matches(Gio.IOErrorEnum, Gio.IOErrorEnum.CANCELLED))
                        return;
                }
                this._icon.visible = on;
            });
    }

    destroy() {
        this._cancel.cancel();
        Gio.bus_unwatch_name(this._watch);
        this._bus.signal_unsubscribe(this._reloaded);
        super.destroy();
    }
});

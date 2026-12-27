// Casting the screen to a TV or projector (Simple Manager). GNOME Network Displays does Miracast: its service finds the
// screens. Google Cast is done by cast_sender.py, which is seconds quicker than GNOME Network Displays' way to it. Each cast
// is a systemd user service of its own that goes on without the shell. Here is what runs and stops them, for the island's
// Cast tab and the Cast button in GNOME's quick settings.
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import Gvc from 'gi://Gvc';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import {PopupMenuSection} from 'resource:///org/gnome/shell/ui/popupMenu.js';
import {QuickMenuToggle, SystemIndicator} from 'resource:///org/gnome/shell/ui/quickSettings.js';
import {getMixerControl} from 'resource:///org/gnome/shell/ui/status/volume.js';

import {FAST, FAST_ABOUT, STREAM, directDevice, doorRule, homeAdapter, isCastSound, letsFind, letsIn, routeDevice, screens, streams, tvAddress} from '../castLogic.js';

const SERVICE = 'gnome-network-displays-daemon';
const MANAGER = 'org.gnome.NetworkDisplays.Manager', MANAGER_PATH = '/org/gnome/NetworkDisplays/Manager';
const SYSTEMD = 'org.freedesktop.systemd1', SYSTEMD_PATH = '/org/freedesktop/systemd1';
const FIREWALL = 'org.fedoraproject.FirewallD1', FIREWALL_PATH = '/org/fedoraproject/FirewallD1';
const PROPERTIES = 'org.freedesktop.DBus.Properties';
const NETWORK = 'org.freedesktop.NetworkManager';
/** A search slows the Wi-Fi down, so it ends by itself, even if the shell is gone. */
const SEARCH_SECONDS = 120;
/** How long the firewall lets a screen connect. A connection that is there by then stays. */
const DOOR_SECONDS = 300;
const POLL_MS = 2000;
/** How long a Google Cast may take to begin: GNOME asks what to show first, and some devices ask their owner. */
const START_SECONDS = 600;

/** One D-Bus call, answered with plain values. Nothing is started by asking. */
const ask = (bus, name, path, iface, method, types = null, values = [], {password = false, timeout = 5000} = {}) => new Promise((resolve, reject) => {
    const flags = Gio.DBusCallFlags.NO_AUTO_START | (password ? Gio.DBusCallFlags.ALLOW_INTERACTIVE_AUTHORIZATION : 0);
    bus.call(name, path, iface, method, types && new GLib.Variant(types, values), null, flags, timeout, null, (_bus, result) => {
        try {
            resolve(bus.call_finish(result).recursiveUnpack());
        } catch (error) {
            reject(error);
        }
    });
});
const systemd = (method, types, values) => ask(Gio.DBus.session, SYSTEMD, SYSTEMD_PATH, `${SYSTEMD}.Manager`, method, types, values);
const zones = (method, types, values, options) => ask(Gio.DBus.system, FIREWALL, FIREWALL_PATH, `${FIREWALL}.zone`, method, types, values, options);

const output = argv => new Promise((resolve, reject) => {
    const process = Gio.Subprocess.new(argv, Gio.SubprocessFlags.STDOUT_PIPE | Gio.SubprocessFlags.STDERR_SILENCE);
    process.communicate_utf8_async(null, null, (_p, result) => {
        try {
            resolve(process.communicate_utf8_finish(result)[1]);
        } catch (error) {
            reject(error);
        }
    });
});
const pause = ms => new Promise(resolve => GLib.timeout_add(GLib.PRIORITY_DEFAULT, ms, () => {
    resolve();
    return GLib.SOURCE_REMOVE;
}));

class Cast {
    constructor() {
        /** What can be cast to now: [{uuid, name}], and with an address when it is a Google Cast device. */
        this.screens = [];
        this._sender = ['/usr/bin/python3', '-I', '-B', Gio.File.new_for_uri(import.meta.url).resolve_relative_path('../../cast_sender.py').get_path()];
        /** The cast that runs: {unit, name, chosen, linked}. `chosen`: GNOME has been told what to show; `linked`: the screen has answered. */
        this.current = null;
        /** What to say about the last one. */
        this.note = '';
        /** The firewall zone that keeps screens on the home network from being found, if one does. */
        this.hiding = null;
        this._lists = new Set();
        this._watchers = new Set();
    }

    get installed() {
        return !!GLib.find_program_in_path(SERVICE);
    }

    get searching() {
        return !!this._search;
    }

    /** `act` runs at every change, until the function that this returns is called. */
    watch(act) {
        this._watchers.add(act);
        return () => this._watchers.delete(act);
    }

    /** A list of screens is open or closed: there is a search only while one is. */
    look(list, open) {
        this._lists[open ? 'add' : 'delete'](list);
        if (!this._lists.size)
            this.note = '';
        this._tired = false;
        this._changed();
        if (open && this.installed)
            this._readHiding();
    }

    /** Lets screens on the home network be found, for as long as a search may take. Asks for the password. */
    async findHidden() {
        try {
            await zones('addService', '(ssi)', [this.hiding, 'mdns', DOOR_SECONDS], {password: true, timeout: 180000});
        } catch (error) {
            console.warn(`simple-manager: casting, the firewall: ${error.message}`);
            return;
        }
        this.hiding = null;
        this._stopSearch(); // and a new one, which asks the network again at once
        this._changed();
    }

    async _readHiding() {
        const adapter = homeAdapter(await output(['ip', 'route', 'show', 'default']).catch(() => ''),
            name => GLib.file_test(`/sys/class/net/${name}/device`, GLib.FileTest.EXISTS));
        const zone = adapter && await this._zone(adapter);
        const hiding = zone && !letsFind(zone.settings) ? zone.name : null;
        if (hiding !== this.hiding) {
            this.hiding = hiding;
            this._changed();
        }
    }

    searchAgain() {
        this._tired = false;
        this.note = '';
        this._changed();
    }

    // -- while the person is logged in and the screen isn't locked; a cast goes on behind the lock screen -----------------

    enable() {
        this._on = true;
        const bus = Gio.DBus.session;
        this._nameId = Gio.bus_watch_name_on_connection(bus, MANAGER, Gio.BusNameWatcherFlags.NONE, () => this._readScreens(), () => {
            this._displays = [];
            this._list();
        });
        this._signalId = bus.signal_subscribe(MANAGER, PROPERTIES, 'PropertiesChanged', MANAGER_PATH, MANAGER, Gio.DBusSignalFlags.NONE, () => this._readScreens());
        // GNOME starts to share the screen: the question what to show was answered.
        global.backend.get_remote_access_controller()?.connectObject('new-handle', (_c, handle) => {
            if (!handle.is_recording && this.current && !this.current.chosen) {
                this.current.chosen = true;
                this._stopSearch(); // at once: the service searches anew whenever the Wi-Fi changes state, which cancels the connection that starts now
                this._changed();
                this._read();
            }
        }, this);
        this._mixer = getMixerControl();
        this._mixer.connectObject('stream-added', () => this._moveSound(), 'default-sink-changed', () => {
            // Another output picked during a cast is the one to come back to.
            const now = this._mixer.get_default_sink()?.name;
            if (this._soundBefore && now && this._soundThere && !isCastSound(now))
                this._soundBefore = now;
        }, this);
        this._read();
    }

    disable() {
        this._on = false;
        Gio.bus_unwatch_name(this._nameId);
        Gio.DBus.session.signal_unsubscribe(this._signalId);
        global.backend.get_remote_access_controller()?.disconnectObject(this);
        this._mixer.disconnectObject(this);
        this._mixer = null;
        if (this._pollId)
            GLib.source_remove(this._pollId);
        this._pollId = 0;
        this._lists.clear();
        this._syncSearch();
    }

    _changed() {
        this._syncSearch();
        for (const act of [...this._watchers])
            act();
    }

    // -- finding screens ---------------------------------------------------------------------------------------------------

    /** Until it is chosen what to show, the service still needs its search: it looks the screen up in what was found. */
    get _needed() {
        return this._on && !this._tired && (!!this._starting || (this.current ? !this.current.chosen && this.current.unit !== FAST : this._lists.size > 0)) && this.installed;
    }

    _syncSearch() {
        const wanted = this._needed;
        if (wanted && !this._search) {
            const search = this._search = Gio.Subprocess.new(['timeout', `${SEARCH_SECONDS}`, SERVICE], Gio.SubprocessFlags.STDOUT_SILENCE | Gio.SubprocessFlags.STDERR_SILENCE);
            search.wait_async(null, (_s, result) => {
                search.wait_finish(result);
                this._finder?.send_signal(15);
                this._search = null;
                this._tired = !this._ending;
                this._ending = false;
                this._changed();
            });
            this._find();
        } else if (!wanted && this._search && !this._ending && !this._endId) {
            // In a moment, if nothing needs it by then: a click on a screen closes the list first and starts the cast next.
            this._endId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, this._on ? 1000 : 0, () => {
                this._endId = 0;
                if (!this._needed)
                    this._stopSearch();
                return GLib.SOURCE_REMOVE;
            });
        }
    }

    _stopSearch() {
        if (!this._search || this._ending)
            return;
        this._ending = true;
        this._search.send_signal(15);
    }

    _readScreens() {
        ask(Gio.DBus.session, MANAGER, MANAGER_PATH, PROPERTIES, 'Get', '(ss)', [MANAGER, 'Displays']).then(([displays]) => {
            this._displays = displays;
            this._list();
        }).catch(() => {}); // it has just ended
    }

    /** Google Cast devices: a line of JSON for each change. Where the program lacks something it says nothing. */
    _find() {
        const finder = this._finder = Gio.Subprocess.new(['timeout', `${SEARCH_SECONDS}`, ...this._sender, 'find'], Gio.SubprocessFlags.STDOUT_PIPE | Gio.SubprocessFlags.STDERR_SILENCE);
        const lines = new Gio.DataInputStream({base_stream: finder.get_stdout_pipe()});
        const next = () => lines.read_line_async(GLib.PRIORITY_DEFAULT, null, (_l, result) => {
            const [line] = lines.read_line_finish_utf8(result);
            if (this._finder !== finder)
                return;
            if (line === null)
                this._finder = null;
            this._devices = line === null ? this._devices && [] : JSON.parse(line);
            this._list();
            if (line !== null)
                next();
        });
        next();
    }

    _list() {
        this.screens = screens(this._displays, this._devices);
        this._changed();
    }

    // -- a cast ------------------------------------------------------------------------------------------------------------

    async start(screen) {
        if (this._starting || this.current)
            return;
        this.note = '';
        this._starting = screen;
        this._changed();
        while (this._leaving) // the last one, to the same screen perhaps
            await pause(200);
        try {
            const [unit] = screen.ip ? await this._startFast(screen)
                : await ask(Gio.DBus.session, MANAGER, MANAGER_PATH, MANAGER, 'StartStream', '(s)', [screen.uuid], {timeout: 15000});
            this.current = {unit, name: screen.name, chosen: false};
            if (!screen.ip)
                this._openDoor(this.current).catch(error => console.warn(`simple-manager: casting, the firewall: ${error.message}`));
        } catch (error) {
            console.warn(`simple-manager: casting: ${error.message}`);
            this.note = `${screen.name} can’t be reached any more. Is it still on?`;
        }
        this._starting = null;
        this._changed();
        await this._read();
    }

    /** The device gets the picture from cast_sender.py and fetches nothing, so the firewall stays as it is. */
    async _startFast({name, ip, port}) {
        const argv = [...this._sender, 'cast', ip, `${port}`];
        await systemd('StartTransientUnit', '(ssa(sv)a(sa(sv)))', [FAST, 'fail', Object.entries({
            Description: new GLib.Variant('s', `${FAST_ABOUT}${name}`),
            Type: new GLib.Variant('s', 'notify'),
            CollectMode: new GLib.Variant('s', 'inactive-or-failed'),
            TimeoutStartUSec: new GLib.Variant('t', START_SECONDS * 1e6),
            ExecStart: new GLib.Variant('a(sasb)', [[argv[0], argv, false]]),
        }), []]);
        return [FAST];
    }

    /** Only once it is chosen what to show: before that, the cast doesn't listen, and GNOME's window has a Cancel. */
    async stop() {
        const {current} = this;
        if (!current?.chosen)
            return;
        this._leaving = current.unit;
        this._end();
        try {
            await systemd('StopUnit', '(ss)', [current.unit, 'replace']);
            // The program crashes when it is stopped (0.99, its issue 496): that is an end too, and is cleared away.
            for (let i = 0; i < 50 && (await this._units()).some(([unit, , , active]) => unit === current.unit && active !== 'failed'); i++)
                await pause(200);
            systemd('ResetFailedUnit', '(s)', [current.unit]).catch(() => {});
        } catch (error) {
            console.warn(`simple-manager: casting: ${error.message}`);
        }
        this._leaving = null;
        this._changed();
    }

    get leaving() {
        return !!this._leaving;
    }

    async _units() {
        return (await systemd('ListUnitsByPatterns', '(asas)', [[], [`${STREAM}*`, FAST]]))[0];
    }

    /** What runs now, whoever started it. Asked again and again only while something does. */
    async _read() {
        let found;
        try {
            found = streams((await this._units()).filter(([unit]) => unit !== this._leaving));
        } catch {
            return; // no systemd: nothing can run
        }
        for (const unit of found.failed)
            systemd('ResetFailedUnit', '(s)', [unit]).catch(() => {}); // or the same screen can't be cast to again
        if (!this._on || this._starting)
            return;
        const {current} = this;
        if (found.live && found.live.unit !== current?.unit) {
            this.current = {...found.live, chosen: true};
            this._changed();
        } else if (!found.live && current) {
            this._end();
            if (current.chosen) {
                const title = current.linked ? `Casting to ${current.name} has ended` : `${current.name} didn’t connect`;
                const advice = `${current.linked ? 'If that wasn’t you: check' : 'It may have asked whether to allow this computer. Check'} that it is on and shows its screen mirroring page, then try again.${
                    current.shut ? ' Your firewall wasn’t opened for it, which can be the reason.' : ''}`;
                this.note = `${title}. ${advice}`;
                Main.notify(title, advice);
            }
            this._changed();
        }
        if (this.current && found.live)
            this.current.answered = found.live.answered;
        await this._readLink(this.current).catch(() => {}); // it has just ended
        if (this.current && !this._pollId) {
            this._pollId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, this.current.linked ? POLL_MS : POLL_MS / 4, () => {
                this._pollId = 0;
                this._read();
                return GLib.SOURCE_REMOVE;
            });
        }
    }

    /** A screen may first ask its owner: until it has answered there is no picture, and the sound stays here. */
    async _readLink(current) {
        if (!current?.chosen || current.linked)
            return;
        if (current.unit !== FAST)
            current.device ??= directDevice(await this._address(current.unit)) ?? '';
        if (current.unit === FAST ? !current.answered : current.device && !await this._activated(current.device))
            return;
        current.linked = true;
        this._moveSound();
        this._changed();
    }

    async _activated(device) {
        return (await ask(Gio.DBus.system, NETWORK, device, PROPERTIES, 'Get', '(ss)', [`${NETWORK}.Device`, 'State']))[0] === 100;
    }

    /** What a cast was started with: its screen's address. */
    async _address(unit) {
        const [path] = await systemd('GetUnit', '(s)', [unit]);
        const [[[, argv]]] = await ask(Gio.DBus.session, SYSTEMD, path, PROPERTIES, 'Get', '(ss)', [`${SYSTEMD}.Service`, 'ExecStart']);
        return argv[1];
    }

    _end() {
        this.current = null;
        this._tired = false;
        const before = this._soundBefore && this._mixer?.get_sinks().find(s => s.name === this._soundBefore);
        this._soundBefore = null;
        if (before)
            this._mixer.set_default_sink(before);
        this._changed();
    }

    // -- sound -------------------------------------------------------------------------------------------------------------

    get _soundThere() {
        return this._mixer?.get_sinks().find(s => isCastSound(s.name)) ?? null;
    }

    /** The cast has made a sound device: what plays goes there from now on, as with any device picked in the volume menu. */
    _moveSound() {
        const there = this.current?.linked && !this._soundBefore && this._soundThere;
        if (!there)
            return;
        this._soundBefore = this._mixer.get_default_sink()?.name ?? null;
        this._mixer.set_default_sink(there);
    }

    // -- the firewall ------------------------------------------------------------------------------------------------------

    /**
     * A screen on the home network fetches the picture from this computer. If the firewall would refuse it, it may connect
     * for a few minutes: this one address, and gone by itself, so that ending a cast needs no password.
     */
    async _openDoor(current) {
        const address = tvAddress(await this._address(current.unit));
        if (!address)
            return;
        const zone = await this._zone(routeDevice(await output(['ip', 'route', 'get', address]).catch(() => '')));
        if (!zone || letsIn(zone.settings))
            return;
        try {
            await zones('addRichRule', '(ssi)', [zone.name, doorRule(address), DOOR_SECONDS], {password: true, timeout: 180000});
        } catch (error) {
            if (!error.message.includes('ALREADY_ENABLED')) {
                current.shut = true;
                throw error;
            }
        }
    }

    /** The firewall zone of an adapter: {name, settings}, or null while firewalld isn't running. */
    async _zone(adapter) {
        try {
            let [name] = adapter ? await zones('getZoneOfInterface', '(s)', [adapter]) : [''];
            name ||= (await ask(Gio.DBus.system, FIREWALL, FIREWALL_PATH, FIREWALL, 'getDefaultZone'))[0];
            return {name, settings: (await zones('getZoneSettings2', '(s)', [name]))[0]};
        } catch {
            return null;
        }
    }
}

/** One for the whole shell: a cast outlives the island and the button, which are gone while the screen is locked. */
export const cast = new Cast();

const CastToggle = GObject.registerClass(
class CastToggle extends QuickMenuToggle {
    _init() {
        super._init({title: 'Cast', iconName: 'screen-shared-symbolic', menuButtonAccessibleName: 'Screens to cast to'});
        /** The island opens this tab of its own, instead of GNOME's menu. */
        this.islandTab = 'cast';
        this.menu.setHeader('screen-shared-symbolic', 'Cast to a TV or projector');
        this._list = new PopupMenuSection();
        this.menu.addMenuItem(this._list);
        this.connect('clicked', () => cast.current?.chosen ? cast.stop() : this.menu.open());
        this.menu.connect('open-state-changed', (_m, open) => cast.look(this, open));
        this._unwatch = cast.watch(() => this._sync());
        Main.panel.statusArea.quickSettings.menu.connectObject('open-state-changed', () => this._sync(), this); // installed meanwhile
        this.connect('destroy', () => {
            this._unwatch();
            Main.panel.statusArea.quickSettings.menu.disconnectObject(this);
            cast.look(this, false);
        });
        this._sync();
    }

    _sync() {
        const {current} = cast;
        this.visible = cast.installed;
        this.checked = !!current;
        this.subtitle = current?.name ?? null;
        const items = current?.chosen ? [...current.linked ? [] : [['Connecting… Look at the TV: it may ask you to allow this computer.']],
            [`Stop casting to ${current.name}`, () => cast.stop()]]
            : current ? [['Choose what to show in the window that opened']]
                : cast.screens.map(s => [s.name, () => {
                    Main.panel.closeQuickSettings(); // it stays open by itself, over the window in which GNOME asks what to show
                    cast.start(s);
                }]);
        if (!current && cast.note)
            items.unshift([cast.note]);
        if (!current && !cast.searching)
            items.push(['Search again', () => cast.searchAgain()]);
        else if (!current && !cast.screens.length)
            items.push(['Looking for screens… Open screen mirroring on your TV.']);
        if (!current && cast.hiding)
            items.push(['Find Chromecasts too (your firewall hides them)', () => cast.findHidden()]);
        // The menu is made anew only when it says something else: the pointer or the keyboard may be on it.
        const key = JSON.stringify(items);
        if (key === this._key)
            return;
        this._key = key;
        this._list.removeAll();
        for (const [text, act] of items) {
            const item = this._list.addAction(text, () => act?.());
            item.setSensitive(!!act);
            item.label.clutter_text.line_wrap = !act;
        }
    }
});

/** The Cast button in GNOME's quick settings, and with them in the dock. */
export class CastButton {
    constructor() {
        cast.enable();
    }

    update({cast: values = {}}) {
        const on = values.button !== false;
        if (on && !this._indicator) {
            this._indicator = new SystemIndicator();
            this._indicator.quickSettingsItems.push(new CastToggle());
            Main.panel.statusArea.quickSettings.addExternalIndicator(this._indicator);
        } else if (!on) {
            this._drop();
        }
    }

    _drop() {
        this._indicator?.quickSettingsItems.forEach(item => item.destroy());
        this._indicator?.destroy();
        this._indicator = null;
    }

    destroy() {
        this._drop();
        cast.disable();
    }
}

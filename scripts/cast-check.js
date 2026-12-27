// Asks the real GNOME Network Displays, systemd and firewalld what the extension asks them, and reads the answers with its
// own functions (studio/castLogic.js). Run by scripts/test-cast-container.sh: gjs -m cast-check.js streams|firewall
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import System from 'system';

import {STREAM, doorRule, letsFind, letsIn, screens, streams, tvAddress} from 'file:///studio/castLogic.js';

const check = (what, right, seen) => {
    print(`${right ? 'ok  ' : 'FAIL'} ${what}${right ? '' : `: ${JSON.stringify(seen)}`}`);
    if (!right)
        System.exit(1);
};
const call = (bus, name, path, iface, method, types, values) =>
    bus.call_sync(name, path, iface, method, types && new GLib.Variant(types, values), null, Gio.DBusCallFlags.NONE, 10000, null).recursiveUnpack();
const until = (what, act) => {
    for (let i = 0; i < 50; i++) {
        const seen = act();
        if (seen)
            return seen;
        GLib.usleep(200000);
    }
    return check(what, false, 'timed out');
};

if (ARGV[0] === 'streams') {
    const session = Gio.DBus.session, M = 'org.gnome.NetworkDisplays.Manager', S = 'org.freedesktop.systemd1';
    const systemd = (method, types, values) => call(session, S, '/org/freedesktop/systemd1', `${S}.Manager`, method, types, values);
    const units = () => streams(systemd('ListUnitsByPatterns', '(asas)', [[], [`${STREAM}*`]])[0]);
    const list = until('the service answers', () => {
        try {
            const found = screens(call(session, M, '/org/gnome/NetworkDisplays/Manager', 'org.freedesktop.DBus.Properties', 'Get', '(ss)', [M, 'Displays'])[0]);
            return found.length === 2 && found;
        } catch {
            return null;
        }
    });
    check('its screens', list.map(s => s.name).join() === 'Dummy ChromeCast Sink,Dummy WFD Sink' && list.every(s => GLib.uuid_string_is_valid(s.uuid)), list);
    const [unit] = call(session, M, '/org/gnome/NetworkDisplays/Manager', M, 'StartStream', '(s)', [list[1].uuid]);
    const {live} = until('the cast runs', () => units().live && units());
    check('the cast that runs, by name', live.unit === unit && live.name === 'Dummy WFD Sink', live);
    const [path] = systemd('GetUnit', '(s)', [unit]);
    const [[[, argv]]] = call(session, S, path, 'org.freedesktop.DBus.Properties', 'Get', '(ss)', [`${S}.Service`, 'ExecStart']);
    check('its address, as the extension reads it', argv.length === 2 && argv[1].startsWith('gnome-network-displays://sink?') && tvAddress(argv[1]) === null, argv);
    print(`     ${argv[1]}`);
    systemd('KillUnit', '(ssi)', [unit, 'all', 9]);
    const {failed} = until('a killed cast is left behind as failed', () => units().failed.length && units());
    systemd('ResetFailedUnit', '(s)', failed);
    check('and cleared', !units().live && !units().failed.length, units());
} else {
    const F = 'org.fedoraproject.FirewallD1', zone = (method, types, values) => call(Gio.DBus.system, F, '/org/fedoraproject/FirewallD1', `${F}.zone`, method, types, values);
    const open = name => letsIn(zone('getZoneSettings2', '(s)', [name])[0]);
    check('which zones let a screen connect', ['FedoraWorkstation', 'trusted'].every(open) && !['FedoraServer', 'public', 'home', 'drop', 'nm-shared', 'P2P-WiFi-Display'].some(open), null);
    const finds = name => letsFind(zone('getZoneSettings2', '(s)', [name])[0]);
    check('which zones let screens be found', ['FedoraWorkstation', 'public', 'home', 'trusted'].every(finds) && !['FedoraServer', 'drop', 'nm-shared'].some(finds), null);
    zone('addService', '(ssi)', ['FedoraServer', 'mdns', 3]);
    check('and they are found once mDNS is let in', finds('FedoraServer'), zone('getZoneSettings2', '(s)', ['FedoraServer']));
    until('which ends by itself', () => !finds('FedoraServer'));
    const rule = doorRule('192.168.1.20'), there = () => zone('getRichRules', '(s)', ['public'])[0];
    zone('addRichRule', '(ssi)', ['public', rule, 3]);
    check('the rule is taken', there().length === 1 && there()[0].includes('192.168.1.20'), there());
    let again = '';
    try {
        zone('addRichRule', '(ssi)', ['public', rule, 3]);
    } catch (error) {
        again = error.message;
    }
    check('twice is told by its name', again.includes('ALREADY_ENABLED'), again);
    until('it goes by itself', () => !there().length);
    check('and is gone after its time', true);
}

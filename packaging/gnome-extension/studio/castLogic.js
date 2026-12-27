// Casting's rules without any of GNOME's objects (Simple Manager): plain functions, tested in tests/unit/cast.test.ts.
// GNOME Network Displays does Miracast; the names and formats here are its own (0.99). Google Cast is cast_sender.py's.

/** Each cast is a systemd user service of this name, and its description ends with the screen's name. */
export const STREAM = 'gnome-network-displays-stream-';
/** The one of cast_sender.py. */
export const FAST = 'simple-manager-cast.service';
export const FAST_ABOUT = 'Casting to ';
const ABOUT = ['GNOME Network Displays stream for ', FAST_ABOUT];
/** Whether a sound device is one that a cast has made. */
export const isCastSound = name => ['gnome_network_displays', 'simple_manager_cast'].some(s => name?.startsWith(s));

const tidy = name => String(name ?? '').replace(/[\s\p{C}]+/gu, ' ').trim().slice(0, 80) || 'Unnamed screen';

/** How a screen is reached, by the program's number; told when one screen is found in more than one way. */
const HOW = {3: 'Wi-Fi Direct', 4: 'home network', 5: 'Google Cast'};

/**
 * The screens to offer, by name, from the service's Displays property (unpacked) and the Google Cast devices that
 * cast_sender.py has found: those have an address. While that program doesn't work, `devices` is null and the service's are offered.
 */
export const screens = (displays, devices) => [
    ...(displays ?? []).filter(d => typeof d.uuid === 'string' && d.uuid && !(devices && HOW[d.protocol] === 'Google Cast'))
        .map(d => ({uuid: d.uuid, name: tidy(d['display-name']), how: HOW[d.protocol]})),
    ...(devices ?? []).filter(d => isV4(d.ip) && Number.isInteger(d.port) && d.port > 0 && d.port < 65536)
        .map(d => ({uuid: d.id, name: tidy(d.name), how: 'Google Cast', ip: d.ip, port: d.port})),
].map(({how, ...s}, _i, all) => ({...s, name: how && all.filter(o => tidy(o.name) === s.name).length > 1 ? `${s.name} (${how})` : s.name}))
    .sort((a, b) => a.name.localeCompare(b.name));

/** What runs and what is left over from a crash, from systemd's list of units: [name, description, loaded, active, …]. */
export function streams(units) {
    const ours = (units ?? []).filter(([unit]) => unit.startsWith(STREAM) || unit === FAST);
    const live = ours.find(([, , , active]) => ['active', 'activating', 'deactivating'].includes(active));
    const about = live && ABOUT.find(a => live[1].startsWith(a));
    return {
        // cast_sender.py says itself when the device has the first picture (`answered`)
        live: live ? {unit: live[0], name: tidy(about ? live[1].slice(about.length) : 'the screen'), ...live[0] === FAST && {answered: live[3] === 'active'}} : null,
        failed: ours.filter(([, , , active]) => active === 'failed').map(([unit]) => unit),
    };
}

const isV4 = ip => /^\d{1,3}(?:\.\d{1,3}){3}$/.test(ip) && ip.split('.').every(n => Number(n) < 256);
const isV6 = ip => ip.length < 40 && /^[0-9a-f]{0,4}(?::[0-9a-f]{0,4}){2,7}$/i.test(ip);

/**
 * The screen's address, out of what a cast was started with: gnome-network-displays://sink?protocol=5&ip=192.168.1.20.
 * Null over Wi-Fi Direct, which has a firewall zone of its own, and for anything that isn't an address: it comes from the
 * network and goes into a firewall rule.
 */
export function tvAddress(uri) {
    const query = /^gnome-network-displays:\/\/sink\/?\?(.+)$/.exec(uri ?? '')?.[1] ?? '';
    const value = query.split('&').find(p => p.startsWith('ip='))?.slice(3) ?? '';
    let ip;
    try {
        ip = decodeURIComponent(value).replace(/%.*$/, ''); // fe80::1%wlp3s0: the rule takes no adapter
    } catch {
        return null;
    }
    return isV4(ip) || isV6(ip) ? ip : null;
}

/**
 * Whether a firewall zone (firewalld's settings, unpacked) already lets a screen connect: it chooses 7236 or a high port.
 * A hotspot's zone accepts, but what comes in and isn't listed is refused by its last rule.
 */
export const letsIn = zone => (zone?.target === 'ACCEPT' && !zone.rules_str?.includes('rule priority="32767" reject')) || (zone?.ports ?? []).some(([ports, protocol]) => {
    const [from, to = from] = String(ports).split('-').map(Number);
    return protocol === 'tcp' && from <= 7236 && to >= 60999;
});

/** Whether a zone lets screens on the home network be found: they answer by mDNS (Chromecast, and Miracast over the network). */
export const letsFind = zone => letsIn({...zone, ports: []}) || !!zone?.services?.includes('mdns') || (zone?.ports ?? []).some(([ports, protocol]) => {
    const [from, to = from] = String(ports).split('-').map(Number);
    return protocol === 'udp' && from <= 5353 && to >= 5353;
});

/** The Wi-Fi Direct adapter a cast connects with, out of the same address; null for a screen on the home network. */
export const directDevice = uri => /[?&]device=(\/org\/freedesktop\/NetworkManager\/Devices\/\d+)(?:&|$)/.exec(uri ?? '')?.[1] ?? null;

/** Lets one address in, and only to the ports programs use. */
export const doorRule = ip => `rule family="${isV4(ip) ? 'ipv4' : 'ipv6'}" source address="${ip}" port port="1025-65535" protocol="tcp" accept`;

/** The network adapter an address is reached through, from `ip route get`. */
export const routeDevice = text => /\bdev ([\w.@-]{1,32})\b/.exec(text ?? '')?.[1] ?? null;

/** The adapter of the home network, out of `ip route show default`: a VPN or its kill switch may come first, but is no real adapter. */
export function homeAdapter(routes, isReal) {
    const adapters = String(routes ?? '').split('\n').map(routeDevice).filter(Boolean);
    return adapters.find(isReal) ?? adapters[0] ?? null;
}

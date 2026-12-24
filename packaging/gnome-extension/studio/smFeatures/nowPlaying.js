import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import Pango from 'gi://Pango';
import St from 'gi://St';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';

/** The players GNOME's own notification list follows; null on a GNOME version that keeps them elsewhere. */
export const mediaSource = () => Main.panel.statusArea.dateMenu?._messageList?._messageView?._mediaSource ?? null;
export const playing = source => source?.players.find(p => p.status === 'Playing' && p.trackTitle) ?? null;

/**
 * The song that is playing, beside the clock (Simple Manager).
 *
 * It reads the players GNOME's own notification list already follows, so it
 * adds no polling and nothing on the bus. It is part of the clock's button:
 * a click opens GNOME's calendar and notifications, whose music controls work
 * as always. A GNOME version that keeps its players elsewhere shows no song.
 */
export class NowPlaying {
    constructor() {
        const menu = Main.panel.statusArea.dateMenu;
        this._source = mediaSource();
        const box = menu?._clockDisplay?.get_parent();
        if (!this._source || !box)
            return;
        this._cover = new St.Icon({style_class: 'sm-now-playing-cover', fallback_icon_name: 'audio-x-generic-symbolic'});
        this._title = new St.Label({style_class: 'sm-now-playing-title', y_align: Clutter.ActorAlign.CENTER});
        this._title.clutter_text.ellipsize = Pango.EllipsizeMode.END;
        this._box = new St.BoxLayout({style_class: 'sm-now-playing', y_align: Clutter.ActorAlign.CENTER, visible: false});
        this._box.add_child(this._cover);
        this._box.add_child(this._title);
        box.insert_child_at_index(this._box, 0);
        this._source.connectObject(
            'player-added', (_source, player) => this._watch(player),
            'player-removed', (_source, player) => {
                player.disconnectObject(this);
                this._sync();
            }, this);
        for (const player of this._source.players)
            this._watch(player);
    }

    _watch(player) {
        player.disconnectObject(this);
        player.connectObject('changed', () => this._sync(), this);
        this._sync();
    }

    _sync() {
        const player = playing(this._source);
        this._box.visible = !!player;
        if (!player)
            return;
        const artist = player.trackArtists?.[0];
        this._title.text = artist ? `${player.trackTitle} · ${artist}` : player.trackTitle;
        const cover = player.trackCoverUrl;
        if (cover === this._coverUrl)
            return;
        this._coverUrl = cover;
        // As GNOME's own music card loads it
        this._cover.gicon = cover ? new Gio.FileIcon({file: Gio.File.new_for_uri(cover)}) : null;
    }

    destroy() {
        this._source?.disconnectObject(this);
        for (const player of this._source?.players ?? [])
            player.disconnectObject(this);
        this._box?.destroy();
    }
}

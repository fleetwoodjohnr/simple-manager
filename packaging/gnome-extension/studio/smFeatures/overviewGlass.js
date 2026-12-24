import St from 'gi://St';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import {WallpaperGlass} from '../widgetBackground.js';

/** The wallpaper, blurred and tinted, behind GNOME's overview on every display (Simple Manager). */
export class OverviewGlass {
    constructor() {
        Main.layoutManager.connectObject('monitors-changed', () => this._build(), this);
        this._build();
    }

    _build() {
        this._clear();
        this._hosts = Main.layoutManager.monitors.map((m, monitor) => {
            const host = new St.Widget({name: 'smOverviewGlass', reactive: false, x: m.x, y: m.y, width: m.width, height: m.height});
            Main.layoutManager.overviewGroup.insert_child_at_index(host, 0);
            const glass = new WallpaperGlass(host, {monitor}, {blur_radius: 60, corner_radius: 0, dark: true, tinted: true});
            const tint = new St.Widget({style_class: 'sm-overview-tint'});
            for (const layer of [glass, tint]) {
                host.add_child(layer);
                layer.set_size(m.width, m.height);
            }
            return host;
        });
    }

    _clear() {
        this._hosts?.forEach(host => host.destroy());
        this._hosts = null;
    }

    destroy() {
        Main.layoutManager.disconnectObject(this);
        this._clear();
    }
}

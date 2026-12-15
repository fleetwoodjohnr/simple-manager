// Simple Manager's GNOME Shell extension (GPL-3.0-or-later). Each part is a module of its own; so far the firewall
// shield in the top bar.
import {Extension} from 'resource:///org/gnome/shell/extensions/extension.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import {FirewallIndicator} from './firewall.js';

export default class SimpleManagerExtension extends Extension {
    enable() {
        this._firewall = new FirewallIndicator();
        Main.panel.statusArea.quickSettings.addExternalIndicator(this._firewall);
    }

    disable() {
        this._firewall?.destroy();
        this._firewall = null;
    }
}

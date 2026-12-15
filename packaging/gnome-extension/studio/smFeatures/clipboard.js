import {afterFirstFrame, CLIPBOARD_HELPER} from '../windowInfo.js';

/**
 * wl-copy and wl-paste (KeePassXC clears a copied password with
 * `wl-copy -c`) open a 1×1 window and wait for keyboard focus. Mutter does
 * not focus a window that opens while another one has focus, so they hang:
 * the clipboard is never cleared and the window sits in the dock. Give it
 * focus, and give focus back once it has closed.
 */
export class ClipboardFocus {
    constructor() {
        this._waiting = new Set();
        this._helpers = new Set();
        global.display.connectObject('window-created', (_display, window) => this._created(window), this);
    }

    update() {}

    _created(window) {
        const previous = global.display.focus_window;
        const cancel = afterFirstFrame(window, () => {
            this._waiting.delete(cancel);
            // Its app id is only known once it has drawn.
            if (window.get_wm_class() !== CLIPBOARD_HELPER || window.has_focus())
                return;
            this._helpers.add(window);
            window.connectObject('unmanaged', () => {
                window.disconnectObject(this);
                this._helpers.delete(window);
                // focus(), not activate(): the Terminal widget stays lowered.
                if (previous?.get_compositor_private() && !previous.has_focus())
                    previous.focus(global.display.get_current_time_roundtrip());
            }, this);
            window.activate(global.display.get_current_time_roundtrip());
        });
        this._waiting.add(cancel);
    }

    destroy() {
        global.display.disconnectObject(this);
        for (const cancel of this._waiting)
            cancel();
        this._waiting.clear();
        for (const window of this._helpers)
            window.disconnectObject(this);
        this._helpers.clear();
    }
}

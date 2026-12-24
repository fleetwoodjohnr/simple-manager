import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

import {ExtensionState} from 'resource:///org/gnome/shell/misc/extensionUtils.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import {SPACINGS, cellSizes, closeRows, moveToCells, withCells} from './iconGridLogic.js';
import {STATE_DIR} from './store.js';

const DING = 'ding@rastersoft.com';
const POSITION = 'metadata::nautilus-icon-position2', OLD_POSITION = 'metadata::nautilus-icon-position';
/** Stopping with an error this soon after its start counts against our copy; after two of those it runs as it is. */
const SOON_MS = 10000;
/** Room that Desktop Icons NG leaves around pictures and names; a smaller cell has none to spare. */
const TIGHT_CSS = '\n.icon-item { padding: 1px; }\n.file-item { padding: 0; border-width: 1px; }\n';

const join = (...parts) => GLib.build_filenamev(parts);

/**
 * Desktop icons closer together (Simple Manager).
 *
 * Desktop Icons NG runs a program of its own for the icons, with cells of a fixed size. It is started from a folder of
 * links to its own files, in which only the three files with those sizes are different. What is installed isn't touched,
 * and if anything is not as expected, it starts as it always did.
 */
export class IconSpacing {
    constructor() {
        this._spacing = 'normal';
        this._failures = 0;
        this._folder = join(GLib.get_user_cache_dir(), 'simple-manager-icons');
        Main.extensionManager.connectObject('extension-state-changed', (_m, extension) => extension.uuid === DING && this._sync(), this);
    }

    set(spacing) {
        const wanted = SPACINGS.includes(spacing) ? spacing : 'normal';
        if (wanted === this._spacing && this._ding)
            return; // another setting changed
        this._spacing = wanted;
        this._failures = 0;
        this._sync();
    }

    /** What the icons use now, for tests. */
    get running() {
        return this._ding?.data?.currentProcess?.subprocess ? this._isOurs ? this._processSpacing : 'normal' : null;
    }

    get _isOurs() {
        return !!this._process && this._process === this._ding?.data?.currentProcess?.subprocess;
    }

    /** The file that says which spacing the saved positions of the icons belong to. */
    get _note() {
        return join(GLib.path_get_dirname(STATE_DIR), 'icon-spacing');
    }

    _sync() {
        const extension = Main.extensionManager.lookup(DING), ding = extension?.stateObj;
        if (ding !== this._ding)
            this._unwrap();
        if (!ding?.data || typeof ding.launchDesktop !== 'function' || typeof ding.killCurrentProcess !== 'function' || typeof ding.getDesktopGeometry !== 'function')
            return;
        if (!this._ding && this._spacing === 'normal' && this._saved() === 'normal')
            return; // nothing to do with it at all
        if (!this._ding) {
            this._ding = ding;
            const own = this, launch = ding.launchDesktop;
            ding.launchDesktop = function () {
                own._launch(launch);
            };
        }
        // Asked for, not running: a version that can't have it isn't started again and again.
        const asked = this._isOurs ? this._asked : 'normal';
        if (extension.state === ExtensionState.ACTIVE && this.running && !this._failures && (asked !== this._spacing || !this._isOurs && this._saved() !== asked))
            this._restart(ding);
    }

    _restart(ding) {
        ding.killCurrentProcess();
        ding.launchDesktop();
    }

    _launch(launch) {
        const ding = this._ding;
        let spacing = this._spacing;
        try {
            if (this._failures > 1 || spacing !== 'normal' && !this._prepare(ding.path, spacing))
                spacing = 'normal';
            this._movePositions(ding, spacing);
        } catch (error) {
            console.warn(`simple-manager: desktop icons keep their usual spacing: ${error.message}`);
            spacing = 'normal';
        }
        if (spacing !== 'normal')
            Object.defineProperty(ding, 'path', {value: this._folder, configurable: true});
        try {
            launch.call(ding);
        } finally {
            delete ding.path;
        }
        const process = this._process = ding.data.currentProcess?.subprocess ?? null, started = GLib.get_monotonic_time();
        this._processSpacing = spacing;
        this._asked = this._spacing;
        if (!process || spacing === 'normal')
            return;
        process.wait_async(null, (_p, result) => {
            process.wait_finish(result);
            const stopped = process.get_if_signaled() && process.get_term_sig() === 15;
            if (!process.get_successful() && !stopped && GLib.get_monotonic_time() - started < SOON_MS * 1000 && ++this._failures === 2)
                console.warn('simple-manager: Desktop Icons NG does not run with other spacing; it runs as usual now');
        });
    }

    /** The folder of links, made anew each time, so it is never one of an older version. False: its files aren't as expected. */
    _prepare(path, spacing) {
        const read = name => new TextDecoder().decode(GLib.file_get_contents(join(path, 'app', name))[1]);
        const enums = read('enums.js'), cells = cellSizes(enums, spacing), grid = closeRows(read('desktopGrid.js'));
        if (!cells || !grid) {
            console.warn('simple-manager: this version of Desktop Icons NG has other icon sizes; its spacing stays as it is');
            return false;
        }
        const own = {'enums.js': withCells(enums, cells), 'desktopGrid.js': grid, 'stylesheet.css': read('stylesheet.css') + TIGHT_CSS};
        const app = join(this._folder, 'app');
        for (const folder of [app, this._folder]) {
            for (const name of children(folder)) {
                if (folder !== this._folder || name !== 'app')
                    GLib.unlink(join(folder, name));
            }
        }
        GLib.mkdir_with_parents(app, 0o700);
        const link = (folder, name, target) => Gio.File.new_for_path(join(folder, name)).make_symbolic_link(target, null);
        for (const name of children(path).filter(n => n !== 'app'))
            link(this._folder, name, join(path, name));
        for (const name of children(join(path, 'app')).filter(n => !(n in own)))
            link(app, name, join(path, 'app', name));
        for (const [name, text] of Object.entries(own))
            GLib.file_set_contents(join(app, name), text);
        return true;
    }

    _saved() {
        try {
            const spacing = new TextDecoder().decode(GLib.file_get_contents(this._note)[1]).trim();
            return SPACINGS.includes(spacing) ? spacing : 'normal';
        } catch {
            return 'normal';
        }
    }

    /** Every icon into the same column and row of the new grid, while the program that shows them isn't running. */
    _movePositions(ding, spacing) {
        const from = this._saved();
        if (from === spacing)
            return;
        const enums = new TextDecoder().decode(GLib.file_get_contents(join(ding.dir.get_path(), 'app', 'enums.js'))[1]);
        const size = ding.getSettings('org.gnome.shell.extensions.ding').get_string('icon-size');
        const [before, after] = [from, spacing].map(s => cellSizes(enums, s)?.[size]);
        const areas = ding.getDesktopGeometry().recursiveUnpack();
        const primary = areas.find(a => a.monitorIndex === a.primaryMonitor);
        if (before && after && primary) {
            const icons = saved().map(i => ({...i, x: i.x + primary.x, y: i.y + primary.y}));
            moveToCells(icons, areas, before, after).forEach((to, i) => {
                if (!to)
                    return;
                const info = new Gio.FileInfo();
                info.set_attribute_string(OLD_POSITION, '');
                info.set_attribute_string(POSITION, `${to.x - primary.x},${to.y - primary.y}`);
                try {
                    icons[i].file.set_attributes_from_info(info, Gio.FileQueryInfoFlags.NONE, null);
                } catch (error) {
                    console.warn(`simple-manager: an icon keeps its place: ${error.message}`);
                }
            });
        }
        GLib.mkdir_with_parents(GLib.path_get_dirname(this._note), 0o700);
        GLib.file_set_contents(this._note, spacing);
    }

    _unwrap() {
        if (this._ding)
            delete this._ding.launchDesktop;
        this._ding = this._process = null;
    }

    destroy() {
        Main.extensionManager.disconnectObject(this);
        this._spacing = 'normal';
        const ding = this._ding, restart = ding && this.running && this.running !== 'normal';
        if (restart)
            this._restart(ding);
        this._unwrap();
    }
}

function children(path) {
    const names = [];
    try {
        const list = Gio.File.new_for_path(path).enumerate_children('standard::name', Gio.FileQueryInfoFlags.NOFOLLOW_SYMLINKS, null);
        for (let info = list.next_file(null); info; info = list.next_file(null))
            names.push(info.get_name());
        list.close(null);
    } catch (error) {
        if (!error.matches(Gio.IOErrorEnum, Gio.IOErrorEnum.NOT_FOUND))
            throw error;
    }
    return names;
}

/** The icons that have a saved place: what is in the desktop folder, and the Home and Trash icons. */
function saved() {
    const desktop = GLib.get_user_special_dir(GLib.UserDirectory.DIRECTORY_DESKTOP);
    const files = desktop ? children(desktop).map(n => Gio.File.new_for_path(join(desktop, n))) : [];
    files.push(Gio.File.new_for_path(GLib.get_home_dir()), Gio.File.new_for_uri('trash:///'));
    return files.flatMap(file => {
        try {
            const info = file.query_info(`${POSITION},${OLD_POSITION}`, Gio.FileQueryInfoFlags.NONE, null);
            const at = (info.get_attribute_string(POSITION) || info.get_attribute_string(OLD_POSITION) || '').split(',').map(parseFloat);
            return at.length === 2 && at.every(Number.isFinite) ? [{file, x: at[0], y: at[1]}] : [];
        } catch {
            return []; // no Trash without gvfs
        }
    });
}

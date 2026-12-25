// Small building blocks for the island (Simple Manager).
import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import GnomeDesktop from 'gi://GnomeDesktop';
import Pango from 'gi://Pango';
import St from 'gi://St';

const {CENTER} = Clutter.ActorAlign;

function box(orientation, params, children) {
    const b = new St.BoxLayout({orientation, ...params});
    children.filter(Boolean).forEach(c => b.add_child(c));
    return b;
}

export const hbox = (params = {}, ...children) => box(Clutter.Orientation.HORIZONTAL, params, children);
export const vbox = (params = {}, ...children) => box(Clutter.Orientation.VERTICAL, params, children);

export function label(text, style_class = '', params = {}) {
    const l = new St.Label({text, style_class, y_align: CENTER, ...params});
    l.clutter_text.ellipsize = Pango.EllipsizeMode.END;
    return l;
}

/** Several lines, wrapped. */
export function wrapped(text, style_class = '', params = {}) {
    const l = label(text, style_class, params);
    l.clutter_text.set({line_wrap: true, line_wrap_mode: Pango.WrapMode.WORD_CHAR, ellipsize: Pango.EllipsizeMode.NONE});
    return l;
}

/**
 * For whatever the shell shows over windows. GNOME may put the picture of a window that covers a whole display straight on
 * the screen, without anything the shell draws over it, and with the bar in the dock a maximized window covers it too: the
 * dock was out, but flashed or wasn't seen. While this is on, GNOME draws both. Call it with whether it has to.
 */
export function drawOver() {
    let on = false;
    return want => {
        if (want === on)
            return;
        on = want;
        if (on)
            global.compositor.disable_unredirect();
        else
            global.compositor.enable_unredirect();
    };
}

const drawn = Gio.File.new_for_uri(import.meta.url).resolve_relative_path('../../../icons');
const symbols = new Map();

/** The picture for one of GNOME's icon names: from this extension's own thin set if it has it (icons/), else the theme's. */
export function symbol(name) {
    if (!symbols.has(name)) {
        const file = drawn.get_child(`${name}.svg`);
        symbols.set(name, file.query_exists(null) ? new Gio.FileIcon({file}) : new Gio.ThemedIcon({name}));
    }
    return symbols.get(name);
}

export const icon = (what, icon_size, style_class = '') => new St.Icon({
    gicon: typeof what === 'string' ? symbol(what) : what, icon_size, style_class, y_align: CENTER, x_align: CENTER,
});

/** The time and the date as texts, the time as GNOME's clock settings want it. `settings`: org.gnome.desktop.interface */
export function clockTexts(settings, date) {
    const now = GLib.DateTime.new_now_local(), seconds = settings.get_boolean('clock-show-seconds') ? ':%S' : '';
    return [now.format(settings.get_string('clock-format') === '24h' ? `%H:%M${seconds}` : `%-I:%M${seconds} %p`), now.format(date)];
}

/** `what`: an actor, or the button's text. `name` is read out, and needed where there is no text. */
export function button(what, style_class, act, name = null, params = {}) {
    const b = new St.Button({style_class, can_focus: true, reactive: true, track_hover: true, y_align: CENTER, ...params,
        ...(typeof what === 'string' ? {label: what} : {child: what})});
    if (name)
        b.accessible_name = name;
    b.connect('clicked', () => act(b));
    return b;
}

export const iconButton = (name, icon_name, act, style_class = 'sm-isl-icon-button') => button(icon(icon_name, 15), style_class, act, name);

export function entry(hint, act, params = {}) {
    const e = new St.Entry({style_class: 'sm-isl-entry', hint_text: hint, can_focus: true, track_hover: true, x_expand: true, accessible_name: hint, ...params});
    e.clutter_text.connect('activate', () => act?.(e.text));
    return e;
}

export function scroll(child, params = {}) {
    const view = new St.ScrollView({style_class: 'sm-isl-scroll', x_expand: true, y_expand: true, hscrollbar_policy: St.PolicyType.NEVER,
        vscrollbar_policy: St.PolicyType.AUTOMATIC, overlay_scrollbars: true, ...params});
    view.child = child;
    return view;
}

/** A row of choices of which one is on. */
export function choices(items, picked, act) {
    const row = hbox({style_class: 'sm-isl-choices'});
    const buttons = items.map(([id, name]) => button(name, 'sm-isl-choice', () => {
        mark(id);
        act(id);
    }));
    const mark = id => buttons.forEach((b, i) => b[items[i][0] === id ? 'add_style_pseudo_class' : 'remove_style_pseudo_class']('checked'));
    buttons.forEach(b => row.add_child(b));
    mark(picked);
    return row;
}

/** A picture that fills its frame, as a style; null for an address that isn't a plain local file's (a player chooses its own). */
export function filling(uri) {
    const safe = uri?.replace(/['();]/g, c => `%${c.charCodeAt(0).toString(16)}`) ?? '';
    return /^file:\/\/\/[^"'()\\\s;]+$/.test(safe) ? `background-image: url("${safe}"); background-size: cover;` : null;
}

/** A song's cover with round corners: only a widget's background is cut to them, an icon isn't. */
export function cover(size, style_class) {
    const note = icon('audio-x-generic-symbolic', Math.round(size / 2), 'sm-isl-faint');
    const frame = new St.Bin({style_class, width: size, height: size, child: note, y_align: CENTER});
    frame.show_cover = uri => {
        frame.style = filling(uri);
        note.visible = !frame.style;
    };
    return frame;
}

/** Something to look at while there is nothing. */
export const empty = (icon_name, title, text) => vbox({style_class: 'sm-isl-empty', x_expand: true, y_expand: true, x_align: CENTER, y_align: CENTER},
    icon(icon_name, 34, 'sm-isl-faint'), label(title, 'sm-isl-heading', {x_align: CENTER}), text && wrapped(text, 'sm-isl-muted', {x_align: CENTER}));

/** A drawing with the highlight colour at hand: `paint(cr, width, height, [r, g, b])`. */
export function drawing(paint, params = {}) {
    const area = new St.DrawingArea({style_class: 'sm-isl-accent', ...params});
    area.connect('repaint', () => {
        const cr = area.get_context(), [width, height] = area.get_surface_size(), c = area.get_theme_node().get_foreground_color();
        try {
            paint(cr, width, height, [c.red / 255, c.green / 255, c.blue / 255]);
        } finally {
            cr.$dispose();
        }
    });
    return area;
}

// -- small pictures of files, made and kept where GNOME's Files keeps them ---------------------------------------------

let factory = null;
const waiting = [];
let busy = false;

/** The file type's icon at first, then its picture. Pictures are made one after the other. */
export function thumbnail(file, size, shown = null) {
    const image = new St.Icon({icon_size: size, y_align: CENTER, x_align: CENTER});
    const cancel = new Gio.Cancellable();
    image.connect('destroy', () => cancel.cancel());
    file.query_info_async('standard::content-type,standard::icon,standard::size,time::modified', Gio.FileQueryInfoFlags.NONE, GLib.PRIORITY_LOW, cancel, (_f, result) => {
        try {
            const info = file.query_info_finish(result);
            image.gicon = info.get_icon();
            waiting.push({file, image, shown, cancel, type: info.get_content_type(), size: info.get_size(), mtime: info.get_modification_date_time()?.to_unix() ?? 0});
            next();
        } catch {
            if (!cancel.is_cancelled())
                image.icon_name = 'image-missing-symbolic';
        }
    });
    return image;
}

function next() {
    if (busy)
        return;
    const job = waiting.shift();
    if (!job)
        return;
    if (job.cancel.is_cancelled()) {
        next();
        return;
    }
    factory ??= GnomeDesktop.DesktopThumbnailFactory.new(GnomeDesktop.DesktopThumbnailSize.LARGE);
    const uri = job.file.get_uri(), {type, mtime, size} = job;
    const show = path => {
        if (!path || job.cancel.is_cancelled())
            return;
        const picture = Gio.File.new_for_path(path);
        if (!job.shown?.(picture.get_uri()))
            job.image.gicon = new Gio.FileIcon({file: picture});
    };
    const have = factory.lookup(uri, mtime);
    if (have) {
        show(have);
        next();
        return;
    }
    // A picture GNOME can't make a small one of shows itself, unless it is huge.
    const itself = () => {
        if (type?.startsWith('image/') && size <= 12 << 20)
            show(job.file.get_path());
    };
    if (!type || !factory.can_thumbnail(uri, type, mtime)) {
        itself();
        next();
        return;
    }
    busy = true;
    const done = () => {
        busy = false;
        next();
    };
    factory.generate_thumbnail_async(uri, type, null, (_o, made) => {
        try {
            const pixbuf = factory.generate_thumbnail_finish(made);
            factory.save_thumbnail_async(pixbuf, uri, mtime, null, (_p, saved) => {
                try {
                    factory.save_thumbnail_finish(saved);
                    const path = factory.lookup(uri, mtime);
                    if (path)
                        show(path);
                } catch {
                    itself();
                }
                done();
            });
        } catch {
            itself();
            done();
        }
    });
}

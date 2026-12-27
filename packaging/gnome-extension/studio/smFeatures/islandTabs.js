// The island's tabs (Simple Manager). Each is made the first time it is shown, and does nothing while it is hidden;
// only the clipboard and screen time listen all the time, and only while their tabs are switched on.
import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Meta from 'gi://Meta';
import Shell from 'gi://Shell';
import St from 'gi://St';

import * as SystemActions from 'resource:///org/gnome/shell/misc/systemActions.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as MessageTray from 'resource:///org/gnome/shell/ui/messageTray.js';
import {QuickMenuToggle, QuickSlider, QuickToggle} from 'resource:///org/gnome/shell/ui/quickSettings.js';
import {loadRemoteSearchProviders} from 'resource:///org/gnome/shell/ui/remoteSearch.js';
import {captureScreenshot} from 'resource:///org/gnome/shell/ui/screenshot.js';
import {Slider} from 'resource:///org/gnome/shell/ui/slider.js';

import {
    addTime, agoText, appGroup, clipKind, clockText, conversion, conversions, dayKey, extension, freeName, isSecret, monthDays,
    parseCpu, parseDisks, parseMemory, parseNetwork, parseReminder, remember, sameDay, screenTime, sizeText, spanText, week,
} from '../islandLogic.js';
import {
    ISLAND_DIR, STATE_DIR, addReminder, addTodo, completeReminder, loadReminders, loadTodos, readJson, removeTodo, updateTodo, writeJson,
} from '../store.js';
import {cast} from './cast.js';
import {button, choices, cover, drawing, empty, entry, filling, hbox, icon, iconButton, label, scroll, symbol, thumbnail, vbox, wrapped} from './islandUi.js';
import {mediaSource} from './nowPlaying.js';

const {CENTER, START, END} = Clutter.ActorAlign;
const ASSETS = '/opt/Simple Manager/resources/py/vendor/desktop_studio/assets';

const stored = name => readJson(`${ISLAND_DIR}/${name}.json`);
function store(name, value) {
    GLib.mkdir_with_parents(ISLAND_DIR, 0o700); // notes and copies are nobody else's
    return writeJson(`${ISLAND_DIR}/${name}.json`, value);
}
const openUri = uri => Gio.AppInfo.launch_default_for_uri(uri, global.create_app_launch_context(0, -1));
const attempt = (what, act) => {
    try {
        return act();
    } catch (error) {
        console.warn(`simple-manager: ${what}: ${error.message}`);
        return null;
    }
};
const text = path => {
    try {
        return new TextDecoder().decode(GLib.file_get_contents(path)[1]);
    } catch {
        return '';
    }
};

class Tab {
    constructor(island, [id, name, icon_name]) {
        this.island = island;
        this.id = id;
        this.name = name;
        this.icon = icon_name;
        this._timers = new Map();
    }

    build() {
        return new St.Widget();
    }

    shown() {}

    hidden() {
        this._stopTimers();
    }

    /** Runs `act` now and every `ms` until the tab is hidden. */
    _every(ms, act) {
        this._stop('tick');
        act();
        this._timers.set('tick', GLib.timeout_add(GLib.PRIORITY_DEFAULT, ms, () => {
            act();
            return GLib.SOURCE_CONTINUE;
        }));
    }

    _after(name, ms, act) {
        this._stop(name);
        this._timers.set(name, GLib.timeout_add(GLib.PRIORITY_DEFAULT, ms, () => {
            this._timers.delete(name);
            act();
            return GLib.SOURCE_REMOVE;
        }));
    }

    _stop(name) {
        if (this._timers.has(name))
            GLib.source_remove(this._timers.get(name));
        this._timers.delete(name);
    }

    _stopTimers() {
        for (const name of [...this._timers.keys()])
            this._stop(name);
    }

    destroy() {
        this._stopTimers();
        this.actor?.destroy();
        this.actor = null;
    }
}

// -- music -------------------------------------------------------------------------------------------------------------

class Music extends Tab {
    build() {
        this._source = mediaSource();
        this._cover = cover(104, 'sm-isl-art');
        this._title = label('', 'sm-isl-title');
        this._artist = button('', 'sm-isl-artist', () => {
            this._player?.raise();
            this.island.close();
        }, null, {x_align: START});
        this._previous = button(icon('media-skip-backward-symbolic', 22), 'sm-isl-round', () => this._player?.previous(), 'Previous');
        this._playIcon = icon('media-playback-start-symbolic', 30);
        this._play = button(this._playIcon, 'sm-isl-round', () => this._player?.playPause(), 'Play or pause');
        this._next = button(icon('media-skip-forward-symbolic', 22), 'sm-isl-round', () => this._player?.next(), 'Next');
        this._volume = new Slider(0);
        this._volume.set({x_expand: true, y_align: CENTER, accessible_name: 'Volume of this app'});
        this._volume.add_style_class_name('sm-isl-slider');
        this._volume.connect('notify::value', () => {
            if (!this._reading)
                this._set('Volume', new GLib.Variant('d', this._volume.value));
        });
        this._volumeRow = hbox({style_class: 'sm-isl-row'}, icon('audio-volume-medium-symbolic', 14, 'sm-isl-faint'), this._volume);
        this._wave = drawing((...args) => this._paintWave(...args), {height: 26, x_expand: true, reactive: true});
        this._wave.connect('button-press-event', (_a, event) => {
            const [ok, x] = this._wave.transform_stage_point(...event.get_coords());
            if (ok && this._length && this._track)
                this._seek(Math.max(0, Math.min(1, x / this._wave.width)) * this._length);
            return Clutter.EVENT_STOP;
        });
        this._at = label('', 'sm-isl-clock');
        this._left = label('', 'sm-isl-clock', {x_expand: true, x_align: END});
        this._dots = hbox({style_class: 'sm-isl-players', x_align: CENTER});
        this._main = vbox({x_expand: true, y_expand: true, style_class: 'sm-isl-music'},
            hbox({style_class: 'sm-isl-music-top'}, this._cover,
                vbox({x_expand: true, y_align: CENTER, style_class: 'sm-isl-tight'}, this._title, this._artist),
                vbox({y_align: CENTER, style_class: 'sm-isl-music-side'}, hbox({style_class: 'sm-isl-row', x_align: CENTER}, this._previous, this._play, this._next), this._volumeRow)),
            this._wave, hbox({}, this._at, this._left), this._dots);
        this._none = empty('folder-music-symbolic', 'Nothing is playing', 'Start a song or a video in any app, and it shows here.');
        const both = new St.Widget({layout_manager: new Clutter.BinLayout()});
        both.add_child(this._main);
        both.add_child(this._none);
        return both;
    }

    shown() {
        this._source?.disconnectObject(this);
        this._source?.connectObject('player-added', () => this._sync(), 'player-removed', () => this._sync(), this);
        this._every(1000, () => this._sync());
    }

    hidden() {
        super.hidden();
        this._source?.disconnectObject(this);
    }

    get height() {
        return this._player ? (this._dotCount > 1 ? 250 : 232) : undefined;
    }

    _sync() {
        const players = this._source?.players ?? [];
        if (!players.includes(this._picked))
            this._picked = null;
        const player = this._picked ?? players.find(p => p.status === 'Playing') ?? players[0];
        this._player = player;
        this.island._sync(); // the island is lower while a song shows
        this._main.visible = !!player;
        this._none.visible = !player;
        if (!player)
            return;
        const {trackTitle, trackArtists, trackCoverUrl, status} = player;
        this._title.text = trackTitle ?? '';
        this._artist.label = trackArtists?.join(', ') || player.app?.get_name() || '';
        if (trackCoverUrl !== this._coverUrl) {
            this._coverUrl = trackCoverUrl;
            this._cover.show_cover(trackCoverUrl);
        }
        this._playIcon.gicon = symbol(status === 'Playing' ? 'media-playback-pause-symbolic' : 'media-playback-start-symbolic');
        this._previous.reactive = !!player.canGoPrevious;
        this._next.reactive = !!player.canGoNext;
        if (this._dotCount !== players.length) {
            this._dotCount = players.length;
            this._dots.destroy_all_children();
            for (const p of players.length > 1 ? players : []) {
                this._dots.add_child(button(new St.Widget({style_class: 'sm-isl-player-dot'}), 'sm-isl-player', () => {
                    this._picked = p;
                    this._sync();
                }, p.app?.get_name() ?? 'Another player'));
            }
        }
        this._read(player);
    }

    _read(player) {
        Gio.DBus.session.call(player._busName, '/org/mpris/MediaPlayer2', 'org.freedesktop.DBus.Properties', 'GetAll', new GLib.Variant('(s)', ['org.mpris.MediaPlayer2.Player']),
            null, Gio.DBusCallFlags.NO_AUTO_START, 1000, null, (bus, result) => {
                let all;
                try {
                    [all] = bus.call_finish(result).recursiveUnpack();
                } catch {
                    all = {}; // a player that answers slowly or is gone
                }
                if (!this.actor || player !== this._player)
                    return;
                this._length = Number(all.Metadata?.['mpris:length'] ?? 0) / 1e6;
                this._track = all.CanSeek === false ? null : all.Metadata?.['mpris:trackid'];
                this._position = Math.min(Number(all.Position ?? 0) / 1e6, this._length || Infinity);
                this._volumeRow.visible = typeof all.Volume === 'number';
                if (this._volumeRow.visible) {
                    this._reading = true;
                    this._volume.value = Math.max(0, Math.min(1, all.Volume));
                    this._reading = false;
                }
                this._at.text = clockText(this._position);
                this._left.text = this._length ? `-${clockText(this._length - this._position)}` : '';
                this._wave.queue_repaint();
            });
    }

    _set(name, value) {
        Gio.DBus.session.call(this._player._busName, '/org/mpris/MediaPlayer2', 'org.freedesktop.DBus.Properties', 'Set',
            new GLib.Variant('(ssv)', ['org.mpris.MediaPlayer2.Player', name, value]), null, 0, 1000, null, null);
    }

    _seek(seconds) {
        attempt('seeking', () => Gio.DBus.session.call(this._player._busName, '/org/mpris/MediaPlayer2', 'org.mpris.MediaPlayer2.Player', 'SetPosition',
            new GLib.Variant('(ox)', [this._track, Math.round(seconds * 1e6)]), null, 0, 1000, null, null));
        this._after('seek', 150, () => this._read(this._player));
    }

    _paintWave(cr, width, height, [r, g, b]) {
        const middle = height / 2, at = this._length ? Math.max(3, Math.min(width - 3, width * this._position / this._length)) : 3;
        cr.setLineWidth(3);
        cr.setLineCap(1);
        cr.setSourceRGBA(1, 1, 1, 0.24);
        cr.moveTo(Math.min(width - 2, at + 8), middle);
        cr.lineTo(width - 2, middle);
        cr.stroke();
        cr.setSourceRGBA(r, g, b, 1);
        cr.moveTo(2, middle);
        for (let x = 2; x <= at - 6; x++)
            cr.lineTo(x, middle + 3.2 * Math.sin((x - 2) / 3.4));
        cr.stroke();
        cr.setSourceRGBA(1, 1, 1, 1);
        cr.setLineWidth(4);
        cr.moveTo(at, middle - 8);
        cr.lineTo(at, middle + 8);
        cr.stroke();
    }
}

// -- search ------------------------------------------------------------------------------------------------------------

/** Apps, and everything GNOME's own search finds: settings, files, sums and more, as chosen in Settings → Search. */
class Search extends Tab {
    build() {
        this._list = vbox({style_class: 'sm-isl-list', x_expand: true});
        this.entry = entry('Search apps, files and settings', () => this._rows[this._at]?.act());
        this.entry.primary_icon = icon('system-search-symbolic', 16, 'sm-isl-faint');
        this.entry.clutter_text.connect('text-changed', () => this._after('search', 90, () => this._search()));
        this.entry.clutter_text.connect('key-press-event', (_a, event) => {
            const step = {[Clutter.KEY_Down]: 1, [Clutter.KEY_Up]: -1}[event.get_key_symbol()];
            if (!step || !this._rows.length)
                return Clutter.EVENT_PROPAGATE;
            this._mark((this._at + step + this._rows.length) % this._rows.length);
            return Clutter.EVENT_STOP;
        });
        this._rows = [];
        this._view = scroll(this._list);
        return vbox({style_class: 'sm-isl-column'}, this.entry, this._view);
    }

    shown() {
        this.entry.text = '';
        this._search();
    }

    hidden() {
        super.hidden();
        this._cancel?.cancel();
    }

    _add(title, detail, image, act) {
        const row = {act: () => {
            this.island.close();
            attempt('opening a result', act);
        }};
        row.actor = button(hbox({style_class: 'sm-isl-row', x_expand: true}, image, label(title, 'sm-isl-strong'), detail && label(detail, 'sm-isl-muted', {x_expand: true})),
            'sm-isl-item', row.act, title, {x_expand: true});
        this._rows.push(row);
        this._list.add_child(row.actor);
        if (this._rows.length === 1)
            this._mark(0);
    }

    _mark(at) {
        this._rows[this._at]?.actor.remove_style_pseudo_class('checked');
        this._at = at;
        const {actor} = this._rows[at];
        actor.add_style_pseudo_class('checked');
        const {vadjustment} = this._view, {y1, y2} = actor.get_allocation_box();
        if (actor.has_allocation() && (y1 < vadjustment.value || y2 > vadjustment.value + vadjustment.page_size))
            vadjustment.value = Math.max(0, y1 - 8);
    }

    _search() {
        this._cancel?.cancel();
        const cancel = this._cancel = new Gio.Cancellable(), term = this.entry.text.trim();
        this._list.destroy_all_children();
        this._rows = [];
        this._at = 0;
        if (!term) {
            this._recent();
            return;
        }
        const path = term.startsWith('~/') ? GLib.get_home_dir() + term.slice(1) : term;
        if (path.startsWith('/') && GLib.file_test(path, GLib.FileTest.EXISTS)) {
            const file = Gio.File.new_for_path(path);
            this._add(file.get_basename() || '/', path, icon('folder-open-symbolic', 22), () => openUri(file.get_uri()));
        }
        const system = Shell.AppSystem.get_default();
        for (const id of Shell.AppSystem.search(term).flat().filter((x, i, all) => all.indexOf(x) === i)) {
            const app = system.lookup_app(id);
            if (!app?.app_info?.should_show() || this._rows.length >= 6)
                continue;
            this._add(app.get_name(), app.get_description() ?? '', app.create_icon_texture(24), () => app.activate());
        }
        if (term.length > 1)
            this._ask(term.split(/\s+/), cancel);
        this._web(term);
    }

    _web(term) {
        this._add(`Search the web for “${term}”`, '', icon('web-browser-symbolic', 22), () => openUri(`https://duckduckgo.com/?q=${encodeURIComponent(term)}`));
        this._webRow = this._rows.at(-1);
    }

    _ask(terms, cancel) {
        this._providers ??= loadRemoteSearchProviders(new Gio.Settings({schema_id: 'org.gnome.desktop.search-providers'}));
        for (const provider of this._providers) {
            (async () => {
                const ids = (await provider.getInitialResultSet(terms, cancel)).slice(0, 4);
                const metas = ids.length && !cancel.is_cancelled() ? await provider.getResultMetas(ids, cancel) : [];
                if (cancel.is_cancelled() || !this.actor)
                    return;
                for (const meta of metas) {
                    this._add(meta.name, (meta.description ?? provider.appInfo.get_name()).replace(/\s+/g, ' '),
                        meta.createIcon(24) ?? icon(provider.appInfo.get_icon(), 24), () => {
                            if (meta.clipboardText)
                                St.Clipboard.get_default().set_text(St.ClipboardType.CLIPBOARD, meta.clipboardText);
                            provider.activateResult(meta.id, terms);
                        });
                }
                // The web always comes last.
                if (this._webRow && this._rows.includes(this._webRow)) {
                    this._list.set_child_above_sibling(this._webRow.actor, null);
                    this._rows = [...this._rows.filter(r => r !== this._webRow), this._webRow];
                }
            })().catch(error => console.warn(`simple-manager: search: ${error.message}`));
        }
    }

    _recent() {
        const book = new GLib.BookmarkFile(), path = GLib.build_filenamev([GLib.get_user_data_dir(), 'recently-used.xbel']);
        const uris = GLib.file_test(path, GLib.FileTest.EXISTS) && attempt('recent files', () => {
            book.load_from_file(path);
            return book.get_uris().map(uri => ({uri, at: book.get_modified_date_time(uri).to_unix()})).sort((a, b) => b.at - a.at);
        }) || [];
        const files = uris.slice(0, 40).map(({uri}) => Gio.File.new_for_uri(uri)).filter(f => f.is_native() && f.query_exists(null)).slice(0, 10);
        this._list.add_child(label(files.length ? 'Opened recently' : 'Type to search', 'sm-isl-muted sm-isl-section'));
        for (const file of files) {
            const [type] = Gio.content_type_guess(file.get_basename(), null);
            const folder = file.get_parent()?.get_path()?.replace(GLib.get_home_dir(), '~') ?? '';
            this._add(file.get_basename(), folder, icon(Gio.content_type_get_symbolic_icon(type), 18), () => openUri(file.get_uri()));
        }
    }
}

// -- AI ----------------------------------------------------------------------------------------------------------------

const ASSISTANTS = [
    ['ChatGPT', 'https://chatgpt.com/', '#0f9d7a'], ['Claude', 'https://claude.ai/new', '#c96442'], ['Gemini', 'https://gemini.google.com/app', '#4a7dff'],
    ['Perplexity', 'https://www.perplexity.ai/', '#1f8f9e'], ['Copilot', 'https://copilot.microsoft.com/', '#7a5cf0'], ['Grok', 'https://grok.com/', '#4b4f5c'],
    ['DeepSeek', 'https://chat.deepseek.com/', '#4d6bfe'], ['Meta AI', 'https://www.meta.ai/', '#8a4bdb'], ['Mistral', 'https://chat.mistral.ai/', '#e0702a'],
    ['Qwen', 'https://chat.qwen.ai/', '#5b4be0'], ['Kimi', 'https://www.kimi.com/', '#2f6fd6'], ['NotebookLM', 'https://notebooklm.google.com/', '#3f7f5f'],
    ['Poe', 'https://poe.com/', '#6b49c9'], ['HuggingChat', 'https://huggingface.co/chat/', '#d09a1c'],
];

/** One click opens an assistant in the browser. Plain letters: the logos belong to their owners. */
class Assistants extends Tab {
    build() {
        const row = list => hbox({style_class: 'sm-isl-tiles', x_expand: true, y_expand: true}, ...list.map(([name, uri, color]) => {
            const letter = new St.Label({text: name[0], style_class: 'sm-isl-letter', style: `background-color: ${color};`, x_align: CENTER});
            letter.clutter_text.set({x_align: CENTER, y_align: CENTER});
            return button(vbox({y_align: CENTER, style_class: 'sm-isl-tight'}, letter, label(name, 'sm-isl-small', {x_align: CENTER})), 'sm-isl-card sm-isl-assistant', () => {
                this.island.close();
                attempt('opening an assistant', () => openUri(uri));
            }, name, {x_expand: true, y_expand: true, y_align: Clutter.ActorAlign.FILL, width: 80});
        }));
        return vbox({style_class: 'sm-isl-column'}, row(ASSISTANTS.slice(0, 7)), row(ASSISTANTS.slice(7)));
    }
}

// -- calendar ----------------------------------------------------------------------------------------------------------

class Calendar extends Tab {
    build() {
        this._big = label('', 'sm-isl-day-number');
        this._weekday = label('', 'sm-isl-strong sm-isl-accent');
        this._when = label('', 'sm-isl-muted');
        this._clock = label('', 'sm-isl-strong');
        this._list = vbox({style_class: 'sm-isl-list', x_expand: true});
        this._understood = label('', 'sm-isl-small sm-isl-accent');
        this.entry = entry('call mum 6pm', () => this._add());
        this.entry.primary_icon = icon('list-add-symbolic', 14, 'sm-isl-accent');
        this.entry.clutter_text.connect('text-changed', () => this._explain());
        const left = vbox({style_class: 'sm-isl-column', width: 268},
            hbox({style_class: 'sm-isl-row'}, this._big, vbox({y_align: CENTER}, this._weekday, this._when, this._clock)),
            scroll(this._list), this._understood, this.entry);
        this._month = label('', 'sm-isl-heading', {x_expand: true});
        this._today = button('Today', 'sm-isl-pill', () => this._go(new Date()));
        this._grid = new St.Widget({layout_manager: new Clutter.GridLayout({column_homogeneous: true, row_homogeneous: true}), x_expand: true, y_expand: true});
        const right = vbox({x_expand: true, style_class: 'sm-isl-month'},
            hbox({style_class: 'sm-isl-row'}, this._month, this._today, iconButton('Previous month', 'pan-start-symbolic', () => this._turn(-1)),
                iconButton('Next month', 'pan-end-symbolic', () => this._turn(1))), this._grid);
        right.reactive = true;
        right.connect('scroll-event', (_a, event) => {
            const step = {[Clutter.ScrollDirection.UP]: -1, [Clutter.ScrollDirection.DOWN]: 1}[event.get_scroll_direction()];
            if (step)
                this._turn(step);
            return Clutter.EVENT_STOP;
        });
        return hbox({style_class: 'sm-isl-split'}, left, right);
    }

    shown() {
        this._go(new Date());
    }

    minute() {
        if (this.actor)
            this._clock.text = this.island._time.text;
    }

    _go(day) {
        this._day = day;
        this._page = new Date(day.getFullYear(), day.getMonth(), 1);
        this._render();
    }

    _turn(step) {
        this._page = new Date(this._page.getFullYear(), this._page.getMonth() + step, 1);
        this._render();
    }

    /** Reminders, and the events of the calendars GNOME knows (the Calendar widget's service reads them). */
    _on(day) {
        const reminders = loadReminders().filter(r => !r.done && r.due && sameDay(new Date(r.due), day))
            .map(r => ({at: new Date(r.due), text: r.text, id: r.id}));
        const events = (this._events ?? []).filter(e => sameDay(e.at, day));
        return [...events, ...reminders].sort((a, b) => a.at - b.at);
    }

    _render() {
        this._events = (readJson(`${STATE_DIR}/calendar.json`)?.data?.events ?? []).map(e => ({
            at: new Date(/T/.test(e.start ?? '') ? e.start : `${e.start}T00:00:00`), text: e.title ?? e.summary ?? '', allDay: e.all_day === true || !/T/.test(e.start ?? ''),
        })).filter(e => !isNaN(e.at));
        const now = new Date(), day = this._day;
        const away = Math.round((new Date(day).setHours(12, 0, 0, 0) - new Date(now).setHours(12, 0, 0, 0)) / 86400000);
        this._big.text = `${day.getDate()}`;
        this._weekday.text = day.toLocaleDateString(undefined, {weekday: 'long'});
        this._when.text = `${{0: 'Today', 1: 'Tomorrow', '-1': 'Yesterday'}[away] ?? (away > 0 ? `In ${away} days` : `${-away} days ago`)}  ·  W${week(day)}`;
        this.minute();
        this._list.destroy_all_children();
        const items = this._on(day);
        if (!items.length)
            this._list.add_child(label('No reminders on this day', 'sm-isl-muted'));
        for (const item of items) {
            const at = item.allDay ? 'All day' : GLib.DateTime.new_from_unix_local(item.at / 1000).format(this.island._interface.get_string('clock-format') === '24h' ? '%H:%M' : '%-I:%M %p');
            this._list.add_child(hbox({style_class: 'sm-isl-row', x_expand: true}, icon(item.id ? 'alarm-symbolic' : 'x-office-calendar-symbolic', 14, 'sm-isl-accent'),
                label(at, 'sm-isl-strong'), label(item.text, '', {x_expand: true}), item.id && iconButton(`Done: ${item.text}`, 'window-close-symbolic', () => {
                    completeReminder(item.id);
                    this._render();
                })));
        }

        this._month.text = this._page.toLocaleDateString(undefined, {month: 'long', year: 'numeric'});
        this._today.visible = !(sameDay(day, now) && this._page.getMonth() === now.getMonth() && this._page.getFullYear() === now.getFullYear());
        this._grid.destroy_all_children();
        const layout = this._grid.layout_manager, first = Shell.util_get_week_start();
        const days = monthDays(this._page.getFullYear(), this._page.getMonth(), first);
        days.slice(0, 7).forEach((d, i) => layout.attach(label(d.toLocaleDateString(undefined, {weekday: 'short'}), 'sm-isl-small sm-isl-muted', {x_align: CENTER, x_expand: true}), i, 0, 1, 1));
        const busy = new Set([...loadReminders().filter(r => !r.done && r.due).map(r => dayKey(new Date(r.due))), ...this._events.map(e => dayKey(e.at))]);
        days.forEach((d, i) => {
            const today = sameDay(d, now);
            const number = new St.Label({text: `${d.getDate()}`, x_align: CENTER, y_align: CENTER, x_expand: true, y_expand: true});
            const mark = new St.Widget({style_class: `sm-isl-mark ${today ? 'sm-isl-mark-today' : 'sm-isl-on'}`, x_align: CENTER, y_align: END, x_expand: true, y_expand: true, visible: busy.has(dayKey(d))});
            const cell = new St.Widget({layout_manager: new Clutter.BinLayout(), width: 30, height: 30});
            cell.add_child(number);
            cell.add_child(mark);
            const b = button(cell, `sm-isl-date-button${today ? ' sm-isl-on' : sameDay(d, day) ? ' sm-isl-picked' : ''}${d.getMonth() === this._page.getMonth() ? '' : ' sm-isl-other'}`,
                () => this._go(d), d.toLocaleDateString(undefined, {weekday: 'long', day: 'numeric', month: 'long'}), {x_align: CENTER});
            layout.attach(b, i % 7, 1 + Math.floor(i / 7), 1, 1);
        });
        this._explain();
    }

    _explain() {
        const typed = this.entry.text.trim(), r = typed ? parseReminder(typed, new Date(), this._day) : null;
        this._understood.visible = !!typed;
        this._understood.text = !typed ? '' : r ? `${r.due.toLocaleDateString(undefined, {weekday: 'short', day: 'numeric', month: 'short'})}, ${GLib.DateTime.new_from_unix_local(r.due / 1000)
            .format(this.island._interface.get_string('clock-format') === '24h' ? '%H:%M' : '%-I:%M %p')}${r.repeat === 'none' ? '' : `, ${r.repeat}`}` : 'Add a time or a day, like “6pm” or “friday”';
        return r;
    }

    _add() {
        const r = this._explain();
        if (!r || !addReminder(r.text, r.due, r.repeat))
            return;
        this.entry.text = '';
        this._go(r.due);
    }
}

// -- notes and to-do ---------------------------------------------------------------------------------------------------

class Notes extends Tab {
    build() {
        this._notes = (stored('notes')?.notes ?? []).filter(n => typeof n?.text === 'string');
        this._list = vbox({style_class: 'sm-isl-list', x_expand: true});
        this.entry = new St.Entry({style_class: 'sm-isl-note', can_focus: true, x_expand: true, y_expand: true, y_align: START, accessible_name: 'Note'});
        const t = this.entry.clutter_text;
        t.set({single_line_mode: false, activatable: false, line_wrap: true, x_expand: true, y_align: START});
        t.connect('text-changed', () => this._typed());
        this._sheet = vbox({}, this.entry);
        this._view = scroll(this._sheet);
        t.connect('cursor-changed', () => this._follow());
        // A click anywhere on the sheet writes there.
        this._view.reactive = true;
        this._view.connect('button-press-event', () => {
            this.entry.grab_key_focus();
            return Clutter.EVENT_PROPAGATE;
        });
        this._saved = label('', 'sm-isl-small sm-isl-muted', {x_expand: true});
        this._undo = button('Undo', 'sm-isl-pill', () => this._restore(), null, {visible: false});
        return hbox({style_class: 'sm-isl-split'},
            vbox({style_class: 'sm-isl-column', width: 190}, button(hbox({style_class: 'sm-isl-row'}, icon('list-add-symbolic', 14, 'sm-isl-accent'), label('New note', 'sm-isl-strong')),
                'sm-isl-pill sm-isl-wide', () => this._new(), 'New note', {x_expand: true}), scroll(this._list)),
            vbox({style_class: 'sm-isl-sheet', x_expand: true}, this._view, hbox({style_class: 'sm-isl-row'}, this._saved, this._undo,
                iconButton('Delete this note', 'user-trash-symbolic', () => this._remove()))));
    }

    shown() {
        if (!this._notes.length)
            this._notes.push({id: GLib.uuid_string_random(), text: '', changed: Date.now()});
        this._pick(this._notes.find(n => n.id === this._note?.id) ?? this._notes[0]);
    }

    hidden() {
        this._save();
        super.hidden();
    }

    _pick(note) {
        this._save();
        this._note = note;
        this._filling = true;
        this.entry.text = note.text;
        this._filling = false;
        this._saved.text = note.text ? `Saved ${agoText((Date.now() - note.changed) / 1000)}` : '';
        this._render();
    }

    _render() {
        this._list.destroy_all_children();
        for (const n of this._notes) {
            const b = button(label(n.text.trim().split('\n')[0] || 'Empty note', n === this._note ? 'sm-isl-strong' : ''), `sm-isl-item${n === this._note ? ' sm-isl-picked' : ''}`,
                () => this._pick(n), null, {x_expand: true});
            b.child.x_align = START;
            this._list.add_child(b);
        }
    }

    _typed() {
        if (this._filling)
            return;
        this._note.text = this.entry.text;
        this._note.changed = Date.now();
        this._dirty = true;
        this._saved.text = 'Saving…';
        this._after('save', 700, () => {
            this._save();
            this._render();
        });
    }

    _save() {
        if (!this._dirty)
            return;
        this._stop('save');
        this._dirty = !store('notes', {version: 1, notes: this._notes.filter(n => n.text.trim())});
        this._saved.text = this._dirty ? 'Could not be saved' : 'Saved';
    }

    _new() {
        const have = this._notes.find(n => !n.text.trim());
        const note = have ?? {id: GLib.uuid_string_random(), text: '', changed: Date.now()};
        if (!have)
            this._notes.unshift(note);
        this._pick(note);
        this.entry.grab_key_focus();
    }

    _remove() {
        const at = this._notes.indexOf(this._note);
        this._removed = {note: this._note, at};
        this._notes.splice(at, 1);
        this._dirty = true;
        this._undo.visible = !!this._removed.note.text.trim();
        this._note = null;
        this.shown();
    }

    _restore() {
        this._notes.splice(this._removed.at, 0, this._removed.note);
        this._undo.hide();
        this._dirty = true;
        this._pick(this._removed.note);
    }

    /** Keeps the line that is written on in sight. */
    _follow() {
        const [ok, , y, line] = this.entry.clutter_text.position_to_coords(this.entry.clutter_text.cursor_position);
        const {vadjustment} = this._view;
        if (!ok || !this.entry.has_allocation())
            return;
        if (y + line > vadjustment.value + vadjustment.page_size)
            vadjustment.value = y + line - vadjustment.page_size;
        else if (y < vadjustment.value)
            vadjustment.value = y;
    }

    destroy() {
        if (this.actor)
            this._save();
        super.destroy();
    }
}

class Todo extends Tab {
    build() {
        this.entry = entry('Add a task', typed => {
            if (addTodo(typed)) {
                this.entry.text = '';
                this.shown();
            }
        });
        this.entry.primary_icon = icon('list-add-symbolic', 14, 'sm-isl-accent');
        this._list = vbox({style_class: 'sm-isl-list', x_expand: true});
        return vbox({style_class: 'sm-isl-column'}, this.entry, scroll(this._list));
    }

    shown() {
        this._list.destroy_all_children();
        const items = loadTodos(), done = items.filter(i => i.status === 'done');
        for (const item of items.filter(i => i.status !== 'done'))
            this._list.add_child(this._row(item));
        if (!items.length)
            this._list.add_child(label('Nothing to do. The to-do widget on the desktop shows the same list.', 'sm-isl-muted'));
        if (done.length) {
            this._list.add_child(button(`${this._unfolded ? 'Hide' : 'Show'} ${done.length} done`, 'sm-isl-pill', () => {
                this._unfolded = !this._unfolded;
                this.shown();
            }, null, {x_align: START}));
            if (this._unfolded)
                done.forEach(item => this._list.add_child(this._row(item)));
        }
    }

    _row(item) {
        const done = item.status === 'done';
        return hbox({style_class: 'sm-isl-row sm-isl-item', x_expand: true},
            button(icon(done ? 'checkbox-checked-symbolic' : 'checkbox-symbolic', 17, done ? 'sm-isl-accent' : ''), 'sm-isl-icon-button', () => {
                updateTodo(item.id, {status: done ? 'todo' : 'done'});
                this.shown();
            }, `${done ? 'Not done' : 'Done'}: ${item.text}`),
            label(item.text, done ? 'sm-isl-muted' : '', {x_expand: true}), iconButton(`Delete ${item.text}`, 'window-close-symbolic', () => {
                removeTodo(item.id);
                this.shown();
            }));
    }
}

// -- weather, drives and timer -----------------------------------------------------------------------------------------

class Widgets extends Tab {
    build() {
        this._weather = vbox({style_class: 'sm-isl-card sm-isl-tight', width: 252, y_expand: true});
        this._drives = vbox({style_class: 'sm-isl-list', x_expand: true});
        this._timer = vbox({style_class: 'sm-isl-card sm-isl-column', width: 162, y_expand: true});
        return hbox({style_class: 'sm-isl-split'}, this._weather,
            vbox({style_class: 'sm-isl-card sm-isl-column', x_expand: true}, label('Drives', 'sm-isl-heading'), scroll(this._drives)), this._timer);
    }

    shown() {
        this._renderWeather();
        this._renderDrives();
        this._running = null;
        this.second();
    }

    _renderWeather() {
        this._weather.destroy_all_children();
        const w = readJson(`${STATE_DIR}/weather.json`)?.data;
        if (!w || w.temperature === null || w.temperature === undefined) {
            this._weather.add_child(empty('weather-few-clouds-symbolic', 'No weather yet', 'Add the Weather widget in Simple Manager and choose your place.'));
            return;
        }
        const unit = w.unit ?? '°';
        this._weather.add_child(label(w.place ?? 'Weather', 'sm-isl-heading'));
        this._weather.add_child(hbox({style_class: 'sm-isl-row'}, label(`${Math.round(w.temperature)}${unit}`, 'sm-isl-temperature', {x_expand: true}), icon(w.icon ?? 'weather-clear', 58)));
        this._weather.add_child(label(`${w.condition ?? ''}${w.feels_like === null || w.feels_like === undefined ? '' : `, feels like ${Math.round(w.feels_like)}°`}`, ''));
        const [today, ...next] = w.forecast ?? [];
        if (today)
            this._weather.add_child(label(`Today ${Math.round(today.low)}° to ${Math.round(today.high)}°`, 'sm-isl-muted'));
        this._weather.add_child(hbox({x_expand: true, y_expand: true, y_align: END}, ...next.slice(0, 3).map(d => vbox({x_expand: true, style_class: 'sm-isl-tight'},
            label(new Date(`${d.date}T12:00:00`).toLocaleDateString(undefined, {weekday: 'short'}), 'sm-isl-small sm-isl-muted', {x_align: CENTER}), icon(d.icon ?? 'weather-clear', 26),
            label(`${Math.round(d.low)}° – ${Math.round(d.high)}°`, 'sm-isl-small', {x_align: CENTER})))));
    }

    _renderDrives() {
        this._drives.destroy_all_children();
        const places = [['System', Gio.File.new_for_path('/')], ...Gio.VolumeMonitor.get().get_mounts().filter(m => !m.is_shadowed()).map(m => [m.get_name(), m.get_root()])];
        for (const [name, root] of places) {
            const free = label('', 'sm-isl-small sm-isl-muted'), row = vbox({style_class: 'sm-isl-tight', x_expand: true, visible: false},
                hbox({style_class: 'sm-isl-row'}, label(name, '', {x_expand: true}), free));
            this._drives.add_child(button(row, 'sm-isl-plain', () => {
                this.island.close();
                attempt('opening a drive', () => openUri(root.get_uri()));
            }, `Open ${name}`, {x_expand: true}));
            root.query_filesystem_info_async('filesystem::size,filesystem::free', GLib.PRIORITY_DEFAULT, null, (_f, result) => {
                const info = attempt('reading a drive', () => root.query_filesystem_info_finish(result));
                const size = info?.get_attribute_uint64('filesystem::size') ?? 0;
                if (!size || !this.actor || !row.get_parent())
                    return;
                const left = info.get_attribute_uint64('filesystem::free');
                free.text = `${sizeText(left)} free`;
                row.add_child(level(1 - left / size));
                row.show();
            });
        }
    }

    second() {
        if (!this.actor)
            return;
        const left = this.island.timerLeft, running = left > 0;
        if (running !== this._running) {
            this._running = running;
            this._timer.destroy_all_children();
            this._timer.add_child(label('Timer', 'sm-isl-heading', {x_align: CENTER}));
            if (running) {
                this._left = label('', 'sm-isl-temperature', {x_align: CENTER, y_expand: true});
                this._timer.add_child(this._left);
                this._timer.add_child(button('Stop', 'sm-isl-pill', () => this.island.stopTimer(), 'Stop the timer', {x_align: CENTER}));
            } else {
                const tile = minutes => button(vbox({y_align: CENTER}, label(`${minutes}`, 'sm-isl-heading', {x_align: CENTER}), label('min', 'sm-isl-small sm-isl-muted', {x_align: CENTER})),
                    'sm-isl-card sm-isl-time-tile', () => this.island.startTimer(minutes), `${minutes} minutes`, {x_expand: true, y_expand: true, y_align: Clutter.ActorAlign.FILL});
                this._timer.add_child(hbox({style_class: 'sm-isl-tiles', y_expand: true}, tile(5), tile(15)));
                this._timer.add_child(hbox({style_class: 'sm-isl-tiles', y_expand: true}, tile(25), tile(60)));
            }
        }
        if (running)
            this._left.text = clockText(left);
    }
}

/** A thin bar, filled from 0 to 1. */
function level(part) {
    return drawing((cr, width, height, [r, g, b]) => {
        const line = (to, alpha) => {
            cr.setSourceRGBA(r, g, b, alpha);
            cr.moveTo(height / 2, height / 2);
            cr.lineTo(Math.max(height / 2, to), height / 2);
            cr.stroke();
        };
        cr.setLineCap(1);
        cr.setLineWidth(height);
        line(width - height / 2, 0.25);
        if (part > 0)
            line((width - height / 2) * Math.min(1, part), 1);
    }, {height: 5, x_expand: true});
}

// -- wallpapers --------------------------------------------------------------------------------------------------------

const PICTURES = ['jpg', 'jpeg', 'png', 'webp', 'jxl', 'avif', 'svg'];

class Wallpapers extends Tab {
    constructor(...args) {
        super(...args);
        this._settings = new Gio.Settings({schema_id: 'org.gnome.desktop.background'});
        this._daily();
    }

    build() {
        this._row = hbox({style_class: 'sm-isl-choices', x_expand: true});
        this._switch = button('New every day', 'sm-isl-pill sm-isl-choice', () => {
            const on = !stored('wallpaper')?.daily;
            store('wallpaper', {version: 1, daily: on, day: on ? dayKey(new Date()) : ''});
            this._syncSwitch();
        });
        this._grid = new St.Widget({layout_manager: new Clutter.GridLayout({column_spacing: 10, row_spacing: 10}), x_expand: true});
        return vbox({style_class: 'sm-isl-column'}, hbox({style_class: 'sm-isl-row'}, this._row, this._switch), scroll(vbox({}, this._grid)));
    }

    _syncSwitch() {
        this._switch[stored('wallpaper')?.daily ? 'add_style_pseudo_class' : 'remove_style_pseudo_class']('checked');
    }

    shown() {
        this._syncSwitch();
        this._groups = this._find();
        this._row.destroy_all_children();
        const names = Object.keys(this._groups).filter(n => this._groups[n].length);
        this._group = names.includes(this._group) ? this._group : names[0];
        this._row.add_child(choices(names.map(n => [n, n]), this._group, n => {
            this._group = n;
            this._render();
        }));
        this._render();
    }

    /** Pictures on this computer; nothing is fetched. A light and a dark one that belong together show once. */
    _find() {
        const list = (path, deep = 2) => {
            const out = [], dir = Gio.File.new_for_path(path);
            try {
                const children = dir.enumerate_children('standard::name,standard::type', Gio.FileQueryInfoFlags.NONE, null);
                for (let info = children.next_file(null); info; info = children.next_file(null)) {
                    const name = info.get_name();
                    if (info.get_file_type() === Gio.FileType.DIRECTORY && deep > 0)
                        out.push(...list(`${path}/${name}`, deep - 1));
                    else if (PICTURES.includes(extension(name)) && !/-(?:d|dark|night)\.\w+$/.test(name))
                        out.push(`${path}/${name}`);
                }
            } catch {
                // No such folder.
            }
            return out.sort().slice(0, 60);
        };
        const pictures = GLib.get_user_special_dir(GLib.UserDirectory.DIRECTORY_PICTURES);
        return {
            Island: list(ASSETS, 0).filter(f => /island-light/.test(f)),
            Yours: [...list(`${GLib.get_user_data_dir()}/backgrounds`), ...(pictures ? [...list(`${pictures}/Wallpapers`), ...list(pictures, 0)] : [])],
            GNOME: list('/usr/share/backgrounds'),
        };
    }

    _render() {
        const {layout_manager: layout} = this._grid, now = this._settings.get_string('picture-uri');
        this._grid.destroy_all_children();
        this._groups[this._group]?.forEach((path, i) => {
            const file = Gio.File.new_for_path(path);
            const frame = new St.Bin({style_class: 'sm-isl-frame', width: 192, height: 108});
            frame.child = thumbnail(file, 48, uri => {
                frame.style = filling(uri);
                frame.child.visible = !frame.style;
                return !!frame.style;
            });
            const b = button(frame, `sm-isl-picture${file.get_uri() === now ? ' sm-isl-ring' : ''}`, () => {
                this._use(path);
                this._render();
            }, file.get_basename());
            layout.attach(b, i % 3, Math.floor(i / 3), 1, 1);
        });
    }

    _use(path) {
        const dark = [['-l.', '-d.'], ['-light.', '-dark.'], ['-day.', '-night.']].map(([a, b]) => path.includes(a) ? path.replace(a, b) : null).find(p => p && GLib.file_test(p, GLib.FileTest.EXISTS));
        this._settings.set_string('picture-uri', Gio.File.new_for_path(path).get_uri());
        this._settings.set_string('picture-uri-dark', Gio.File.new_for_path(dark ?? path).get_uri());
    }

    minute() {
        this._daily();
    }

    /** With "New every day" on: the next picture of the same kind on a new day. */
    _daily() {
        const today = dayKey(new Date());
        if (today === this._checked)
            return;
        this._checked = today;
        const state = stored('wallpaper');
        if (!state?.daily || state.day === today)
            return;
        const groups = this._find(), now = this._settings.get_string('picture-uri');
        const all = Object.values(groups).find(g => g.some(p => Gio.File.new_for_path(p).get_uri() === now)) ?? groups.GNOME;
        if (all.length) {
            this._use(all[(all.findIndex(p => Gio.File.new_for_path(p).get_uri() === now) + 1) % all.length]);
            store('wallpaper', {...state, day: today});
        }
    }
}

// -- tools -------------------------------------------------------------------------------------------------------------

class Tools extends Tab {
    build() {
        this._shots = hbox({style_class: 'sm-isl-tiles', y_expand: true});
        this._convert = vbox({style_class: 'sm-isl-column', x_expand: true, y_expand: true});
        const shot = (name, icon_name, act) => button(hbox({style_class: 'sm-isl-row', x_align: CENTER}, icon(icon_name, 16), label(name, 'sm-isl-strong')), 'sm-isl-pill', () => {
            this.island.close();
            // Once the island is closed and out of the picture
            GLib.timeout_add(GLib.PRIORITY_DEFAULT, 620, () => {
                act().catch(error => logError(error, 'simple-manager: the screenshot failed'));
                return GLib.SOURCE_REMOVE;
            });
        }, name, {x_expand: true});
        const pick = which => async () => {
            await Main.screenshotUI.open();
            if (Main.screenshotUI[which])
                Main.screenshotUI[which].checked = true;
        };
        return hbox({style_class: 'sm-isl-split'},
            vbox({style_class: 'sm-isl-card sm-isl-column', width: 300, y_expand: true}, hbox({}, label('Screenshot', 'sm-isl-heading', {x_expand: true}),
                iconButton('Open the folder', 'folder-open-symbolic', () => {
                    this.island.close();
                    GLib.mkdir_with_parents(this._folder(), 0o755);
                    attempt('opening the folder', () => openUri(Gio.File.new_for_path(this._folder()).get_uri()));
                })),
                hbox({style_class: 'sm-isl-tiles'}, shot('Area', 'screenshot-ui-area-symbolic', pick('_selectionButton')), shot('Screen', 'screenshot-ui-display-symbolic', async () => {
                    const [content] = await new Shell.Screenshot().screenshot_stage_to_content();
                    await captureScreenshot(content.get_texture(), null, 1, null);
                })), this._shots),
            vbox({style_class: 'sm-isl-card sm-isl-column', x_expand: true, y_expand: true}, label('Convert files', 'sm-isl-heading'), this._convert));
    }

    _folder() {
        return `${GLib.get_user_special_dir(GLib.UserDirectory.DIRECTORY_PICTURES) ?? GLib.get_home_dir()}/Screenshots`;
    }

    shown() {
        this._shots.destroy_all_children();
        const names = GLib.file_test(this._folder(), GLib.FileTest.IS_DIR) && attempt('reading screenshots', () => {
            const dir = GLib.Dir.open(this._folder(), 0), all = [];
            for (let n = dir.read_name(); n; n = dir.read_name())
                all.push(n);
            return all;
        }) || [];
        for (const name of names.filter(n => PICTURES.includes(extension(n))).sort().slice(-2)) {
            const file = Gio.File.new_for_path(`${this._folder()}/${name}`);
            this._shots.add_child(button(thumbnail(file, 118), 'sm-isl-card', () => {
                this.island.close();
                attempt('opening a screenshot', () => openUri(file.get_uri()));
            }, name, {x_expand: true, y_expand: true}));
        }
        this._render();
    }

    /** Files to convert, from the file dialog or the shelf. */
    take(files) {
        this._files = files;
        this._said = null;
        if (this.actor)
            this._render();
    }

    _render() {
        const box = this._convert;
        box.destroy_all_children();
        const [first] = this._files ?? [];
        if (first && !this._busy) {
            const options = conversions(first.get_basename(), program => !!GLib.find_program_in_path(program));
            const same = this._files.filter(f => extension(f.get_basename()) === extension(first.get_basename()));
            box.add_child(label(same.length > 1 ? `${same.length} files, like ${first.get_basename()}` : first.get_basename(), 'sm-isl-strong'));
            box.add_child(label(options.length ? 'Make it…' : 'This kind of file can’t be converted with the programs on this computer.', 'sm-isl-muted'));
            for (let i = 0; i < options.length; i += 3) {
                box.add_child(hbox({style_class: 'sm-isl-tiles'}, ...options.slice(i, i + 3).map(({label: name, to}) =>
                    button(name, 'sm-isl-pill', () => this._run(same, to), `Make it ${name}`))));
            }
        } else {
            box.add_child(wrapped(this._busy ?? this._said ?? 'Pictures, sound, video, PDF and office files into other formats. The new file goes next to the original, which stays as it is.', 'sm-isl-muted'));
        }
        if (!this._busy) {
            box.add_child(hbox({style_class: 'sm-isl-tiles', y_expand: true, y_align: END}, button('Choose files…', 'sm-isl-pill', () => this._choose()),
                first && button('Cancel', 'sm-isl-pill', () => this.take([]))));
        }
    }

    /** The desktop's own file dialog, through the portal: the shell has none. */
    _choose() {
        const bus = Gio.DBus.session, token = `sm${GLib.random_int()}`;
        const path = `/org/freedesktop/portal/desktop/request/${bus.get_unique_name().slice(1).replaceAll('.', '_')}/${token}`;
        const done = files => {
            bus.signal_unsubscribe(id);
            this._dialog = null;
            if (!this.island.tabs)
                return;
            this.island.hold(false);
            if (files?.length) {
                this.take(files);
                this.island.open('tools');
            }
        };
        const id = bus.signal_subscribe('org.freedesktop.portal.Desktop', 'org.freedesktop.portal.Request', 'Response', path, null, Gio.DBusSignalFlags.NONE,
            (_b, _s, _p, _i, _n, parameters) => {
                const [code, results] = parameters.recursiveUnpack();
                done(code === 0 ? results.uris.map(u => Gio.File.new_for_uri(u)).filter(f => f.get_path()) : null);
            });
        this._dialog = () => bus.signal_unsubscribe(id);
        this.island.close();
        bus.call('org.freedesktop.portal.Desktop', '/org/freedesktop/portal/desktop', 'org.freedesktop.portal.FileChooser', 'OpenFile',
            new GLib.Variant('(ssa{sv})', ['', 'Choose files to convert', {handle_token: new GLib.Variant('s', token), multiple: new GLib.Variant('b', true)}]),
            null, 0, -1, null, (_b, result) => {
                try {
                    bus.call_finish(result);
                } catch (error) {
                    console.warn(`simple-manager: no file dialog: ${error.message}`);
                    if (this._dialog)
                        done(null);
                }
            });
    }

    async _run(files, to) {
        this._files = [];
        const made = [], failed = [];
        for (const [i, file] of files.entries()) {
            this._busy = `Converting ${file.get_basename()}${files.length > 1 ? ` (${i + 1} of ${files.length})` : ''}…`;
            if (this.actor)
                this._render();
            const source = file.get_path(), target = freeName(source, to, p => GLib.file_test(p, GLib.FileTest.EXISTS));
            const scratch = GLib.Dir.make_tmp('simple-manager-convert-XXXXXX');
            try {
                const job = conversion(source, target, to, scratch);
                await finished(job.argv);
                if (job.made)
                    Gio.File.new_for_path(job.made).move(Gio.File.new_for_path(target), Gio.FileCopyFlags.NONE, null, null);
                // A PDF becomes one picture per page: Report-1.png, Report-2.png…
                made.push(GLib.file_test(target, GLib.FileTest.EXISTS) ? target : `${file.get_basename()}’s pages as pictures`);
            } catch (error) {
                console.warn(`simple-manager: converting failed: ${error.message}`);
                failed.push(file.get_basename());
            }
            finished(['rm', '-rf', '--', scratch]).catch(() => {});
        }
        this._busy = null;
        this._said = `${made.length ? `Made ${made.length > 1 ? `${made.length} files` : GLib.path_get_basename(made[0])}.` : ''}${failed.length ? ` ${failed.join(', ')} could not be converted.` : ''}`.trim();
        if (this.actor)
            this._render();
        if (!this.island.isOpen)
            Main.notify('Converting files', this._said);
    }

    destroy() {
        this._dialog?.();
        super.destroy();
    }
}

const finished = argv => new Promise((resolve, reject) => {
    const process = Gio.Subprocess.new(argv, Gio.SubprocessFlags.STDOUT_SILENCE | Gio.SubprocessFlags.STDERR_SILENCE);
    process.wait_check_async(null, (_p, result) => {
        try {
            process.wait_check_finish(result);
            resolve();
        } catch (error) {
            reject(error);
        }
    });
});

// -- the file shelf ----------------------------------------------------------------------------------------------------

/**
 * Files put aside for a while; they stay where they are. GNOME's shell can't start dragging a file into another app, so
 * they leave the shelf through the clipboard: Copy or Move, then paste in any folder.
 */
class Shelf extends Tab {
    constructor(...args) {
        super(...args);
        this._uris = (stored('shelf')?.files ?? []).filter(u => typeof u === 'string');
    }

    build() {
        this._title = label('', 'sm-isl-heading', {x_expand: true});
        this._actions = hbox({style_class: 'sm-isl-tiles'}, button('Copy all', 'sm-isl-pill', () => this._take('copy')), button('Move all', 'sm-isl-pill', () => this._take('cut')),
            button('Convert', 'sm-isl-pill', () => {
                const tools = this.island.tabs.find(t => t.id === 'tools');
                tools?.take(this._files());
                this.island.select('tools');
            }), button('Clear', 'sm-isl-pill', () => this._keep([])));
        this._grid = new St.Widget({layout_manager: new Clutter.GridLayout({column_spacing: 10, row_spacing: 10}), x_expand: true});
        this._none = empty('folder-download-symbolic', 'Drop files here', 'Drag files from Files onto the island. They stay where they are until you copy or move them on.');
        this._view = scroll(vbox({}, this._grid));
        return vbox({style_class: 'sm-isl-column'}, hbox({style_class: 'sm-isl-row'}, this._title, this._actions), this._view, this._none);
    }

    _files() {
        return this._uris.map(u => Gio.File.new_for_uri(u)).filter(f => f.query_exists(null));
    }

    add(uris) {
        this._keep([...this._uris, ...uris.filter(u => !this._uris.includes(u))].slice(-60));
    }

    _keep(uris) {
        this._uris = uris;
        store('shelf', {version: 1, files: uris});
        if (this.actor)
            this.shown();
    }

    shown() {
        const files = this._files();
        this._title.text = files.length ? `${files.length} on the shelf` : '';
        this._actions.visible = this._view.visible = files.length > 0;
        this._none.visible = !files.length;
        this._grid.destroy_all_children();
        files.forEach((file, i) => {
            const name = file.get_basename();
            const tile = new St.Widget({style_class: 'sm-isl-card sm-isl-file', layout_manager: new Clutter.BinLayout(), width: 114, height: 104});
            tile.add_child(button(vbox({y_align: CENTER, x_expand: true, style_class: 'sm-isl-tight'}, thumbnail(file, 54), label(name, 'sm-isl-small', {x_align: CENTER})), 'sm-isl-plain', () => {
                this.island.close();
                attempt('opening a file', () => openUri(file.get_uri()));
            }, `Open ${name}`, {x_expand: true, y_expand: true}));
            const away = iconButton(`Take ${name} off the shelf`, 'window-close-symbolic', () => this._keep(this._uris.filter(u => u !== file.get_uri())));
            away.set({x_align: END, y_align: START, x_expand: true, y_expand: true});
            tile.add_child(away);
            this._grid.layout_manager.attach(tile, i % 5, Math.floor(i / 5), 1, 1);
        });
    }

    _take(how) {
        const uris = this._files().map(f => f.get_uri());
        setFiles(uris, how);
        this._title.text = how === 'cut' ? 'Now paste them in a folder: they move there' : 'Now paste them in a folder or an app';
        if (how === 'cut')
            this._after('moved', 60000, () => this.shown());
    }
}

/** What GNOME's Files puts on the clipboard when files are copied or cut. */
const setFiles = (uris, how) => St.Clipboard.get_default().set_content(St.ClipboardType.CLIPBOARD, 'x-special/gnome-copied-files',
    new GLib.Bytes(new TextEncoder().encode(`${how}\n${uris.join('\n')}`)));

// -- task manager ------------------------------------------------------------------------------------------------------

class Tasks extends Tab {
    build() {
        this._meters = {};
        const meter = (id, name, color) => {
            const value = label('', 'sm-isl-strong'), samples = [];
            const graph = drawing((cr, width, height) => {
                const most = id === 'cpu' || id === 'ram' ? 100 : Math.max(1, ...samples);
                cr.setSourceRGBA(...color, 1);
                cr.setLineWidth(2);
                cr.setLineJoin(1);
                samples.forEach((s, i) => cr.lineTo(width - 4 - (samples.length - 1 - i) * (width - 8) / 29, height - 3 - (height - 6) * s / most));
                cr.stroke();
                if (samples.length) {
                    cr.arc(width - 4, height - 3 - (height - 6) * samples.at(-1) / most, 3, 0, 2 * Math.PI);
                    cr.fill();
                }
            }, {y_expand: true, x_expand: true});
            this._meters[id] = (amount, shown) => {
                samples.push(amount);
                if (samples.length > 30)
                    samples.shift();
                value.text = shown;
                graph.queue_repaint();
            };
            return vbox({style_class: 'sm-isl-card sm-isl-meter', x_expand: true, height: 72}, hbox({}, label(name, 'sm-isl-small sm-isl-muted', {x_expand: true}), value), graph);
        };
        this._list = vbox({style_class: 'sm-isl-list', x_expand: true});
        this._asked = new Map();
        return vbox({style_class: 'sm-isl-column'},
            hbox({style_class: 'sm-isl-tiles'}, meter('cpu', 'CPU', [0.17, 0.9, 0.93]), meter('ram', 'RAM', [0.7, 0.55, 1]), meter('disk', 'DISK', [1, 0.72, 0.3]), meter('net', 'NET', [0.38, 0.66, 1])),
            hbox({style_class: 'sm-isl-row'}, label('Apps', 'sm-isl-small sm-isl-muted', {x_expand: true}), choices([['cpu', 'CPU'], ['memory', 'Memory']], 'cpu', by => {
                this._by = by;
                this._render();
            })), scroll(this._list));
    }

    shown() {
        this._last = null;
        this._every(2000, () => this._read());
    }

    _read() {
        const at = GLib.get_monotonic_time() / 1e6;
        const now = {at, cpu: parseCpu(text('/proc/stat')), disk: parseDisks(text('/proc/diskstats')), net: parseNetwork(text('/proc/net/dev')), apps: new Map()};
        for (const app of Shell.AppSystem.get_default().get_running()) {
            const groups = new Set(app.get_pids().map(pid => appGroup(text(`/proc/${pid}/cgroup`))).filter(Boolean));
            let used = 0, memory = 0;
            for (const group of groups) {
                const dir = `/sys/fs/cgroup${group}`;
                used += Number(/^usage_usec (\d+)/m.exec(text(`${dir}/cpu.stat`))?.[1] ?? 0) / 1e6;
                memory += Number(/^anon (\d+)/m.exec(text(`${dir}/memory.stat`))?.[1] ?? 0);
            }
            now.apps.set(app, {used, memory, known: groups.size > 0});
        }
        const last = this._last, time = last ? now.at - last.at : 0;
        this._last = now;
        const rate = key => last && time ? Math.max(0, (now[key] - last[key]) / time) : 0;
        const total = last ? now.cpu.total - last.cpu.total : 0, cpu = total > 0 ? 100 * (1 - (now.cpu.idle - last.cpu.idle) / total) : 0, ram = parseMemory(text('/proc/meminfo'));
        this._meters.cpu(cpu, `${Math.round(cpu)}%`);
        this._meters.ram(ram, `${Math.round(ram)}%`);
        this._meters.disk(rate('disk'), `${sizeText(rate('disk'))}/s`);
        this._meters.net(rate('net'), `${sizeText(rate('net'))}/s`);
        const processors = GLib.get_num_processors();
        this._apps = [...now.apps].map(([app, a]) => {
            const before = last?.apps.get(app);
            return {app, ...a, cpu: before && time ? Math.max(0, 100 * (a.used - before.used) / time / processors) : 0};
        });
        this._render();
    }

    _render() {
        if (!this._apps)
            return;
        this._list.destroy_all_children();
        for (const {app, cpu, memory, known} of this._apps.sort((a, b) => this._by === 'memory' ? b.memory - a.memory : b.cpu - a.cpu)) {
            const name = app.get_name(), asked = this._asked.get(app), stuck = asked && GLib.get_monotonic_time() - asked > 5e6;
            this._list.add_child(hbox({style_class: 'sm-isl-row', x_expand: true}, app.create_icon_texture(20), label(name, '', {x_expand: true}),
                label(known ? `${cpu.toFixed(1)}%` : '–', 'sm-isl-strong sm-isl-number'), label(known ? sizeText(memory) : '–', 'sm-isl-muted sm-isl-number'),
                stuck ? button('Force quit', 'sm-isl-pill', () => app.get_windows().forEach(w => w.kill()), `Force ${name} to quit; unsaved work is lost`)
                    : iconButton(`Close ${name}`, 'window-close-symbolic', () => {
                        // Politely first: the app can still ask about unsaved work.
                        this._asked.set(app, GLib.get_monotonic_time());
                        app.request_quit();
                    })));
        }
    }
}

// -- screen time -------------------------------------------------------------------------------------------------------

/** Counts seconds per app in front while somebody is there. Names and minutes only, kept two weeks on this computer. */
class ScreenTime extends Tab {
    constructor(...args) {
        super(...args);
        this._days = stored('screentime')?.days ?? {};
        this._tracker = Shell.WindowTracker.get_default();
        this._tracker.connectObject('notify::focus-app', () => this._count(), this);
        this._idle = global.backend.get_core_idle_monitor();
        this._since = GLib.get_monotonic_time();
        this._app = this._tracker.focus_app;
        this._counter = GLib.timeout_add_seconds(GLib.PRIORITY_LOW, 60, () => {
            this._count();
            this._save();
            return GLib.SOURCE_CONTINUE;
        });
    }

    _count() {
        const now = GLib.get_monotonic_time(), seconds = Math.min(90, (now - this._since) / 1e6);
        // Two minutes without a key or the mouse count as away, except in front of something in fullscreen.
        const away = this._idle.get_idletime() > 120000 && !global.display.focus_window?.is_fullscreen();
        if (this._app && !away && seconds >= 1) {
            // A window without an app has only a number for an id, which means nothing later.
            this._days = addTime(this._days, this._app.is_window_backed() ? this._app.get_name() : this._app.get_id(), Math.round(seconds));
            this._unsaved = true;
        }
        this._since = now;
        this._app = this._tracker.focus_app;
    }

    _save() {
        if (this._unsaved)
            this._unsaved = !store('screentime', {version: 1, days: this._days});
    }

    build() {
        this._total = label('', 'sm-isl-total');
        this._note = label('', 'sm-isl-muted');
        this._bars = drawing((cr, width, height, accent) => {
            const {bars} = screenTime(this._days, 1), most = Math.max(1, ...bars.map(b => b.seconds)), step = width / 7, w = Math.min(24, step - 10);
            bars.forEach(({seconds}, i) => {
                const h = Math.max(6, (height - 2) * seconds / most), x = i * step + (step - w) / 2, y = height - h, r = Math.min(6, h / 2);
                cr.setSourceRGBA(...(i === 6 ? accent : [1, 1, 1]), i === 6 ? 1 : 0.28);
                cr.newSubPath();
                cr.arc(x + w - r, y + r, r, -Math.PI / 2, 0);
                cr.arc(x + w - r, y + h - r, r, 0, Math.PI / 2);
                cr.arc(x + r, y + h - r, r, Math.PI / 2, Math.PI);
                cr.arc(x + r, y + r, r, Math.PI, 1.5 * Math.PI);
                cr.fill();
            });
        }, {x_expand: true, y_expand: true});
        this._names = hbox({});
        this._list = vbox({style_class: 'sm-isl-list', x_expand: true});
        return hbox({style_class: 'sm-isl-split'},
            vbox({style_class: 'sm-isl-column', width: 262}, hbox({style_class: 'sm-isl-row'}, choices([[1, 'Today'], [7, '7 days']], 1, n => {
                this._range = n;
                this._render();
            }), new St.Widget({x_expand: true}), iconButton('Forget all of it', 'user-trash-symbolic', () => {
                this._days = {};
                this._unsaved = true;
                this._save();
                this._render();
            })), vbox({}, this._total, this._note), this._bars, this._names), scroll(this._list));
    }

    shown() {
        this._every(30000, () => {
            this._count();
            this._render();
        });
    }

    _render() {
        const {bars, apps, total} = screenTime(this._days, this._range ?? 1), system = Shell.AppSystem.get_default();
        this._total.text = spanText(total);
        this._note.text = this._range === 7 ? 'In the last 7 days' : new Date().toLocaleDateString(undefined, {weekday: 'long', day: 'numeric', month: 'long'});
        this._names.destroy_all_children();
        bars.forEach(({date}, i) => this._names.add_child(label(date.toLocaleDateString(undefined, {weekday: 'short'}), i === 6 ? 'sm-isl-small sm-isl-strong' : 'sm-isl-small sm-isl-muted', {x_expand: true, x_align: CENTER})));
        this._bars.queue_repaint();
        this._list.destroy_all_children();
        if (!apps.length)
            this._list.add_child(label('Nothing counted yet', 'sm-isl-muted'));
        for (const {app: id, seconds} of apps.slice(0, 20)) {
            const app = system.lookup_app(id);
            this._list.add_child(hbox({style_class: 'sm-isl-row', x_expand: true}, app?.create_icon_texture(24) ?? icon('application-x-executable-symbolic', 22),
                vbox({x_expand: true, style_class: 'sm-isl-tight'}, hbox({}, label(app?.get_name() ?? id.replace(/\.desktop$/, ''), '', {x_expand: true}), label(spanText(seconds), 'sm-isl-small sm-isl-muted')),
                    level(seconds / apps[0].seconds))));
        }
    }

    destroy() {
        GLib.source_remove(this._counter);
        this._tracker.disconnectObject(this);
        this._count();
        this._save();
        super.destroy();
    }
}

// -- clipboard ---------------------------------------------------------------------------------------------------------

const CLIP = Meta.SelectionType.SELECTION_CLIPBOARD;
const MOST_TEXT = 200000, MOST_PICTURE = 8 << 20;

let keptCopies = null; // while the screen is locked, or while another tab is switched on or off

/** The last copies, in memory only: they are gone after logging out. Pinned texts are kept in a file. */
class Clipboard extends Tab {
    constructor(...args) {
        super(...args);
        this._items = keptCopies ?? (stored('pinned')?.items ?? []).filter(t => typeof t === 'string').map(t => ({key: t, kind: clipKind(t), text: t, at: Date.now(), pinned: true}));
        keptCopies = null;
        this._filter = 'all';
        this._selection = global.display.get_selection();
        this._selection.connectObject('owner-changed', (_s, type, source) => {
            if (type === CLIP && source && !this._paused)
                this._took();
        }, this);
    }

    _took() {
        const types = this._selection.get_mimetypes(CLIP), clipboard = St.Clipboard.get_default();
        if (isSecret(types))
            return;
        const files = ['x-special/gnome-copied-files', 'text/uri-list'].find(t => types.includes(t));
        const bytes = (type, act) => clipboard.get_content(St.ClipboardType.CLIPBOARD, type, (_c, content) => {
            if (content?.get_size() && this._selection)
                act(content);
        });
        if (files) {
            bytes(files, content => {
                const uris = new TextDecoder().decode(content.toArray()).split(/\r?\n/).filter(l => l.startsWith('file://'));
                if (uris.length)
                    this._remember({key: uris.join('\n'), kind: 'files', uris});
            });
        } else if (types.some(t => t.startsWith('text/plain') || t === 'UTF8_STRING')) {
            clipboard.get_text(St.ClipboardType.CLIPBOARD, (_c, copied) => {
                if (copied?.trim() && copied.length <= MOST_TEXT && this._selection)
                    this._remember({key: copied, kind: clipKind(copied) === 'link' ? 'link' : 'text', text: copied});
            });
        } else if (types.includes('image/png')) {
            bytes('image/png', content => {
                if (content.get_size() <= MOST_PICTURE)
                    this._remember({key: GLib.compute_checksum_for_bytes(GLib.ChecksumType.SHA256, content), kind: 'picture', bytes: content});
            });
        }
    }

    _remember(item) {
        this._items = remember(this._items, {...item, at: Date.now()});
        const pictures = this._items.filter(i => i.kind === 'picture' && !i.pinned).slice(8);
        this._items = this._items.filter(i => !pictures.includes(i));
        if (this.actor?.visible && this.island.isOpen)
            this._render();
    }

    build() {
        this.entry = entry('Search', () => {});
        this.entry.set({x_expand: false, width: 170});
        this.entry.clutter_text.connect('text-changed', () => this._render());
        this._pauseIcon = icon('media-playback-pause-symbolic', 15);
        this._row = hbox({style_class: 'sm-isl-tiles'});
        this._none = empty('edit-paste-symbolic', 'Nothing copied yet', 'What you copy shows here until you log out. Passwords from a password manager never do.');
        this._view = new St.ScrollView({x_expand: true, y_expand: true, hscrollbar_policy: St.PolicyType.AUTOMATIC, vscrollbar_policy: St.PolicyType.NEVER, overlay_scrollbars: true});
        this._view.child = this._row;
        // The wheel goes sideways here.
        this._view.connect('captured-event', (_a, event) => {
            if (event.type() !== Clutter.EventType.SCROLL)
                return Clutter.EVENT_PROPAGATE;
            const step = {[Clutter.ScrollDirection.UP]: -90, [Clutter.ScrollDirection.DOWN]: 90}[event.get_scroll_direction()] ?? (event.get_scroll_direction() === Clutter.ScrollDirection.SMOOTH
                ? 60 * event.get_scroll_delta().reduce((a, b) => a + b, 0) : 0);
            this._view.hadjustment.value += step;
            return Clutter.EVENT_STOP;
        });
        return vbox({style_class: 'sm-isl-column'}, hbox({style_class: 'sm-isl-row'},
            choices([['all', 'All'], ['text', 'Text'], ['link', 'Links'], ['picture', 'Images'], ['files', 'Files']], 'all', f => {
                this._filter = f;
                this._render();
            }), new St.Widget({x_expand: true}), this.entry, button(this._pauseIcon, 'sm-isl-icon-button', () => {
                this._paused = !this._paused;
                this._pauseIcon.gicon = symbol(this._paused ? 'media-playback-start-symbolic' : 'media-playback-pause-symbolic');
            }, 'Stop or go on remembering'), iconButton('Clear, except what is pinned', 'user-trash-symbolic', () => {
                this._items = this._items.filter(i => i.pinned);
                this._render();
            })), this._view, this._none);
    }

    shown() {
        this._render();
    }

    _render() {
        const typed = this.entry.text.trim().toLowerCase();
        const items = this._items.filter(i => (this._filter === 'all' || i.kind === this._filter) && (!typed || (i.text ?? i.key).toLowerCase().includes(typed)));
        this._none.visible = !items.length;
        this._view.visible = items.length > 0;
        this._row.destroy_all_children();
        for (const item of items) {
            const names = item.uris?.map(u => Gio.File.new_for_uri(u).get_basename());
            const inside = item.kind === 'picture' ? icon(new Gio.BytesIcon({bytes: item.bytes}), 140) : item.kind === 'files' ? vbox({y_align: CENTER, style_class: 'sm-isl-tight'},
                icon('folder-symbolic', 34, 'sm-isl-accent'), wrapped(names.length > 2 ? `${names[0]} and ${names.length - 1} more` : names.join(', '), 'sm-isl-strong'))
                : wrapped(item.text.trim().slice(0, 260), item.kind === 'link' ? 'sm-isl-accent' : '');
            const sheet = new St.Bin({child: inside, clip_to_allocation: true, x_expand: true, y_expand: true, y_align: Clutter.ActorAlign.FILL});
            const tile = vbox({style_class: 'sm-isl-card sm-isl-tight', width: 164}, button(sheet, 'sm-isl-plain', () => this._use(item), `Copy again: ${(names?.join(', ') ?? item.text ?? 'picture').slice(0, 60)}`,
                {x_expand: true, y_expand: true, y_align: Clutter.ActorAlign.FILL}), hbox({}, label(agoText((Date.now() - item.at) / 1000), 'sm-isl-small sm-isl-muted', {x_expand: true}),
                item.text && button(icon('view-pin-symbolic', 14, item.pinned ? 'sm-isl-accent' : ''), 'sm-isl-icon-button', () => {
                    item.pinned = !item.pinned;
                    this._savePinned();
                    this._render();
                }, item.pinned ? 'Unpin' : 'Pin: keep it after logging out'), iconButton('Forget this copy', 'user-trash-symbolic', () => {
                    this._items = this._items.filter(i => i !== item);
                    this._savePinned();
                    this._render();
                })));
            this._row.add_child(tile);
        }
    }

    _savePinned() {
        store('pinned', {version: 1, items: this._items.filter(i => i.pinned && i.text).map(i => i.text)});
    }

    _use(item) {
        const clipboard = St.Clipboard.get_default();
        if (item.bytes)
            clipboard.set_content(St.ClipboardType.CLIPBOARD, 'image/png', item.bytes);
        else if (item.uris)
            setFiles(item.uris, 'copy');
        else
            clipboard.set_text(St.ClipboardType.CLIPBOARD, item.text);
        this.island.close();
        this.island._showLevel(new Gio.ThemedIcon({name: 'edit-paste-symbolic'}), 'Copied. Paste it with Ctrl+V');
    }

    destroy() {
        this._selection.disconnectObject(this);
        this._selection = null;
        if (Main.sessionMode.isLocked || (this.island.tabs && this.island._values.tab_clipboard !== false))
            keptCopies = this._items;
        super.destroy();
    }
}

// -- notifications -----------------------------------------------------------------------------------------------------

class Notifications extends Tab {
    build() {
        this._settings = new Gio.Settings({schema_id: 'org.gnome.desktop.notifications'});
        this._title = label('', 'sm-isl-heading', {x_expand: true});
        this._quiet = button('Do Not Disturb', 'sm-isl-pill sm-isl-choice', () => this._settings.set_boolean('show-banners', !this._settings.get_boolean('show-banners')));
        this._settings.connectObject('changed::show-banners', () => this._syncQuiet(), this);
        this._clear = button('Clear all', 'sm-isl-pill', () => this._all().forEach(n => n.destroy(MessageTray.NotificationDestroyedReason.DISMISSED)));
        this._list = vbox({style_class: 'sm-isl-list', x_expand: true});
        this._none = empty('preferences-system-notifications-symbolic', 'No notifications', null);
        this._view = scroll(this._list);
        this._syncQuiet();
        return vbox({style_class: 'sm-isl-column'}, hbox({style_class: 'sm-isl-row'}, this._title, this._quiet, this._clear), this._view, this._none);
    }

    _syncQuiet() {
        this._quiet[this._settings.get_boolean('show-banners') ? 'remove_style_pseudo_class' : 'add_style_pseudo_class']('checked');
    }

    _all() {
        return Main.messageTray.getSources().flatMap(s => s.notifications).sort((a, b) => b.datetime.to_unix() - a.datetime.to_unix());
    }

    shown() {
        this.island.seen();
        this.notificationsChanged();
    }

    notificationsChanged() {
        if (!this.actor)
            return;
        const all = this._all();
        this._title.text = all.length ? `Notifications  ${all.length}` : '';
        this._clear.visible = this._view.visible = all.length > 0;
        this._none.visible = !all.length;
        this._list.destroy_all_children();
        for (const n of all.slice(0, 40)) {
            const seconds = GLib.DateTime.new_now_local().to_unix() - n.datetime.to_unix();
            const words = vbox({x_expand: true, style_class: 'sm-isl-tight'}, hbox({style_class: 'sm-isl-row'}, label(n.title ?? '', 'sm-isl-strong'), label(`${n.source?.title ?? ''} · ${agoText(seconds)}`, 'sm-isl-small sm-isl-muted', {x_expand: true})));
            if (n.body) {
                const body = wrapped((n.useBodyMarkup ? n.body.replace(/<[^>]*>/g, '') : n.body).trim().slice(0, 300), 'sm-isl-soft');
                words.add_child(body);
            }
            if (n.actions.length)
                words.add_child(hbox({style_class: 'sm-isl-tiles'}, ...n.actions.slice(0, 3).map(a => button(a.label, 'sm-isl-pill', () => a.activate()))));
            this._list.add_child(hbox({style_class: 'sm-isl-card sm-isl-row', x_expand: true}, icon(n.gicon ?? n.source?.icon ?? 'dialog-information-symbolic', 26),
                button(words, 'sm-isl-plain', () => {
                    this.island.close();
                    n.activate();
                }, n.title ?? 'Notification', {x_expand: true}), iconButton('Dismiss', 'window-close-symbolic', () => n.destroy(MessageTray.NotificationDestroyedReason.DISMISSED))));
        }
    }

    destroy() {
        this._settings?.disconnectObject(this);
        super.destroy();
    }
}

// -- casting -----------------------------------------------------------------------------------------------------------

/** The TVs and projectors nearby; a click shows the screen there. */
class Casting extends Tab {
    build() {
        this._page = vbox({style_class: 'sm-isl-column', x_expand: true, y_expand: true});
        return this._page;
    }

    shown() {
        this._unwatch ??= cast.watch(() => this._render());
        this._key = null;
        cast.look(this, true);
    }

    hidden() {
        super.hidden();
        this._unwatch?.();
        this._unwatch = null;
        cast.look(this, false);
    }

    _render() {
        if (!this.actor)
            return;
        const {current, installed, leaving, note, searching} = cast;
        // Made anew only when it says something else: the keyboard may be on one of the screens.
        const key = JSON.stringify([current, installed, leaving, note, searching, cast.screens, cast.hiding]);
        if (key === this._key)
            return;
        this._key = key;
        const focus = global.stage.key_focus, typing = !!focus && this._page.contains(focus);
        this._page.destroy_all_children();
        const say = (title, about, ...buttons) => {
            const said = empty('screen-shared-symbolic', title, about);
            buttons.forEach(b => {
                b.x_align = CENTER;
                said.add_child(b);
            });
            this._page.add_child(said);
        };
        if (!installed) {
            say('Cast to a TV or projector', 'Set this up once in Simple Manager, under Desktop & Customization.', button('Open Simple Manager', 'sm-isl-pill', () => {
                this.island.close();
                Shell.AppSystem.get_default().lookup_app('simple-manager.desktop')?.activate();
            }));
        } else if (current?.chosen && !current.linked) {
            say(`Connecting to ${current.name}…`, 'Look at the TV: it may ask whether to allow this computer. This can take half a minute.', button('Cancel', 'sm-isl-pill', () => cast.stop()));
        } else if (current?.chosen) {
            say(`Casting to ${current.name}`, 'Sound goes there too. Pick another output in the volume menu to hear it here.', button('Stop casting', 'sm-isl-pill', () => cast.stop()));
        } else if (current) {
            say(`Casting to ${current.name}`, 'Choose what to show in the window that opened: a screen, one app’s window, or a virtual monitor to use the TV as an extra screen. Cancel there to stop.');
        } else if (leaving) {
            say('Casting has stopped', null);
        } else {
            this._page.add_child(hbox({style_class: 'sm-isl-row'}, label(searching ? 'Looking for screens…' : 'Screens nearby', 'sm-isl-heading', {x_expand: true}),
                !searching && button('Search again', 'sm-isl-pill', () => cast.searchAgain())));
            if (note)
                this._page.add_child(wrapped(note, 'sm-isl-soft'));
            if (cast.hiding) {
                this._page.add_child(hbox({style_class: 'sm-isl-row'}, label('Your firewall hides Chromecasts and other screens on your home network.', 'sm-isl-soft', {x_expand: true}),
                    button('Find them too', 'sm-isl-pill', () => cast.findHidden(), 'Let screens on your home network be found for five minutes')));
            }
            if (cast.screens.length) {
                this._page.add_child(scroll(vbox({style_class: 'sm-isl-list', x_expand: true}, ...cast.screens.map(screen =>
                    button(hbox({style_class: 'sm-isl-row'}, icon('video-display-symbolic', 22), label(screen.name, 'sm-isl-strong', {x_expand: true})), 'sm-isl-card', () => {
                        this.island.close(); // GNOME asks what to show, in a window of its own
                        cast.start(screen);
                    }, `Cast to ${screen.name}`, {x_expand: true})))));
            } else if (!note) {
                say('No screen found yet', 'On the TV or projector, open Screen Mirroring, Smart View or Wireless Display. A Chromecast has to be on the same network. Apple TV and other AirPlay-only screens can’t be used from Linux.');
            }
        }
        if (typing)
            this._page.navigate_focus(null, St.DirectionType.TAB_FORWARD, false);
    }

    destroy() {
        this.hidden();
        super.destroy();
    }
}

// -- quick controls ----------------------------------------------------------------------------------------------------

/**
 * GNOME's quick settings, drawn as the island's tiles: every switch and slider there is, other extensions' too. They are
 * GNOME's own underneath, so each does exactly what it does in the menu.
 */
class Controls extends Tab {
    build() {
        this._left = vbox({style_class: 'sm-isl-column', width: 220});
        this._grid = new St.Widget({layout_manager: new Clutter.GridLayout({column_homogeneous: true, column_spacing: 8, row_spacing: 6}), x_expand: true});
        this._foot = hbox({style_class: 'sm-isl-row'});
        return hbox({style_class: 'sm-isl-split'}, this._left, scroll(vbox({}, this._grid)));
    }

    get _menu() {
        return Main.panel.statusArea.quickSettings;
    }

    shown() {
        this._drop();
        this._bound = [];
        this._left.destroy_all_children();
        this._grid.destroy_all_children();
        const items = this._menu.menu._grid.get_children();
        for (const item of items.filter(i => i instanceof QuickSlider && i.visible))
            this._left.add_child(this._slider(item));
        items.filter(i => (i instanceof QuickToggle || i instanceof QuickMenuToggle) && i.visible)
            .forEach((item, i) => this._grid.layout_manager.attach(this._tile(item), i % 2, Math.floor(i / 2), 1, 1));
        // A device that comes or goes changes what there is.
        for (const item of items) {
            item.connectObject('notify::visible', () => this._after('again', 200, () => this.island.isOpen && this.shown()), this);
            this._bound.push(item);
        }
        this._left.add_child(this._footer());
    }

    hidden() {
        super.hidden();
        this._drop();
    }

    _drop() {
        this._bound?.forEach(item => item.disconnectObject(this));
        this._bound = null;
    }

    _slider(item) {
        const name = item.slider.accessible_name || 'Level', mirror = new Slider(0), percent = label('', 'sm-isl-muted');
        mirror.set({x_expand: true, y_align: CENTER, accessible_name: name});
        mirror.add_style_class_name('sm-isl-slider');
        const image = icon(null, 17);
        const read = () => {
            mirror.maximum_value = item.slider.maximum_value;
            if (!mirror._dragging)
                mirror.value = item.slider.value;
            percent.text = `${Math.round(item.slider.value * 100)}%`;
        };
        const picture = () => item.gicon ? image.gicon = item.gicon : image.icon_name = item.icon_name;
        mirror.connect('notify::value', () => {
            if (Math.abs(mirror.value - item.slider.value) > 0.001)
                item.slider.value = mirror.value;
        });
        // GNOME plays the volume's sound and saves the level when a drag ends.
        mirror.connect('drag-begin', () => item.slider.emit('drag-begin'));
        mirror.connect('drag-end', () => item.slider.emit('drag-end'));
        item.slider.connectObject('notify::value', read, 'notify::maximum-value', read, mirror);
        item.connectObject('notify::icon-name', picture, 'notify::gicon', picture, mirror);
        read();
        picture();
        const mute = button(image, 'sm-isl-round sm-isl-tinted', () => item.emit('icon-clicked'), item.icon_label || name);
        return vbox({style_class: 'sm-isl-card sm-isl-tight'}, hbox({style_class: 'sm-isl-row'}, mute, label(name, 'sm-isl-heading', {x_expand: true}), percent,
            item.menu_enabled && iconButton(`More about ${name}`, 'go-next-symbolic', () => this._more(item))), mirror);
    }

    _tile(item) {
        const image = icon(null, 16), name = label('', 'sm-isl-small', {x_expand: true});
        const face = button(hbox({style_class: 'sm-isl-row', x_expand: true}, image, name), 'sm-isl-switch', () => {
            if (item.islandTab && !cast.current?.chosen) {
                this._more(item);
                return;
            }
            // As a real click does: a button that flips by itself flips first.
            if (item.toggle_mode)
                item.checked = !item.checked;
            item.emit('clicked', 1);
        }, '', {x_expand: true});
        const more = item instanceof QuickMenuToggle ? button(icon('go-next-symbolic', 14), 'sm-isl-switch sm-isl-switch-more', () => this._more(item), '') : null;
        const read = () => {
            if (item.gicon)
                image.gicon = item.gicon;
            else
                image.icon_name = item.icon_name;
            name.text = item.subtitle || item.title || '';
            face.accessible_name = [item.title, item.subtitle].filter(Boolean).join(', ');
            face.reactive = item.reactive;
            for (const b of [face, more].filter(Boolean))
                b[item.checked ? 'add_style_pseudo_class' : 'remove_style_pseudo_class']('checked');
            if (more) {
                more.visible = item.menu_enabled;
                more.accessible_name = `More about ${item.title}`;
                face[more.visible ? 'add_style_class_name' : 'remove_style_class_name']('sm-isl-switch-start');
            }
        };
        item.connectObject('notify::checked', read, 'notify::title', read, 'notify::subtitle', read, 'notify::gicon', read, 'notify::icon-name', read, 'notify::reactive', read, face);
        read();
        return hbox({x_expand: true}, face, more);
    }

    /** Networks, devices and the like: GNOME's own list, or the island's tab for the same. */
    _more(item) {
        if (this.island.tabs.some(t => t.id === item.islandTab)) {
            this.island.select(item.islandTab);
            return;
        }
        this.island.close();
        this._menu.menu.open();
        item.menu.open();
    }

    _footer() {
        const battery = this._menu._system?._systemItem?.powerToggle ?? this._menu._system?._systemItem?._powerToggle;
        const actions = SystemActions.getDefault();
        return hbox({style_class: 'sm-isl-row', y_expand: true, y_align: END},
            battery?.visible && icon(battery.gicon ?? battery.icon_name ?? 'battery-symbolic', 16), battery?.visible && label(battery.title ?? '', 'sm-isl-strong'), new St.Widget({x_expand: true}),
            iconButton('Settings', 'emblem-system-symbolic', () => {
                this.island.close();
                Shell.AppSystem.get_default().lookup_app('org.gnome.Settings.desktop')?.activate();
            }), iconButton('Lock the screen', 'system-lock-screen-symbolic', () => {
                this.island.close();
                actions.activateAction('lock-screen');
            }), iconButton('Power off…', 'system-shutdown-symbolic', () => {
                this.island.close();
                actions.activateAction('power-off');
            }));
    }

    destroy() {
        this._drop();
        super.destroy();
    }
}

const TAB_CLASSES = {
    music: Music, search: Search, ai: Assistants, calendar: Calendar, notes: Notes, todo: Todo, widgets: Widgets, wallpapers: Wallpapers, tools: Tools,
    shelf: Shelf, tasks: Tasks, screentime: ScreenTime, clipboard: Clipboard, notifications: Notifications, controls: Controls,
    cast: Casting,
};

export const createTabs = (island, tabs) => tabs.map(tab => new TAB_CLASSES[tab[0]](island, tab));

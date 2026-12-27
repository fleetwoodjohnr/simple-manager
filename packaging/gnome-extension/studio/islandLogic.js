// The island's rules without any of GNOME's objects (Simple Manager): plain functions, tested in tests/unit/island.test.ts.

/** The tabs in their order: id, name, icon and the setting's explanation. registry.py lists the same ids. */
export const TABS = [
    ['music', 'Music', 'folder-music-symbolic'],
    ['search', 'Search', 'system-search-symbolic'],
    ['ai', 'AI assistants', 'starred-symbolic'],
    ['calendar', 'Calendar and reminders', 'x-office-calendar-symbolic'],
    ['notes', 'Notes', 'document-edit-symbolic'],
    ['todo', 'To-do', 'checkbox-checked-symbolic'],
    ['widgets', 'Weather, drives and timer', 'view-grid-symbolic'],
    ['wallpapers', 'Wallpapers', 'image-x-generic-symbolic'],
    ['tools', 'Screenshots and converting files', 'preferences-system-symbolic'],
    ['shelf', 'File shelf', 'folder-download-symbolic'],
    ['tasks', 'Task manager', 'power-profile-performance-symbolic'],
    ['screentime', 'Screen time', 'preferences-system-time-symbolic'],
    ['clipboard', 'Clipboard', 'edit-paste-symbolic'],
    ['notifications', 'Notifications', 'preferences-system-notifications-symbolic'],
    ['cast', 'Cast to a TV or projector', 'screen-shared-symbolic'],
    ['controls', 'Quick controls', 'emblem-system-symbolic'],
];

export const OPEN = {width: 660, height: 326, radius: 30};
export const SHOULDER = 12;

/** The tabs that are switched on; a setting that is missing counts as on. */
export const shownTabs = values => TABS.filter(([id]) => values?.[`tab_${id}`] !== false);

/** What the closed island shows. A thin line stays while a window is where the island would be, and nothing over a full-screen app. */
export function closedKind({idle, covered, full, song, timer}) {
    if (full)
        return 'hidden';
    if (covered)
        return 'line';
    if (timer)
        return 'timer';
    if (song)
        return 'song';
    return ['line', 'hidden'].includes(idle) ? idle : 'clock';
}

/** A damped spring from 0 to 1 over `t` from 0 to 1: a little past the end, then still. */
export function spring(t) {
    if (t <= 0)
        return 0;
    if (t >= 1)
        return 1;
    return 1 - Math.exp(-7.2 * t) * (Math.cos(5.6 * t) + 1.05 * Math.sin(5.6 * t));
}

// -- time ----------------------------------------------------------------------------------------------------------

export const sameDay = (a, b) => a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate();

export function addDays(date, days) {
    const d = new Date(date);
    d.setDate(d.getDate() + days);
    return d;
}

/** ISO week number. */
export function week(date) {
    const d = new Date(Date.UTC(date.getFullYear(), date.getMonth(), date.getDate()));
    d.setUTCDate(d.getUTCDate() + 4 - (d.getUTCDay() || 7));
    return Math.ceil(((d - Date.UTC(d.getUTCFullYear(), 0, 1)) / 86400000 + 1) / 7);
}

/** The 42 days a month page shows. `first`: the week's first day, 0 for Sunday. */
export function monthDays(year, month, first = 1) {
    const start = new Date(year, month, 1);
    const lead = (start.getDay() - first + 7) % 7;
    return Array.from({length: 42}, (_, i) => new Date(year, month, 1 - lead + i));
}

export const clockText = seconds => {
    const s = Math.max(0, Math.round(seconds)), h = Math.floor(s / 3600), pad = n => `${n}`.padStart(2, '0');
    return h ? `${h}:${pad(Math.floor(s / 60) % 60)}:${pad(s % 60)}` : `${Math.floor(s / 60)}:${pad(s % 60)}`;
};

export const spanText = seconds => {
    const m = Math.floor(seconds / 60);
    return m >= 60 ? `${Math.floor(m / 60)} h ${m % 60} min` : `${m} min`;
};

export const agoText = seconds => seconds < 60 ? 'now' : seconds < 3600 ? `${Math.floor(seconds / 60)}m`
    : seconds < 86400 ? `${Math.floor(seconds / 3600)}h` : `${Math.floor(seconds / 86400)}d`;

const DAYS = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'];
const MONTHS = ['january', 'february', 'march', 'april', 'may', 'june', 'july', 'august', 'september', 'october', 'november', 'december'];
const NUMBERS = {a: 1, an: 1, one: 1, two: 2, three: 3, five: 5, ten: 10, half: 0.5};
const named = (list, word) => list.findIndex(name => name === word || (word.length >= 3 && name.slice(0, 3) === word) || (word === 'sept' && name === 'september') ||
    (['tues', 'thur', 'thurs'].includes(word) && name.startsWith(word)));
const NAMED_DAY = '(sun(?:day)?|mon(?:day)?|tue(?:s(?:day)?)?|wed(?:nesday)?|thu(?:r(?:s(?:day)?)?)?|fri(?:day)?|sat(?:urday)?)';
const NAMED_MONTH = '(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sept?(?:ember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)';

/**
 * "call mum 6pm", "dentist tomorrow 9:30", "report friday 10am", "tea in 5 min", "rent 1 jan", "water plants every day 7pm".
 * `day` is the day picked in the calendar. Null while no text would be left, or no time or day was understood.
 */
export function parseReminder(input, now = new Date(), day = null) {
    let text = ` ${input.trim().replace(/\s+/g, ' ')} `;
    const take = pattern => {
        const found = new RegExp(`(?<=\\s)${pattern}(?=[\\s,.!])`, 'i').exec(text);
        if (found)
            text = `${text.slice(0, found.index)}${text.slice(found.index + found[0].length)}`.replace(/\s+/g, ' ');
        return found;
    };
    let repeat = 'none', due = null, date = null, dayNamed = false;
    const every = take('(?:every (day|week|month)|(daily|weekly|monthly))');
    if (every)
        repeat = {day: 'daily', week: 'weekly', month: 'monthly'}[every[1]?.toLowerCase()] ?? every[2].toLowerCase();

    const span = take('in (\\d+(?:\\.\\d+)?|an?|one|two|three|five|ten|half an) ?(s|sec(?:ond)?s?|m|min(?:ute)?s?|h|hours?|hrs?|d|days?|w|weeks?)');
    if (span) {
        const amount = span[1].toLowerCase().startsWith('half') ? 0.5 : NUMBERS[span[1].toLowerCase()] ?? Number(span[1]);
        const unit = {s: 1, m: 60, h: 3600, d: 86400, w: 604800}[span[2][0].toLowerCase()];
        due = new Date(now.getTime() + amount * unit * 1000);
        if (unit < 86400)
            return finish(text, due, repeat);
        date = due;
        dayNamed = true;
    }
    if (!dayNamed) {
        const word = take('(?:on )?(today|tonight|tomorrow)');
        const weekday = word ? null : take(`(?:every |on |next )?${NAMED_DAY}`);
        const dated = word || weekday ? null : take(`(?:on )?(\\d{1,2})(?:st|nd|rd|th)? ${NAMED_MONTH}`) ?? take(`(?:on )?${NAMED_MONTH} (\\d{1,2})(?:st|nd|rd|th)?`);
        if (word) {
            date = addDays(now, word[1].toLowerCase() === 'tomorrow' ? 1 : 0);
        } else if (weekday) {
            if (/^every /i.test(weekday[0]))
                repeat = 'weekly';
            date = addDays(now, (named(DAYS, weekday[1].toLowerCase()) - now.getDay() + 7) % 7 || 7);
        } else if (dated) {
            const [number, name] = /^\d/.test(dated[1]) ? [dated[1], dated[2]] : [dated[2], dated[1]];
            date = new Date(now.getFullYear(), named(MONTHS, name.toLowerCase()), Number(number));
            if (date.getDate() !== Number(number))
                return null; // 31 February
            if (addDays(date, 1) <= now)
                date.setFullYear(date.getFullYear() + 1);
        }
        dayNamed = !!date;
        if (word?.[1].toLowerCase() === 'tonight')
            date.setHours(20, 0, 0, 0);
        else if (dayNamed)
            date.setHours(9, 0, 0, 0);
    }
    const time = take('(?:at )?(\\d{1,2})(?:[:.](\\d{2}))? ?([ap])\\.?m\\.?') ?? take('(?:at )?(\\d{1,2})[:.](\\d{2})') ?? take('at (\\d{1,2})') ?? take('(?:at )?(noon|midnight)');
    if (time) {
        let hour = {noon: 12, midnight: 0}[time[1].toLowerCase()] ?? Number(time[1]);
        const half = time[3]?.toLowerCase(), minute = Number(time[2] ?? 0);
        if (half && hour > 12 || hour > 23 || minute > 59)
            return null;
        if (half)
            hour = hour % 12 + (half === 'p' ? 12 : 0);
        due = new Date(date ?? day ?? now);
        due.setHours(hour, minute, 0, 0);
        // A time that has passed today means the next one.
        if (due <= now && !dayNamed && (!day || sameDay(day, now)))
            due = addDays(due, 1);
    } else if (dayNamed) {
        due = date;
    } else if (day && !sameDay(day, now) || repeat !== 'none') {
        due = new Date(day ?? addDays(now, 1));
        due.setHours(9, 0, 0, 0);
    }
    return due ? finish(text, due, repeat) : null;
}

function finish(text, due, repeat) {
    const left = text.replace(/\s+([,.!])/g, '$1').replace(/^[\s,.]+|[\s,]+$/g, '').replace(/^(?:remind me to|remind me|reminder:?) /i, '');
    return left ? {text: left, due, repeat} : null;
}

// -- the clipboard -------------------------------------------------------------------------------------------------

/** Password managers mark what they copy; such copies are never kept. */
export const isSecret = mimetypes => mimetypes.some(m => /passwordmanagerhint|concealed|x-secret/i.test(m));

export function clipKind(text) {
    const t = text.trim();
    if (/^(?:copy|cut)\nfile:\/\//.test(t) || (/^file:\/\/\S+(?:\s+file:\/\/\S+)*$/.test(t)))
        return 'files';
    return /^https?:\/\/\S+$/i.test(t) ? 'link' : 'text';
}

/** Puts a copy first, without a double of it; pinned ones stay, the oldest others go past `limit`. */
export function remember(items, item, limit = 40) {
    const old = items.find(i => i.key === item.key);
    const list = [{...item, pinned: old?.pinned ?? false}, ...items.filter(i => i !== old)];
    let room = limit;
    return list.filter(i => i.pinned || room-- > 0);
}

// -- files ---------------------------------------------------------------------------------------------------------

const GROUPS = {
    picture: ['png', 'jpg', 'jpeg', 'webp', 'tif', 'tiff', 'bmp', 'gif', 'avif', 'heic', 'jxl', 'svg'],
    sound: ['mp3', 'm4a', 'wav', 'flac', 'ogg', 'opus', 'aac', 'wma'],
    video: ['mp4', 'mkv', 'mov', 'webm', 'avi', 'm4v', 'wmv'],
    pdf: ['pdf'],
    text: ['doc', 'docx', 'odt', 'rtf', 'txt'],
    table: ['xls', 'xlsx', 'ods', 'csv'],
    slides: ['ppt', 'pptx', 'odp'],
};
const TARGETS = {
    picture: [['PNG', 'png'], ['JPG', 'jpg'], ['WebP', 'webp'], ['PDF', 'pdf']],
    sound: [['MP3', 'mp3'], ['M4A', 'm4a'], ['WAV', 'wav'], ['FLAC', 'flac']],
    video: [['MP4', 'mp4'], ['Smaller MP4', 'small.mp4'], ['Only the sound', 'mp3']],
    pdf: [['Text', 'txt'], ['Pictures', 'png']],
    text: [['PDF', 'pdf'], ['Word', 'docx'], ['Text', 'txt']],
    table: [['PDF', 'pdf'], ['Excel', 'xlsx'], ['CSV', 'csv']],
    slides: [['PDF', 'pdf'], ['PowerPoint', 'pptx']],
};
const TOOLS = {picture: 'magick', sound: 'ffmpeg', video: 'ffmpeg', text: 'lowriter', table: 'localc', slides: 'loimpress'}; // soffice alone can be there without them

export const extension = name => /\.([^./]+)$/.exec(name)?.[1].toLowerCase() ?? '';
export const fileGroup = name => Object.keys(GROUPS).find(g => GROUPS[g].includes(extension(name))) ?? null;

/** What a file can become with the programs that are installed: `has` says whether a program is. */
export function conversions(name, has) {
    const group = fileGroup(name);
    return (TARGETS[group] ?? []).filter(([, to]) => to !== extension(name) &&
        has(group === 'pdf' ? {txt: 'pdftotext', png: 'pdftoppm'}[to] : TOOLS[group])).map(([label, to]) => ({label, to}));
}

/**
 * The command that makes `target` from `source`: always an argument list, never a shell line. LibreOffice chooses the
 * new file's name itself, so it writes to `scratch`, an empty folder, and `made` says what to move out of there.
 */
export function conversion(source, target, to, scratch) {
    const group = fileGroup(source);
    if (group === 'picture')
        return {argv: ['magick', `${source}[0]`, '-auto-orient', ...(to === 'jpg' ? ['-background', 'white', '-flatten', '-quality', '92'] : []), target]};
    if (group === 'sound' || group === 'video') {
        const small = to === 'small.mp4' ? ['-vf', "scale='min(1280,iw)':-2", '-crf', '30'] : [];
        return {argv: ['ffmpeg', '-nostdin', '-n', '-loglevel', 'error', '-i', source, ...(to === 'mp3' && group === 'video' ? ['-vn'] : small), target]};
    }
    if (group === 'pdf')
        return {argv: to === 'txt' ? ['pdftotext', '-layout', source, target] : ['pdftoppm', '-png', '-r', '150', source, target.replace(/\.png$/, '')]};
    const stem = source.split('/').pop().replace(/\.[^.]+$/, '');
    return {argv: ['soffice', '--headless', '--norestore', `-env:UserInstallation=file://${scratch}/profile`, '--convert-to', to, '--outdir', scratch, source], made: `${scratch}/${stem}.${to}`};
}

/** A name beside the original that isn't taken: "Report.pdf", then "Report (2).pdf". */
export function freeName(source, to, taken) {
    const stem = source.replace(/\.[^./]+$/, '') + (to === 'small.mp4' ? ' small' : ''), ext = to.split('.').pop();
    for (let i = 1; ; i++) {
        const name = `${stem}${i > 1 ? ` (${i})` : ''}.${ext}`;
        if (!taken(name) && !(ext === 'png' && taken(name.replace(/\.png$/, '-1.png'))))
            return name;
    }
}

export const sizeText = bytes => {
    const units = ['B', 'KB', 'MB', 'GB', 'TB'];
    let i = 0, n = bytes;
    while (n >= 1000 && i < units.length - 1) {
        n /= 1000;
        i++;
    }
    return `${n >= 100 || i === 0 ? Math.round(n) : n.toFixed(1)} ${units[i]}`;
};

// -- what the computer is doing (/proc) ----------------------------------------------------------------------------

export function parseCpu(stat) {
    const n = stat.slice(0, stat.indexOf('\n')).trim().split(/\s+/).slice(1, 9).map(Number);
    return {total: n.reduce((a, b) => a + b, 0), idle: n[3] + n[4]};
}

export function parseMemory(meminfo) {
    const kb = key => Number(new RegExp(`^${key}:\\s+(\\d+)`, 'm').exec(meminfo)?.[1] ?? 0);
    const total = kb('MemTotal');
    return total ? 100 * (total - kb('MemAvailable')) / total : 0;
}

/** Bytes read and written by whole drives: a drive's partitions and mapped volumes would count the same bytes again. */
export function parseDisks(diskstats) {
    return diskstats.split('\n').reduce((sum, line) => {
        const f = line.trim().split(/\s+/);
        return /^(?:nvme\d+n\d+|sd[a-z]+|vd[a-z]+|hd[a-z]+|mmcblk\d+)$/.test(f[2] ?? '') ? sum + 512 * (Number(f[5]) + Number(f[9])) : sum;
    }, 0);
}

/** Bytes over real network adapters: not the loopback, containers or a VPN's tunnel, which use an adapter too. */
export function parseNetwork(dev) {
    return dev.split('\n').reduce((sum, line) => {
        const [, name, rest] = /^\s*([^:\s]+):\s*(.*)$/.exec(line) ?? [];
        if (!name || !/^(?:en|eth|wl|ww)/.test(name))
            return sum;
        const f = rest.split(/\s+/).map(Number);
        return sum + f[0] + f[8];
    }, 0);
}

/** The systemd group an app runs in, from /proc/<pid>/cgroup; null for anything that isn't an app of its own. */
export function appGroup(cgroup) {
    const path = /^0::(\/\S+)$/m.exec(cgroup)?.[1] ?? '';
    return /\/app\.slice\/(?:[^/]+\/)*app-[^/]+\.(?:scope|service)$/.test(path) ? path : null;
}

// -- screen time ---------------------------------------------------------------------------------------------------

export const dayKey = d => `${d.getFullYear()}-${`${d.getMonth() + 1}`.padStart(2, '0')}-${`${d.getDate()}`.padStart(2, '0')}`;

/** Adds seconds to an app's day and drops what is older than two weeks. */
export function addTime(days, app, seconds, now = new Date()) {
    const oldest = dayKey(addDays(now, -13)), key = dayKey(now);
    const kept = Object.fromEntries(Object.entries(days ?? {}).filter(([k]) => /^\d{4}-\d\d-\d\d$/.test(k) && k >= oldest));
    kept[key] = {...kept[key], [app]: (kept[key]?.[app] ?? 0) + seconds};
    return kept;
}

/** The most used apps over the last `count` days, and each day's total. */
export function screenTime(days, count, now = new Date()) {
    const apps = {};
    const bars = Array.from({length: 7}, (_, i) => addDays(now, i - 6)).map(date => {
        const used = days?.[dayKey(date)] ?? {};
        return {date, seconds: Object.values(used).reduce((a, b) => a + b, 0)};
    });
    for (let i = 0; i < count; i++) {
        for (const [app, s] of Object.entries(days?.[dayKey(addDays(now, -i))] ?? {}))
            apps[app] = (apps[app] ?? 0) + s;
    }
    const list = Object.entries(apps).map(([app, seconds]) => ({app, seconds})).sort((a, b) => b.seconds - a.seconds);
    return {bars, apps: list, total: list.reduce((a, b) => a + b.seconds, 0)};
}

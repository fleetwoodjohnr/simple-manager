/** Pure shell-chrome configuration and CSS helpers, kept free of Shell imports. */

export const TOP_BAR_MODES = Object.freeze(['always', 'intelligent', 'auto']);
export const HIDE_WHEN = Object.freeze(['any', 'focused', 'maximized']);
export const REVEAL_METHODS = Object.freeze(['hover', 'pressure']);
export const SENSITIVITIES = Object.freeze(['low', 'medium', 'high']);

// Mirrored by desktop_studio/config.py DEFAULT_CHROME; tests/test_config.py
// compares the two so they cannot drift apart.
export const CHROME_DEFAULTS = Object.freeze({
    top_bar: Object.freeze({
        visibility: 'always',
        position: 'top',
        height: 32,
        opacity: 0.96,
        foreground_mode: 'auto',
        reveal_delay: 0.1,
        hide_delay: 0.5,
        animation_time: 0.2,
        reveal_method: 'hover',
        sensitivity: 'medium',
        hide_when: 'any',
        reveal_in_fullscreen: false,
    }),
    dock: Object.freeze({
        opacity: 0.92,
        foreground_mode: 'auto',
    }),
});

const PALETTES = Object.freeze({
    light: Object.freeze({
        top_bar: Object.freeze({background: '#fafafb', foreground: '#222226'}),
        dock: Object.freeze({background: '#f8fbff', foreground: '#172033'}),
    }),
    dark: Object.freeze({
        top_bar: Object.freeze({background: '#18181b', foreground: '#ffffff'}),
        dock: Object.freeze({background: '#18202c', foreground: '#f7faff'}),
    }),
});

export function normalizeHex(value, fallback) {
    return typeof value === 'string' && /^#[0-9a-f]{6}$/i.test(value)
        ? value.toLowerCase() : fallback;
}

function clampNumber(value, minimum, maximum, fallback) {
    const number = Number(value);
    return Number.isFinite(number)
        ? Math.max(minimum, Math.min(maximum, number)) : fallback;
}

function channel(value) {
    value /= 255;
    return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
}

/** A color's brightness as the eye sees it, 0 to 1 (WCAG). */
export function luminance(color) {
    const value = normalizeHex(color, '#000000');
    return 0.2126 * channel(parseInt(value.slice(1, 3), 16)) +
        0.7152 * channel(parseInt(value.slice(3, 5), 16)) +
        0.0722 * channel(parseInt(value.slice(5, 7), 16));
}

/** How well two colors can be told apart, 1 to 21 (WCAG); text needs 4.5. */
export function contrast(a, b) {
    const [low, high] = [luminance(a), luminance(b)].sort((x, y) => x - y);
    return (high + 0.05) / (low + 0.05);
}

/** `a` with `part` (0 to 1) of `b` in it. */
export function mixHex(a, b, part) {
    const from = rgb(a), to = rgb(b);
    return `#${from.map((c, i) => Math.round(c + (to[i] - c) * part).toString(16).padStart(2, '0')).join('')}`;
}

export function automaticForeground(background) {
    return contrast('#ffffff', background) >= contrast('#000000', background) ? '#ffffff' : '#000000';
}

/** The brightest the wallpaper can be behind glass in a color of one's own: blurred, widgetBackground.js darkens it. */
const BEHIND = '#999999';

/**
 * The glass color as it is used (Simple Manager). Any color can be picked, but white text on it, over the brightest
 * wallpaper there is, has to stay readable: a color too light for that is darkened until it does.
 */
export function glassColor(color, opacity = 1, blurred = true) {
    let c = normalizeHex(color, '#2a2344');
    for (let i = 0; i < 40 && contrast('#ffffff', mixHex(blurred ? BEHIND : '#ffffff', c, opacity)) < 4.5; i++)
        c = mixHex(c, '#000000', 0.08);
    return c;
}

/** The least opacity that leaves text readable on this glass, for a color that can't be made dark enough. */
export function glassOpacity(color, opacity, blurred = true) {
    let o = opacity;
    while (o < 1 && contrast('#ffffff', mixHex(blurred ? BEHIND : '#ffffff', color, o)) < 4.5)
        o = Math.min(1, o + 0.02);
    return o;
}

/** A highlight color that can be read as text on dark glass: lightened as far as it has to be. */
export function readableAccent(accent, glass) {
    let c = accent;
    for (let i = 0; i < 40 && contrast(c, glass) < 4.5; i++)
        c = mixHex(c, '#ffffff', 0.08);
    return contrast(c, glass) < 4.5 ? '#ffffff' : c;
}

export function resolveChrome(configured, dark = false) {
    const palette = PALETTES[dark ? 'dark' : 'light'];
    const rawTop = configured?.top_bar && typeof configured.top_bar === 'object'
        ? configured.top_bar : {};
    const rawDock = configured?.dock && typeof configured.dock === 'object'
        ? configured.dock : {};
    const topBackground = normalizeHex(rawTop.background, palette.top_bar.background);
    const dockBackground = normalizeHex(rawDock.background, palette.dock.background);
    const topMode = rawTop.foreground_mode === 'custom' ? 'custom' : 'auto';
    const dockMode = rawDock.foreground_mode === 'custom' ? 'custom' : 'auto';
    const defaults = CHROME_DEFAULTS.top_bar;

    return {
        top_bar: {
            visibility: TOP_BAR_MODES.includes(rawTop.visibility)
                ? rawTop.visibility : defaults.visibility,
            position: ['top', 'bottom'].includes(rawTop.position)
                ? rawTop.position : defaults.position,
            height: Math.round(clampNumber(rawTop.height, 24, 64, defaults.height)),
            background: topBackground,
            opacity: clampNumber(rawTop.opacity, 0, 1, defaults.opacity),
            foreground_mode: topMode,
            foreground: topMode === 'auto'
                ? automaticForeground(topBackground)
                : normalizeHex(rawTop.foreground, palette.top_bar.foreground),
            reveal_delay: clampNumber(rawTop.reveal_delay, 0, 2, defaults.reveal_delay),
            hide_delay: clampNumber(rawTop.hide_delay, 0, 5, defaults.hide_delay),
            animation_time: clampNumber(rawTop.animation_time, 0, 1, defaults.animation_time),
            reveal_method: REVEAL_METHODS.includes(rawTop.reveal_method)
                ? rawTop.reveal_method : defaults.reveal_method,
            sensitivity: SENSITIVITIES.includes(rawTop.sensitivity)
                ? rawTop.sensitivity : defaults.sensitivity,
            hide_when: HIDE_WHEN.includes(rawTop.hide_when)
                ? rawTop.hide_when : defaults.hide_when,
            reveal_in_fullscreen: typeof rawTop.reveal_in_fullscreen === 'boolean'
                ? rawTop.reveal_in_fullscreen : defaults.reveal_in_fullscreen,
        },
        dock: {
            background: dockBackground,
            opacity: clampNumber(
                rawDock.opacity, 0, 1, CHROME_DEFAULTS.dock.opacity),
            foreground_mode: dockMode,
            foreground: dockMode === 'auto'
                ? automaticForeground(dockBackground)
                : normalizeHex(rawDock.foreground, palette.dock.foreground),
        },
    };
}

function rgb(hex) {
    return [1, 3, 5].map(index => parseInt(hex.slice(index, index + 2), 16));
}

function rgba(hex, opacity) {
    const [red, green, blue] = rgb(hex);
    return `rgba(${red},${green},${blue},${opacity})`;
}

export function chromeStylesheet(chrome) {
    const panel = chrome.top_bar;
    const dock = chrome.dock;
    const panelBorder = panel.position === 'bottom' ? 'top' : 'bottom';
    const oppositeBorder = panel.position === 'bottom' ? 'bottom' : 'top';
    const panelHover = rgba(panel.foreground, 0.10);
    const panelActive = rgba(panel.foreground, 0.17);
    const dockHover = rgba(dock.foreground, 0.10);
    const dockActive = rgba(dock.foreground, 0.17);
    return `
#panel {
    background-color: ${rgba(panel.background, panel.opacity)} !important;
    color: ${panel.foreground} !important;
    border-${panelBorder}-width: 1px !important;
    border-${panelBorder}-color: ${rgba(panel.foreground, 0.10)} !important;
    border-${oppositeBorder}-width: 0 !important;
    box-shadow: none !important;
}
#panel .panel-button { color: ${panel.foreground} !important; box-shadow: none; }
#panel .panel-button:hover, #panel .panel-button:focus { background-color: ${panelHover} !important; }
#panel .panel-button:active, #panel .panel-button:checked { background-color: ${panelActive} !important; }
#panel .panel-button.clock-display .clock { color: ${panel.foreground} !important; box-shadow: none; }
#panel .panel-button.clock-display:hover .clock,
#panel .panel-button.clock-display:focus .clock { background-color: ${panelHover} !important; }
#panel .panel-button.clock-display:active .clock,
#panel .panel-button.clock-display:checked .clock { background-color: ${panelActive} !important; }
#panel .panel-button#panelActivities .workspace-dot { background-color: ${panel.foreground} !important; }
#panel .panel-button.screen-recording-indicator {
    color: #ffffff !important; background-color: #c01c28 !important;
}
#panel .panel-button.screen-sharing-indicator {
    color: #ffffff !important; background-color: #e66100 !important;
}
#panel:overview, #panel.unlock-screen, #panel.login-screen {
    background-color: transparent !important; border-color: transparent !important;
}
#panel:overview .panel-button, #panel.unlock-screen .panel-button,
#panel.login-screen .panel-button { color: #fafafb !important; }
#dashtodockContainer #dash .dash-background {
    background-color: ${rgba(dock.background, dock.opacity)} !important;
    border-color: ${rgba(dock.foreground, 0.12)} !important;
    box-shadow: none !important;
}
#dashtodockContainer #dash .dash-separator { background-color: ${rgba(dock.foreground, 0.14)} !important; }
#dashtodockContainer #dash .show-apps .overview-icon,
#dashtodockContainer #dash .overview-tile .overview-icon {
    color: ${dock.foreground} !important; background-color: transparent;
}
#dashtodockContainer #dash .show-apps:hover .overview-icon,
#dashtodockContainer #dash .overview-tile:hover .overview-icon { background-color: ${dockHover} !important; }
#dashtodockContainer #dash .show-apps:active .overview-icon,
#dashtodockContainer #dash .show-apps:checked .overview-icon,
#dashtodockContainer #dash .overview-tile:active .overview-icon,
#dashtodockContainer #dash .overview-tile:checked .overview-icon { background-color: ${dockActive} !important; }
#dashtodockContainer #dash .app-well-app-running-dot,
#dashtodockContainer #dash .app-grid-running-dot { background-color: ${dock.foreground} !important; }
`;
}

/** Corners of the bar's two ends beside the dynamic island. */
export const ISLAND_END_RADIUS = 15;

/**
 * The glass look: the bar's two ends beside the dynamic island, the island's highlight color, glass menus and a glass
 * dock, as CSS (Simple Manager).
 *
 * Pure, like chromeStylesheet, which it follows in the same file. `dark` is the shell's own style: the theme keeps
 * its text colours, so the glass under them has to be dark or light to match. Focus rings are the theme's own.
 */
export function glassStylesheet({island, notch, menus, dock, accent, color, gone, overview} = {}, chrome, dark = true) {
    const bar = chrome.top_bar;
    const strong = /^#[0-9a-f]{6}$/i.test(accent ?? '') ? accent : null;
    const on = strong ?? '-st-accent-color';
    // As text it has to be readable on the glass; as a surface it brings its own text color.
    const onGlass = strong ? readableAccent(strong, bar.background) : on;
    const surface = color ? dark ? glassColor(color, 0.93) : mixHex(color, '#ffffff', 0.93) : dark ? '#181524' : '#f7f6fc';
    const onText = strong ? automaticForeground(strong) : '-st-accent-fg-color';
    const ink = dark ? '#ffffff' : '#1b1826';
    let css = '';
    if (notch) {
        // Inside the dynamic island (stylesheet.css has the rest): what is on, in the highlight color.
        css += `
.sm-isl-accent { color: ${onGlass}; }
.sm-isl-on, .sm-isl-choice:checked, .sm-isl-switch:checked { background-color: ${on}; color: ${onText}; }
.sm-isl-switch:checked:hover { background-color: st-lighten(${on}, 6%); }
.sm-isl-slider { -barlevel-active-background-color: ${on}; }
.sm-isl-level { -barlevel-active-background-color: ${on}; }
.sm-isl-ring { border-color: ${on}; }
.sm-isl-mark-today { background-color: ${onText}; }
.sm-isl StEntry:focus, .sm-isl StButton:focus { box-shadow: inset 0 0 0 2px ${on}; }
`;
    }
    if (island) {
        css += `
#panel { background-color: transparent !important; border-color: transparent !important; }
#panelLeft, #panelRight {
    background-color: ${rgba(bar.background, bar.opacity)}; border-radius: ${ISLAND_END_RADIUS}px; margin: 4px 8px 2px 8px;
    box-shadow: inset 0 0 0 1px ${rgba(bar.foreground, 0.12)};
}
#panel:overview #panelLeft, #panel:overview #panelRight, #panel.unlock-screen #panelLeft, #panel.unlock-screen #panelRight {
    background-color: transparent; box-shadow: none;
}
`;
    }
    if (menus) {
        const tile = rgba(ink, dark ? 0.08 : 0.06);
        const hover = rgba(ink, dark ? 0.14 : 0.10);
        const press = rgba(ink, dark ? 0.20 : 0.15);
        const cards = ['.message', '.events-button', '.world-clocks-button', '.weather-button', '.quick-toggle-menu'];
        const inMenus = list => (state = '') => list.map(c => `.popup-menu-content ${c}${state}`).join(', ');
        const each = inMenus(cards);
        const buttons = inMenus(['.icon-button', '.button', '.message-list-clear-button', '.calendar .pager-button']);
        css += `
.popup-menu-content, .candidate-popup-content {
    background-color: ${rgba(surface, dark ? 0.93 : 0.95)}; border: 1px solid ${rgba(ink, 0.12)};
    box-shadow: 0 3px 10px 0 rgba(0,0,0,0.28);
}
.notification-banner { background-color: ${rgba(surface, dark ? 0.95 : 0.96)}; border: 1px solid ${rgba(ink, 0.12)}; border-radius: 22px; }
.datemenu-popover, .quick-settings { border-radius: 28px; }
.quick-settings { padding: 18px; }
${buttons()} { background-color: ${tile}; }
${buttons(':hover')} { background-color: ${hover}; }
${buttons(':active')} { background-color: ${press}; }
.popup-menu-content .calendar .calendar-day, .popup-menu-content .calendar .calendar-day-heading, .popup-menu-content .calendar .calendar-month-label { background-color: transparent; }
.popup-menu-content .calendar .calendar-day:hover, .popup-menu-content .calendar .calendar-day:selected { background-color: ${hover}; }
${each()} { background-color: ${tile}; border-radius: 18px; }
${each(':hover')} { background-color: ${hover}; }
${each(':active')} { background-color: ${press}; }
${[['', 0.08, 0.06], [':second-in-stack', 0.05, 0.04], [':lower-in-stack', 0.03, 0.02], [':hover', 0.14, 0.10], [':active', 0.20, 0.15]]
        // Solid, in the colors that the glass gives: GNOME lays the cards of a pile on top of each other.
        .map(([state, onDark, onLight]) => `.popup-menu-content .message${state} { background-color: ${dark ? glassColor(mixHex(surface, ink, onDark)) : mixHex(surface, ink, onLight)}; }`).join('\n')}
.popup-menu-content .message:second-in-stack, .popup-menu-content .message:lower-in-stack { border-color: ${rgba(ink, 0.2)}; }
.quick-toggle, .quick-toggle-has-menu .quick-toggle:ltr:last-child, .quick-toggle-has-menu .quick-toggle:rtl:last-child { border-radius: 16px; min-height: 44px; }
.quick-settings-system-item .power-item { min-height: 0; }
.quick-toggle-has-menu .quick-toggle:ltr, .quick-toggle-has-menu .quick-toggle-menu-button:rtl { border-radius: 16px 0 0 16px; }
.quick-toggle-has-menu .quick-toggle:rtl, .quick-toggle-has-menu .quick-toggle-menu-button:ltr { border-radius: 0 16px 16px 0; }
.quick-toggle, .quick-toggle-has-menu .quick-toggle-menu-button { background-color: ${tile}; }
.quick-toggle:hover, .quick-toggle-has-menu .quick-toggle-menu-button:hover { background-color: ${hover}; }
.quick-toggle:active, .quick-toggle-has-menu .quick-toggle-menu-button:active { background-color: ${press}; }
.quick-toggle:checked, .quick-toggle-has-menu .quick-toggle-menu-button:checked,
.quick-toggle:checked:focus, .quick-toggle-has-menu .quick-toggle-menu-button:checked:focus { background-color: ${on}; color: ${onText}; }
.quick-toggle:checked:hover, .quick-toggle-has-menu .quick-toggle-menu-button:checked:hover { background-color: st-lighten(${on}, 6%); color: ${onText}; }
.quick-toggle:checked:active, .quick-toggle-has-menu .quick-toggle-menu-button:checked:active { background-color: st-darken(${on}, 6%); color: ${onText}; }
.quick-toggle-has-menu:checked .quick-toggle-separator { background-color: ${onText}; }
.quick-toggle-menu .header .icon.active { background-color: ${on}; color: ${onText}; }
.quick-slider .slider {
    -barlevel-height: 8px; -barlevel-background-color: ${press}; -barlevel-active-background-color: ${on};
    -slider-handle-radius: 9px;
}
.calendar .calendar-day.calendar-today { background-color: ${on} !important; color: ${onText} !important; }
`;
    }
    if (dock) {
        const d = chrome.dock;
        // 8 px further from the edge than Dash to Dock's own theme: its background and items carry that space.
        const raised = (dockClass, margin, padding) => {
            const at = `#dashtodockContainer${dockClass} #dash`;
            return `${at} .dash-background, ${at} .dash-separator { margin-bottom: ${margin}px !important; }\n` +
                ['.app-well-app', '.show-apps', '.overview-tile'].map(i => `${at} .dash-item-container ${i}`).join(', ') + ` { padding-bottom: ${padding}px !important; }`;
        };
        css += `
${raised('.bottom', 12, 22)}
${raised('.bottom.shrink', 12, 15)}
${raised('.bottom.extended', 0, 10)}
${raised('.bottom.extended.shrink', 0, 3)}
#dashtodockContainer #dash .dash-background { border: none; border-radius: 24px !important; box-shadow: inset 0 0 0 1px ${rgba(d.foreground, 0.14)} !important; }
#dashtodockContainer.extended #dash .dash-background { border-radius: 0 !important; }
#dashtodockContainer #dash .app-grid-running-dot { width: 5px; height: 5px; border-radius: 3px; background-color: ${rgba(d.foreground, 0.65)} !important; }
#dashtodockContainer #dash .focused .app-grid-running-dot { width: 20px; background-color: ${on} !important; }
`;
    }
    if (gone) {
        // The bar's buttons in the dock (dockBar.js): one glass behind all of it, so the apps' own background goes.
        const d = chrome.dock, soft = part => rgba(d.foreground, part);
        css += `
#smDockGlass { background-color: ${rgba(d.background, d.opacity)}; border-radius: 24px; box-shadow: inset 0 0 0 1px ${soft(0.14)}; }
#dashtodockContainer.bottom #dash .dash-background { background-color: transparent !important; box-shadow: none !important; }
.sm-dock-button { margin: 0 0 12px 12px; padding: 11px; border-radius: 14px; color: ${d.foreground}; }
.sm-dock-button:hover, .sm-dock-button:focus { background-color: ${soft(0.12)}; }
.sm-dock-button:active { background-color: ${soft(0.2)}; }
.sm-dock-status { margin-bottom: 12px; padding-right: 10px; }
.sm-dock-line { width: 1px; height: 30px; margin: 0 8px 0 4px; background-color: ${soft(0.22)}; }
#smDockStatus .panel-button { -natural-hpadding: 10px; -minimum-hpadding: 6px; margin: 9px 0; border-radius: 14px; color: ${d.foreground}; font-weight: 600; background-color: transparent; transition-duration: 150ms; }
#smDockStatus .sm-dock-tray { -natural-hpadding: 4px; -minimum-hpadding: 4px; }
#smDockStatus .panel-button:hover, #smDockStatus .panel-button:focus { background-color: ${soft(0.12)}; }
#smDockStatus .panel-button:active, #smDockStatus .panel-button:checked { background-color: ${soft(0.2)}; }
${[['recording', '224,27,36'], ['sharing', '230,97,0']].map(([what, tint]) => { // GNOME gives these two their size only in its own bar
        const sign = `#smDockStatus .panel-button.screen-${what}-indicator`;
        return `${sign} { margin: 17px 4px; border-radius: 12px; background-color: rgba(${tint},0.42); }
${sign}:hover, ${sign}:focus { background-color: rgba(${tint},0.62); }
${sign} StIcon { icon-size: 1.15em; }
${sign} StBoxLayout { spacing: 7px; }`;
    }).join('\n')}
#smDockStatus .system-status-icon { icon-size: 1.15em; padding: 0 4px; margin: 0 3px; }
#smDockStatus .panel-status-indicators-box { spacing: 5px; }
#smDockStatus .panel-status-indicators-box > .system-status-icon { padding: 0; }
#smDockStatus .privacy-indicator { color: #ff9a3d; }
.sm-dock-menu { -boxpointer-gap: 13px; }
.sm-dock-clock { spacing: 8px; }
.sm-dock-time { font-size: 14px; font-weight: 700; font-feature-settings: "tnum"; }
.sm-dock-date { font-size: 12px; font-weight: 500; color: ${soft(0.72)}; }
.sm-dock-news { width: 6px; height: 6px; border-radius: 3px; background-color: ${onGlass}; }
`;
    }
    if (gone && notch) // the island is where the search field was, now that no bar is above it
        css += '\n.search-entry { margin-top: 46px; }\n';
    if (overview) {
        css += `
.sm-overview-tint { background-color: ${rgba(color ? glassColor(color, 0.5) : '#15131f', 0.5)}; }
.search-entry { background-color: rgba(255,255,255,0.13); border: 1px solid rgba(255,255,255,0.12); color: #ffffff; padding: 10px 14px; }
.search-entry:hover, .search-entry:focus { background-color: rgba(255,255,255,0.19); }
.search-section-content { background-color: rgba(255,255,255,0.09); border-radius: 22px; }
`;
    }
    return css;
}

/** How far the edge reaches and how hard it has to be pushed, per sensitivity. */
export function edgeActivation(sensitivity) {
    const level = SENSITIVITIES.includes(sensitivity) ? sensitivity : 'medium';
    return {
        // Logical pixels from the screen edge that count as "at the edge".
        band: {low: 1, medium: 2, high: 4}[level],
        // Pixels of pointer travel into the edge a pressure reveal needs.
        pressure: {low: 220, medium: 120, high: 50}[level],
    };
}

/**
 * Should the bar be on screen right now?
 *
 * `held` is the user's own reveal: the pointer reached the edge or is resting
 * on the bar. A menu or keyboard focus in the bar holds it regardless of the
 * fullscreen rule, because a menu opened from an off-screen bar has nowhere
 * to anchor. The lock screen always shows it: it carries the lock screen's own
 * battery and network indicators.
 */
export function barShouldShow(situation) {
    const s = situation ?? {};
    if (s.gone && !s.locked) // its buttons are in the dock (Simple Manager)
        return false;
    if (s.locked || s.overview || s.mode === 'always')
        return true;
    if (s.menuOpen || s.keyFocus)
        return true;
    if (s.fullscreen && !s.revealInFullscreen)
        return false;
    if (s.held)
        return true;
    if (s.mode === 'auto')
        return false;
    return !s.overlap;
}

/** Whether reaching the edge may reveal a hidden bar at all. */
export function revealAllowed(situation) {
    const s = situation ?? {};
    return !s.locked && !s.gone && !s.overview && s.mode !== 'always' &&
        (!s.fullscreen || !!s.revealInFullscreen);
}

export function rectsIntersect(a, b) {
    return !!a && !!b && a.x < b.x + b.width && a.x + a.width > b.x &&
        a.y < b.y + b.height && a.y + a.height > b.y;
}

/**
 * Does any counted window cover the bar, under the chosen hide rule?
 *
 * Geometry decides, whichever monitor a window calls home: one straddling in
 * from the next display covers the bar exactly as much as a local one.
 * Edges are exclusive, so a window resting flush against the bar is clear.
 */
export function barOverlap(windows, bar, hideWhen = 'any') {
    return (windows ?? []).some(window => {
        if (!rectsIntersect(window.rect, bar))
            return false;
        if (hideWhen === 'focused')
            return !!window.focusedApp;
        if (hideWhen === 'maximized')
            return !!window.maximized;
        return true;
    });
}

/** Translation that takes the whole bar off its monitor, or 0 when shown. */
export function panelTranslation(position, height, hidden) {
    if (!hidden)
        return 0;
    return position === 'bottom' ? height : -height;
}

/** The band along the bar's screen edge that counts as reaching it. */
export function pointerAtEdge(position, monitor, band, pointerX, pointerY) {
    if (!monitor || pointerX < monitor.x || pointerX >= monitor.x + monitor.width)
        return false;
    if (position === 'bottom') {
        const edge = monitor.y + monitor.height;
        return pointerY >= edge - band && pointerY < edge;
    }
    return pointerY >= monitor.y && pointerY < monitor.y + band;
}

/** The stable shown-panel area, including the screen edge that revealed it. */
export function pointerInPanelCorridor(position, monitor, panel, pointerX, pointerY) {
    if (!monitor || !panel)
        return false;
    const x1 = monitor.x;
    const x2 = monitor.x + monitor.width;
    if (pointerX < x1 || pointerX >= x2)
        return false;
    if (position === 'bottom')
        return pointerY >= panel.y && pointerY < monitor.y + monitor.height;
    return pointerY >= monitor.y && pointerY < panel.y + panel.height;
}

/**
 * Coalesces a burst of window changes into one decision.
 *
 * `now` is injected so the rule is testable: a change restarts the quiet
 * period, but never beyond `maxWait` after the first change of the burst,
 * so a window that animates forever still gets evaluated.
 */
export class SettleTimer {
    constructor(quiet, maxWait) {
        this.quiet = quiet;
        this.maxWait = maxWait;
        this.first = null;
    }

    /** Milliseconds to wait before deciding, after a change at `now`. */
    delayFor(now) {
        if (this.first === null)
            this.first = now;
        return Math.max(0, Math.min(this.quiet, this.first + this.maxWait - now));
    }

    settled() {
        this.first = null;
    }
}

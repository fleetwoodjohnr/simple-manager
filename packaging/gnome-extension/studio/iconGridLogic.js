// The spacing of desktop icons without any of GNOME's objects (Simple Manager): plain functions, tested in
// tests/unit/icon-grid.test.ts. Desktop Icons NG has a fixed cell for each icon size and no setting for it.

export const SPACINGS = ['normal', 'closer', 'much-closer'];
const SIZES = ['tiny', 'small', 'standard', 'large'];
/** Desktop Icons NG adds this to a cell's width and height (four times its elementSpacing). */
const AROUND = 8;
const INSET = 2; // its elementSpacing: how far inside its cell an icon starts
/** What a cell needs besides the picture: beside it, and under it for a name on two lines. */
const TIGHTEST = [26, 30];

function table(source, name) {
    const found = new RegExp(`\\b${name}\\s*=\\s*\\{([^}]*)\\}`).exec(source);
    const values = Object.fromEntries([...found?.[1].matchAll(/'?(\w+)'?\s*:\s*(\d+)/g) ?? []].map(m => [m[1], Number(m[2])]));
    return SIZES.every(s => values[s] > 0) ? values : null;
}

/**
 * The cells of each icon size as [width, height] for a spacing, from Desktop Icons NG's enums.js; null if it isn't as
 * expected. Closer ones have a third value, true: their rows are not stretched (closeRows).
 */
export function cellSizes(source, spacing) {
    const [icon, width, height] = ['ICON_SIZE', 'ICON_WIDTH', 'ICON_HEIGHT'].map(n => table(source, n));
    if (!icon || !width || !height)
        return null;
    const part = {closer: 0.5, 'much-closer': 1}[spacing] ?? 0;
    const tighter = (normal, least) => normal - Math.round(Math.max(0, normal - least) * part);
    return Object.fromEntries(SIZES.map(s => [s, [tighter(width[s], icon[s] + TIGHTEST[0]), tighter(height[s], icon[s] + TIGHTEST[1]), ...part ? [true] : []]]));
}

/**
 * desktopGrid.js without stretching its rows over the whole height, which would undo most of the closer spacing: what is
 * left over stays free below the last row. Null if it isn't as expected.
 */
export function closeRows(source) {
    const rows = /this\._maxRows = Math\.floor\(this\._height \/ (\(Prefs\.getDesiredHeight\(\) \+ 4 \* elementSpacing\))\);/;
    return rows.test(source) ? source.replace(rows, '$& this._height = this._maxRows * $1;') : null;
}

/** enums.js with other cells. */
export function withCells(source, cells) {
    const write = (text, name, i) => text.replace(new RegExp(`(\\b${name}\\s*=\\s*)\\{[^}]*\\}`),
        (_all, start) => `${start}{${SIZES.map(s => `'${s}': ${cells[s][i]}`).join(', ')}}`);
    return write(write(source, 'ICON_WIDTH', 0), 'ICON_HEIGHT', 1);
}

/**
 * The grid Desktop Icons NG makes on one display (its desktopGrid.js), in the coordinates it saves. `x` and `y` are where
 * its window starts, `left` and `top` the margin in it for bars and docks.
 */
export function gridOn(area, [cellWidth, cellHeight, close]) {
    const zoom = area.scaleFactor || 1, whole = v => Math.floor(v / zoom);
    const width = whole(area.width - area.marginLeft - area.marginRight), all = whole(area.height - area.marginTop - area.marginBottom);
    const rows = Math.max(1, Math.floor(all / (cellHeight + AROUND))), height = close ? rows * (cellHeight + AROUND) : all;
    return {
        x: area.x + area.windowMarginLeft, y: area.y + area.windowMarginTop,
        left: whole(area.marginLeft - area.windowMarginLeft), top: whole(area.marginTop - area.windowMarginTop),
        width, height,
        columns: Math.max(1, Math.floor(width / (cellWidth + AROUND))), rows,
    };
}

/**
 * The column or row of a saved place, `v` from the window's start. Desktop Icons NG saves it without the margin while it
 * starts and with it later. One that fits neither (from another grid) goes where it puts it when it starts.
 */
function cellAt(v, margin, size, count) {
    for (const from of [0, margin]) {
        const cell = Math.round((v - from - INSET) * count / size);
        if (cell >= 0 && cell < count && Math.abs(v - from - INSET - Math.floor(size * cell / count)) <= 1)
            return cell;
    }
    return Math.min(count - 1, Math.max(0, Math.floor(v / Math.floor(size / count))));
}

/** Where to save a column or row so that it is found both without the margin and with it; that needs a margin below one cell. */
const placeOf = (cell, margin, size, count) =>
    Math.floor(size * cell / count) + INSET + (margin + INSET < Math.floor(size / count) ? margin : 0);

/** The free cell nearest to a column and row; null when the grid is full. */
function freeNear(grid, taken, column, row) {
    let best = null, least = Infinity;
    for (let c = 0; c < grid.columns; c++) {
        for (let r = 0; r < grid.rows; r++) {
            const far = (c - column) ** 2 + (r - row) ** 2;
            if (far < least && !taken.has(`${c},${r}`))
                [best, least] = [[c, r], far];
        }
    }
    if (best)
        taken.add(best.join());
    return best;
}

/**
 * Icons in the same column and row of a grid with other cells. Positions are saved in pixels: in smaller cells they
 * would stay where they are, with empty cells between them.
 * @param {{x: number, y: number}[]} icons @returns {({x: number, y: number}|null)[]} null: no room, left as it was
 */
export function moveToCells(icons, areas, from, to) {
    const grids = areas.map(a => ({old: gridOn(a, from), now: gridOn(a, to), oldTaken: new Set(), taken: new Set()}));
    const outside = (v, start, size) => Math.max(start - v, 0, v - (start + size - 1));
    const placed = icons.map(({x, y}) => {
        const far = grids.map(({old}) => outside(x, old.x, old.left + old.width) + outside(y, old.y, old.top + old.height));
        const on = grids[far.indexOf(Math.min(...far))];
        if (!on)
            return null;
        const {old} = on;
        const at = freeNear(old, on.oldTaken, cellAt(x - old.x, old.left, old.width, old.columns), cellAt(y - old.y, old.top, old.height, old.rows));
        return at && {on, at};
    });
    const result = icons.map(() => null);
    // Those that keep their cell go first, so one that no longer fits doesn't take it from them.
    const fits = p => p.at[0] < p.on.now.columns && p.at[1] < p.on.now.rows;
    for (const first of [true, false]) {
        placed.forEach((p, i) => {
            if (!p || fits(p) !== first)
                return;
            const {now, taken} = p.on, cell = freeNear(now, taken, ...p.at);
            if (cell)
                result[i] = {x: now.x + placeOf(cell[0], now.left, now.width, now.columns), y: now.y + placeOf(cell[1], now.top, now.height, now.rows)};
        });
    }
    return result;
}

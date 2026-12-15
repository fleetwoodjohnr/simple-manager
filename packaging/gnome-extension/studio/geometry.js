/**
 * Where a widget is allowed to sit and how big it is allowed to be.
 *
 * Kept apart from both the widgets and the edit overlay because the extension
 * needs the same monitor lookup when it restores a saved layout, and the
 * overlay needs it again on every drag.
 */
import * as Main from 'resource:///org/gnome/shell/ui/main.js';

export {
    GRID_SIZE, MIN_HEIGHT, MIN_WIDTH, SNAP_DISTANCE, WIDGET_GAP,
    clampPosition, settlePosition, settleResize,
} from './layoutLogic.js';

/** Zero follows the current primary. Positive numbers are from older configs. */
export function preferredMonitor(entry) {
    const layout = Main.layoutManager;
    if (!entry.monitor)
        return layout.primaryMonitor;
    const index = typeof entry.monitor === 'string'
        ? global.backend.get_monitor_manager().get_monitor_for_connector(entry.monitor)
        : entry.monitor;
    return layout.monitors[index] ?? null;
}

export function monitorForEntry(entry) {
    return preferredMonitor(entry) ?? Main.layoutManager.primaryMonitor;
}

/** Pin old secondary-monitor indices once the corresponding outputs are present. */
export function migrateMonitorChoices(config) {
    const manager = global.backend.get_monitor_manager();
    const entries = [...(config.widgets ?? []), ...Object.values(config.layouts ?? {}).flat()];
    const legacy = entries.filter(entry => Number.isInteger(entry?.monitor) && entry.monitor > 0);
    if (!legacy.length)
        return false;
    const connectors = new Map();
    for (const output of manager.get_monitors()) {
        const connector = output.get_connector();
        connectors.set(manager.get_monitor_for_connector(connector), connector);
    }
    let changed = false;
    for (const entry of legacy) {
        const connector = connectors.get(entry.monitor);
        if (connector) {
            entry.monitor = connector;
            changed = true;
        }
    }
    return changed;
}

/**
 * The part of an entry's monitor that desktop content may occupy.
 *
 * Unlike the raw monitor rectangle this excludes the GNOME top panel and any
 * dock or panel that reserves screen space. Work areas belong to workspaces,
 * so always resolve this against the active workspace instead of caching it.
 */
export function workAreaForEntry(entry) {
    const monitor = monitorForEntry(entry);
    if (!monitor)
        return null;
    const workspace = global.workspace_manager.get_active_workspace();
    return workspace?.get_work_area_for_monitor(monitor.index) ?? monitor;
}

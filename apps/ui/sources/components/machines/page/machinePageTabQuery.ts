import type { MachineIsolationPolicyV1 } from '@happier-dev/protocol/machines/machineIsolationV1';
import type { HappierStorageCategoryIdV1 } from '@happier-dev/protocol/storage/storageV1';

/** Pure route types: core callers do not depend on the visual tab table and its component graph. */
export type MachinePageTabId = 'overview' | 'services' | 'processes' | 'storage' | 'guard' | 'setup' | 'security' | 'sandboxes' | 'scheduled' | 'tools' | 'settings' | 'plugin';

export function machinePageTabEntryKey(entry: Readonly<{ id: MachinePageTabId; key?: string }>): string {
    return entry.key ?? entry.id;
}

/** A tab and the params it owns (one arm per tab; each tab's plan adds its params with its row). */
export type MachinePageTabParams =
    | Readonly<{ id: 'overview' }>
    /**
     * Plan 30 S30-6e: the services list, one service's page with its logs (`page=service&service=<serviceId>`), or
     * every Environment the Machine has a deployment role for (`page=roles`).
     */
    | Readonly<{ id: 'services'; page?: 'service' | 'roles'; service?: string; environmentId?: string }>
    /**
     * Plan 30 §10: sorted by a column; on a phone an owner (`page=owner&owner=<row>`), one external app
     * (`page=app&app=<name>`, All processes) or one process pushes.
     * `scope=all` opens on All processes (the way back from an app's page). `filter=leftBehind` opens only what ended sessions left running (the Machines widget's Clean up).
     */
    | Readonly<{ id: 'processes'; sort?: 'memory' | 'cpu'; page?: 'owner' | 'process' | 'app'; owner?: string; process?: string; app?: string; scope?: 'all'; filter?: 'leftBehind' }>
    /** Plan 40 §4.11: the Happier view, or one category's page (`page=category&categoryId=caches`). */
    /**
     * Plan 40 §4.11: the Happier view or Whole disk (`view=disk`, an opened folder `nodeId`, Large/Old `files`),
     * a pushed page (a kind, Worktrees, Suggestions, Protected folders), or the low-disk moment
     * (`prepare=lowDisk&volumeId=…`, plan 20's `free_up_space` step).
     */
    | Readonly<{ id: 'storage'; view?: 'happier' | 'disk'; page?: 'category' | 'worktrees' | 'suggestions' | 'protected' | 'agentSessions';
        categoryId?: HappierStorageCategoryIdV1; nodeId?: string; files?: 'large' | 'old'; prepare?: 'lowDisk'; volumeId?: string;
        /** Agent sessions only: opens on this Agent's store (`localHistorySourceKey`). */
        source?: string }>
    /** Plan 50 §5.4: the rules, or the full Activity page (`page=activity`). */
    | Readonly<{ id: 'guard'; page?: 'activity' }>
    /** MACH-COMPOSE D1: what the Machine is set up with, or the Tools page it pushes (`page=tools`). */
    | Readonly<{ id: 'setup'; page?: 'tools' }>
    /** MACH-COMPOSE D1: who can do what on the Machine, or a page it pushes: Network, Sharing or Isolation (`page=isolation`). */
    | Readonly<{ id: 'security'; page?: 'network' | 'sharing' | 'isolation';
        /** Isolation only: open the add flow for this kind of work (`add=sessions`), from another door. */
        add?: keyof MachineIsolationPolicyV1['workKinds'];
        /** The tab only: bring Administrator power into view once (`reveal=admin`), from a page whose read needs it. */
        reveal?: 'admin' }>
    /** The sandboxes this Machine hosts for its work (machine sandboxes plan r3 F6, lab machine-sandboxes-1115). */
    | Readonly<{ id: 'sandboxes' }>
    /** pfc-redesign mSched: what runs on a schedule (MACH-SCHEDULED-READ-1112). */
    | Readonly<{ id: 'scheduled' }>
    /** machine-surfaces-1204 b4: every agent, skill, MCP server, installed tool, app and plugin, then what it is set up with. */
    | Readonly<{ id: 'tools' }>
    /** The machine's own settings, last in the tab bar (machine-surfaces-1204; its redesign is round b5's). */
    | Readonly<{ id: 'settings' }>
    /**
     * Plan 30 §3.7: one admitted plugin Machine page (`appPage × machine`), named by its qualified destination, at its
     * plugin-local location (`pluginPath`, absent at the page root).
     */
    | Readonly<{ id: 'plugin'; pluginId: string; localId: string; pluginPath?: string }>;

export type MachinePageTabBodyProps = Readonly<{
    serverId: string;
    machineId: string;
    machineName: string;
    online: boolean | null;
    params: MachinePageTabParams;
    setParams(next: MachinePageTabParams): void;
    /** The tab's bar accessory is drawn at the end of the tab bar, so the body leaves its own copy out. */
    barAccessoryShown?: boolean;
}>;

/** What a tab draws at the end of the tab bar (Overview: freshness and history range, lab `rv` O). */
export type MachinePageTabBarAccessoryProps = Readonly<{
    serverId: string;
    machineId: string;
    machineName: string;
    online: boolean | null;
    /** The open tab's params, for an accessory that switches the tab's own view (Storage: Happier | Whole disk). */
    params?: MachinePageTabParams;
    setParams?: (next: MachinePageTabParams) => void;
}>;

/**
 * A tab's params as the route query carries them: `tab` plus the tab's own params (`sort=memory`).
 * Explicit tabs, including Overview, take precedence over the remembered tab of a bare Machine link.
 */
export function machinePageTabQuery(params: MachinePageTabParams): Readonly<Record<string, string>> {
    const { id, ...rest } = params;
    const query: Record<string, string> = { tab: id };
    for (const [key, value] of Object.entries(rest)) {
        if (value !== undefined) query[key] = String(value);
    }
    return query;
}

/** Every key across the tabs' param arms. The record must name each one exactly, so a tab's new param is cleared too. */
type MachinePageTabParamKey = MachinePageTabParams extends infer Arm ? Arm extends unknown ? Exclude<keyof Arm, 'id'> : never : never;
const MACHINE_PAGE_TAB_PARAM_KEYS = Object.keys({
    sort: true, page: true, owner: true, process: true, app: true, scope: true, filter: true,
    view: true, categoryId: true, nodeId: true, files: true, prepare: true, volumeId: true, source: true,
    pluginId: true, localId: true, pluginPath: true,
    service: true, environmentId: true, add: true, reveal: true,
} satisfies Record<MachinePageTabParamKey, true>);

/**
 * The route params that switch the page to `next` in place. A router merges params, so every key a
 * tab owns is cleared and `next` is written by the one encoder. Keys no tab owns are the route's own
 * (the machine id and Home, and the destination's path) and are never touched: clearing one would
 * move the page off `/machines/[id]`.
 */
export function machinePageTabRouteParams(next: MachinePageTabParams): Record<string, string | undefined> {
    const params: Record<string, string | undefined> = { tab: undefined };
    for (const key of MACHINE_PAGE_TAB_PARAM_KEYS) params[key] = undefined;
    return { ...params, ...machinePageTabQuery(next) };
}

/**
 * Whether the params name the tab itself. A page the tab pushes (a category, one process, full Activity) or its
 * Whole disk view is a destination of its own: blocks that close a tab (Ask an agent) belong to the root only.
 */
/**
 * Whether the params name a page the tab pushes (a service, a category, one process, full Activity, a plugin page's
 * own location): it owns the top of the page, so a phone draws no Machine header above it. A tab's alternate view
 * (Storage's Whole disk) is not pushed.
 */
export function isMachinePageTabPushed(params: MachinePageTabParams): boolean {
    if (params.id === 'plugin') return params.pluginPath !== undefined;
    return 'page' in params && params.page !== undefined;
}

export function isMachinePageTabRoot(params: MachinePageTabParams): boolean {
    if (params.id === 'plugin') return params.pluginPath === undefined;
    if ('page' in params && params.page !== undefined) return false;
    return !(params.id === 'storage' && params.view === 'disk');
}

/**
 * A tab's identity in the strip and among the retained bodies: a core tab's id, or one plugin page's qualified
 * destination (two pages of one plugin, or one page id in two plugins, are different tabs).
 */
export function machinePageTabKey(params: MachinePageTabParams): string {
    return params.id === 'plugin' ? `plugin:${JSON.stringify([params.pluginId, params.localId])}` : params.id;
}

import type { LocalServiceLaunchTarget } from '@/sync/domains/local/services/launch';
import type { LocalServiceInventoryPresentationRow as LocalServiceInventoryRow } from '@/sync/domains/local/services/inventory/store';

import {
    isLocalServiceRowAttributedToSession,
    resolveLocalServiceLaunchTargetPort,
    resolveLocalServiceOpenableTarget,
    resolveLocalServicePortLabel,
} from '@/sync/domains/local/services/presentation';
import type { TranslationKey } from '@/text/i18n';
import { localServiceListenerGroupKey } from '@happier-dev/protocol/local/services/inventory';
import { normalizeWorkspaceRootPathV1 } from '@happier-dev/protocol/workspaces/workspaceRefResolutionV1';
import { hasUncertainLocalServiceNativeCustodyV1, isLocalServiceStateRunningV1 } from '@happier-dev/protocol/local/services/launcher/v1';

/** What the Project definition says a declared service runs and which file that command comes from. */
export type DeclaredServiceFacts = Readonly<{ command: string | null; badge: string | null }>;
export type DescribeServiceDeclaration = (
    declaration: NonNullable<LocalServiceLaunchTarget['declaration']>,
    target: LocalServiceLaunchTarget,
) => DeclaredServiceFacts | null;

export type ServiceRowScope = 'thisSession' | 'workspace' | 'machine' | 'suggestion';
export type ServiceRowStatus = 'loading' | 'running' | 'starting' | 'stopping' | 'stale' | 'stopped' | 'failed' | 'unavailable';

export type ServiceRow = Readonly<{
    id: string; // stable presentation identity; target.id retains native Action identity
    scope: ServiceRowScope; // ranking band
    title: string;
    /** What a person calls the app: its page title, declared name or folder. Null when only its program is known. */
    appName: string | null;
    port?: number;
    portLabel: string | null; // ":<port>" or null (single port-token authority)
    scheme: 'http' | 'https' | 'unknown' | null;
    host: string | null; // "localhost" / "127.0.0.1" / null
    workspaceLabel: string | null; // cwd / workspace path
    /** Shown when the name and command alone cannot identify this row. */
    distinguishingWorkspaceLabel?: string | null;
    processLabel: string | null; // redacted command preview
    /** Human identity/address facts projected by the inventory or launch target. */
    serviceLabel?: string | null;
    addressLabel?: string | null;
    sourceLabel: TranslationKey; // translation key for the source label
    /** The file a Project declaration comes from (`package.json`, `compose.yaml`, `project.json`): a reference, never a copy. */
    sourceBadge?: string | null;
    /**
     * A managed lifetime that is up without an observed endpoint: `waiting` while the supervisor is
     * still detecting one, `none` once it runs without one (a queue worker, a Compose service). Never
     * an invented address, and never a stopped or healthy claim.
     */
    addressNote?: 'waiting' | 'none' | null;
    status: ServiceRowStatus;
    reasonCode: string | null; // raw code for OWNER-COPY (NEVER rendered raw)
    primaryAction:
        | Readonly<{ kind: 'open'; openTarget: LocalServiceLaunchTarget }>
        | Readonly<{ kind: 'start'; target: LocalServiceLaunchTarget }>
        | null; // null ⇒ inert row (quiet caption, no headline action)
    terminateIdentityConfidence?: 'full' | 'pid_only' | null;
    closingTerminalId?: string;
    /** The underlying launch target, carried for per-row secondary affordances (e.g. public preview). */
    target: LocalServiceLaunchTarget;
    /** One of Happier's own listeners (its daemon, dev UI, tunnels, agent runners): shown apart, never counted. */
    internal: boolean;
    /** Present only when canonical inventory proves this listener is currently listening. */
    listeningListenerKey?: string;
    /** The port's other bindings this one row stands for, each with its own target. */
    foldedBindings?: readonly ServiceRow[];
}>;

type UnknownRecord = Record<string, unknown>;

function isRecord(value: unknown): value is UnknownRecord {
    return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function readString(value: unknown): string | null {
    return typeof value === 'string' && value.trim().length > 0 ? value.trim() : null;
}

const SOURCE_LABEL_KEYS: Readonly<Record<LocalServiceLaunchTarget['source'], TranslationKey>> = {
    inventory_entry: 'localServices.source.detected',
    managed_service: 'localServices.source.managed',
    package_script: 'localServices.source.packageScript',
    registered_preview: 'localServices.source.preview',
    terminal_url: 'localServices.source.terminalUrl',
    workspace_file_asset: 'localServices.source.fileAsset',
    recent: 'localServices.source.recent',
};

function resolveStatus(target: LocalServiceLaunchTarget, inventoryRow: LocalServiceInventoryRow | undefined): ServiceRowStatus {
    if (target.state === 'stale') return 'stale';
    // Binding hydration can withhold controls without erasing the supervisor's
    // observed failure. Uncertain native custody retains its distinct state.
    if (target.source === 'managed_service' && target.serviceState === 'failed'
        && !hasUncertainLocalServiceNativeCustodyV1(target)) return 'failed';
    if (target.unavailableReason === 'project_service_binding_pending') return 'loading';
    if (target.unavailableReason === 'project_service_binding_unavailable') return 'unavailable';
    // Available means the script can be launched, never that a listener is running. Older
    // launcher snapshots may omit sourceClass; source already establishes this distinction.
    if (target.source === 'package_script') return 'stopped';
    // Launcher availability does not revive a settled managed lifetime. Keep
    // stale/offline presentation, but consume the supervisor's actual outcome.
    if (target.source === 'managed_service') {
        if (hasUncertainLocalServiceNativeCustodyV1(target)) return 'unavailable';
        if (target.serviceState === 'stopped') return 'stopped';
        if (target.serviceState === 'stopping') return 'stopping';
        // A declaration nobody has started is stopped (Ready to start); the feed's placeholder
        // `unavailable` describes the launcher row, not a broken service.
        if (target.declaration && target.serviceState === undefined && target.state === 'unavailable') return 'stopped';
    }
    switch (target.state) {
        case 'available':
            // Launcher availability is not generally liveness. Scanned targets carry
            // the daemon's listening observation even before inventory metadata arrives;
            // managed targets carry their native lifetime (or an observed inventory binding).
            return target.source === 'inventory_entry'
                || (target.source === 'managed_service' && (isLocalServiceStateRunningV1(target.serviceState) || inventoryRow?.state === 'listening'))
                ? 'running' : 'unavailable';
        case 'starting':
            return 'starting';
        case 'unavailable':
            // A managed_* stopped reason reads as stopped; everything else as unavailable.
            return target.unavailableReason?.includes('stopped') ? 'stopped' : 'unavailable';
    }
}

/** Whether this target's Services row reads Starting (the row's own status decision). */
export function isLocalServiceStarting(target: LocalServiceLaunchTarget): boolean {
    return resolveStatus(target, undefined) === 'starting';
}

/** Whether this target's Services row offers Start (the same decision the row's primary action makes). */
export function canStartLocalService(target: LocalServiceLaunchTarget): boolean {
    return resolvePrimaryAction(target)?.kind === 'start';
}

function resolvePrimaryAction(target: LocalServiceLaunchTarget): ServiceRow['primaryAction'] {
    if (target.state === 'stale') return null;
    if (target.unavailableReason === 'project_service_binding_pending') return null;
    if (target.unavailableReason === 'project_service_binding_unavailable') return null;
    if (hasUncertainLocalServiceNativeCustodyV1(target)) return null;
    // A target with private-preview registration is an Open intent. The shared action
    // owner registers it before admitting the returned browser target and access URL.
    const openTarget = resolveLocalServiceOpenableTarget(target);
    if (openTarget) {
        return { kind: 'open', openTarget };
    }
    if (target.actions.includes('start')) {
        return { kind: 'start', target };
    }
    return null;
}

/** The declaring file's name: the manifest for a manifest service, else the native reference's file. */
function resolveSourceBadge(target: LocalServiceLaunchTarget): string | null {
    const selection = target.declaration?.selection;
    if (!selection) return null;
    if (selection.kind === 'manifest') return 'project.json';
    return selection.source.file.split(/[\\/]/).filter(Boolean).pop() ?? null;
}

function resolveAddressNote(target: LocalServiceLaunchTarget, hasAddress: boolean): ServiceRow['addressNote'] {
    if (hasUncertainLocalServiceNativeCustodyV1(target)) return null;
    if (target.source !== 'managed_service' || target.state === 'stale' || hasAddress || target.endpointUrl) return null;
    if (!isLocalServiceStateRunningV1(target.serviceState)) return null;
    return target.serviceState === 'detecting' ? 'waiting' : 'none';
}

/** The supervisor's observed endpoint as a place a person can go (`localhost:5173`), never a guess. */
function readEndpointAddressLabel(endpointUrl: string | undefined): string | null {
    if (!endpointUrl) return null;
    try {
        const url = new URL(endpointUrl);
        return url.host.replace(/^127\.0\.0\.1(?=:|$)/, 'localhost') || null;
    } catch {
        return null;
    }
}

export function inventoryIdFromTarget(target: LocalServiceLaunchTarget): string | null {
    if (target.sourceClass?.kind === 'inventory_entry' || target.sourceClass?.kind === 'managed_service') {
        return target.sourceClass.inventoryEntryId ?? null;
    }
    return null;
}

function readWorkspaceLabel(row: LocalServiceInventoryRow | undefined): string | null {
    if (!row) return null;
    const workspace = isRecord(row.provenance) ? row.provenance.workspace : undefined;
    const workspacePath = readString(isRecord(workspace) ? workspace.path : undefined);
    if (workspacePath) return workspacePath;
    const process = isRecord(row.provenance) ? row.provenance.process : undefined;
    return readString(isRecord(process) ? process.cwd : undefined);
}

function readProcessLabel(row: LocalServiceInventoryRow | undefined, target: LocalServiceLaunchTarget): string | null {
    if (row) {
        const process = isRecord(row.provenance) ? row.provenance.process : undefined;
        const command = readString(isRecord(process) ? process.command : undefined);
        if (command && command !== 'unknown') return command;
    }
    return readString(target.commandPreview);
}

function readTerminateIdentityConfidence(
    row: LocalServiceInventoryRow | undefined,
    target: LocalServiceLaunchTarget,
): ServiceRow['terminateIdentityConfidence'] {
    if (!row || target.source !== 'inventory_entry' || !target.actions.includes('terminate_detected')) {
        return null;
    }
    const process = isRecord(row.provenance) ? row.provenance.process : undefined;
    if (!isRecord(process) || typeof process.pid !== 'number') {
        return null;
    }
    return typeof process.processStartTimeMs === 'number' ? 'full' : 'pid_only';
}

function readHost(row: LocalServiceInventoryRow | undefined): string | null {
    return row ? readString(row.address.host) : null;
}

function readScheme(row: LocalServiceInventoryRow | undefined): ServiceRow['scheme'] {
    if (!row) return null;
    const scheme = row.endpoint?.scheme;
    return scheme === 'http' || scheme === 'https' || scheme === 'unknown' ? scheme : null;
}

function resolveBand(
    target: LocalServiceLaunchTarget,
    sessionId: string | null,
    scope: 'workspace' | 'machine',
): ServiceRowScope {
    if (target.source === 'package_script') {
        return 'suggestion';
    }
    if (isLocalServiceRowAttributedToSession(target, sessionId)) {
        return 'thisSession';
    }
    return scope === 'machine' ? 'machine' : 'workspace';
}

const BAND_ORDER: Readonly<Record<ServiceRowScope, number>> = {
    thisSession: 0,
    workspace: 1,
    machine: 2,
    suggestion: 3,
};

function runningFirstKey(status: ServiceRowStatus): 0 | 1 {
    return status === 'running' ? 0 : 1;
}

/** `0.0.0.0:631`, `:::631`, `[::]:22`, `127.0.0.1:5173`, `localhost:5173` — an address, not a name. */
const ADDRESS_LIKE_TITLE = /^(?:\[?[0-9a-f:.]*\]?|localhost|\*):\d{1,5}$/i;

function executableName(command: string | null): string | null {
    // npm renames its process to one argument, `npm run dev`, which the preview quotes.
    const first = command?.replace(/["']/g, '').trim().split(/\s+/)[0];
    if (!first) return null;
    const base = first.split(/[\\/]/).pop()?.trim();
    return base && base.length > 0 ? base : null;
}

/**
 * The row's name: the daemon's title when it is a real name (a page title, a framework, a package
 * script), else the process that listens, else `localhost:<port>`. A raw bind address such as
 * `0.0.0.0:44935` or `:::631` is never a name.
 */
function resolveServiceRowTitle(
    target: LocalServiceLaunchTarget,
    processLabel: string | null,
    portLabel: string | null,
): string {
    if (!ADDRESS_LIKE_TITLE.test(target.title.trim())) return target.title;
    const process = target.source === 'inventory_entry' ? executableName(processLabel) : null;
    if (process) return process;
    return portLabel ? `localhost${portLabel}` : target.title;
}

/** A program or framework name ("node", "Vite") says how an app is served, not which app it is; its folder does. */
function resolveAppName(target: LocalServiceLaunchTarget, inventoryRow: LocalServiceInventoryRow | undefined): string | null {
    const presentation = isRecord(inventoryRow?.presentation) ? inventoryRow.presentation : null;
    const classification = isRecord(inventoryRow?.classification) ? inventoryRow.classification : null;
    const title = target.title.trim();
    const programNames = [readString(presentation?.displayName), readString(classification?.displayName)];
    return ADDRESS_LIKE_TITLE.test(title) || programNames.includes(title) && title !== readString(presentation?.pageTitle)
        ? readString(presentation?.folderLabel) : title;
}

type AddressKind = LocalServiceInventoryRow['address']['kind'];

/** Among one port's bindings, the address that opens on this machine wins: loopback, then any-IPv4, then any-IPv6. */
function bindingRank(kind: AddressKind | null, host: string | null): number {
    if (kind === 'loopback') return 0;
    if (kind === 'wildcard') return host?.includes(':') ? 2 : 1;
    return 3;
}

/**
 * One row per local port: a server bound to `::`, `0.0.0.0` and `127.0.0.1` is one service, not three.
 * LAN-bound and non-inventory rows (package scripts, previews) are never merged. The kept row takes the
 * best name any of its bindings had.
 */
function dedupeLocalBindings(entries: readonly Readonly<{
    row: ServiceRow;
    index: number;
    kind: AddressKind | null;
    port: number | null;
    listenerKey: string | null;
}>[]): Array<{ row: ServiceRow; index: number }> {
    const groups = new Map<string, typeof entries[number][]>();
    const order: string[] = [];
    for (const entry of entries) {
        const local = entry.row.target.source === 'inventory_entry'
            && entry.port !== null
            && (entry.kind === 'loopback' || entry.kind === 'wildcard');
        const key = local ? entry.listenerKey! : `row:${entry.row.id}`;
        const group = groups.get(key);
        if (group) group.push(entry);
        else {
            groups.set(key, [entry]);
            order.push(key);
        }
    }
    return order.flatMap((key) => {
        const group = groups.get(key)!;
        const currentKinds = new Set(group.filter((entry) => entry.row.listeningListenerKey).map((entry) => entry.row.internal));
        // A port can be shared by distinct local interfaces/processes. Never fold a proven
        // user listener into Happier's group, while stale predecessors still yield to live facts.
        const partitions = currentKinds.size > 1
            ? [group.filter((entry) => entry.row.internal), group.filter((entry) => !entry.row.internal)]
            : [group];
        return partitions.map((group) => {
            const [kept] = [...group].sort((a, b) => (
                Number(!a.row.listeningListenerKey) - Number(!b.row.listeningListenerKey)
                || bindingRank(a.kind, a.row.host) - bindingRank(b.kind, b.row.host)
                || a.index - b.index
            ));
            const current = group.filter((entry) => entry.row.listeningListenerKey);
            const evidence = current.length > 0 ? current : group;
            const named = evidence.find((entry) => !ADDRESS_LIKE_TITLE.test(entry.row.target.title.trim()));
            const internal = evidence.some((entry) => entry.row.internal);
            const row = named && named !== kept
                ? { ...kept!.row, title: named.row.title, appName: named.row.appName, internal }
                : internal !== kept!.row.internal ? { ...kept!.row, internal } : kept!.row;
            const foldedBindings = group.filter((entry) => entry !== kept).map((entry) => entry.row);
            return { row: foldedBindings.length ? { ...row, foldedBindings } : row, index: kept!.index };
        });
    });
}

/**
 * The ONE ranked service-row model. Folds detected inventory rows and launcher targets
 * into a single list ordered:
 *   running/this-session → workspace → machine → suggestions.
 * Order within a band is stable (running-first). Never filters: every in-scope launch
 * target lands in exactly one band. Openability is judged via
 * resolveLocalServiceOpenableTarget; the open target is carried, never built here.
 *
 * Detected inventory is supporting metadata only. The daemon launcher snapshot is the
 * single source of truth for launch targets, openability, and browser targets; this row
 * model never rebuilds daemon targets from inventory.
 */
export function buildLocalServiceRows(input: Readonly<{
    inventoryRows: readonly LocalServiceInventoryRow[];
    launchTargets: readonly LocalServiceLaunchTarget[];
    rowIdsByTargetId?: ReadonlyMap<string, string>;
    sessionId: string | null;
    scope: 'workspace' | 'machine';
    /**
     * The Project definition's own words for a declared service (the Scripts presentation owner's
     * command and source file). The feed carries a command only for a literal one.
     */
    describeDeclaration?: DescribeServiceDeclaration;
}>): readonly ServiceRow[] {
    const inventoryById = new Map<string, LocalServiceInventoryRow>();
    for (const row of input.inventoryRows) {
        inventoryById.set(row.id, row);
    }
    const mapped = input.launchTargets.map((target, index) => {
        const inventoryId = inventoryIdFromTarget(target);
        const inventoryRow = inventoryId ? inventoryById.get(inventoryId) : undefined;
        const status = resolveStatus(target, inventoryRow);
        const declared = target.declaration ? input.describeDeclaration?.(target.declaration, target) ?? null : null;
        const processLabel = readProcessLabel(inventoryRow, target) ?? declared?.command ?? null;
        const port = inventoryRow?.port ?? resolveLocalServiceLaunchTargetPort(target);
        const portLabel = resolveLocalServicePortLabel({ port: port ?? null });
        const title = resolveServiceRowTitle(target, processLabel, portLabel);
        const listenerKey = inventoryRow ? localServiceListenerGroupKey(inventoryRow) : null;
        const primaryAction = resolvePrimaryAction(target);
        const addressLabel = readString(isRecord(inventoryRow?.presentation) ? inventoryRow.presentation.addressLabel : null)
            ?? readString(target.browserTarget?.display?.addressLabel)
            ?? readEndpointAddressLabel(target.endpointUrl);
        const row: ServiceRow = {
            id: input.rowIdsByTargetId?.get(target.id) ?? target.id,
            scope: resolveBand(target, input.sessionId, input.scope),
            title,
            appName: resolveAppName(target, inventoryRow),
            ...(port !== undefined ? { port } : {}),
            portLabel,
            scheme: readScheme(inventoryRow),
            host: readHost(inventoryRow),
            workspaceLabel: readWorkspaceLabel(inventoryRow) ?? readString(target.cwd) ?? target.workspace?.rootPath ?? null,
            processLabel,
            serviceLabel: readString(isRecord(inventoryRow?.presentation) ? inventoryRow.presentation.displayName : null)
                ?? readString(isRecord(inventoryRow?.classification) ? inventoryRow.classification.displayName : null)
                ?? executableName(processLabel),
            addressLabel,
            sourceLabel: SOURCE_LABEL_KEYS[target.source],
            sourceBadge: declared?.badge ?? resolveSourceBadge(target),
            addressNote: resolveAddressNote(target, Boolean(addressLabel || portLabel || readHost(inventoryRow))),
            status,
            // A declaration that offers Start has no refusal to explain yet: its feed placeholder
            // (`launch_unavailable`) is not a reason, and saying "can't be started" beside ▶ would lie.
            reasonCode: (target.source === 'package_script' && target.sourceClass?.kind === 'package_script') || primaryAction?.kind === 'start'
                ? null
                : target.unavailableReason ?? null,
            primaryAction,
            terminateIdentityConfidence: readTerminateIdentityConfidence(inventoryRow, target),
            ...(inventoryRow?.state === 'listening' && inventoryRow.closingTerminalId
                ? { closingTerminalId: inventoryRow.closingTerminalId } : {}),
            target,
            internal: (target.source === 'inventory_entry' && target.kind === 'happier')
                || (isRecord(inventoryRow?.classification) && inventoryRow.classification.kind === 'happier'),
            ...(inventoryRow?.state === 'listening' && listenerKey ? { listeningListenerKey: listenerKey } : {}),
        };
        return { row, index, kind: inventoryRow?.address.kind ?? null, port: inventoryRow?.port ?? null, listenerKey };
    });
    const rows = dedupeLocalBindings(mapped);
    const identityCounts = new Map<string, number>();
    const identity = (row: ServiceRow) => JSON.stringify([row.title, row.processLabel]);
    for (const { row } of rows) {
        const key = identity(row);
        identityCounts.set(key, (identityCounts.get(key) ?? 0) + 1);
    }

    return rows
        .sort((a, b) => {
            const bandDelta = BAND_ORDER[a.row.scope] - BAND_ORDER[b.row.scope];
            if (bandDelta !== 0) return bandDelta;
            const runDelta = runningFirstKey(a.row.status) - runningFirstKey(b.row.status);
            if (runDelta !== 0) return runDelta;
            return a.index - b.index;
        })
        .map(({ row }) => (identityCounts.get(identity(row)) ?? 0) > 1
            ? { ...row, distinguishingWorkspaceLabel: row.workspaceLabel } : row);
}

/**
 * The row of a detected listener. A Processes port chip names it by inventory entry and gets exactly
 * that binding, also one the fold absorbed: another program may listen on the same port at another
 * address, and Open or Stop must not reach it. A caller that knows only the port gets the folded row.
 */
export function selectLocalServiceRowForInventoryEntry(
    rows: readonly ServiceRow[],
    entry: Readonly<{ inventoryEntryId?: string; port: number }>,
): ServiceRow | null {
    if (entry.inventoryEntryId !== undefined) {
        return rows.flatMap((row) => [row, ...(row.foldedBindings ?? [])])
            .find((row) => inventoryIdFromTarget(row.target) === entry.inventoryEntryId) ?? null;
    }
    return rows.find((row) => row.target.source === 'inventory_entry' && row.portLabel === `:${entry.port}`) ?? null;
}

/**
 * The openable instance already running on a port, other than the row asking: a Start that collided
 * with the same project's own listener points the person at it instead of offering the same Start.
 */
export function selectRunningOpenTargetOnPort(
    rows: readonly ServiceRow[],
    port: number,
    failedTarget: LocalServiceLaunchTarget,
): LocalServiceLaunchTarget | null {
    const workspace = failedTarget.workspace;
    if (!workspace || workspace.machineId !== failedTarget.machineId) return null;
    const root = normalizeWorkspaceRootPathV1(workspace.rootPath);
    if (root === null) return null;
    for (const row of rows) {
        const candidate = row.target.workspace;
        if (row.id !== failedTarget.id && row.target.id !== failedTarget.id
            && row.status === 'running' && row.portLabel === `:${port}` && row.primaryAction?.kind === 'open'
            && row.target.machineId === failedTarget.machineId && candidate?.machineId === row.target.machineId
            && candidate.serverId === workspace.serverId && candidate.workspaceId === workspace.workspaceId
            && normalizeWorkspaceRootPathV1(candidate.rootPath) === root) {
            return row.primaryAction.openTarget;
        }
    }
    return null;
}

/**
 * The pane's sections, by what the user can do with a row (session-tabs lab S): what is running here,
 * what failed to start, what can be started (a launcher target with a start action), what else runs on the machine, and
 * Happier's own listeners. A row that is neither running nor startable (a dead system listener, a
 * script the launcher refuses) has nothing to offer and is not shown (`null`). Derived from the ranking
 * band, status and primary action — never a second ranking.
 */
export type ServiceRowSection = 'running' | 'failed' | 'ready' | 'elsewhere' | 'happier';

const SECTION_ORDER: readonly ServiceRowSection[] = ['running', 'failed', 'ready', 'elsewhere', 'happier'];

export function resolveServiceRowSection(row: ServiceRow): ServiceRowSection | null {
    // Happier's own listeners are one quiet group, closed by default, and never "running here".
    if (row.internal) return 'happier';
    // A package script is a launcher suggestion: its `available` state means "can start", not "running".
    if (row.scope === 'suggestion') return row.primaryAction?.kind === 'start' || row.target.declaration ? 'ready' : null;
    if (row.status === 'running' || row.status === 'starting' || row.status === 'stopping' || row.status === 'stale') {
        return row.scope === 'machine' ? 'elsewhere' : 'running';
    }
    // A Project declaration keeps its row even when it cannot start right now: it says why and
    // offers nothing it can't do, instead of disappearing (plan 22 §2).
    if (row.primaryAction?.kind !== 'start' && !row.target.declaration) return null;
    // A failed start is not "ready to start": it sits by itself, with its output one press away.
    return row.status === 'failed' ? 'failed' : 'ready';
}

/** The ranked rows split into non-empty sections, keeping the ranking order inside each. */
export function groupLocalServiceRowsBySection(rows: readonly ServiceRow[]): ReadonlyArray<Readonly<{
    section: ServiceRowSection;
    rows: readonly ServiceRow[];
}>> {
    const grouped = new Map<ServiceRowSection, ServiceRow[]>();
    for (const row of rows) {
        const section = resolveServiceRowSection(row);
        if (!section) continue;
        const list = grouped.get(section) ?? [];
        list.push(row);
        grouped.set(section, list);
    }
    return SECTION_ORDER
        .map((section) => ({ section, rows: grouped.get(section) ?? [] }))
        .filter((entry) => entry.rows.length > 0);
}

/**
 * Count the same liveness projection the rows render. Inventory enriches and groups rows;
 * a delayed metadata snapshot must not veto the daemon launcher observation a row already shows.
 * Access-only targets and startable suggestions are classified by the row owner above, not here.
 */
export function selectLocalServiceRunningCount(rows: readonly ServiceRow[]): number {
    let running = 0;
    for (const row of rows) {
        if (!row.internal && row.status === 'running') running++;
    }
    return running;
}

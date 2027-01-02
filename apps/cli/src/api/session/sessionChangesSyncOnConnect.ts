import type { ManagedConnectionSupervisor } from '@happier-dev/connection-supervisor';
import { fetchChanges } from '../changes';
import { refreshCliActionAutomationsFromChangesV1 } from '../actionAutomations';
import { resolveServerHttpBaseUrl } from '../client/serverHttpBaseUrl';
import {
    isChangesPageFull, projectPushedChangesPageAt, readPushedAccountChangesPageV1, readSessionTranscriptChangeHintV1, readSessionWorkflowOriginChangedV1,
    type ChangeEntry, type ChangeKind, type ChangesResponse, type PushedAccountChangesPageV1,
} from '@happier-dev/protocol/changes';
import { serializeAxiosErrorForLog } from '../client/serializeAxiosErrorForLog';
import { handleRequestAuthenticationFailure } from '@/api/connection/requestSupervision/reportRequestOutcomeToSupervisor';
import { readKnownPendingQueueState, readPendingExecutionRunIds, type KnownPendingQueueState } from './pendingQueueState';
import type { SessionSnapshotRefreshReason, SessionSnapshotRefreshRequest } from './sessionSnapshotRefreshReason';
import { readApprovalProfileCatalogInvalidation } from '@/settings/profiles/approvalProfileCatalogInvalidation';
import { readAccountSettingsVersionFromHint } from '@/settings/accountSettings/accountSettingsVersion';
import { parsePromptLibraryPhysicalKeyV1 } from '@happier-dev/protocol/prompts/library/promptLibraryRowsV1';
import { ACCOUNT_CATALOGS, ACCOUNT_CATALOG_LEGACY_SETTINGS_ROOTS, hasLegacyCatalogSettingsSource, readAccountCatalogChangePlan, type AccountCatalog, type AccountCatalogLegacySourceKey } from '../client/accountCatalogChangePlan';
import { getActiveAccountSettingsSnapshot, getActiveAccountSettingsSnapshotLifetimeToken } from '@/settings/accountSettings/activeAccountSettingsSnapshot';
import {
    publishPluginAccountSettingsWatchInvalidation,
    readPluginAccountSettingsWatchInvalidations,
} from '@/plugins/runtime/context/pluginAccountSettingsChangeBroker';

export type SessionCatchUpRequest = Readonly<{
    afterSeq: number;
}>;

export function isV2ChangesSyncEnabled(flagValue: string | undefined): boolean {
    if (!flagValue) return true;
    return ['true', '1', 'yes'].includes(flagValue.toLowerCase());
}

function reportReconnectCatchUpFailure(params: { onDebug: (message: string, data?: unknown) => void }, error: unknown): void {
    params.onDebug('[API] Failed to catch up session messages after reconnect', {
        error: serializeAxiosErrorForLog(error),
    });
}

function snapshotReasonForChangesFallback(reason: 'connect' | 'reconnect' | 'live'): SessionSnapshotRefreshReason {
    return reason === 'live' ? 'explicit-drain' : reason;
}

type ChangesPage = Awaited<ReturnType<typeof fetchChanges>>;

/** The change kinds `runSessionChangesSyncOnConnect` reads: Account rows (Settings, catalogs), plugin
 * Settings records, Action automation index rows, and the Session's own `session` / `share` rows. The Account updates socket declares
 * them as its change-row demand, so its wakes carry exactly these rows. */
export const SESSION_CLIENT_ACCOUNT_CHANGE_KINDS = ['account', 'pluginDomain', 'session', 'share', 'automation', 'artifact'] as const satisfies readonly ChangeKind[];
const SESSION_CLIENT_CHANGE_KINDS: ReadonlySet<unknown> = new Set(SESSION_CLIENT_ACCOUNT_CHANGE_KINDS);

/** The wake's pushed page (`readPushedAccountChangesPageV1`): undefined when absent, null when malformed. */
function readWakePushedChangesPage(wake: unknown): PushedAccountChangesPageV1 | null | undefined {
    return readPushedAccountChangesPageV1(wake && typeof wake === 'object' && 'body' in wake ? wake.body : null);
}

/**
 * Whether a live Account wake needs this Session client's changes read. The client consumes only
 * Account rows (Settings, catalogs, plugin settings), share rows and changes to its own Session.
 * Another Session's row has no consumer here (its per-client cursor keeps it for a later read), and
 * an own-Session change whose row facts the server declares pushed to the Session audience
 * (`rowFactsPushedSessionId`: current-view and pending-state writes) is applied through this
 * client's live Session socket. A kind this client never reads (`machine`, recipient access, …)
 * has no consumer either. Wakes without complete routing, and every other consumed kind, read.
 */
type ClassifiedAccountWake =
    | Readonly<{ kind: 'always' }>
    | Readonly<{ kind: 'never' }>
    | Readonly<{ kind: 'session_only'; entityIds: ReadonlySet<unknown>; rowFactsPushedSessionId: unknown }>;

function classifyAccountWake(
    wake: unknown,
    parsedPushed?: PushedAccountChangesPageV1 | null | undefined,
    hasParsedPushed = false,
): ClassifiedAccountWake {
    const body = wake && typeof wake === 'object' && 'body' in wake ? wake.body : null;
    if (!body || typeof body !== 'object' || !('t' in body) || body.t !== 'account-change') return { kind: 'always' };
    const routing = body as Readonly<{ changeKinds?: unknown; entityIds?: unknown; rowFactsPushedSessionId?: unknown }>;
    if (!Array.isArray(routing.changeKinds) || !Array.isArray(routing.entityIds) || routing.changeKinds.length === 0) return { kind: 'always' };
    // Pushed rows are the wake's whole content (including typed Settings rows its routing omits),
    // so a page that does not parse leaves the content unknown: read the feed.
    const pushed = hasParsedPushed ? parsedPushed : readWakePushedChangesPage(wake);
    if (pushed === null) return { kind: 'always' };
    const pushedRows = pushed?.page.changes;
    let hasConsumedKind = false;
    for (let i = 0; i < routing.changeKinds.length; i += 1) {
        const kind = routing.changeKinds[i];
        if (!SESSION_CLIENT_CHANGE_KINDS.has(kind)) continue;
        hasConsumedKind = true;
        if (kind !== 'session') return { kind: 'always' };
    }
    if (pushedRows) {
        for (let i = 0; i < pushedRows.length; i += 1) {
            const kind = pushedRows[i]!.kind;
            if (!SESSION_CLIENT_CHANGE_KINDS.has(kind)) continue;
            hasConsumedKind = true;
            if (kind !== 'session') return { kind: 'always' };
        }
    }
    if (!hasConsumedKind) return { kind: 'never' };
    const entityIds = new Set<unknown>(routing.entityIds);
    if (pushedRows) {
        for (let i = 0; i < pushedRows.length; i += 1) {
            entityIds.add(pushedRows[i]!.entityId);
        }
    }
    return { kind: 'session_only', entityIds, rowFactsPushedSessionId: routing.rowFactsPushedSessionId };
}

function classifiedAccountWakeNeedsSessionChangesRead(
    classified: ClassifiedAccountWake,
    sessionId: string,
    sessionPushesCurrent: boolean,
): boolean {
    if (classified.kind === 'always') return true;
    if (classified.kind === 'never') return false;
    if (!classified.entityIds.has(sessionId)) return false;
    return !(sessionPushesCurrent && classified.rowFactsPushedSessionId === sessionId);
}

export function accountWakeNeedsSessionChangesRead(params: Readonly<{
    wake: unknown; sessionId: string; sessionPushesCurrent: boolean;
}>): boolean {
    return classifiedAccountWakeNeedsSessionChangesRead(
        classifyAccountWake(params.wake),
        params.sessionId,
        params.sessionPushesCurrent,
    );
}

// The launcher handles its own captured Account. This reader only routes a wake.
export function accountWakeMayChangeSkillRules(wake: unknown): boolean {
    const body = wake && typeof wake === 'object' && 'body' in wake ? wake.body : null;
    if (!body || typeof body !== 'object' || !('t' in body) || body.t !== 'account-change') return true;
    const { changeKinds, entityIds } = body as Readonly<{ changeKinds?: unknown; entityIds?: unknown }>;
    const pushed = readWakePushedChangesPage(wake);
    if (pushed === null || !Array.isArray(changeKinds) || !changeKinds.length || !Array.isArray(entityIds)) return true;
    const isSkillRules = (id: unknown) => typeof id === 'string' && parsePromptLibraryPhysicalKeyV1(id) === 'skill-rules';
    return (pushed?.page.changes.some(change => change.kind === 'account' && isSkillRules(change.entityId)) ?? false)
        || changeKinds.includes('account') && (!entityIds.length || entityIds.some(isSkillRules));
}

export type AccountWakeConsumer = Readonly<{
    sessionId: string;
    /** This client currently receives its Account stream's wakes (its Account update view is attached). */
    receivesWakes: () => boolean;
    sessionPushesCurrent: () => boolean;
}>;

/**
 * Per Account stream (credential) in this process: its live Session clients, and the last wake it
 * delivered with the feed pages read for that wake. A session host fans one wake object out to every
 * Session client of the stream (`sharedAccountUpdatesSocket`), so the wake object identifies the wake.
 */
const CHANGES_PAGE_LIMIT = 200;

/** A pushed page held for one Session client until its next changes sync, with whether it has a consumer there. */
type HeldPushedChangesPage = Readonly<{ pushed: PushedAccountChangesPageV1; consumed: boolean }>;
type HeldPushedChangesState =
    | { kind: 'pages'; pages: HeldPushedChangesPage[] }
    | { kind: 'overflow'; consumed: boolean };
type AccountWakeStream = {
    consumers: Set<AccountWakeConsumer>;
    consumersBySessionId: Map<string, Set<AccountWakeConsumer>>;
    wake: object | null;
    latestPushed: PushedAccountChangesPageV1 | null | undefined;
    pages: Map<string, Promise<ChangesPage>>;
    pushed: Map<AccountWakeConsumer, HeldPushedChangesState>;
};
const accountWakeStreams = new Map<string, AccountWakeStream>();

function findStreamConsumerBySessionId(stream: AccountWakeStream, sessionId: string): AccountWakeConsumer | undefined {
    const bucket = stream.consumersBySessionId.get(sessionId);
    if (!bucket) return undefined;
    for (const consumer of bucket) return consumer;
    return undefined;
}

/** One Session client consumes its Account stream's wakes in this process until the returned release. */
export function registerAccountWakeConsumer(token: string, consumer: AccountWakeConsumer): () => void {
    let stream = accountWakeStreams.get(token);
    if (!stream) {
        accountWakeStreams.set(token, stream = {
            consumers: new Set(),
            consumersBySessionId: new Map(),
            wake: null,
            latestPushed: undefined,
            pages: new Map(),
            pushed: new Map(),
        });
    }
    const registered = stream;
    registered.consumers.add(consumer);
    let bySession = registered.consumersBySessionId.get(consumer.sessionId);
    if (!bySession) registered.consumersBySessionId.set(consumer.sessionId, bySession = new Set());
    bySession.add(consumer);
    return () => {
        registered.consumers.delete(consumer);
        const sessionBucket = registered.consumersBySessionId.get(consumer.sessionId);
        if (sessionBucket) {
            sessionBucket.delete(consumer);
            if (sessionBucket.size === 0) registered.consumersBySessionId.delete(consumer.sessionId);
        }
        registered.pushed.delete(consumer);
        if (registered.consumers.size === 0 && accountWakeStreams.get(token) === registered) accountWakeStreams.delete(token);
    };
}

/**
 * Whether a live Account wake needs a changes sync by this process's Session clients of that Account
 * stream. A wake that carries its rows (the server authorized them for this socket's credential at
 * fan-out) is held for every Session client receiving it and synced from, with no read: a client with
 * no consumer for it only advances its cursor, so later wakes never find a gap. Otherwise a session
 * host reads each Account's feed once per wake: when any of its Sessions needs the wake
 * (`accountWakeNeedsSessionChangesRead`), every Session client receiving it reads and clients at the
 * same cursor get the one page read for this wake (`fetchSessionChangesPage`). When none needs it,
 * none reads. A process with one Session client (a runner) decides exactly as that client alone.
 */
export function accountWakeNeedsHostChangesRead(params: Readonly<{ wake: unknown; token: string }>): boolean {
    const stream = accountWakeStreams.get(params.token);
    if (!stream) return false;
    let parsedPushed: PushedAccountChangesPageV1 | null | undefined;
    let hasParsedPushed = false;
    let classified: ClassifiedAccountWake | undefined;
    if (params.wake && typeof params.wake === 'object' && stream.wake !== params.wake) {
        // A new wake: pages read for the previous one no longer cover what this wake announces.
        stream.wake = params.wake;
        stream.pages = new Map();
        parsedPushed = readWakePushedChangesPage(params.wake);
        hasParsedPushed = true;
        stream.latestPushed = parsedPushed;
        if (parsedPushed) {
            classified = classifyAccountWake(params.wake, parsedPushed, true);
            for (const consumer of stream.consumers) {
                if (!consumer.receivesWakes()) continue;
                const wakeConsumed = classifiedAccountWakeNeedsSessionChangesRead(
                    classified,
                    consumer.sessionId,
                    consumer.sessionPushesCurrent(),
                );
                const existing = stream.pushed.get(consumer);
                if (existing?.kind === 'overflow') {
                    if (wakeConsumed && !existing.consumed) {
                        stream.pushed.set(consumer, { kind: 'overflow', consumed: true });
                    }
                    continue;
                }
                const pages = existing ? existing.pages : [];
                if (pages.length >= CHANGES_PAGE_LIMIT) {
                    // Holding more than one full feed page provides no advantage over a single HTTP read.
                    stream.pushed.set(consumer, {
                        kind: 'overflow',
                        consumed: wakeConsumed || pages.some(entry => entry.consumed),
                    });
                    continue;
                }
                pages.push({ pushed: parsedPushed, consumed: wakeConsumed });
                if (!existing) stream.pushed.set(consumer, { kind: 'pages', pages });
            }
        }
    } else if (params.wake && typeof params.wake === 'object' && stream.wake === params.wake) {
        parsedPushed = stream.latestPushed;
        hasParsedPushed = true;
    }
    for (const consumer of stream.consumers) {
        if (!consumer.receivesWakes()) continue;
        const held = stream.pushed.get(consumer);
        if (held && (held.kind === 'pages' ? held.pages.length > 0 : held.consumed)) return true;
    }
    classified ??= classifyAccountWake(params.wake, parsedPushed, hasParsedPushed);
    if (classified.kind === 'never') return false;
    for (const consumer of stream.consumers) {
        if (consumer.receivesWakes() && classifiedAccountWakeNeedsSessionChangesRead(
            classified,
            consumer.sessionId,
            consumer.sessionPushesCurrent(),
        )) return true;
    }
    return false;
}
const inFlightChangesPages = new Map<string, Promise<ChangesPage>>();

/**
 * The pushed rows a Session client at `after` applies: its held pages that continue from its cursor,
 * in order, as one page (`projectPushedChangesPageAt`). Null when it holds none at its cursor: a gap
 * the feed read covers when one of its held wakes has a consumer here, and nothing to do otherwise.
 * Pages its cursor already covers are dropped. This client ignores the Session access witness (the
 * daemon owns Session access), so a joined page carries none.
 */
function takeHeldPushedChangesPage(request: Readonly<{ token: string; sessionId: string; after: number }>):
    Readonly<{ page: ChangesResponse; full: boolean; consumed: boolean }> | Readonly<{ gap: true; consumed: boolean }>
    | Readonly<{ current: true }> | null {
    const stream = accountWakeStreams.get(request.token);
    const consumer = stream ? findStreamConsumerBySessionId(stream, request.sessionId) : undefined;
    const heldState = consumer ? stream!.pushed.get(consumer) : undefined;
    if (!heldState) {
        // A sync coalesced behind one that already applied the latest wake's rows has nothing to read.
        const latest = stream?.wake ? stream.latestPushed : undefined;
        return latest && latest.page.nextCursor <= request.after ? { current: true } : null;
    }
    if (heldState.kind === 'overflow') {
        stream!.pushed.delete(consumer!);
        return { gap: true, consumed: heldState.consumed };
    }
    const held = heldState.pages;
    if (held.length === 0) {
        stream!.pushed.delete(consumer!);
        const latest = stream?.wake ? stream.latestPushed : undefined;
        return latest && latest.page.nextCursor <= request.after ? { current: true } : null;
    }
    let cursor = request.after;
    let joinedChanges: ChangesResponse['changes'][number][] | null = null;
    let joinedFull = false;
    let joinedConsumed = false;
    const taken = new Uint8Array(held.length);
    for (;;) {
        if (joinedFull) break;
        let progressed = false;
        for (let i = 0; i < held.length; i += 1) {
            if (taken[i]) continue;
            const entry = held[i]!;
            const projected = projectPushedChangesPageAt(entry.pushed, cursor);
            if (projected === null) continue;
            taken[i] = 1;
            progressed = true;
            if (joinedChanges === null) joinedChanges = [...projected.page.changes];
            else joinedChanges.push(...projected.page.changes);
            joinedFull = projected.full;
            joinedConsumed = joinedConsumed || entry.consumed;
            cursor = projected.page.nextCursor;
            if (joinedFull) break;
        }
        if (!progressed) break;
    }
    if (joinedChanges === null) {
        // Cursors are monotonic: pages strictly ahead of `request.after` cannot bridge this gap
        // without a feed read. Drop them so stale gap pages cannot accumulate or re-wake unrelated events.
        const consumed = held.some(entry => entry.consumed);
        stream!.pushed.delete(consumer!);
        return { gap: true, consumed };
    }
    const remaining: HeldPushedChangesPage[] = [];
    for (let i = 0; i < held.length; i += 1) {
        if (!taken[i] && held[i]!.pushed.page.nextCursor > cursor) {
            remaining.push(held[i]!);
        }
    }
    if (remaining.length === 0) stream!.pushed.delete(consumer!);
    else stream!.pushed.set(consumer!, { kind: 'pages', pages: remaining });
    return { page: { changes: joinedChanges, nextCursor: cursor, full: joinedFull }, full: joinedFull, consumed: joinedConsumed };
}

/** A connect or reconnect catch-up reads the feed: pages held before it are superseded. */
function dropHeldPushedChangesPages(token: string, sessionId: string): void {
    const stream = accountWakeStreams.get(token);
    const consumer = stream ? findStreamConsumerBySessionId(stream, sessionId) : undefined;
    if (consumer) stream!.pushed.delete(consumer);
}

/**
 * Clients at the same cursor share one page read. Connect and reconnect reads share only an in-flight
 * read (a missed wake must never be covered by an older page). A live read shares the page already
 * read for the stream's current wake: it covers every change that wake announced, and any later
 * change arrives with a new wake, which starts a fresh read. A failed read is never shared after it
 * settles; every read settles on its own request timeout.
 */
function fetchSessionChangesPage(request: Readonly<{ token: string; after: number; limit: number; live: boolean;
    pushed?: ChangesResponse }>): Promise<ChangesPage> {
    const key = `${resolveServerHttpBaseUrl()}\n${request.token}\n${request.after}\n${request.limit}`;
    const wakePages = request.live ? accountWakeStreams.get(request.token)?.pages : undefined;
    const existing = wakePages?.get(key) ?? inFlightChangesPages.get(key);
    if (existing) return existing;
    const read = (request.pushed ? Promise.resolve({ status: 'ok' as const, response: request.pushed })
        : fetchChanges({ token: request.token, after: request.after, limit: request.limit }))
        .then(async result => {
            if (result.status === 'ok') await refreshCliActionAutomationsFromChangesV1({
                token: request.token, serverHttpBaseUrl: resolveServerHttpBaseUrl(), changes: result.response.changes,
            });
            return result;
        })
        .finally(() => { inFlightChangesPages.delete(key); });
    inFlightChangesPages.set(key, read);
    if (wakePages) {
        wakePages.set(key, read);
        void read.then(page => { if (page.status !== 'ok') wakePages.delete(key); }, () => { wakePages.delete(key); });
    }
    return read;
}

export async function runSessionChangesSyncOnConnect(params: {
    reason: 'connect' | 'reconnect' | 'live';
    workflowOriginStartsAtBirth?: boolean;
    token: string;
    sessionId: string;
    lastObservedMessageSeq: number;
    getAccountId: () => Promise<string | null>;
    readChangesCursor: (accountId: string) => Promise<number>;
    writeChangesCursor: (accountId: string, cursor: number, mode?: 'reset') => Promise<void>;
    catchUpSessionMessages: (request: SessionCatchUpRequest) => Promise<void>;
    syncSessionSnapshotFromServer: (opts: SessionSnapshotRefreshRequest) => Promise<boolean>;
    applyPendingQueueState?: ((state: KnownPendingQueueState) => void) | null;
    reconcilePendingExecutionRunTarget?: ((runId: string) => void) | null;
    refreshAccountSettingsForMinimumVersion?: (settingsVersion: number | null) => Promise<void>;
    refreshDemandedAccountCatalogs?: (catalogs: readonly AccountCatalog[], approvalProfileArtifactIds?: readonly string[]) => Promise<void>;
    readUnavailableLaunchCatalogs?: () => readonly AccountCatalog[];
    onSessionFollowInvalidated?: (workflowOriginMayHaveChanged?: boolean) => void;
    connectionSupervisor?: ManagedConnectionSupervisor | null;
    onDebug: (message: string, data?: unknown) => void;
}): Promise<void> {
    const requestSupervisionScope = params.connectionSupervisor?.captureProbeReportScope?.();
    const useWorkflowOriginHints = params.reason === 'live'
        || (params.reason === 'connect' && params.workflowOriginStartsAtBirth === true);
    const accountId = await params.getAccountId();
    if (!accountId) {
        if (useWorkflowOriginHints) params.onSessionFollowInvalidated?.();
        return;
    }
    const refreshDemandedAccountCatalogs = async (
        catalogs: readonly AccountCatalog[] = ACCOUNT_CATALOGS,
        approvalProfileArtifactIds?: readonly string[],
    ) => {
        if (catalogs.length === 0) return true;
        try {
            if (approvalProfileArtifactIds) await params.refreshDemandedAccountCatalogs?.(catalogs, approvalProfileArtifactIds);
            else await params.refreshDemandedAccountCatalogs?.(catalogs);
            return true;
        } catch {
            params.onDebug('[API] Demanded Account catalog refresh unavailable');
            return false;
        }
    };

    const after = await params.readChangesCursor(accountId);
    if (params.reason !== 'live') dropHeldPushedChangesPages(params.token, params.sessionId);
    const held = params.reason === 'live'
        ? takeHeldPushedChangesPage({ token: params.token, sessionId: params.sessionId, after }) : null;
    if (held && 'current' in held) return;
    if (held && !held.consumed) {
        // Pushed rows this client has no consumer for advance its cursor with no read; such a gap waits
        // for a wake it consumes (as an unconsumed wake always did).
        if (!('gap' in held) && !held.full) await params.writeChangesCursor(accountId, held.page.nextCursor);
        if ('gap' in held || !held.full) return;
    }
    let result = await fetchSessionChangesPage({ token: params.token, after, limit: CHANGES_PAGE_LIMIT,
        live: params.reason === 'live', ...(held && !('gap' in held) ? { pushed: held.page } : {}) });
    const pageFull = result.status === 'ok' && isChangesPageFull(result.response, CHANGES_PAGE_LIMIT);
    const reconnectChanges: ChangeEntry[] = [];
    if (params.reason === 'reconnect' && pageFull) {
        let pageAfter = after;
        while (result.status === 'ok') {
            const { changes, nextCursor } = result.response;
            const hasMore = isChangesPageFull(result.response, CHANGES_PAGE_LIMIT);
            if (nextCursor < pageAfter || (hasMore && nextCursor === pageAfter)) {
                result = { status: 'error', error: new Error('Reconnect changes cursor did not advance') };
                break;
            }
            // Full recovery refreshes every demanded catalog. Retain the Account settings
            // version and this Session's facts from each page for the recovery decision.
            for (const change of changes) {
                if ((change.kind === 'account' && change.entityId === 'self')
                    || ((change.kind === 'session' || change.kind === 'share') && change.entityId === params.sessionId)) {
                    reconnectChanges.push(change);
                }
            }
            if (!hasMore) break;
            pageAfter = nextCursor;
            result = await fetchSessionChangesPage({ token: params.token, after: pageAfter, limit: CHANGES_PAGE_LIMIT, live: false });
        }
    }
    if (result.status === 'cursor-gone') {
        params.onSessionFollowInvalidated?.();
        let transcriptCatchUpSucceeded = true;
        // If the server indicates the cursor is invalid (future cursor or pruned floor),
        // force a snapshot rebuild so we don't miss deletion signals.
        if (params.reason !== 'connect') {
            try {
                await params.catchUpSessionMessages({
                    afterSeq: params.lastObservedMessageSeq,
                });
            } catch (error) {
                transcriptCatchUpSucceeded = false;
                reportReconnectCatchUpFailure(params, error);
            }
        }
        await params.refreshAccountSettingsForMinimumVersion?.(null);
        const catalogsSucceeded = await refreshDemandedAccountCatalogs();
        publishPluginAccountSettingsWatchInvalidation({ kind: 'full' });
        const snapshotSucceeded = await params.syncSessionSnapshotFromServer({ reason: snapshotReasonForChangesFallback(params.reason) });
        if (catalogsSucceeded && transcriptCatchUpSucceeded && snapshotSucceeded) {
            await params.writeChangesCursor(accountId, result.currentCursor, 'reset');
        }
        return;
    }
    if (result.status !== 'ok') {
        if (handleRequestAuthenticationFailure({
            supervisor: params.connectionSupervisor,
            error: result.error,
            hadAuth: true,
            scope: requestSupervisionScope,
        })) {
            return;
        }
        // Without change details, retain the previous conservative recovery.
        if (useWorkflowOriginHints || pageFull) params.onSessionFollowInvalidated?.();

        // Backwards compatibility: old servers may not support /v2/changes yet (e.g. 404).
        // On reconnect, fall back to the snapshot-based convergence path.
        if (params.reason !== 'connect') {
            try {
                await params.catchUpSessionMessages({
                    afterSeq: params.lastObservedMessageSeq,
                });
            } catch (error) {
                reportReconnectCatchUpFailure(params, error);
            }
            await params.refreshAccountSettingsForMinimumVersion?.(null);
            await refreshDemandedAccountCatalogs();
            if (pageFull) publishPluginAccountSettingsWatchInvalidation({ kind: 'full' });
            await params.syncSessionSnapshotFromServer({ reason: snapshotReasonForChangesFallback(params.reason) });
        } else {
            await refreshDemandedAccountCatalogs(params.readUnavailableLaunchCatalogs?.() ?? []);
        }
        return;
    }

    const changes = pageFull && params.reason === 'reconnect' ? reconnectChanges : result.response.changes;
    const nextCursor = result.response.nextCursor;
    const pluginAccountSettingsInvalidations = readPluginAccountSettingsWatchInvalidations(changes);
    const accountSettingsVersions = changes
        .filter((change) => change.kind === 'account' && change.entityId === 'self')
        .map((change) => readAccountSettingsVersionFromHint(change.hint))
        .filter((version): version is number => version !== null);
    const highestAccountSettingsVersion = accountSettingsVersions.length > 0
        ? Math.max(...accountSettingsVersions)
        : null;

    const rawSettingsBefore = getActiveAccountSettingsSnapshot()?.rawSettings;
    const settingsLifetimeBefore = getActiveAccountSettingsSnapshotLifetimeToken();
    // Settings convergence precedes Pending publication and cursor acknowledgement.
    if (highestAccountSettingsVersion !== null) {
        await params.refreshAccountSettingsForMinimumVersion?.(highestAccountSettingsVersion);
    } else if (params.reason === 'reconnect' || pageFull) {
        await params.refreshAccountSettingsForMinimumVersion?.(null);
    }
    const rawSettingsAfter = getActiveAccountSettingsSnapshot()?.rawSettings;
    const settingsLifetimeChanged = settingsLifetimeBefore !== getActiveAccountSettingsSnapshotLifetimeToken();
    const needsFullCatalogRecovery = params.reason === 'reconnect' || (params.reason === 'connect' && pageFull)
        || settingsLifetimeChanged
        || (highestAccountSettingsVersion !== null && rawSettingsAfter === undefined);
    const approvalProfileChange = needsFullCatalogRecovery ? null : readApprovalProfileCatalogInvalidation(changes);
    const catalogPlan: readonly AccountCatalog[] = needsFullCatalogRecovery
        ? ACCOUNT_CATALOGS
        : (() => {
            const direct = new Set<AccountCatalog>(readAccountCatalogChangePlan(changes));
            // An offline launch missed the current rows, even if they have not changed.
            if (params.reason === 'connect') {
                for (const catalog of params.readUnavailableLaunchCatalogs?.() ?? []) direct.add(catalog);
            }
            if (approvalProfileChange) direct.add('approvalProfiles');
            if (highestAccountSettingsVersion !== null) {
                const legacyCatalogs = ACCOUNT_CATALOGS.filter(
                    (catalog): catalog is AccountCatalog & AccountCatalogLegacySourceKey =>
                        Object.hasOwn(ACCOUNT_CATALOG_LEGACY_SETTINGS_ROOTS, catalog),
                );
                for (const catalog of legacyCatalogs) {
                    if (hasLegacyCatalogSettingsSource(catalog, rawSettingsBefore, rawSettingsAfter)) {
                        direct.add(catalog);
                    }
                }
            }
            return ACCOUNT_CATALOGS.filter((catalog) => direct.has(catalog));
        })();
    const catalogsSucceeded = await refreshDemandedAccountCatalogs(catalogPlan, approvalProfileChange?.artifactIds);
    if (pageFull) {
        publishPluginAccountSettingsWatchInvalidation({ kind: 'full' });
    } else {
        for (const invalidation of pluginAccountSettingsInvalidations) {
            publishPluginAccountSettingsWatchInvalidation(invalidation);
        }
    }

    let transcriptCatchUpFailed = false;
    const catchUpSessionMessages = async (request: SessionCatchUpRequest): Promise<void> => {
        try {
            await params.catchUpSessionMessages(request);
        } catch (error) {
            transcriptCatchUpFailed = true;
            reportReconnectCatchUpFailure(params, error);
        }
    };

    let hasRelevantSessionChange = false;
    let hasShareChange = false;
    let workflowOriginMayHaveChanged = !useWorkflowOriginHints;
    let shouldCatchUpSessionMessages = false;
    let shouldSyncSnapshotFallback = false;
    const pendingExecutionRunIds = new Set<string>();
    for (const change of changes) {
        const isRelevant = (change.kind === 'session' || change.kind === 'share') && change.entityId === params.sessionId;
        if (!isRelevant) continue;
        hasRelevantSessionChange = true;
        workflowOriginMayHaveChanged ||= readSessionWorkflowOriginChangedV1(change, after) !== false;
        if (change.kind === 'session') {
            for (const runId of readPendingExecutionRunIds(change.hint) ?? []) {
                pendingExecutionRunIds.add(runId);
            }
        }
        if (change.kind === 'share') {
            hasShareChange = true;
            shouldSyncSnapshotFallback = params.reason !== 'connect';
            continue;
        }
        const pendingQueueState = readKnownPendingQueueState(change.hint);
        if (pendingQueueState) {
            params.applyPendingQueueState?.(pendingQueueState);
            continue;
        }
        const messageChange = readSessionTranscriptChangeHintV1(change);
        if (messageChange) {
            if (params.reason !== 'connect' && messageChange.seq > params.lastObservedMessageSeq) {
                shouldCatchUpSessionMessages = true;
            }
            continue;
        }
        shouldSyncSnapshotFallback = params.reason !== 'connect';
    }
    for (const runId of pendingExecutionRunIds) params.reconcilePendingExecutionRunTarget?.(runId);
    if (pageFull && params.reason !== 'reconnect') {
        params.onSessionFollowInvalidated?.();
        const snapshotSucceeded = await params.syncSessionSnapshotFromServer({ reason: snapshotReasonForChangesFallback(params.reason) });
        if (catalogsSucceeded && snapshotSucceeded) {
            await params.writeChangesCursor(accountId, nextCursor);
        }
        return;
    }

    const transcriptRequest = { afterSeq: params.lastObservedMessageSeq };
    const reconnectNeedsSnapshot = hasRelevantSessionChange && params.reason === 'reconnect';
    const transcriptNeededBeforeDetail = shouldCatchUpSessionMessages || hasShareChange && reconnectNeedsSnapshot;
    if (transcriptNeededBeforeDetail) await catchUpSessionMessages(transcriptRequest);

    let snapshotSucceeded = true;
    if (reconnectNeedsSnapshot) {
        // Ordinary hints can replace one another in Home's coalesced feed. Detail supplies
        // current Pending/turn state and the high-water mark committed alongside appends.
        let transcriptSeq: number | undefined;
        try {
            snapshotSucceeded = await params.syncSessionSnapshotFromServer({
                reason: 'reconnect', observeTranscriptSeq: seq => { transcriptSeq = seq; },
            });
        } catch (error) {
            if (!transcriptNeededBeforeDetail) await catchUpSessionMessages(transcriptRequest);
            throw error;
        }
        if (!transcriptNeededBeforeDetail
            && (!snapshotSucceeded || transcriptSeq === undefined || transcriptSeq > params.lastObservedMessageSeq)) {
            await catchUpSessionMessages(transcriptRequest);
        }
    } else if (shouldSyncSnapshotFallback) {
        snapshotSucceeded = await params.syncSessionSnapshotFromServer({ reason: snapshotReasonForChangesFallback(params.reason) });
    }

    // Follow source changes publish a change for each destination; workflow
    // delivery publishes one for its origin. Unrelated Account activity cannot
    // produce context for this Session. Exact socket hints still wake directly.
    if (hasRelevantSessionChange) {
        if (workflowOriginMayHaveChanged) params.onSessionFollowInvalidated?.();
        else params.onSessionFollowInvalidated?.(false);
    }

    if (!transcriptCatchUpFailed && snapshotSucceeded) {
        if (catalogsSucceeded) await params.writeChangesCursor(accountId, nextCursor);
    }
}

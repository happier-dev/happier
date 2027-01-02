import {
    POSTHOG_CONNECTED_ACCOUNT_PURPOSE, POSTHOG_CONNECTED_RELEASE_ORIGIN_MISMATCH, POSTHOG_RESOURCE_NOT_FOUND,
    type ConnectedReleaseRowSchema, type ListConnectedReleasesInputSchema, type ListConnectedReleasesResultSchema,
    type SetConnectedFlagEnabledInputSchema, type SetConnectedFlagEnabledResultSchema,
} from '@happier-dev/plugins-posthog/connected-releases';
import {
    sameQualifiedConnectedAccountRef, type QualifiedConnectedAccountRef,
} from '@happier-dev/protocol/connect/qualifiedConnectedAccountPersistence';
import type { DeploymentPosthogProjectV1 } from '@happier-dev/protocol/deployments/deploymentTelemetryV1';
import type { TriageSourceFailureV1 } from '@happier-dev/triage-protocol/v1';
import { HappyError } from '@/utils/errors/errors';

type ListInput = ReturnType<typeof ListConnectedReleasesInputSchema.parse>;
type ListAnswer = ReturnType<typeof ListConnectedReleasesResultSchema.parse>;
type SwitchInput = ReturnType<typeof SetConnectedFlagEnabledInputSchema.parse>;
type SwitchAnswer = ReturnType<typeof SetConnectedFlagEnabledResultSchema.parse>;
type ProviderRow = ReturnType<typeof ConnectedReleaseRowSchema.parse>;
export type ConnectedReleaseKind = ListInput['kind'];
export type ConnectedReleaseRow = Readonly<{
    id: string;
    title: string;
    provider: string;
    url: string;
    kind: ConnectedReleaseKind;
    state: ProviderRow['state'];
    sharePercent: number | null;
    onlyFor: boolean;
    canSwitch: boolean;
    enabled: boolean | null;
}>;

export type ConnectedReleaseFailure = TriageSourceFailureV1 | Readonly<{
    class: 'action' | 'environment';
    code: string;
    requestId?: string;
    details?: unknown;
    retryable?: boolean;
}>;
type ConnectedReleaseState =
    | Readonly<{ status: 'none' | 'notConnected' | 'loading' }>
    | Readonly<{ status: 'noAccess'; projectName: string }>
    | Readonly<{ status: 'ready'; hasMore: boolean; readingMore: boolean }>
    | Readonly<{ status: 'unavailable'; failure: ConnectedReleaseFailure }>;
export type ConnectedReleaseSnapshot = ConnectedReleaseState & Readonly<{ rows: readonly ConnectedReleaseRow[] }>;
export type ConnectedReleaseSwitchResult =
    | Extract<SwitchAnswer, { kind: 'confirmed' }>
    | Readonly<{ kind: 'refused' | 'notKnown'; failure: ConnectedReleaseFailure }>;

export interface ConnectedReleaseTransport {
    accounts(signal: AbortSignal): Promise<readonly QualifiedConnectedAccountRef[]>;
    list(input: ListInput, signal: AbortSignal): Promise<ListAnswer>;
    set(input: SwitchInput, signal: AbortSignal): Promise<SwitchAnswer>;
}

export function connectedReleaseActionFailure(error: unknown): ConnectedReleaseFailure {
    return error instanceof HappyError
        ? { class: 'action', code: error.code ?? 'action_unavailable', requestId: error.requestId,
            details: error.details, retryable: error.canTryAgain }
        : { class: 'action', code: 'action_unavailable' };
}

function projectRow(kind: ConnectedReleaseKind, row: ProviderRow): ConnectedReleaseRow {
    const rules = row.audience.kind === 'rules' ? row.audience.rules : [];
    const onlyFor = rules.some(rule => rule.conditions.length > 0);
    return {
        id: row.id, title: row.title, url: row.url, kind, provider: 'PostHog', state: row.state,
        sharePercent: rules.length === 1 && !onlyFor ? rules[0]?.rolloutPercentage ?? null : null,
        onlyFor, canSwitch: kind === 'flags' && row.state !== 'archived' && row.flagId !== undefined
            && row.flagVersion !== undefined && row.flagEnabled !== undefined,
        enabled: row.flagEnabled ?? null,
    };
}

/** A finite read retained by the Environment's existing Account/Source read owner. */
export function createConnectedReleaseRead(
    transport: ConnectedReleaseTransport, accountId: string, choice: DeploymentPosthogProjectV1 | null, kind: ConnectedReleaseKind,
) {
    const scope = choice && { origin: choice.origin, projectId: choice.projectId };
    const rows = new Map<string, { raw: ProviderRow; view: ConnectedReleaseRow }>();
    const listeners = new Set<() => void>();
    let snapshot: ConnectedReleaseSnapshot = { status: choice ? 'loading' : 'none', rows: [] };
    let presenters = 0;
    let retired = false;
    let dirty = false;
    let account: QualifiedConnectedAccountRef | undefined;
    let cursor: string | null = null;
    let reading: AbortController | undefined;
    let switching: AbortController | undefined;

    function publish(state: ConnectedReleaseState) {
        snapshot = { ...state, rows: Array.from(rows.values(), row => row.view) };
        for (const listener of listeners) listener();
    }

    function ready(readingMore = false) {
        publish({ status: 'ready', hasMore: cursor !== null, readingMore });
    }

    function clearRows() {
        rows.clear();
        account = undefined;
        cursor = null;
    }

    function replacePage(page: Extract<ListAnswer, { kind: 'page' }>, append: boolean) {
        if (!append) rows.clear();
        for (const raw of page.rows) rows.set(raw.id, { raw, view: projectRow(kind, raw) });
        cursor = page.nextCursor;
        ready();
    }

    function input(account: QualifiedConnectedAccountRef, scope: ListInput['scope']) {
        return { scope, binding: { purpose: POSTHOG_CONNECTED_ACCOUNT_PURPOSE, account } };
    }

    async function read(append: boolean, afterSwitch = false): Promise<void> {
        if (!choice || !scope || retired || presenters === 0 || reading || (switching && !afterSwitch)) return;
        const request = new AbortController();
        const signal = request.signal;
        reading = request;
        try {
            if (append || afterSwitch) {
                if (!account || (append && cursor === null)) return;
                if (append) ready(true);
                const page = await transport.list({ ...input(account, scope), kind, ...(append && cursor ? { cursor } : {}) }, signal);
                if (signal.aborted) return;
                if (page.kind === 'page') replacePage(page, append);
                else if (page.failure.class === 'permission' || page.failure.code === POSTHOG_RESOURCE_NOT_FOUND) {
                    clearRows();
                    publish({ status: 'noAccess', projectName: choice.name });
                } else publish({ status: 'unavailable', failure: page.failure });
                return;
            }

            dirty = false;
            const ownAccounts = await transport.accounts(signal);
            if (signal.aborted) return;
            const chosen = choice.chooserAccountId === accountId
                ? ownAccounts.filter(candidate => sameQualifiedConnectedAccountRef(candidate, choice.account)) : [];
            // Whoever connected again since then has another account of their own for the same project.
            const candidates = chosen.length > 0 ? chosen : ownAccounts;
            let inaccessible = false;
            let failure: ConnectedReleaseFailure | undefined;
            for (const candidate of candidates) {
                const page = await transport.list({ ...input(candidate, scope), kind }, signal);
                if (signal.aborted) return;
                if (page.kind === 'page') {
                    account = candidate;
                    replacePage(page, false);
                    return;
                }
                if (page.failure.code === POSTHOG_CONNECTED_RELEASE_ORIGIN_MISMATCH) continue;
                if (page.failure.class === 'permission' || page.failure.code === POSTHOG_RESOURCE_NOT_FOUND) {
                    inaccessible = true;
                    continue;
                }
                failure ??= page.failure;
            }
            clearRows();
            publish(failure ? { status: 'unavailable', failure } : inaccessible ? { status: 'noAccess', projectName: choice.name } : { status: 'notConnected' });
        } catch (error) {
            if (!signal.aborted) {
                if (!append && !afterSwitch) clearRows();
                publish({ status: 'unavailable', failure: connectedReleaseActionFailure(error) });
            }
        } finally {
            if (reading === request) reading = undefined;
        }
    }

    return {
        getSnapshot: () => snapshot,
        subscribe(listener: () => void) {
            listeners.add(listener);
            return () => { listeners.delete(listener); };
        },
        present() {
            if (retired) return () => {};
            if (++presenters === 1 && (snapshot.status === 'loading' || dirty)) void read(false);
            return () => {
                if (--presenters === 0) {
                    if (reading) {
                        reading.abort();
                        reading = undefined;
                        if (switching) dirty = true;
                        if (snapshot.status === 'ready' && snapshot.readingMore) ready();
                    }
                }
            };
        },
        refresh: () => read(false),
        more: () => snapshot.status === 'ready' ? read(true) : Promise.resolve(),
        async setEnabled(row: ConnectedReleaseRow, enabled: boolean): Promise<ConnectedReleaseSwitchResult> {
            const current = rows.get(row.id);
            if (retired || presenters === 0 || switching || reading || !scope || !account
                || snapshot.status !== 'ready' || row !== current?.view || !row.canSwitch
                || current.raw.flagVersion === undefined || current.raw.flagId === undefined) {
                return { kind: 'refused', failure: { class: 'action', code: 'connected_release_not_current' } };
            }
            const request = new AbortController();
            switching = request;
            let outcome: ConnectedReleaseSwitchResult;
            try {
                const { flagId, flagVersion } = current.raw;
                outcome = await transport.set({ ...input(account, scope), flagId, flagVersion, enabled }, request.signal);
                if (outcome.kind === 'confirmed' && (outcome.flagId !== flagId || outcome.enabled !== enabled)) {
                    outcome = { kind: 'notKnown', failure: { class: 'action', code: 'connected_release_confirmation_invalid' } };
                }
            } catch (error) {
                const beforeDispatch = error instanceof HappyError
                    && (error.effectAttempted === false || error.code === 'approval_request_created');
                outcome = { kind: beforeDispatch ? 'refused' : 'notKnown', failure: connectedReleaseActionFailure(error) };
            }
            if (!retired && outcome.kind === 'confirmed') {
                const raw: ProviderRow = { ...current.raw, flagVersion: outcome.flagVersion, flagEnabled: outcome.enabled,
                    state: kind === 'flags' ? outcome.enabled ? 'enabled' : 'disabled' : current.raw.state };
                rows.set(row.id, { raw, view: projectRow(kind, raw) });
                ready();
            } else if (!retired && outcome.kind === 'notKnown') {
                dirty = presenters === 0;
                if (!dirty) await read(false, true);
            }
            switching = undefined;
            return outcome;
        },
        retire() {
            retired = true;
            reading?.abort();
            switching?.abort();
            listeners.clear();
        },
    };
}

export type ConnectedReleaseRead = ReturnType<typeof createConnectedReleaseRead>;

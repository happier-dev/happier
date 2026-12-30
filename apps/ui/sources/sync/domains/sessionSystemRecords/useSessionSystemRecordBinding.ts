import * as React from 'react';
import { countSessionBoardPlacedItemsV1, SessionBoardLayoutV1StoredSchema } from '@happier-dev/protocol/sessions/board/layout';
import type { SessionSystemRecordStored } from '@happier-dev/protocol/sessions/system/records/sessionSystemRecordRoutes';
import { normalizeSessionAddress } from '@/sync/domains/session/sessionAddress';
import { useServerCredentialAccountScopeResolution } from '@/sync/domains/scope/useServerCredentialAccountScopes';
import { getSyncSingleton } from '@/sync/runtime/getSyncSingleton';
import type { SessionSystemRecordObservationBase, SessionSystemRecordUnavailableReason } from './observation';
import { openSessionSystemRecord } from './codec';
import { projectSessionSystemRecordFetchFailure, type HostSessionSystemRecordAddress } from './transport';

export type SessionSystemRecordUnavailable = Readonly<{ status: 'unavailable'; reason: SessionSystemRecordUnavailableReason }>;
type Unavailable<Reason extends string> = Readonly<{ status: 'unavailable'; reason: SessionSystemRecordUnavailableReason | Reason }>;
export type SessionSystemRecordObservationOptions<Binding, Reason extends string = never> = SessionSystemRecordObservationBase & Readonly<{
    demanded?: boolean;
    onChange: (binding: Binding | Unavailable<Reason>) => void;
}>;

/** Exact-Home authority and observation lifetime shared by Board and individual Session content. */
export function useSessionSystemRecordBinding<Binding extends { status: 'ready' }, Reason extends string = never>(input: Readonly<{
    serverId: string | null;
    sessionId: string;
    enabled: boolean;
    projectRetained?: boolean;
    loading: Binding;
    refreshNamespace?: HostSessionSystemRecordAddress['namespace'];
    observe: (options: SessionSystemRecordObservationOptions<Binding, Reason>) => () => void;
    read?: (options: Pick<SessionSystemRecordObservationBase, 'session' | 'repository' | 'isCurrent' | 'readCapabilities' | 'readContentContext'>) => Binding | Unavailable<Reason> | null;
}>): (Binding | Unavailable<Reason>) & Readonly<{ refresh: () => void }> {
    const address = React.useMemo(() => normalizeSessionAddress(input.serverId, input.sessionId), [input.serverId, input.sessionId]);
    const resolution = useServerCredentialAccountScopeResolution(address?.serverId);
    const { refreshNamespace } = input;
    const lifetime = React.useMemo(() => ({ address, resolution, observe: input.observe, refreshNamespace }),
        [address, resolution, input.observe, refreshNamespace]);
    const sync = getSyncSingleton();
    // The exact Session's retained, current record authority (held by any record reader already on
    // screen) starts an observation without hydrating the Session again; `read` only adds last-known
    // content. Re-hydrating here could fail transiently and leave a just-demanded observer dead.
    const retained = address ? sync.readSessionSystemRecordObservation(address) : null;
    const retainedAllowed = retained && (resolution.kind === 'resolving'
        || (resolution.kind === 'bound' && resolution.scope.accountId === retained.repository.scope.accountId));
    const retainedBinding = retainedAllowed ? input.read?.(retained) : null;
    const [retry, setRetry] = React.useState(0);
    const [observed, setObserved] = React.useState<Readonly<{
        lifetime: typeof lifetime;
        binding: Binding | Unavailable<Reason>;
        isCurrent: () => boolean;
        refreshRecords?: () => void;
    }> | null>(null);
    React.useEffect(() => {
        if (!address || (resolution.kind !== 'bound' && !retainedAllowed)
            || (!input.enabled && !(input.projectRetained && retainedAllowed))) return;
        let stopped = false;
        let unsubscribe: (() => void) | undefined;
        const publish = (binding: Binding | Unavailable<Reason>, isCurrent = () => !stopped, refreshRecords?: () => void) => {
            if (!stopped) setObserved({ lifetime, binding, isCurrent, refreshRecords });
        };
        const start = (runtime: Pick<SessionSystemRecordObservationBase, 'repository' | 'readCapabilities' | 'readContentContext' | 'isCurrent'>
            & Readonly<{ scope: SessionSystemRecordObservationBase['repository']['scope'] }>) => {
            if (stopped) return;
            if ((resolution.kind === 'bound' && runtime.scope.accountId !== resolution.scope.accountId) || !runtime.isCurrent()) {
                publish({ status: 'unavailable', reason: 'forbidden' });
                return;
            }
            const readCapabilities = runtime.readCapabilities;
            const capabilities = readCapabilities();
            if (!capabilities?.readTranscript) { publish({ status: 'unavailable', reason: 'forbidden' }); return; }
            unsubscribe = input.observe({
                session: address, repository: runtime.repository,
                readCapabilities, readContentContext: runtime.readContentContext,
                isCurrent: () => !stopped && runtime.isCurrent(),
                demanded: input.enabled,
                onChange: binding => publish(binding, runtime.isCurrent, () => runtime.repository.invalidate(address, undefined, { force: true, namespace: refreshNamespace })),
            });
        };
        if (retainedAllowed && retained) start(retained);
        else void sync.withSessionSystemRecordRuntime(address, async runtime => start({
            scope: runtime.scope, repository: runtime.repository, readCapabilities: () => runtime.readSession()?.access?.capabilities ?? null,
            readContentContext: runtime.readContentContext, isCurrent: runtime.isCurrent,
        }), { forceSessionRefresh: retry > 0, fresh: retry > 0 }).then(result => {
            if (result.status !== 'ok') publish({ status: 'unavailable', reason: result.status });
        }).catch(error => publish({ status: 'unavailable', reason: projectSessionSystemRecordFetchFailure(error).status }));
        return () => { stopped = true; unsubscribe?.(); };
    // The retained wrapper is selected by address/lifetime, not by its object identity.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [address, input.enabled, input.projectRetained, input.observe, lifetime, resolution, retry]);
    const observedRef = React.useRef(observed);
    observedRef.current = observed;
    const refresh = React.useCallback(() => {
        const current = observedRef.current;
        if (current?.lifetime === lifetime && current.isCurrent() && current.binding.status === 'ready' && current.refreshRecords) current.refreshRecords();
        else { setObserved(null); setRetry(value => value + 1); }
    }, [lifetime]);
    const binding: Binding | Unavailable<Reason> = !address
        ? { status: 'unavailable', reason: 'invalid_address' }
        : resolution.kind !== 'bound'
            ? resolution.kind === 'resolving' ? retainedBinding ?? input.loading : { status: 'unavailable', reason: resolution.kind }
            : observed?.lifetime !== lifetime
                ? retainedBinding ?? input.loading
                : !observed.isCurrent() ? { status: 'unavailable', reason: 'forbidden' } : observed.binding;
    const ready = binding.status === 'ready' ? binding : null;
    const reason = binding.status === 'unavailable' ? binding.reason : 'forbidden';
    return React.useMemo(() => ready ? { ...ready, refresh } : { status: 'unavailable' as const, reason, refresh }, [ready, reason, refresh]);
}

type BoardFact = number | boolean;
type BoardFactBinding<T extends BoardFact> = Readonly<{ status: 'ready'; value: T | null }>;
type BoardFactInput = Readonly<{ serverId: string | null; sessionId: string; enabled: boolean }>;
const BOARD_LAYOUT_ADDRESS: HostSessionSystemRecordAddress = { owner: 'host', namespace: 'surface', kind: 'layout.v1', localId: 'layout' };
const BOARD_LAYOUT_QUERY = { type: 'read' as const, address: BOARD_LAYOUT_ADDRESS };
const BOARD_FACT_UNKNOWN = { status: 'ready' as const, value: null };
/** Opened numbers live as long as the repository keeps the record they came from. */
const placedItemCounts = new WeakMap<SessionSystemRecordStored, number>();

/** The shared layout record says what is on the Board; stored items also include conversation-only views. */
function createBoardFact<T extends BoardFact>(select: (count: number) => T) {
    type Base = Pick<SessionSystemRecordObservationBase, 'session' | 'repository' | 'isCurrent' | 'readCapabilities'>;
    /** Null is not known; undefined is a record still to open. */
    const readHeld = (options: Base): T | null | undefined => {
        if (!options.isCurrent() || !options.readCapabilities()?.readTranscript) return null;
        const { data, lastError } = options.repository.getSnapshot(options.session, BOARD_LAYOUT_QUERY);
        if (!data) return lastError?.status === 'not_found' ? select(0) : null;
        const count = placedItemCounts.get(data);
        return count === undefined ? undefined : select(count);
    };
    return {
        read: (options: Base): BoardFactBinding<T> => ({ status: 'ready', value: readHeld(options) ?? null }),
        observe: (options: SessionSystemRecordObservationOptions<BoardFactBinding<T>>) => {
            let revision = 0;
            let published: T | null | undefined;
            const publish = (value: T | null) => {
                if (value === published) return;
                published = value;
                options.onChange({ status: 'ready', value });
            };
            const changed = () => {
                const observed = ++revision;
                const held = readHeld(options);
                if (held !== undefined) { publish(held); return; }
                const record = options.repository.getSnapshot(options.session, BOARD_LAYOUT_QUERY).data!;
                void openSessionSystemRecord({ record, address: BOARD_LAYOUT_ADDRESS, context: options.readContentContext(), decode: value => {
                    const parsed = SessionBoardLayoutV1StoredSchema.safeParse(value);
                    return parsed.success ? { status: 'ready', value: parsed.data } : { status: 'malformed' };
                } }).then(opened => {
                    if (opened.status === 'ready') placedItemCounts.set(record, countSessionBoardPlacedItemsV1(opened.value ?? null));
                    if (observed === revision) publish(readHeld(options) ?? null);
                });
            };
            const release = options.repository.subscribe(options.session, BOARD_LAYOUT_QUERY, changed);
            changed();
            return () => { revision++; release(); };
        },
    };
}
const boardItemCount = createBoardFact(count => count);
const boardHasItems = createBoardFact(count => count > 0);

function useBoardFact<T extends BoardFact>(input: BoardFactInput, fact: ReturnType<typeof createBoardFact<T>>): T | null {
    // A count nobody shows has no address, so it reads nothing.
    const binding = useSessionSystemRecordBinding<BoardFactBinding<T>>({ ...input, sessionId: input.enabled ? input.sessionId : '', loading: BOARD_FACT_UNKNOWN, ...fact });
    return input.enabled && binding.status === 'ready' ? binding.value : null;
}

/** Widgets placed on the Session's Board; null while unknown, locked or not permitted. */
export function useSessionBoardItemCount(input: BoardFactInput): number | null {
    return useBoardFact(input, boardItemCount);
}

/** Positive-to-positive updates leave rail placement consumers untouched. */
export function useSessionBoardHasItems(input: BoardFactInput): boolean | null {
    return useBoardFact(input, boardHasItems);
}

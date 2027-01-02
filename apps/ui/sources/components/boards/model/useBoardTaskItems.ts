import * as React from 'react';
import { acquirePluginUiExecutableConsumerDemand } from '@/components/plugins/reactNative/clientExecutableConsumerDemand';
import { buildWorkBoardItemKeyV1, type BoardItemRefV1 } from '@happier-dev/protocol/boards/workBoardV1';
import { useAppShellPluginUiProjection } from '@/components/appShell/plugins/AppShellPluginUiProjection';
import {
    getInstalledPluginUiClientExecutableComposition,
    resolvePluginUiClientWorkItemsRegistration,
} from '@/components/plugins/reactNative/clientExecutableContributions';
import { areServerProfileIdentifiersEquivalent } from '@/sync/domains/server/serverProfiles';
import { resolvePluginUiClientExecutablePlatform } from '@/sync/domains/plugins/ui/projection';
import { areServerAccountScopesEqual, type ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { readBoardTaskItems, subscribeBoardTaskItems, type BoardTaskItems, type BoardTaskSource } from './boardTaskItems';

const EMPTY: BoardTaskItems = Object.freeze({ refs: [], linkedRefs: [], items: new Map(), complete: true, settled: true });
const NO_SOURCES: Readonly<Record<string, BoardTaskSource>> = Object.freeze({});
export const BoardTaskRefreshContext = React.createContext<(() => void) | undefined>(undefined);

/** Visit-local reads of the plugin's live owner, retired with the Account and exact registrations. */
export function useBoardTaskItems(serverId: string | null, refs: readonly BoardItemRefV1[],
    filtered: readonly BoardItemRefV1[] | null | undefined, enabled = true, includeNativeTaskFacts?: true, sessionId?: string,
    snapshotAccount?: ServerAccountScopeLifetime): BoardTaskItems {
    const refreshCurrent = React.useRef<(() => Promise<void>) | null>(null);
    const refreshItems = React.useCallback(() => { void refreshCurrent.current?.(); }, []);
    const projection = useAppShellPluginUiProjection(view => ({ accountLifetime: view.accountLifetime,
        interactionEnabled: view.interactionEnabled, sources: view.pluginUiProjection?.workItemsById ?? NO_SOURCES }), enabled);
    const platform = resolvePluginUiClientExecutablePlatform();
    const composition = getInstalledPluginUiClientExecutableComposition();
    const sources = projection.sources;
    const demanded = enabled && serverId !== null && (refs.some(ref => ref.kind === 'task')
        || filtered !== undefined && Object.keys(sources).length > 0);
    React.useEffect(() => {
        const lifetime = projection.accountLifetime;
        if (!demanded || !lifetime?.isCurrent()) return;
        const release = Object.values(sources).map(source => acquirePluginUiExecutableConsumerDemand(
            lifetime.scope, 'workItems', source.id));
        return () => { for (const dispose of release) dispose(); };
    }, [demanded, projection.accountLifetime, sources]);
    const subscribe = React.useCallback((listener: () => void) => demanded ? composition.subscribe(listener) : () => {}, [composition, demanded]);
    const revision = React.useSyncExternalStore(subscribe, composition.revision, composition.revision);
    // The registry revision moves for every plugin; this visit re-reads only when its own sources' registrations change.
    const previousRegistrations = React.useRef<readonly unknown[]>([]);
    const registrations = React.useMemo(() => {
        void revision;
        const next = Object.values(sources).map(source => resolvePluginUiClientWorkItemsRegistration({ source, platform })?.registration ?? null);
        const previous = previousRegistrations.current;
        if (next.length === previous.length && next.every((registration, index) => registration === previous[index])) return previous;
        previousRegistrations.current = next;
        return next;
    }, [platform, revision, sources]);
    const selectionKey = JSON.stringify([refs.filter(ref => ref.kind === 'task').map(buildWorkBoardItemKeyV1),
        (filtered ?? []).filter(ref => ref.kind === 'session').map(buildWorkBoardItemKeyV1)]);
    const accountLifetime = projection.accountLifetime;
    const unavailable = !projection.interactionEnabled || !accountLifetime?.isCurrent()
        || (snapshotAccount !== undefined && (!snapshotAccount.isCurrent()
            || !areServerAccountScopesEqual(accountLifetime.scope, snapshotAccount.scope)));
    const scope = React.useMemo(() => ({}), [accountLifetime, demanded, includeNativeTaskFacts, sessionId,
        platform, registrations, serverId, sources, unavailable]);
    const sessions = React.useMemo(() => (filtered ?? []).flatMap(ref => ref.kind === 'session' && serverId !== null
        && areServerProfileIdentifiersEquivalent(ref.qualifiedId.serverId, serverId)
        ? [{ serverId: ref.qualifiedId.serverId, sessionId: ref.qualifiedId.id }] : []), [selectionKey, serverId]);
    const unanswered = React.useMemo((): BoardTaskItems => {
        const picked = refs.filter(ref => ref.kind === 'task');
        return { refs: picked, linkedRefs: [], items: unavailable ? new Map(picked.map(ref => [buildWorkBoardItemKeyV1(ref), null])) : EMPTY.items,
            complete: false, settled: unavailable && snapshotAccount === undefined,
            ...(includeNativeTaskFacts ? { nativeTasksRead: unavailable ? 'failed' : 'loading' } : {}) };
    }, [selectionKey, unavailable, includeNativeTaskFacts, snapshotAccount]);
    const [state, setState] = React.useState({ scope, selectionKey, sessions, value: unanswered, replacing: false });
    const selectionChanged = state.selectionKey !== selectionKey;
    if (state.scope !== scope || selectionChanged) {
        const replacing = demanded && !unavailable && state.scope === scope && (state.value.settled || state.replacing);
        let value = unanswered;
        if (replacing) {
            const previous = state.value;
            const requested = new Set(sessions.map(session => session.sessionId));
            const keepsAllSessions = state.sessions.every(session => requested.has(session.sessionId));
            const linkedRefs = previous.linkedRefs.filter(ref => {
                if (keepsAllSessions) return true;
                const item = previous.items.get(buildWorkBoardItemKeyV1(ref));
                return item?.linkedSessions.some(link => requested.has(link.sessionId)
                    && serverId !== null && areServerProfileIdentifiersEquivalent(link.serverId, serverId))
                    || requested.has(item?.task?.assigneeSessionId ?? '') || requested.has(item?.task?.savedJobLeadSessionId ?? '');
            });
            const refsByKey = new Map([...unanswered.refs, ...linkedRefs].map(ref => [buildWorkBoardItemKeyV1(ref), ref]));
            const items = new Map([...previous.items].filter(([key]) => refsByKey.has(key)));
            value = { ...unanswered, refs: [...refsByKey.values()], linkedRefs, items };
        }
        // Apply the intersection before rendering children, including on consecutive selection changes.
        setState({ scope, selectionKey, sessions, value, replacing });
    }
    React.useEffect(() => {
        if (!demanded || !serverId || !accountLifetime || unavailable) return;
        if (snapshotAccount && !Object.values(sources).some((source, index) =>
            registrations[index] && refs.some(ref => ref.kind === 'task' && ref.pluginId === source.pluginId))) return;
        const controller = new AbortController();
        const retirement = accountLifetime.onRetire(() => controller.abort());
        const input = { serverId, refs, sessions, sources: Object.values(sources),
            platform, signal: controller.signal, accountLifetime, includeNativeTaskFacts, sessionId };
        const publish = (value: BoardTaskItems) => {
            if (controller.signal.aborted || !accountLifetime.isCurrent()) return;
            setState(current => current.scope !== scope || current.selectionKey !== selectionKey
                || (current.replacing && !value.settled) ? current : { ...current, value, replacing: false });
        };
        if (snapshotAccount) {
            const ownerRetirement = snapshotAccount.onRetire(() => controller.abort());
            void readBoardTaskItems(input).then(publish, () => publish({ ...unanswered, settled: true }));
            return () => { controller.abort(); retirement.dispose(); ownerRetirement.dispose(); };
        }
        const subscription = subscribeBoardTaskItems(input, publish);
        refreshCurrent.current = subscription.refresh;
        return () => {
            if (refreshCurrent.current === subscription.refresh) refreshCurrent.current = null;
            controller.abort();
            retirement.dispose();
            subscription.stop();
        };
    }, [accountLifetime, demanded, includeNativeTaskFacts, platform, registrations, scope, selectionKey, serverId, sessionId, sessions, snapshotAccount, sources, unanswered, unavailable]);
    const value = !demanded ? EMPTY : state.scope === scope && !selectionChanged && !unavailable ? state.value : unanswered;
    return React.useMemo(() => demanded ? { ...value, refresh: refreshItems } : value, [demanded, refreshItems, value]);
}

import * as React from 'react';
import { useProjectCrewReferences } from '@/hooks/projects/useProjectCrewReferences';
import { useRoleCatalog } from '@/components/roles/catalog/useRoleCatalog';
import { useCrewMarkIds } from './crewMarks';
import { useMountedActionExecution } from '@/components/approvals/useMountedActionExecution';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { useActiveServerAccountScope } from '@/sync/domains/state/storage';
import { CREW_ARTIFACT_KIND_V1 } from '@happier-dev/protocol/artifacts/artifactKindV1';
import { isArtifactOnlyHomeAccountChange, subscribeHomeAccountChange } from '@/sync/runtime/orchestration/homeAccountChange';
import { createCrewEditorActions, isCrewGone, type CrewEditorActions, type CrewSummary } from './crewEditorActions';
import { useHomeAiLaunchProfileCatalog } from '@/sync/store/useAiLaunchProfiles';
import { crewRowTitle } from './crewRowPresentation';
import { useCrewLeadProblem } from './useCrewLeadProblem';
import { useStartCrewSession } from './useStartCrewSession';

export function useScopedCrewActions(home?: ServerAccountScopeLifetime | string | null, enabled = true) {
    const accountLifetime = typeof home === 'object' ? home ?? undefined : undefined;
    const serverId = typeof home === 'object' ? accountLifetime?.scope.serverId ?? null : home;
    const profileScope = useActiveServerAccountScope(serverId, enabled && home === undefined);
    const execution = useMountedActionExecution(enabled ? serverId ?? profileScope : null, {
        accountLifetime: accountLifetime === undefined || enabled ? accountLifetime : null,
    });
    const scope = serverId ? execution.binding?.scope ?? null : profileScope;
    const { execute } = execution;
    const api = React.useMemo(() => createCrewEditorActions((id, input, operation) => execute(id, input, operation)), [execute]);
    return { scope, api, ready: execution.ready, execute, binding: execution.binding };
}

type Page = Awaited<ReturnType<CrewEditorActions['list']>>;
type Catalog = Readonly<{
    items: readonly CrewSummary[];
    lockedArtifactIds?: readonly string[];
    cursor?: string;
    pending: boolean;
    failure?: Extract<Page, { ok: false }>;
}>;

const emptyCatalog: Catalog = { items: [], pending: true };
const NO_LOCKED_ARTIFACTS: readonly string[] = [];

export function useCrewCollection(api: CrewEditorActions, enabled: boolean) {
    const [loaded, setLoaded] = React.useState<{ api: CrewEditorActions; page: Catalog } | null>(null);
    const page = enabled && loaded?.api === api ? loaded.page : emptyCatalog;
    const [refreshVersion, refresh] = React.useReducer(current => current + 1, 0);
    React.useEffect(() => {
        if (!enabled) return;
        let active = true;
        setLoaded(previous => ({
            api, page: { ...(previous?.api === api ? previous.page : emptyCatalog), pending: true, failure: undefined },
        }));
        // Crews on screen stay there when reading them again fails.
        const settle = (result: Page) => {
            if (active) setLoaded(previous => ({ api, page: result.ok
                ? { items: result.value.items, lockedArtifactIds: result.value.lockedArtifactIds,
                    cursor: result.value.nextCursor ?? undefined, pending: false }
                : previous?.api === api && (previous.page.items.length > 0 || previous.page.lockedArtifactIds?.length) ? { ...previous.page, pending: false }
                    : { items: [], pending: false, failure: result } }));
        };
        void api.list().then(settle, error => settle({ ok: false, errorCode: 'action_failed', error: String(error) }));
        return () => { active = false; };
    }, [api, enabled, refreshVersion]);
    const more = async () => {
        if (page.pending || !page.cursor) return;
        const loading = { api, page: { ...page, pending: true, failure: undefined } };
        setLoaded(current => current === loaded ? loading : current);
        const complete = (next: Catalog) => setLoaded(current => current === loading ? { api, page: next } : current);
        try {
            const result = await api.list({ cursor: page.cursor });
            complete(result.ok ? { items: [...page.items, ...result.value.items],
                lockedArtifactIds: [...(page.lockedArtifactIds ?? []), ...(result.value.lockedArtifactIds ?? [])],
                cursor: result.value.nextCursor ?? undefined, pending: false }
                : { ...page, pending: false, failure: result });
        } catch (error) {
            complete({ ...page, pending: false, failure: { ok: false, errorCode: 'action_failed', error: String(error) } });
        }
    };
    return { ...page, refresh, more };
}

type CrewChangeBinding = Pick<NonNullable<ReturnType<typeof useScopedCrewActions>['binding']>, 'scope' | 'isCurrent'>;

/** Re-reads when a Crew of this Home changed elsewhere: another device, an agent, or Publish on this page. */
export function useCrewChanges({ binding, ready }: Readonly<{ binding: CrewChangeBinding | null; ready: boolean }>, refresh: () => void, crewId?: string | null) {
    React.useEffect(() => {
        if (!binding || !ready) return;
        return subscribeHomeAccountChange(event => {
            if (!binding.isCurrent()) return;
            if (crewId != null && isArtifactOnlyHomeAccountChange(event) && event.entityIds?.length
                && !event.entityIds.includes(crewId)) return;
            refresh();
        }, {
            serverIds: [binding.scope.serverId], artifactKinds: [CREW_ARTIFACT_KIND_V1],
            includeCatchUpPending: 'recovery', reconnect: 'refresh',
        });
    }, [binding, crewId, ready, refresh]);
}

export function useCrewCatalog({ api, ready, binding, execute }: ReturnType<typeof useScopedCrewActions>, serverId?: string) {
    const start = useStartCrewSession({ binding, execute });
    const roles = useRoleCatalog(serverId, binding ?? undefined, !serverId || binding !== null);
    const presets = useHomeAiLaunchProfileCatalog(binding?.scope ?? null);
    const collection = useCrewCollection(api, ready);
    const locked = useProjectCrewReferences(binding?.scope ?? null, collection.lockedArtifactIds ?? NO_LOCKED_ARTIFACTS);
    useCrewChanges({ binding, ready }, collection.refresh);
    const roleById = React.useMemo(() => new Map(roles.entries.map(role => [role.roleId, role])), [roles.entries]);
    const rowTitle = React.useCallback((mark: CrewSummary['marks'][number]) =>
        crewRowTitle(mark, mark.roleId ? roleById.get(mark.roleId) : undefined, roles.status), [roleById, roles.status]);
    return { ...collection, locked, serverId, binding, start, markId: useCrewMarkIds(roles.entries, presets.profiles), rowTitle,
        leadProblem: useCrewLeadProblem(presets, roles) };
}
export const CrewCollectionContext = React.createContext<ReturnType<typeof useCrewCatalog> | null>(null);
export const useCrewSettingsCollection = () => React.useContext(CrewCollectionContext);

export function useCrewDetail(
    api: Pick<CrewEditorActions, 'get'>,
    crewId: string | null,
    enabled: boolean,
    binding: CrewChangeBinding | null = null,
) {
    type Result = Awaited<ReturnType<CrewEditorActions['get']>>;
    type Readable = Extract<Result, { ok: true }>;
    const [opened, setOpened] = React.useState<{
        api: typeof api; crewId: string; result: Result; lastReadable?: Readable;
    } | null>(null);
    const [readVersion, retry] = React.useReducer(value => value + 1, 0);
    useCrewChanges({ binding, ready: enabled && crewId !== null }, retry, crewId);
    React.useEffect(() => {
        if (crewId === null || !enabled) return;
        let active = true;
        const retain = (previous: typeof opened) => previous?.api === api && previous.crewId === crewId
            && (previous.result.ok || previous.lastReadable) ? previous : null;
        const settle = (result: Result) => {
            if (!active) return;
            setOpened(previous => {
                const current = retain(previous);
                if (result.ok || isCrewGone(result) || result.errorCode === 'team_authentication_required') return { api, crewId, result };
                const unreadable = result.errorCode === 'recipient_key_unavailable' || result.errorCode === 'content_unavailable'
                    || result.errorCode === 'crew_content_unavailable'
                    || (result.errorCode === 'artifact_content_unavailable' && result.failureCause?.httpStatus !== 503);
                if (unreadable) {
                    const lastReadable = current?.result.ok ? current.result : current?.lastReadable;
                    // Keep the draft mounted while the read refusal replaces the editor.
                    return { api, crewId, result, ...(lastReadable ? { lastReadable } : {}) };
                }
                // Failed refreshes keep the last view, including a refusal the Home has yet to clear.
                return current ?? { api, crewId, result };
            });
        };
        setOpened(retain);
        void api.get(crewId).then(settle, error => settle({ ok: false, errorCode: 'action_failed', error: String(error) }));
        return () => { active = false; };
    }, [api, crewId, enabled, readVersion]);
    const current = enabled && opened?.api === api && opened.crewId === crewId ? opened : null;
    return { result: current?.result ?? null, lastReadable: current?.lastReadable, retry };
}

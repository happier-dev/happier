import * as React from 'react';
import { ArtifactAccessGrantsListResponseV1Schema } from '@happier-dev/protocol/artifacts/artifactAccessV1';
import { workflowDefinitionArtifactSharingAdapterV1 } from '@happier-dev/protocol/artifacts/artifactSharingV1';
import type { TeamSummaryV1 } from '@happier-dev/protocol/teams';
import { listWorkflowRunTeamIdsV1, resolveWorkflowRunVisibleTeamV1 } from '@happier-dev/protocol/workflows';
import { useActiveServerAccountScopeLifetime } from '@/sync/domains/state/storage';
import type { ScopedSnapshotError } from '@/sync/domains/scope/scopedSnapshotFacts';
import type { ActiveServerAccountScopeLifetime } from '@/sync/domains/scope/activeServerAccountScope';
import { callWorkflowAction } from '@/sync/domains/workflows/callWorkflowAction';
import { createTeamAddress } from '@/sync/domains/teams/teamAddress';
import { observeTeam, refreshTeam } from '@/sync/engine/teams/teamsDirectoryEngine';
import { getTeamSnapshot, subscribeTeamsSnapshots } from '@/sync/store/teams/teamsSnapshots';
import { isArtifactWakeAwaitingClassifiedFeed, readHomeAccountReadRevision, subscribeHomeAccountChange } from '@/sync/runtime/orchestration/homeAccountChange';
import { createScopedResolutionSingleFlight } from '@/sync/runtime/orchestration/serverScopedRpc/scopedResolutionSingleFlight';
import { useWorkflowAccountLifetime } from '../workflowAccountScope';

type GrantedTeam = Readonly<{ id: string; name: string | null; sessionCreationPolicy: TeamSummaryV1['policy']['sessionCreationPolicy'] }>;
type TeamReadFailure = Readonly<{ teamId: string; error: ScopedSnapshotError | null }>;
const EMPTY_TEAMS: readonly GrantedTeam[] = Object.freeze([]);
const ARTIFACT_KINDS = [workflowDefinitionArtifactSharingAdapterV1.kind];
const grantReads = createScopedResolutionSingleFlight<Readonly<{ teamIds: readonly string[]; shared: boolean }>>();

/** The Workflow's owner and grants nominate Teams; the existing Team reader decides which are viewable. */
export function useWorkflowRunVisibility(sourceArtifactId: string | null | undefined, custody?: Readonly<{
    selectedTeamId?: string;
    onChange?: (teamId: string) => void;
}>) {
    const onChangeRef = React.useRef(custody?.onChange);
    onChangeRef.current = custody?.onChange;
    const activeLifetime = useActiveServerAccountScopeLifetime();
    const addressedLifetime = useWorkflowAccountLifetime();
    const lifetime = addressedLifetime === undefined ? activeLifetime : addressedLifetime;
    const scope = lifetime?.scope ?? null;
    const identity = JSON.stringify([scope?.serverId, scope?.accountId, sourceArtifactId]);
    const [reload, refresh] = React.useReducer(
        (_previous: Readonly<{ kind: 'push' | 'retry'; revision: number }> | null, next: Readonly<{ kind: 'push' | 'retry'; revision: number }>) => next,
        null,
    );
    const retry = React.useCallback(() => {
        if (lifetime?.isCurrent()) refresh({ kind: 'retry', revision: readHomeAccountReadRevision(lifetime.scope.serverId) });
    }, [lifetime]);
    const [state, setState] = React.useState<Readonly<{
        identity: string; status: 'ready' | 'loading' | 'failed'; teams: readonly GrantedTeam[]; shared?: boolean; selectedTeamId?: string;
        lifetime: ActiveServerAccountScopeLifetime | null;
        error?: unknown;
        teamFailures?: readonly TeamReadFailure[];
    }>>({ identity, lifetime, status: sourceArtifactId ? 'loading' : 'ready', teams: EMPTY_TEAMS });
    React.useEffect(() => {
        if (!sourceArtifactId || !lifetime?.isCurrent()) return;
        const unsubscribe = subscribeHomeAccountChange((event) => {
            if (!lifetime.isCurrent() || isArtifactWakeAwaitingClassifiedFeed(event)
                || !event.changeKinds?.includes('artifact') || !event.entityIds?.includes(sourceArtifactId)) return;
            refresh({ kind: 'push', revision: readHomeAccountReadRevision(lifetime.scope.serverId) });
        }, { serverIds: [lifetime.scope.serverId], artifactKinds: ARTIFACT_KINDS });
        const retirement = lifetime.onRetire(unsubscribe);
        return () => { unsubscribe(); retirement.dispose(); };
    }, [lifetime, sourceArtifactId]);
    React.useEffect(() => {
        if (!sourceArtifactId) {
            setState({ identity, lifetime, status: 'ready', teams: EMPTY_TEAMS });
            return;
        }
        if (!lifetime) {
            setState({ identity, lifetime, status: 'failed', teams: EMPTY_TEAMS });
            return;
        }
        const abort = new AbortController();
        const retirement = lifetime.onRetire(() => abort.abort());
        const releases: Array<() => void> = [];
        setState(current => current.identity === identity && current.lifetime === lifetime
            ? { ...current, status: 'loading', error: undefined, teamFailures: undefined }
            : { identity, lifetime, status: 'loading', teams: EMPTY_TEAMS });
        const revision = reload?.revision ?? readHomeAccountReadRevision(lifetime.scope.serverId);
        // The trigger section and Run review can be mounted for the same Workflow.
        // They borrow one pending Action read for the same Account and wake.
        void grantReads.run(JSON.stringify([sourceArtifactId, revision]), signal => callWorkflowAction({
            actionId: 'artifact.access.grants.list', input: { artifactId: sourceArtifactId },
            accountLifetime: lifetime,
            parseResult: (value) => {
                const grants = ArtifactAccessGrantsListResponseV1Schema.parse(value);
                if (grants.artifactId !== sourceArtifactId) throw new Error('artifact_access_source_mismatch');
                const teamIds = listWorkflowRunTeamIdsV1(grants);
                return { teamIds, shared: grants.access !== 'owner' || teamIds.length > 0 };
            }, signal,
        }), { scope: lifetime, signal: abort.signal, fresh: reload?.kind === 'retry' }).then((grants) => {
            if (abort.signal.aborted || !lifetime.isCurrent()) return;
            const addresses = grants.teamIds.map((teamId) => createTeamAddress(lifetime.scope.serverId, teamId)!);
            const project = () => {
                if (abort.signal.aborted || !lifetime.isCurrent()) return;
                const teams: GrantedTeam[] = [];
                const failures: TeamReadFailure[] = [];
                let loading = false;
                for (const address of addresses) {
                    const snapshot = getTeamSnapshot(lifetime.scope, address);
                    if (snapshot?.status === 'error') {
                        if (snapshot.error?.code !== 'team_not_found') {
                            failures.push({ teamId: address.teamId, error: snapshot.error });
                        }
                        continue;
                    }
                    if (snapshot?.status !== 'ready' || snapshot.stale || !snapshot.data) { loading = true; continue; }
                    teams.push({ id: address.teamId, name: snapshot.data.name, sessionCreationPolicy: snapshot.data.policy.sessionCreationPolicy });
                }
                const status = loading ? 'loading' : failures.length > 0 ? 'failed' : 'ready';
                setState((current) => {
                    if (current.identity !== identity || current.lifetime !== lifetime) return current;
                    const readyTeams = loading ? current.teams : teams;
                    const sameTeams = current.teams.length === readyTeams.length && current.teams.every((team, index) => {
                        const next = readyTeams[index];
                        return team.id === next.id && team.name === next.name && team.sessionCreationPolicy === next.sessionCreationPolicy;
                    });
                    const sameFailures = (current.teamFailures?.length ?? 0) === failures.length && failures.every((failure, index) => {
                        const previous = current.teamFailures?.[index];
                        return previous?.teamId === failure.teamId && previous.error === failure.error;
                    });
                    if (current.status === status && current.shared === grants.shared && sameTeams && sameFailures) return current;
                    const defaultTeam = status === 'ready' ? resolveWorkflowRunVisibleTeamV1(readyTeams.map(team => team.id)) : null;
                    // A singleton already shown in this review is an audience choice too.
                    const selectedTeamId = current.selectedTeamId ?? (defaultTeam?.ok ? defaultTeam.visibleTeamId ?? undefined : undefined);
                    return { identity, lifetime, status, teams: sameTeams ? current.teams : readyTeams, shared: grants.shared, selectedTeamId,
                        teamFailures: sameFailures ? current.teamFailures : failures };
                });
            };
            releases.push(subscribeTeamsSnapshots(project, { scopes: [lifetime.scope], slices: ['team'] }));
            for (const address of addresses) releases.push(observeTeam(lifetime.scope, address));
            if (reload?.kind === 'retry') for (const address of addresses) void refreshTeam(lifetime.scope, address);
            project();
        }, (error: unknown) => {
            if (!abort.signal.aborted && lifetime.isCurrent()) {
                setState(current => current.identity === identity && current.lifetime === lifetime
                    ? { ...current, status: 'failed', error }
                    : current);
            }
        });
        return () => { abort.abort(); releases.forEach((release) => release()); retirement.dispose(); };
    }, [reload, identity, lifetime, sourceArtifactId]);
    const onChange = React.useCallback((selectedTeamId: string) => {
        if (!lifetime?.isCurrent()) return;
        const isOffered = (current: typeof state) => current.identity === identity && current.lifetime === lifetime
            && (current.status === 'ready' || (current.status === 'failed' && !!current.teamFailures?.length))
            && current.teams.some(team => team.id === selectedTeamId);
        if (onChangeRef.current) {
            if (isOffered(state)) onChangeRef.current(selectedTeamId);
            return;
        }
        setState((current) => isOffered(current) ? { ...current, selectedTeamId } : current);
    }, [identity, lifetime, state]);
    const current = state.identity === identity && state.lifetime === lifetime ? state : {
        status: sourceArtifactId ? 'loading' as const : 'ready' as const, teams: EMPTY_TEAMS, shared: false, selectedTeamId: undefined, error: undefined, teamFailures: undefined,
    };
    const selectedTeamId = custody?.selectedTeamId ?? current.selectedTeamId;
    // An incomplete set cannot supply a default, but an explicitly admitted Team can stand on its own.
    const resolution = current.status === 'ready' || (current.status === 'failed' && current.teamFailures?.length && selectedTeamId !== undefined)
        ? resolveWorkflowRunVisibleTeamV1(current.teams.map(team => team.id), selectedTeamId) : null;
    const status = resolution?.ok ? 'ready' : current.status;
    const teamFailure = status === 'failed'
        ? current.teamFailures?.find(failure => failure.teamId === selectedTeamId) ?? current.teamFailures?.[0]
        : undefined;
    const selectionUnavailable = current.status === 'ready' && selectedTeamId !== undefined && !resolution?.ok;
    return { status, teams: current.teams, shared: current.shared === true, error: current.error,
        resolution, teamFailure, selectionUnavailable, onChange, retry };
}

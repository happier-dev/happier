import * as React from 'react';
import { buildBackendTargetKeyV2 } from '@happier-dev/protocol/backends/targets/backendTargetRefV2';
import { prepareSessionSpawnStartV1, readSessionStartSetupConnectedAccountsV1, type SessionStartDocumentsV1 } from '@happier-dev/protocol/sessions/creation/projectSessionSpawnStartV1';
import type { SessionSpawnNewActionAuthoringInputV2 } from '@happier-dev/protocol/sessions/creation/sessionSpawnNewInputV2';
import type { AgentExecutionTargetV1 } from '@happier-dev/protocol/agents/executionTargetV1';
import type { TeamCredentialResourceCatalogEntryV1 } from '@happier-dev/protocol/teams';

import { useConnectedMetadataCatalog, selectConnectedMetadataLabels } from '@/hooks/server/connectedServices/useConnectedMetadataCatalog';
import { useOpenedTeamCredentialDisplayNames } from '@/components/settings/teams/credentials/teamCredentialPrivateLabels';
import { useTeamsDirectory } from '@/hooks/teams/useTeamsDirectory';
import { useProviderCatalogSelection } from '@/sync/store/useProviderCatalog';
import type { ProviderCatalogSnapshot } from '@/sync/store/settings/providerCatalogSnapshot';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { captureLazyActionAccountContext, type LazyActionAccountContext } from '@/sync/ops/actions/actionAccountContext';
import { readSessionStartConnectedServiceFactsInContext } from '@/sync/ops/actions/readSessionStartConnectedServiceFacts';
import { discoverEntitledTeamCredentialResources } from '@/sync/ops/teams/teamCredentialOperations';
import { resolveSessionStartPreview } from '@/components/sessions/new/resolveSessionStartPreview';

type Prepared = Extract<ReturnType<typeof prepareSessionSpawnStartV1>, { ok: true }>;
type StartInput = Pick<SessionSpawnNewActionAuthoringInputV2, 'modelSelection' | 'connectedServices' | 'teamCredentialBindings' | 'configuration'>;
type PreviewRow = Readonly<{
    id: string;
    target: AgentExecutionTargetV1;
    agentName: string;
    computer: Readonly<{ id: string; name: string | null }> | null;
}> & (Readonly<{ input: StartInput }>
    | Readonly<{ documents: SessionStartDocumentsV1; prepared: Prepared }>);
const providerCatalogData = (snapshot: ProviderCatalogSnapshot | null) => snapshot?.data ?? null;

async function readRowStart(row: PreviewRow, account: LazyActionAccountContext, scope: ServerAccountScope, signal: AbortSignal) {
    if (!row.computer) return null;
    const execution = { machineId: row.computer.id };
    const resources: TeamCredentialResourceCatalogEntryV1[] = [];
    let input: StartInput;
    if ('input' in row) {
        input = row.input;
    } else {
        const choices = readSessionStartSetupConnectedAccountsV1({}, row.documents);
        const setup = choices && await readSessionStartConnectedServiceFactsInContext(account, choices, row.target, execution, { signal });
        const routing = { target: row.target, key: buildBackendTargetKeyV2(row.target) };
        const completed = row.prepared.complete({ selectedTarget: routing, accountTarget: routing, setupConnectedServiceFacts: setup });
        if (!completed.ok) return null;
        input = completed.input;
        resources.push(...(setup?.resources ?? []));
    }
    const model = input.modelSelection?.ref;
    const intent = input.teamCredentialBindings?.find(binding => binding.slot.kind === 'provider_model');
    const teamModel = model && 'source' in model && model.source === 'team_resource' ? model : undefined;
    const resourceId = teamModel?.resourceId ?? intent?.resourceId;
    if (resourceId && !resources.some(resource => resource.id === resourceId)) {
        const outcome = await discoverEntitledTeamCredentialResources({
            scope, teamIds: teamModel?.teamId ? [teamModel.teamId] : [], resourceIds: [resourceId], executionMachineId: execution.machineId,
            shouldContinue: account.accountLifetime.isCurrent, signal,
        });
        if (outcome.kind === 'succeeded') resources.push(...outcome.value.resources);
    }
    return { input, resources };
}

export function useSessionStartPreviews(scope: ServerAccountScope | null, rows: readonly PreviewRow[]) {
    const serverId = scope?.serverId;
    const accountId = scope?.accountId;
    const captured = React.useMemo(() => serverId && accountId ? { serverId, accountId } : null, [serverId, accountId]);
    const [snapshot, setSnapshot] = React.useState<Readonly<{
        scope: ServerAccountScope; rows: readonly PreviewRow[];
        starts: ReadonlyMap<string, Awaited<ReturnType<typeof readRowStart>>>;
    }> | null>(null);
    React.useEffect(() => {
        if (!captured || !serverId || !rows.some(row => row.computer !== null)) return;
        const abort = new AbortController();
        const signal = abort.signal;
        void (async () => {
            const account = await captureLazyActionAccountContext(serverId, signal, undefined, captured);
            try {
                const results = await Promise.all(rows.map(async row => {
                    const value = await readRowStart(row, account, captured, signal).catch(() => null);
                    return [row.id, value] as const;
                }));
                if (!signal.aborted && account.accountLifetime.isCurrent()) {
                    setSnapshot({ scope: captured, rows, starts: new Map(results) });
                }
            } finally { account.dispose(); }
        })().catch(() => {});
        return () => abort.abort();
    }, [rows, captured, serverId]);
    const starts = snapshot?.rows === rows && snapshot.scope === captured ? snapshot.starts : null;
    const resources = React.useMemo(() => {
        const rows = new Map<string, TeamCredentialResourceCatalogEntryV1>();
        for (const start of starts?.values() ?? []) {
            for (const resource of start?.resources ?? []) rows.set(resource.id, resource);
        }
        return Array.from(rows.values());
    }, [starts]);
    const serverIds = React.useMemo(() => serverId ? [serverId] : [], [serverId]);
    const needsTeamNames = resources.some(resource => resource.teamId !== null && resource.sourcePresentation?.kind === 'provider');
    const teams = useTeamsDirectory({ serverIds, enabled: needsTeamNames, requireComplete: true });
    const keyNames = useOpenedTeamCredentialDisplayNames({ scope: captured, resources, enabled: needsTeamNames });
    const hasConnectedLabel = [...(starts?.values() ?? [])].some(start =>
        Object.values(start?.input.connectedServices?.bindingsByServiceId ?? {}).some(binding =>
            binding.source === 'connected'));
    const connectedLabels = useConnectedMetadataCatalog(captured, selectConnectedMetadataLabels, { enabled: hasConnectedLabel });
    const providerCatalog = useProviderCatalogSelection(providerCatalogData, starts ? captured : null, { enabled: starts !== null });
    return React.useMemo(() => new Map(rows.map(row => {
        const start = starts?.get(row.id);
        const input = start?.input ?? ('input' in row ? row.input : undefined);
        const preview = resolveSessionStartPreview({
            ...row,
            start: input ? {
                input,
                resources: start?.resources,
                keyName: id => keyNames[id] ?? null,
                teamName: id => teams.rows.find(({ team }) => team.id === id)?.team.name ?? null,
                connectionName: id => providerCatalog?.connections.find(connection => connection.id === id)?.displayName ?? null,
                connectedLabel: key => connectedLabels[key] ?? null,
            } : undefined,
        });
        return [row.id, { preview, input }];
    })), [rows, starts, keyNames, teams.rows, providerCatalog, connectedLabels]);
}

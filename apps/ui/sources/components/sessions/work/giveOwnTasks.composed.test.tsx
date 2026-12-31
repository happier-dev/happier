import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, expect, it } from 'vitest';
import { TaskResourcesListResponseV1Schema } from '@happier-dev/protocol/actions/internalTaskActions';
import { PluginProjectedActionV2Schema } from '@happier-dev/protocol/daemon/contributionRegistryProjection';
import { buildQualifiedPluginContributionKey } from '@happier-dev/protocol/plugins/contributionKey';
import { ingestPluginManifestV2 } from '@happier-dev/protocol/plugins/manifest';
import { RPC_METHODS } from '@happier-dev/protocol/rpc/methods';

import { renderScreen, standardCleanup } from '@/dev/testkit';
import { createMachineFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { createProviderSettingsAccountHarness, createProviderSettingsHarness, installProviderSettingsRpcBoundary } from '@/dev/testkit/harness/providerSettingsHarness';
import { PLUGIN_MANIFEST } from '../../../../../../packages/plugins/triage/src/manifest';

// The Home's HTTP and the two computers are the boundary. Everything the App decides in between is real.
const rpc = createProviderSettingsHarness({ machines: [] });
installProviderSettingsRpcBoundary(rpc);
const account = createProviderSettingsAccountHarness();
const { captureActiveServerAccountScopeLifetime } = await import('@/sync/domains/scope/activeServerAccountScope');
const { answerExternalActionAccountForHome } = await import('@/dev/testkit/harness/externalActionAccountHttpBoundary');
const { registerCurrentUiContextActionPort } = await import('@/components/appShell/currentUiContext/currentUiContextActionRuntime');
const { createCurrentUiContextVoiceToolPort } = await import('@/components/appShell/currentUiContext/currentUiContextVoiceToolPort');
const { SessionWorkSourcesProvider } = await import('./sessionWorkSources');
const { WorkStopsProvider } = await import('./workStops');
const { readWorkPieceKey } = await import('./workPieces');
const { useWorkPieceVerbs } = await import('./useWorkPieceVerbs');

import type { SessionWorkSources } from './sessionWorkSources';
import type { WorkPieceOutcome, WorkPieceVerbs } from './useWorkPieceVerbs';
import type { WorkPiece } from './workPieces';

const start = { pluginId: 'happier.triage', localId: 'sessions/start-entry-v1' };

afterEach(async () => {
    rpc.state.interceptors.delete(RPC_METHODS.DAEMON_MERGED_CONTRIBUTION_REGISTRY_PROJECTION_DESCRIBE);
    await standardCleanup();
    await account.reset();
});

it('starts the new agent on the computer that was chosen, from a page no Task page stands behind', async () => {
    await account.restore({ accountId: 'nora', machines: [], currentAccount: true, serverIdentityId: 'srv_give_own_tasks' });
    const lifetime = captureActiveServerAccountScopeLifetime()!;
    const { serverId } = lifetime.scope;
    account.home.answer(serverId, 'GET /v1/tasks', { body: { selectionApplied: true, ...TaskResourcesListResponseV1Schema.parse({ tasks: [{
        ownerAccountId: 'nora', taskId: 'codes', access: 'owner', encryptionMode: 'plain', encryptedDataKey: null, version: 3,
        content: { t: 'plain', v: { id: 'codes', title: 'Codes that run out', done: false, state: 'unstarted', createdAt: 1, updatedAt: 1 } } }] }) } });
    const asked: { target: unknown; input: unknown }[] = [];
    const boundary = await answerExternalActionAccountForHome(account.home, serverId, { actionId: 'action.invoke', tokenEpoch: 0,
        machineId: 'laptop', installationId: 'laptop-installation', additionalMachines: [{ machineId: 'studio', installationId: 'studio-installation' }],
        execute(input, context) {
            asked.push({ target: context.target, input });
            return { v: 1, type: 'linked', sessionId: 'new-session', disposition: 'created', delivery: 'accepted' };
        } });
    const ingested = ingestPluginManifestV2(PLUGIN_MANIFEST);
    if (!ingested.ok) throw new Error('Triage manifest must ingest');
    const declared = ingested.manifest.contributes.actions.find(({ id }) => id === start.localId)!;
    const declaration = PluginProjectedActionV2Schema.parse({ id: start.localId, pluginId: start.pluginId, title: 'Start', scopes: declared.scopes,
        surfaces: declared.surfaces, execution: { target: 'daemon' }, dangerLevel: declared.dangerLevel, confirmation: declared.confirmation,
        confirmationWhen: declared.confirmationWhen, occurrenceId: 'triage:current', available: true });
    rpc.intercept(RPC_METHODS.DAEMON_MERGED_CONTRIBUTION_REGISTRY_PROJECTION_DESCRIBE, () => ({ protocolVersion: 1, projection: {
        v: 2, generation: 1, actionsById: { [buildQualifiedPluginContributionKey(start)]: declaration } } }));
    await account.publishMachines(serverId, ['laptop', 'studio'].map(id => createMachineFixture({ id, activeAt: Date.now(), access: boundary.machine.access,
        installationId: `${id}-installation`, installationPublicKey: boundary.machine.installationPublicKey })));
    const unregister = registerCurrentUiContextActionPort((invocationSurface, hostAction) =>
        createCurrentUiContextVoiceToolPort({ invocationSurface, hostAction, readProjection: () => null, readNavigationBinding: () => null,
            reader: { readCurrentUiContext: () => null, resolveCurrentUiCommand: () => null, subscribe: () => () => {} } }));

    const address = { ownerAccountId: 'nora', taskId: 'codes' };
    const key = readWorkPieceKey({ kind: 'task', ...address });
    const piece = { key, title: 'Codes that run out', group: 'can_start', workerKeys: [] } as unknown as WorkPiece;
    const sources = { taskItems: { sessionId: 'lead', scope: lifetime.scope, items: { linkedRefs: [], complete: true,
        items: new Map([['codes', { title: piece.title, task: { address, state: 'unstarted', version: 3, readiness: { ready: true } } }]]) } } } as unknown as SessionWorkSources;
    let verbs!: WorkPieceVerbs;
    let outcome: WorkPieceOutcome | undefined;
    function Bar() {
        verbs = useWorkPieceVerbs({ pieces: [piece], selection: new Set([key]), workers: [], onOutcome: value => { outcome = value; } });
        return null;
    }
    try {
        await renderScreen(<SessionWorkSourcesProvider value={sources}>
            <WorkStopsProvider sessionId="lead" binding={lifetime} rows={new Map()}><Bar /></WorkStopsProvider>
        </SessionWorkSourcesProvider>);
        await act(async () => { await verbs.give({ agentTarget: { kind: 'agent', agentId: 'codex' } as never, machineId: 'studio', directory: '/work/shop' }); });
        expect(outcome?.rows).toEqual([expect.objectContaining({ key, status: 'ok' })]);
        expect(asked).toEqual([{ target: { kind: 'machine', machineId: 'studio' }, input: expect.objectContaining({ action: start,
            input: expect.objectContaining({ take: { expectedVersion: 3 } }) }) }]);
    } finally { unregister(); }
});

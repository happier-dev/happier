// @vitest-environment jsdom
import { act } from 'react';
import { expect, it, vi } from 'vitest';
import { createPluginUiResourceStore } from '@happier-dev/plugin-ui/advanced';
import { computePluginUiArtifactSha256DigestV1 } from '@happier-dev/protocol/plugins/ui/artifactIntegrity';
import { ARTIFACT_GET_ACTION_ID_V1 } from '@happier-dev/protocol/artifacts/artifactActionIdsV1';
import { WORKFLOW_RUN_GET_ACTION_ID_V1, WorkflowRunGetResultV1Schema } from '@happier-dev/plugin-sdk/actions';
import { formatWorkflowDefinitionRefV1 } from '@happier-dev/plugin-sdk/automations';
import type { PluginUiHostApi } from '@happier-dev/plugin-sdk/ui';

import { createCanonicalPluginReactNativeHostApiAdapter } from '@/components/plugins/reactNative/hostApi';
import { createPluginSurfaceContextFixture } from '@/dev/testkit/fixtures/pluginSurfaceContextFixture';

import { DESIGN_ACTION_IDS, DESIGN_PLUGIN_ID } from '../../../../../../packages/plugins/design/src/actions/designActionIds';
import { createPricingHeroResult } from '../../../../../../packages/plugins/design/src/testkit/designResults';
import { mountDesignPageFixture } from '../../../../../../packages/plugins/design/src/testkit/mountDesignPageFixture';
import { DESIGN_PANEL_CARD_ID } from '../../../../../../packages/plugins/design/src/ui/designPage';
import { DESIGN_PANEL_WORKFLOW } from '../../../../../../packages/plugins/design/src/workflows/designPanel';
import { createPluginSurfaceHostReadStore } from './pluginSurfaceHostReadStore';
import { createPluginSurfaceResourceReadHandler } from './pluginSurfaceResourceRead';

it.each([
    { demand: 'after the last watcher closes', peer: false },
    { demand: 'with a peer still watching', peer: true },
])('recovers the saved Design after a failed history read $demand without starting another Run', async ({ peer }) => {
    const runId = '1283b2cc-47fb-4324-b19a-3053514b5001';
    const session = { serverId: 'home', sessionId: 'design-session' };
    const accountId = 'account-a';
    const at = '2026-12-01T10:00:00Z';
    const resource = { hostRead: 'workflow.run.invocations.list', input: { runId, includeContent: true } } as const;
    const saved = { serverId: session.serverId, artifactId: 'saved-design', revision: { headerVersion: 1, bodyVersion: 1 } };
    const index = { id: 'variant-0', runId, sequence: '1', parentRecordId: null, memberOrdinal: '0',
        attempt: '0', contentRevision: '1', lifecycle: 'completed', createdAt: at, updatedAt: at };
    const draw = createPricingHeroResult();
    const run = WorkflowRunGetResultV1Schema.parse({
        run: { id: runId, sourceArtifactId: null, ownerAccountId: accountId, visibleTeamId: null,
            origin: { kind: 'direct', originSessionId: session.sessionId },
            state: 'cancelled', revision: 2, machineId: 'machine-a', workflowCustodyState: 'settled', originDeliveryAckRevision: null,
            availability: { pause: false, resumeBoundary: false, restoreWorkspace: false, cancel: false,
                inspectExecution: false, disabledReasons: [] },
            attentionRequired: false, failureUnseen: false, invocationAttentionRequired: false, attentionSeenFailureAt: null,
            createdAt: at, updatedAt: at, finishedAt: at },
        callerAccess: { canEdit: true },
        definition: DESIGN_PANEL_WORKFLOW.definition, authoredDefinition: DESIGN_PANEL_WORKFLOW.definition,
        acceptedContext: { startedBy: 'user', source: { kind: 'catalog', version: '0.0.0', ref: formatWorkflowDefinitionRefV1({
            kind: 'plugin', contribution: { pluginId: DESIGN_PLUGIN_ID, localId: DESIGN_PANEL_WORKFLOW.id },
        }) }, inputs: { brief: 'Draw the pricing page', judgeSelection: [], engines: ['codex', 'claude'].map(name => ({
            agentTarget: { kind: 'agent', identity: { pluginId: `happier.agent.${name}`, localId: name } },
        })) }, machineId: 'machine-a', executionTarget: { kind: 'session' },
            materializedLeaves: [], frozenChildren: {}, origin: { kind: 'direct', originSessionId: session.sessionId },
            workspaceTarget: { project: { machineId: 'machine-a', directory: '/repo', checkoutRootPath: '/repo' } } },
        checkpoint: null,
    });
    let parentRevision = 1;
    let offline = false;
    const readHistory = vi.fn(async () => {
        if (offline) throw Object.assign(new Error('Cannot read final history'), { code: 'plugin_resource_transport_unavailable' });
        const invocationDetails = parentRevision === 1 ? [] : [{
            index, parentRevision,
            progress: { kind: 'happier.workflow-progress.v1', blockKind: 'action', attempt: '0', logicalInvocationRecordId: index.id,
                invocationPath: { blockId: 'variant', scope: [{ kind: 'iteration', blockId: 'variants', index: 0 }] },
                result: { variant: saved, frameIds: ['f1'] } },
        }];
        const bytes = new TextEncoder().encode(JSON.stringify({ parentRevision, invocationDetails,
            invocations: invocationDetails.map(detail => detail.index) }));
        return { contentType: 'application/json', digest: computePluginUiArtifactSha256DigestV1(bytes), bytes };
    });
    const accountStore = createPluginUiResourceStore({ client: {
        // The real Workflow history producer takes its baseline when the invalidation watch opens.
        skipInitialReadOnLiveWatch: true,
        readResource: readHistory, async watchResource() { return { dispose() {} }; },
    } });
    const entry = accountStore.getEntry(resource);
    const stopWatching = entry.subscribe(() => {}, true);
    const lifetime = new AbortController();
    const mountedStore = createPluginSurfaceHostReadStore({ admit: async () => entry,
        lifetimeSignal: lifetime.signal, isCurrent: () => !lifetime.signal.aborted });
    const handleRead = createPluginSurfaceResourceReadHandler({ pluginId: DESIGN_PLUGIN_ID, hostResourceStore: mountedStore });
    const surface = createPluginSurfaceContextFixture({
        mount: { kind: 'embedded', role: 'widget', presentation: 'content' }, target: { kind: 'session', sessionId: session.sessionId },
        accountScope: { serverId: session.serverId, accountId },
    });
    const adapter = createCanonicalPluginReactNativeHostApiAdapter({ surface,
        requestSurface: { pluginId: DESIGN_PLUGIN_ID, contributionId: DESIGN_PANEL_CARD_ID, surfaceId: 'design-panel',
            sessionId: session.sessionId, placement: 'sessionPane', platform: 'ios', channel: 'internal', resourceScope: [], diagnostics: [] },
        installedMethods: ['readResource'], handleRequest: handleRead,
    });
    const executeAction = vi.fn(async (id: string) => {
        if (id === WORKFLOW_RUN_GET_ACTION_ID_V1) return run;
        if (id === ARTIFACT_GET_ACTION_ID_V1) return { artifact: { artifactId: saved.artifactId, revision: saved.revision, header: { kind: draw.kind, title: 'Saved pricing design' },
            body: JSON.stringify(draw), storageMode: 'plain', ownerAccountId: accountId, access: 'owner', seq: 1, createdAt: 1, updatedAt: 2 } };
        if (id === DESIGN_ACTION_IDS.settings) return { preferences: {} };
        return { discussions: [], nextCursor: null };
    });
    const element = document.createElement('main');
    const button = (label: string) => [...element.querySelectorAll('button')].find(item => item.textContent?.trim() === label);
    try {
        await vi.waitFor(() => expect(entry.getSnapshot()).toMatchObject({ freshness: 'fresh', pending: 'idle' }));
        expect(readHistory).toHaveBeenCalledTimes(1);
        if (!peer) stopWatching();
        // A candidate saves after the earlier card closes. The terminal Run has no summary.
        parentRevision = 2;
        offline = true;
        element.innerHTML = '<p id="status"></p><button id="retry"></button><button id="more"></button><ul id="works"></ul><section id="work"></section>';
        document.body.append(element);
        await act(async () => mountDesignPageFixture({
            surface, launchInput: { panelRunId: runId, session }, signal: lifetime.signal,
            hostApi: { readResource: adapter.api.readResource, executeAction: executeAction as PluginUiHostApi['executeAction'] },
        }));
        // Follow whatever recovery the mounted card actually offers, including a redraw on the regressed path.
        const redraw = button('Try Variant 1 again');
        if (redraw) await act(async () => redraw.click());
        expect(executeAction.mock.calls.filter(([id]) => id === DESIGN_ACTION_IDS.panelStart)).toHaveLength(0);
        expect(redraw).toBeUndefined();
        expect(button('Load again')).toBeDefined();
        expect(readHistory).toHaveBeenCalledTimes(2);

        offline = false;
        await act(async () => button('Load again')!.click());
        expect(element.querySelector('[role=tab]')?.getAttribute('aria-label')).toContain('Saved pricing design');
        expect(element.querySelector('.dpc-live .dpc-host')?.shadowRoot?.textContent).toContain('Your agents keep working.');
        expect(button('Try Variant 1 again')).toBeUndefined();
        expect(executeAction.mock.calls.filter(([id]) => id === DESIGN_ACTION_IDS.panelStart)).toHaveLength(0);
        expect(readHistory).toHaveBeenCalledTimes(3);
    } finally {
        await act(async () => lifetime.abort());
        element.remove();
        stopWatching();
        adapter.dispose();
        mountedStore.dispose();
        accountStore.dispose();
    }
});

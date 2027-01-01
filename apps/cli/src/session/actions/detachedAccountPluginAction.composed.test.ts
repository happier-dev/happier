import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import fastify from 'fastify';
import { expect, it } from 'vitest';
import { formatQualifiedPluginActionId } from '@happier-dev/protocol/plugins/actions/qualifiedActionId';
import { DESIGN_WORK_ARTIFACT_KIND_V1 } from '@happier-dev/protocol/artifacts/artifactKindV1';
import { decodePlainArtifactStoredContent } from '@happier-dev/protocol';
import { ArtifactActionOutputSchemasV1 } from '@happier-dev/protocol/artifacts/artifactActionsV1';
import { ArtifactBodyEnvelopeV1Schema } from '@happier-dev/protocol/artifacts/artifactBinaryV1';
import { normalizePluginWorkflowContributionV1 } from '@happier-dev/protocol/workflows/workflowPluginSourceV1';

import { createActionToolExecutorBridge } from '@/agent/tools/happierTools/createActionToolExecutorBridge';
import { registerAuthoredAccountActionRelease } from '@/plugins/runtime/accountPluginActions.testkit';
import { resetActiveAccountSettingsSnapshotForTests } from '@/settings/accountSettings/activeAccountSettingsSnapshot';
import { installAxiosFastifyAdapter } from '@/testkit/http/axiosAdapter';
import { DESIGN_ACTION_IDS } from '../../../../../packages/plugins/design/src/actions/designActionIds';
import { PLUGIN_MANIFEST as designManifest } from '../../../../../packages/plugins/design/src/manifest';
import { DESIGN_PANEL_WORKFLOW } from '../../../../../packages/plugins/design/src/workflows/designPanel';
import { work } from '../../../../../packages/plugins/design/testkit/designMixFixture';
import { AgentProfile } from '@/agent/executionRuns/profiles/agent/AgentProfile';
import { createNativeRunHappierMcpBridge } from '@/agent/runtime/bridges/executionRun/nativeRunHappierMcpBridge';
import { callSessionMcpTool } from '@/cli/commands/toolsSessionMcp';
import { createPluginActionCallerMaterializationFixture } from '@/plugins/runtime/invocation/services/actionCaller.testkit';
import { createPluginInvocationActionsService } from '@/plugins/runtime/invocation/services/actions';
import { admitAgentNativeMcpPlacementForHost, createStablePluginExecService } from '@/plugins/runtime/invocation/services/exec';
import { createUnavailablePluginServices } from '@/plugins/runtime/invocation/services/unavailable';

import { createCliActionExecutor } from './createCliActionExecutor';
import { registerAccountHomeHttp } from './widgetApproval.testkit';

it('discovers and invokes an Account Action through a detached Agent tool under its exact Home and requester', async () => {
    const happyHomeDir = await mkdtemp(join(tmpdir(), 'detached-account-action-'));
    const app = fastify();
    const accountId = 'detached-account-owner';
    const serverId = 'detached-account-home';
    const serverHttpBaseUrl = 'http://detached-account-action.test';
    registerAccountHomeHttp(app, { accountId, serverId });
    const authored = await registerAuthoredAccountActionRelease(app, accountId);
    await app.ready();
    const restore = installAxiosFastifyAdapter({ app, origin: serverHttpBaseUrl });
    try {
        const token = `e30.${Buffer.from(JSON.stringify({ sub: accountId })).toString('base64url')}.signature`;
        const executor = createCliActionExecutor({ token, credentials: { token, encryption: null, credentialProvenance: 'stored_session' },
            happyHomeDir, sessionId: 'detached-run', mode: 'plain', ctx: null, serverId, serverHttpBaseUrl,
            pluginActionExecutionOwner: 'current_process' });
        const invoke = (scope: { serverId: string; expectedAccountId: string }) => createActionToolExecutorBridge({
            surface: 'agent', resolveRuntimeRunContext: () => ({ runtimeRunId: 'detached-run' }),
            executor: { execute: (actionId, input, context) => executor.execute(actionId, input, { ...context, ...scope }) },
        }).executeActionByToolName('action_execute', {
            actionId: formatQualifiedPluginActionId({ pluginId: authored.pluginId, localId: 'echo' }),
            input: { key: 'independent-variant' },
        }, undefined);
        await expect(invoke({ serverId, expectedAccountId: accountId }))
            .resolves.toEqual({ ok: true, result: { key: 'independent-variant', surface: 'agent' } });
        await expect(invoke({ serverId, expectedAccountId: 'other-account' }))
            .resolves.toMatchObject({ ok: false });
        await expect(invoke({ serverId: 'other-home', expectedAccountId: accountId }))
            .resolves.toMatchObject({ ok: false });
    } finally {
        restore();
        await app.close();
        resetActiveAccountSettingsSnapshotForTests();
        await rm(happyHomeDir, { recursive: true, force: true });
    }
});

it('creates and edits a Design Work through the detached Agent catalog', async () => {
    const happyHomeDir = await mkdtemp(join(tmpdir(), 'detached-design-work-'));
    const app = fastify();
    const accountId = 'detached-design-owner';
    const serverId = 'detached-design-home';
    const serverHttpBaseUrl = 'http://detached-design-action.test';
    registerAccountHomeHttp(app, { accountId, serverId, settings: { actionsSettingsV1: {
        v: 1, actions: {}, approvalWaivedSurfaces: { 'artifact.create': ['plugin'], 'artifact.update': ['plugin'] },
    } } });
    const projectRoot = resolve(import.meta.dirname, '../../../../../packages/plugins/design');
    const authored = await registerAuthoredAccountActionRelease(app, accountId, {
        primary: { manifest: designManifest, projectRoot, entryPath: join(projectRoot, 'src/manifest.ts') },
    });
    await app.ready();
    const restore = installAxiosFastifyAdapter({ app, origin: serverHttpBaseUrl });
    const lifetime = new AbortController();
    let mcp: Awaited<ReturnType<typeof createNativeRunHappierMcpBridge>> | undefined;
    try {
        const token = `e30.${Buffer.from(JSON.stringify({ sub: accountId })).toString('base64url')}.signature`;
        const executor = createCliActionExecutor({ token, credentials: { token, encryption: null, credentialProvenance: 'stored_session' },
            happyHomeDir, sessionId: 'detached-design-run', mode: 'plain', ctx: null, serverId, serverHttpBaseUrl,
            pluginActionExecutionOwner: 'current_process' });
        const runId = 'detached-design-run';
        const pluginId = 'happier.builtin.agent.codex';
        const machineId = 'machine-1';
        const isCurrent = () => !lifetime.signal.aborted;
        const exec = createStablePluginExecService({ signal: lifetime.signal, isOccurrenceCurrent: isCurrent,
            agentIsolation: { requesterIdentity: { kind: 'isolated', separationRequired: false, accountAutomation: true,
                requester: { serverId, accountId, machineId, installationId: 'fixture-installation' } },
                read: () => ({ enabled: false, status: { kind: 'disabled' }, workspaceRoots: [] }) },
            async resolveExecutable() { throw new Error('No external Agent process is required'); },
            async resolvePath() { throw new Error('No filesystem Action is used'); },
        });
        const placement = await admitAgentNativeMcpPlacementForHost(exec, lifetime.signal);
        if (!placement) throw new Error('Expected native Run MCP placement');
        const actions = createPluginInvocationActionsService({
            seed: { plugin: { id: pluginId, version: '1.0.0' }, contribution: { id: 'codex', qualifiedId: `${pluginId}/agents/codex` },
                ...createPluginActionCallerMaterializationFixture(pluginId, { machineId }),
                surface: 'agent', processOwner: { kind: 'run', runId }, occurrenceId: runId,
                approvalContext: { serverId, expectedAccountId: accountId }, signal: lifetime.signal, isOccurrenceCurrent: isCurrent },
            actionExecutor: { execute: (actionId, input, context) => executor.execute(actionId, input, { ...context, bypassApprovals: true }) },
            async invokeContributedAction() { throw new Error('Expected the canonical action.invoke path'); },
        });
        mcp = await createNativeRunHappierMcpBridge({ services: { ...createUnavailablePluginServices(), exec, actions },
            machineId, placement, directory: projectRoot, signal: lifetime.signal, runId: 'run', readPermission: () => ({ mode: 'default', witness: null }) });
        const sessionContext = mcp.readContext();
        const call = (toolName: string, args: unknown) => callSessionMcpTool({ source: 'happier', toolName, args, sessionContext });
        const qualifiedAction = (localId: string) => formatQualifiedPluginActionId({ pluginId: designManifest.id, localId });
        await expect(call('action_spec_get', { id: qualifiedAction(DESIGN_ACTION_IDS.create) }))
            .resolves.toMatchObject({ ok: true, result: { actionSpec: { id: qualifiedAction(DESIGN_ACTION_IDS.create) } } });
        const invoke = (localId: string, input: unknown) => call('action_execute', { actionId: qualifiedAction(localId), input });
        const { definition } = normalizePluginWorkflowContributionV1(DESIGN_PANEL_WORKFLOW, designManifest.id);
        const variants = definition.blocks.find(block => block.id === 'variants');
        const step = variants?.kind === 'loop' ? variants.body[0] : undefined;
        if (step?.kind !== 'step') throw new Error('Expected the detached Panel variant');
        const primaryFrame = 'frame';
        const variantWork = work('An independent variant');
        const created = await invoke(DESIGN_ACTION_IDS.create, { title: 'Detached variant', work: variantWork });
        expect(created, JSON.stringify(created)).toMatchObject({ ok: true });
        if (!created.ok) throw new Error(created.errorCode);
        const output = ArtifactActionOutputSchemasV1['artifact.create'].parse(created.result);
        const ref = { serverId, artifactId: output.artifactId };
        const stored = authored.artifacts.read(ref.artifactId);
        expect(stored).toMatchObject({ ownerAccountId: accountId, headerVersion: 1, bodyVersion: 1 });
        const edited = await invoke(DESIGN_ACTION_IDS.update, { ref,
            expectedRevision: { headerVersion: 1, bodyVersion: 1 }, title: 'Edited detached variant' });
        expect(edited, JSON.stringify(edited)).toMatchObject({ ok: true });
        const updated = authored.artifacts.read(ref.artifactId);
        expect(updated).toMatchObject({ headerVersion: 2, bodyVersion: 2 });
        expect(decodePlainArtifactStoredContent(updated!.header)).toMatchObject({
            kind: DESIGN_WORK_ARTIFACT_KIND_V1, title: 'Edited detached variant',
        });
        const savedBody = ArtifactBodyEnvelopeV1Schema.parse(decodePlainArtifactStoredContent(stored!.body)).body;
        if (typeof savedBody !== 'string') throw new Error('Expected a Design Work snapshot');
        expect(JSON.parse(savedBody)).toMatchObject({ kind: DESIGN_WORK_ARTIFACT_KIND_V1, frames: { [primaryFrame]: { frameId: primaryFrame } } });
        const start = { instructions: step.document.text, intentInput: {}, resultContract: step.result };
        const contractPrompt = AgentProfile.buildPrompt(start as Parameters<typeof AgentProfile.buildPrompt>[0]);
        const complete = (rawText: string) => AgentProfile.onBoundedComplete!({
            start, rawText,
        } as Parameters<NonNullable<typeof AgentProfile.onBoundedComplete>>[0]);
        for (const rawText of [
            "The standard search isn't surfacing it — I'll try a broader lookup.",
            'Creating your Northstar variant page — building the independent desktop frame now.',
        ]) {
            expect(await complete(rawText)).toMatchObject({ status: 'failed',
                toolResultOutput: { error: { code: 'invalid_output', reason: 'not_json' } } });
        }
        const answer = { title: 'Independent hero', hypothesis: 'One clear headline is enough.', html: '<h1>Independent hero</h1>' };
        expect(await complete(JSON.stringify(answer))).toMatchObject({ status: 'succeeded', toolResultOutput: answer });
        expect(await complete(JSON.stringify({ variant: { ...ref, revision: output.revision }, frameIds: [primaryFrame] })))
            .toMatchObject({ status: 'failed', toolResultOutput: { error: { code: 'invalid_output' } } });
        expect(contractPrompt).toContain('The Workflow saves the draft.');
    } finally {
        await mcp?.dispose();
        lifetime.abort();
        restore();
        await app.close();
        resetActiveAccountSettingsSnapshotForTests();
        await rm(happyHomeDir, { recursive: true, force: true });
    }
}, 60_000);

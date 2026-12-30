import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import fastify from 'fastify';
import { expect, it } from 'vitest';
import { ActionsSettingsV1Schema } from '@happier-dev/protocol/actions/actionSettings';
import { APPROVAL_PROFILE_ARTIFACT_KIND_V1, ApprovalProfileArtifactV1Schema, buildApprovalProfileArtifactHeaderV1,
    type ApprovalProfileArtifactV1 } from '@happier-dev/protocol/actions/approvalProfileArtifactV1';
import { encodePlainArtifactStoredContent } from '@happier-dev/protocol/storage/artifactStoredContent';

import { runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { callSessionMcpTool } from '@/cli/commands/toolsSessionMcp';
import { connectSessionMcpClient } from '@/mcp/runtime/sessionMcpLocalClient';
import { createPluginActionCallerMaterializationFixture } from '@/plugins/runtime/invocation/services/actionCaller.testkit';
import { createPluginInvocationActionsService } from '@/plugins/runtime/invocation/services/actions';
import { admitAgentNativeMcpPlacementForHost, createStablePluginExecService } from '@/plugins/runtime/invocation/services/exec';
import { createRequesterActionsHostExecutor } from '@/plugins/runtime/invocation/services/requesterActions';
import { createUnavailablePluginServices } from '@/plugins/runtime/invocation/services/unavailable';
import { createManagedPluginSourceCustody } from '@/plugins/runtime/lifecycle/contributions/runtimeIdentity.testkit';
import { createCliActionExecutorFromCredentials } from '@/session/actions/createCliActionExecutorFromCredentials';
import { ensureCliActionPolicySettings } from '@/session/actions/ensureCliActionPolicySettings';
import { registerAccountArtifactRoutes, registerAccountHomeHttp } from '@/session/actions/widgetApproval.testkit';
import { getActiveAccountSettingsSnapshot, resetActiveAccountSettingsSnapshotForTests } from '@/settings/accountSettings/activeAccountSettingsSnapshot';
import { createInvocationSavedSecretOperationContextV1 } from '@/settings/secrets/savedSecretOperationContext';
import { installAxiosFastifyAdapter } from '@/testkit/http/axiosAdapter';
import { createNativeRunHappierMcpBridge } from './nativeRunHappierMcpBridge';

const accountId = 'run-settings-owner';
const serverId = 'run-settings-home';

/** One background Run's Happier tools, against a Home that holds the person's Action settings. */
async function withRun(actionsSettings: unknown, use: (run: {
    tools(): Promise<string[]>;
    call(toolName: string, args: unknown): ReturnType<typeof callSessionMcpTool>;
    callRaw(toolName: string, args: Record<string, unknown>): Promise<unknown>;
}) => Promise<void>, profile?: ApprovalProfileArtifactV1) {
    const settings = ActionsSettingsV1Schema.parse({ v: 1, ...actionsSettings as object });
    const happyHomeDir = await mkdtemp(join(tmpdir(), 'run-action-settings-'));
    const app = fastify();
    const serverHttpBaseUrl = 'http://run-action-settings.test';
    registerAccountHomeHttp(app, { accountId, serverId, settings: { actionsSettingsV1: settings } });
    const artifacts = registerAccountArtifactRoutes(app, accountId, { encryptionMode: 'plain' });
    if (profile) artifacts.seed(profileId, encodePlainArtifactStoredContent(buildApprovalProfileArtifactHeaderV1(profile)),
        encodePlainArtifactStoredContent({ body: JSON.stringify(profile) }));
    await app.ready();
    const restore = installAxiosFastifyAdapter({ app, origin: serverHttpBaseUrl });
    const lifetime = new AbortController();
    const { signal } = lifetime;
    let mcp: Awaited<ReturnType<typeof createNativeRunHappierMcpBridge>> | undefined;
    try {
        const token = `e30.${Buffer.from(JSON.stringify({ sub: accountId })).toString('base64url')}.signature`;
        const credentials = { token, encryption: null, credentialProvenance: 'stored_session' } as const;
        const options = { credentials, readCredentials: async () => credentials, serverId, serverApiUrl: serverHttpBaseUrl,
            machineId: 'machine-1', pluginActionExecutionOwner: 'current_process' } as const;
        const executor = createRequesterActionsHostExecutor(options, createCliActionExecutorFromCredentials(options));
        const readApprovalProfileSelection = profile
            ? () => ({ approvalProfileId: profileId, approvalProfileTeamOrGroupDerived: false }) : undefined;
        const pluginId = 'happier.builtin.agent.codex';
        const isOccurrenceCurrent = () => !signal.aborted;
        const exec = createStablePluginExecService({ signal, isOccurrenceCurrent,
            agentIsolation: { requesterIdentity: { kind: 'isolated', separationRequired: false, accountAutomation: true,
                requester: { serverId, accountId, machineId: 'machine-1', installationId: 'installation' } },
                read: () => ({ enabled: false, status: { kind: 'disabled' }, workspaceRoots: [] }) },
            async resolveExecutable() { throw new Error('No Agent process is used'); },
            async resolvePath() { throw new Error('No path is used'); },
        });
        const placement = await admitAgentNativeMcpPlacementForHost(exec, signal);
        if (!placement) throw new Error('Expected a tool endpoint for the Run');
        const actions = createPluginInvocationActionsService({
            seed: { plugin: { id: pluginId, version: '1.0.0' }, contribution: { id: 'codex', qualifiedId: `${pluginId}/agents/codex` },
                ...createPluginActionCallerMaterializationFixture(pluginId, { machineId: 'machine-1' }),
                sourceCustody: createManagedPluginSourceCustody('codex-generation'), surface: 'agent', processOwner: { kind: 'run', runId: 'run' }, occurrenceId: 'run',
                approvalContext: { serverId, serverIdentityId: serverId, expectedAccountId: accountId }, signal, isOccurrenceCurrent,
                ...(readApprovalProfileSelection ? { readApprovalProfileSelection } : {}) },
            actionExecutor: executor,
            async invokeContributedAction() { throw new Error('No contributed Action is used'); },
        });
        await runWithServerHttpBaseUrl(serverHttpBaseUrl, () => ensureCliActionPolicySettings(credentials));
        mcp = await createNativeRunHappierMcpBridge({ services: { ...createUnavailablePluginServices(), exec, actions },
            machineId: 'machine-1', placement, directory: happyHomeDir, signal, readPermission: () => ({ mode: 'default', witness: null }),
            settingsOperation: createInvocationSavedSecretOperationContextV1({ credentials, serverHttpBaseUrl,
                snapshot: getActiveAccountSettingsSnapshot(), isCurrent: async () => true }),
            ...(readApprovalProfileSelection ? { readApprovalProfileSelection } : {}) });
        const sessionContext = mcp.readContext();
        const withClient = async <Result,>(operation: (client: Awaited<ReturnType<typeof connectSessionMcpClient>>['client']) => Promise<Result>) => {
            const { client, close } = await connectSessionMcpClient(sessionContext);
            try { return await operation(client); } finally { await close(); }
        };
        await use({
            tools: () => withClient(async client => (await client.listTools()).tools.map(tool => tool.name)),
            callRaw: (name, args) => withClient(client => client.callTool({ name, arguments: args })),
            call: (toolName, args) => callSessionMcpTool({ source: 'happier', toolName, args, sessionContext }),
        });
    } finally {
        await mcp?.dispose();
        lifetime.abort();
        restore();
        await app.close();
        resetActiveAccountSettingsSnapshotForTests();
        await rm(happyHomeDir, { recursive: true, force: true });
    }
}

const note = { header: { title: 'Run note' }, body: 'text' };
const create = { actionId: 'artifact.create', input: note };
const profileId = '00000000-0000-4000-8000-000000000021';
const profileWith = (row: object, approvalWaivedSurfaces: object = {}) => ApprovalProfileArtifactV1Schema.parse({
    kind: APPROVAL_PROFILE_ARTIFACT_KIND_V1, profile: { name: 'Documents', actions: { 'artifact.create': row }, approvalWaivedSurfaces },
});
const allowed = { approvalWaivedSurfaces: { 'artifact.create': ['agent'] } };

it('only advertises callable tools on a Run without a Session', async () => {
    await withRun(allowed, async run => {
        const tools = await run.tools();
        expect(tools).toContain('action_execute');
        expect.soft(tools).not.toContain('change_title');
        await expect(run.callRaw('change_title', { title: 'Run title' })).rejects.toMatchObject({ code: -32602 });
    });
}, 60_000);

it('follows Off, Ask first and Allowed when a Run calls an Action', async () => {
    await withRun({ ...allowed, actions: { 'artifact.create': { disabledSurfaces: ['agent'] } } }, async run => {
        await expect(run.call('action_execute', create)).resolves.toMatchObject({ ok: false, errorCode: 'action_disabled' });
    });
    await withRun({ actions: { 'artifact.create': { approvalRequiredSurfaces: ['agent'] } } }, async run => {
        await expect(run.call('action_execute', create)).resolves.toMatchObject({ ok: true, result: { kind: 'approval_request_created' } });
    });
    await withRun(allowed, async run => {
        await expect(run.call('action_execute', create)).resolves.toMatchObject({ ok: true, result: { artifactId: expect.any(String), revision: { headerVersion: 1 } } });
    });
}, 60_000);

it("runs an Action the Account has Off when the Run's own approval profile turns it On", async () => {
    await withRun({ actions: { 'artifact.create': { disabledSurfaces: ['agent'] } } }, async run => {
        await expect(run.call('action_execute', create)).resolves.toMatchObject({ ok: true, result: { artifactId: expect.any(String) } });
    }, profileWith({ disabledSurfaces: [] }, { 'artifact.create': ['agent'] }));
}, 60_000);

it('lists an Action as its own tool when the Account does, and never one that is Off', async () => {
    const direct = { toolExposureModes: { agent: 'direct' } };
    await withRun(allowed, async run => {
        expect(await run.tools()).not.toContain('artifact_create');
    });
    await withRun({ ...allowed, actions: { 'artifact.create': direct } }, async run => {
        expect(await run.tools()).toContain('artifact_create');
        await expect(run.call('artifact_create', note)).resolves.toMatchObject({ ok: true, result: { artifactId: expect.any(String) } });
    });
    await withRun({ ...allowed, actions: { 'artifact.create': { ...direct, disabledSurfaces: ['agent'] } } }, async run => {
        expect(await run.tools()).not.toContain('artifact_create');
    });
    // The Run's own approval profile can turn it off as well.
    await withRun({ ...allowed, actions: { 'artifact.create': direct } }, async run => {
        expect(await run.tools()).not.toContain('artifact_create');
    }, profileWith({ disabledSurfaces: ['agent'] }));
}, 60_000);

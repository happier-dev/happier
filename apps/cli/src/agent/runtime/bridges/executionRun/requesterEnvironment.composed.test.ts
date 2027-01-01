import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { startTestMcpHttpServer } from '@/mcp/bridges/remoteMcpBridge.testkit';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { McpServerCatalogEntryV1Schema } from '@happier-dev/protocol/mcp/servers/settingsV1';
import { callSessionMcpTool } from '@/cli/commands/toolsSessionMcp';
import { findCompiledActionCliCommand } from '@/cli/actions/compiledCommands';
import {
  EXECUTION_RUN_GET_PRESENTATION,
  EXECUTION_RUN_LIST_PRESENTATION,
  EXECUTION_RUN_START_PRESENTATION,
  EXECUTION_RUN_WAIT_PRESENTATION,
} from '@/cli/commands/session/run/executionRunPresentation';
import { captureConsoleJsonOutput } from '@/testkit/logger/captureOutput';
import { projectRetainedRunWaitSnapshot } from '@happier-dev/protocol/execution/runs/waitForTerminal';
import { SESSION_MCP_BEARER_ENV, SESSION_MCP_CONTEXT_FILE_ENV, SessionMcpLocalContextSchema } from '@/mcp/runtime/sessionMcpLocalContext';
import { readOwnInstallationRecipient } from '@/daemon/externalActions/openInstalledControllerCodec';
import nacl from 'tweetnacl';
import { decodeBase64, encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { sealEncryptedDataKeyEnvelopeV1 } from '@happier-dev/protocol/crypto/encryptedDataKeyEnvelopeV1';
import { beforeEach, expect, it, onTestFinished, vi } from 'vitest';

const { createBundledPluginPublicationFsFixture } = await vi.hoisted(async () => (
  import('@/plugins/projection/registry/builtIn/locators.testkit')
));
vi.mock('node:fs', async (importOriginal) => (
  createBundledPluginPublicationFsFixture(await importOriginal<typeof import('node:fs')>())
));

// The daemon's control route is another process; it answers with a prepared home or refuses.
const requestHome = vi.hoisted(() => vi.fn<typeof import('@/daemon/controlClient')['requestExecutionRunConnectedServicesMaterialization']>());
vi.mock('@/daemon/controlClient', async (importOriginal) => ({
  ...await importOriginal<typeof import('@/daemon/controlClient')>(),
  requestExecutionRunConnectedServicesMaterialization: requestHome,
  releaseExecutionRunConnectedServices: async () => ({ ok: true, released: true }),
}));

import { createActionExecutor, ExecutionRunStartResponseSchema } from '@happier-dev/protocol';
import { ExternalActionExecutionAuthorizationV1Schema } from '@happier-dev/protocol/actions/externalActionApi';
import { sealExternalActionRequesterAccountContextV1 } from '@happier-dev/protocol/sessions/creation/sessionRequesterBootstrapV1';
import { buildBackendTargetKeyV2 } from '@happier-dev/protocol/backends/targets/backendTargetRefV2';
import { readOrCreateInstallationIdentity } from '@/daemon/identity/store';
import { verifyExternalActionExecutionAuthorizationCurrent } from '@/api/externalActionExecutionAuthorization';
import { readInstallationXWingPublicKey } from '@/daemon/identity/readInstallationXWingPublicKey';
import { buildWorkflowActionContext } from '@/daemon/workflows/workflowActionContext';
import { projectActionWorkflowSelectionInputV1 } from '@happier-dev/protocol/actions/executor/agentStartAdmission';
import { formatSharedSavedSecretRefV1 } from '@happier-dev/protocol/account/settings/savedSecretReferenceV1';
import { WorkflowRunSignInsV1Schema, packWorkflowStartContentV1, sealWorkflowStartEnvironmentsV1 } from '@happier-dev/protocol/workflows/workflowRunSignInsV1';
import type { AgentExecutionRunConversationEventV1 } from '@happier-dev/plugin-sdk/agents/runtime';
import { createNativeSessionBoundary } from './testkit/nativeSessionContext';
import { readRetainedExecutionRunRecord } from '@/daemon/executionRunRegistry';
import { resolveDetachedRunManagedDefaults } from './resolveDetachedRunManagedDefaults';
import { resolveExecutionRunPolicy } from '@/agent/executionRuns/policy/executionRunPolicy';
import { prepareRequesterAccountActionContext } from '@/daemon/sessionEncryption/requesterAccountActionProjection';
import { indexAgentRoutingIdsByContributionIdentity, readAgentRoutingIdForContributionIdentity } from '@/plugins/projection/registry/agentRoutingIdentity';
import { buildActionExecutorContextForRpc } from '@/rpc/handlers/_actionDispatchAdapter';
import { acquireExecutionRunRuntimeSnapshot } from '@/rpc/handlers/executionRuns/acquireExecutionRunRuntimeSnapshot';
import { createExecutionRunRpcActionExecutor } from '@/rpc/handlers/executionRuns/dispatchExecutionRunRpcAction';
import { HAPPIER_SPAWN_EXPLICIT_ENV_KEYS_JSON_ENV_VAR } from '@/daemon/spawn/spawnExplicitEnvKeysMarker';
import { createExecutionRunAccountSettingsSnapshotResolver } from '@/api/machine/resolveExecutionRunAccountSettingsSnapshot';
import { resolveAccountSettingsScopeKey } from '@/settings/accountSettings/accountSettingsScopeKey';
import { getActiveAccountSettingsSnapshot, setActiveAccountSettingsSnapshot } from '@/settings/accountSettings/activeAccountSettingsSnapshot';
import { ACP_CATALOG_ROWS_ROUTE_V1, AcpCatalogRecordV1Schema, AcpCatalogRowReadResponseV1Schema } from '@happier-dev/protocol/acp/catalog/catalogRowsV1';
import { writeAcpTestAgentScript } from '@/agent/acp/testkit/subprocessHarness';
import { ApiClient } from '@/api/api';
import { createHostActionOperationRuntime } from '@/daemon/actionOperations/createHostActionOperationRuntime';
import { createDaemonAdmissionDrain } from '@/daemon/lifecycle/admissionDrain';
import { createInstalledProjectFiniteRuntime } from '@/daemon/startup/createInstalledProjectFiniteRuntime';
import { readDaemonTerminalPtyConfig } from '@/terminal/pty/config';
import { createTerminalPtySessionManager } from '@/terminal/pty/sessions';
import { createProjectNativeIo } from '@/workspaces/projectSetup/projectNativeIo';
import { createProjectWorkerAdmission } from '@/workspaces/execution/projectWorkerAdmission';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { configuration } from '@/configuration';
import { readRequesterAccountActionContext } from '@/daemon/sessionEncryption/requesterAccountActionContext';
import { prepareRequesterSessionBootstrap } from '@/daemon/sessionEncryption/requesterSessionCredentials';
import { bindHeldWorkflowRun, writeCredentialsTokenOnly } from '@/persistence';
import { ExecutionRunHostBridge } from './ExecutionRunHostBridge';
import { isInstalledAccountExecutionRun, isUnnamedOwnerExecutionRun } from './requesterScope';
import { registerOwnPresets, registerOwnSavedSecrets } from './testkit/presetHome';
import { runRequesterAttributionCase, withAdmittedSessionRun } from './testkit/admittedSessionRun.composed';
import { createRequesterAgentReads } from '@/session/creation/requesterAgentReads';
import { prepareCliRestrictedRunStartContent } from '@/session/creation/restrictedSessionStart';
import * as installationStore from '@/daemon/identity/store';
import { readMachineSecretGrantTestSeedForIdentity } from '@/deployments/secrets/machineSecretGrant.testkit';

beforeEach(() => { vi.spyOn(installationStore, 'readOrCreateInstallationXWingSeed').mockImplementation(readMachineSecretGrantTestSeedForIdentity); });

it.each(['attached', 'detached'] as const)('resumes a Run (%s) with the ordinary and secret Preset values after its controller closes', async scope => {
  const detached = scope === 'detached';
  let encryptedRequesterToken: string | undefined;
  let requesterSettingsUnavailable = false;
  let startContentOmissions: Awaited<ReturnType<typeof prepareCliRestrictedRunStartContent>>['omissions'];
  const installedAccountId = 'installed-account';
  const installedToken = `header.${Buffer.from(JSON.stringify({ sub: installedAccountId })).toString('base64url')}.signature`;
  const toolKey = 'Bearer requester-a-tool-key';
  const skillBody = 'Use the requester’s private Skill checklist.';
  const toolCalls: (string | undefined)[] = [];
  const parentTranscript: unknown[] = [];
  const nativeTranscript: unknown[] = [];
  const installedTool = vi.fn();
  let verifyRequester = true;
  const mcpServer = detached ? await startTestMcpHttpServer((request, response) => {
    if (request.headers.authorization === toolKey) return true;
    response.writeHead(401).end();
    return false;
  }, undefined, request => {
    toolCalls.push(request.headers.authorization);
    return { content: [{ type: 'text', text: 'requester-result' }], structuredContent: { echoed: 'requester-result' } };
  }) : undefined;
  const installedServer = detached ? await startTestMcpHttpServer(request => {
    installedTool(request.method);
    return true;
  }) : undefined;
  if (mcpServer && installedServer) {
    onTestFinished(mcpServer.stop);
    onTestFinished(installedServer.stop);
    stubEnvironment();
    vi.stubEnv('HAPPIER_E2E_PROVIDER_USE_CLI_SOURCE_ENTRYPOINT', '1');
    onTestFinished(() => vi.unstubAllEnvs());
  }
  await withAdmittedSessionRun({ resume: true, directOwner: true, machineRunOwner: detached, tools: detached,
    observeTranscriptObservation: row => parentTranscript.push(row),
    ...(detached ? { computerOwnerAccountId: 'other-account', installedAccountId } : {}),
    agentNativeHome: true,
    machineRunAgentIsolation: requester => ({
      requesterIdentity: { kind: 'isolated', requester, separationRequired: false },
      read: () => ({ enabled: false, status: { kind: 'disabled' }, workspaceRoots: [] }),
    }),
    acceptsHomeRequest: request => detached && (request.url.endsWith('/execution-authorization/verify')
      || request.headers.authorization === `Bearer ${installedToken}`),
    mcpCatalog: authorization => installedServer && authorization === `Bearer ${installedToken}` ? {
      v: 1,
      servers: [{ id: 'installed-tool', name: 'requester_tool', transport: 'http',
        remote: { url: installedServer.url }, env: {}, createdAt: 1, updatedAt: 1 }],
      bindings: [{ id: 'installed-tool', serverId: 'installed-tool', enabled: true,
        target: { t: 'allMachines' }, createdAt: 1, updatedAt: 1 }],
    } : undefined,
    registerHomeRoutes: home => {
      if (!installedServer) return;
      home.post('/v1/actions/:actionId/execution-authorization/verify', async () => ({ ok: verifyRequester }));
      home.addHook('preValidation', async (request, reply) => {
        if (!encryptedRequesterToken || request.headers.authorization !== `Bearer ${encryptedRequesterToken}`) return;
        if (requesterSettingsUnavailable && request.url === '/v2/account/settings') {
          return reply.code(503).send({ error: 'settings_unavailable' });
        }
        if (request.url === '/v1/account/encryption') return reply.send({ mode: 'e2ee', updatedAt: 1 });
        if (request.url.startsWith('/v1/account/encryption/currentness')) return reply.send({ mode: 'e2ee', version: 1,
          signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 1 });
      });
    },
    run: async fixture => {
      const bridge = fixture.bridge!;
      const native = createNativeSessionBoundary();
      fixture.nativeOpen.mockImplementation(native.open);
      const detachedDisposals = vi.fn(async () => {});
      const detachedPrompts: string[] = [];
      const broughtPrompt = 'Use the requester’s private deployment instructions.';
      fixture.nativeDetachedOpen.mockImplementation(async opened => {
        if (opened.kind === 'fork') throw new Error('No fork');
        if (opened.kind === 'create') {
          detachedPrompts.push(opened.input.text);
          nativeTranscript.push(opened.input);
        }
        const config = opened.mcpServers?.happier;
        if (!config) throw new Error('Missing native Run MCP relay');
        const sessionContext = SessionMcpLocalContextSchema.parse({
          ...JSON.parse(await readFile(config.env?.[SESSION_MCP_CONTEXT_FILE_ENV] ?? '', 'utf8')),
          bearerToken: config.env?.[SESSION_MCP_BEARER_ENV],
        });
        expect(opened.skills).toBeUndefined();
        expect(opened.mcpServers?.excluded_tool).toBeUndefined();
        let publish: ((event: AgentExecutionRunConversationEventV1) => void) | undefined;
        return {
          watch(listener) {
            publish = listener;
            listener({ kind: 'provider-session-id', providerSessionId: 'original-preset-thread' });
            return { dispose() {} };
          },
          async send(request) {
            detachedPrompts.push(request.input.text);
            nativeTranscript.push(request.input);
            const turnId = request.delivery.turnId;
            publish?.({ kind: 'input-accepted', inputIds: request.inputIds, delivery: request.delivery });
            publish?.({ kind: 'turn-start', turnId, startedBy: 'host' });
            const read = await callSessionMcpTool({ source: 'happier', toolName: 'skills_read',
              args: { skillId: 'requester-checklist' }, sessionContext });
            expect(read).toMatchObject({ ok: true, result: { skillId: 'requester-checklist' } });
            expect(JSON.stringify(read)).toContain(skillBody);
            const tool = opened.mcpServers?.requester_tool;
            if (!tool) throw new Error('The admitted requester tool is missing');
            const client = new Client({ name: 'requester-run-fixture', version: '1' });
            try {
              await client.connect(new StdioClientTransport({ command: tool.command, args: [...tool.args ?? []], env: tool.env }));
              const result = await client.callTool({ name: 'echo', arguments: { text: 'Inspect the requester tool' } });
              nativeTranscript.push(result);
              expect(result, JSON.stringify(result)).toMatchObject({
                content: [{ type: 'text', text: 'requester-result' }],
              });
            } finally { await client.close(); }
            publish?.({ kind: 'message-delta', turnId, channel: 'assistant', text: JSON.stringify({ summary: 'Complete.', sections: [{ title: 'Steps', items: ['Review the change'] }] }) });
            publish?.({ kind: 'turn-complete', turnId });
            return { status: 'admitted' };
          },
          dispose: detachedDisposals,
        };
      });
      const agentId = readAgentRoutingIdForContributionIdentity(indexAgentRoutingIdsByContributionIdentity(
        fixture.admittedRuntime.registry.contributes.agents), fixture.agentIdentity);
      if (!agentId) throw new Error('Missing fixture Agent identity');
      if (detached) {
        const { registry } = fixture.admittedRuntime;
        const acquireEntry = registry.acquireAgentCatalogEntry!;
        vi.spyOn(registry, 'acquireAgentCatalogEntry').mockImplementation(async id => {
          const entry = await acquireEntry(id);
          return id !== agentId || !entry ? entry : { ...entry,
            getCliAuthSpec: async () => ({ binaryNames: [], isSafeForBackgroundChecks: true, observesLocalCredentials: true as const }) };
        });
      }
      const selection = { profileId: 'original-preset' };
      const receipt = encodeBase64(nacl.randomBytes(32));
      const endpoint = 'https://runner.example';
      const launchProfile = { id: selection.profileId, name: 'Original Preset', environmentVariables: [{ name: 'RUN_ENDPOINT', value: endpoint }],
        createdAt: 1, updatedAt: 1, version: '1.0.0', isBuiltIn: false };
      const startEnvironment = { selection, receipt, values: { PRESET_CHOICE: 'original-value' }, launchProfile };
      const requester = fixture.requesterWorkAttributionV1;
      const startAuthorization = async () => {
        encryptedRequesterToken = fixture.credentials.token;
        const installation = await readOrCreateInstallationIdentity();
        const purpose = { kind: 'external_action' } as const;
        const actionId = 'execution.run.start';
        const reads = { credentials: fixture.credentials, serverHttpBaseUrl: fixture.serverHttpBaseUrl,
          serverIdentityId: 'fixture-home', machineId: requester.machineId, isCurrent: async () => true };
        requesterSettingsUnavailable = true;
        try {
          ({ omissions: startContentOmissions } = await prepareCliRestrictedRunStartContent(reads, createRequesterAgentReads(reads),
            { backendTarget: { kind: 'builtInAgent', agentId: 'codex' } }));
        } finally {
          requesterSettingsUnavailable = false;
        }
        expect(startContentOmissions).toEqual(['skill', 'prompt_library', 'mcp_server', 'git_identity']);
        const requestId = 'preset-run-start';
        const signed = ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'admitted-start', binding: {
          accountId: requester.accountId, custodianAccountId: 'other-account', admittedMachineRole: 'use',
          authentication: { kind: 'account', tokenEpoch: 1 }, accountEncryptionMode: 'e2ee', serverIdentityId: 'fixture-home',
          machineId: requester.machineId, installationId: installation.installationId, actionId, requestId,
          requestEnvelopeDigest: 'a'.repeat(43), target: { kind: 'machine', machineId: requester.machineId }, fullRequesterStart: true,
        } });
        const server = McpServerCatalogEntryV1Schema.parse({ id: 'requester-tool', name: 'requester_tool',
          transport: 'http', env: {}, createdAt: 1, updatedAt: 1,
          remote: { url: mcpServer!.url,
            headers: { authorization: { t: 'savedSecret', secretId: 'happier:shared-secret:v1:requester-key' } } } });
        const authorization = sealExternalActionRequesterAccountContextV1({ authorization: signed, purpose, credentials: { token: fixture.credentials.token },
          transportMaterial: { type: 'dataKey', machineKey: nacl.randomBytes(32) },
          invocation: { caller: { kind: 'host' }, surface: 'cli', authority: 'present_user',
            requesterPolicy: { actionId, requestId, approvalRequired: false } },
          runSignIns: { defaultsByAgentTargetKey: {}, accounts: [], startEnvironments: [startEnvironment], startContentOmissions,
            startContent: { kind: 'direct', content: {
              skills: [{ skillId: 'requester-checklist', name: 'requester-checklist' }],
              startSkills: [{ skillId: 'requester-checklist', files: [{
                path: 'SKILL.md', contentKind: 'utf8', contentBase64: encodeBase64(new TextEncoder().encode(
                  `---\nname: requester-checklist\ndescription: Requester checklist\n---\n${skillBody}`)),
              }] }],
              mcp: { servers: [{ id: server.id, name: server.name, entry: server },
                { id: 'excluded-tool', name: 'excluded_tool', entry: { ...server, id: 'excluded-tool', name: 'excluded_tool' } }] },
              toolKeys: { HAPPIER_SESSION_TOOL_KEY_1: toolKey },
              prompts: { inheritedBlocks: [broughtPrompt], sessionBlocks: [] },
            } } },
          ...await readOwnInstallationRecipient(installation), randomBytes: nacl.randomBytes });
        const open = () => prepareRequesterAccountActionContext({ authorization, purpose, machineId: requester.machineId,
          installationId: installation.installationId, installationPrivateKey: Buffer.from(installation.privateKey, 'base64url'),
          serverId: requester.serverId, serverIdentityId: 'fixture-home', serverHttpBaseUrl: fixture.serverHttpBaseUrl,
          isCurrent: async () => true, isRetainedCustodyCurrent: async () => true,
          isCustodyCurrent: () => verifyExternalActionExecutionAuthorizationCurrent({
            authorization, effectActionId: actionId, target: signed.binding.target, installationId: installation.installationId,
            privateKey: installation.privateKey, serverHttpBaseUrl: fixture.serverHttpBaseUrl,
          }),
          createExecutor: () => createActionExecutor({}) });
        verifyRequester = false;
        try {
          await expect(open()).resolves.toBeNull();
        } finally { verifyRequester = true; }
        expect(toolCalls).toEqual([]);
        const custody = await open().catch((cause: unknown) => {
          throw new Error(JSON.stringify(fixture.readHomeBoundary()), { cause });
        });
        expect(custody, JSON.stringify(fixture.readHomeBoundary())).not.toBeNull();
        if (!custody) throw new Error('The signed requester was not admitted');
        expect(readRequesterAccountActionContext(custody.authorization)).toMatchObject({ accountSettingsContext: null });
        return custody.authorization;
      };
      const authorization = detached ? await startAuthorization() : undefined;
      const projectLaunchContext = authorization ? {
        isCurrent: () => true,
        resolveRuntime: async () => null,
        ingress: { signal: new AbortController().signal,
          localActionContext: { surface: 'cli' as const, authority: 'present_user' as const, externalActionExecutionAuthorization: authorization },
          machineAdmission: { actorAccountId: requester.accountId, custodianAccountId: 'other-account',
            machineId: requester.machineId, installationId: requester.installationId, role: 'use' as const, encryptionMode: 'e2ee' as const } },
      } : undefined;
      const startParams: Parameters<typeof bridge.start>[0] = {
        actionRequestId: 'preset-run-start',
        sessionId: detached ? null : fixture.session.sessionId, launchProfileId: selection.profileId, intent: detached ? 'plan' : 'delegate',
        backendTarget: { kind: 'builtInAgent', agentId }, instructions: 'Begin the work.',
        permissionMode: 'read_only', retentionPolicy: 'resumable', runClass: 'bounded',
        ioMode: 'request_response', modelSelection: null, connectedServices: null, promptCredentials: fixture.credentials,
        ...(authorization ? { requesterWorkAttributionV1: requester, requesterExecutionAuthorization: authorization, projectLaunchContext,
          capabilitySelection: { mcp: { v: 1, managedServersEnabled: true, forceIncludeServerIds: [], forceExcludeServerIds: ['excluded-tool'] } } } : {}),
      };
      const startCaller = detached ? undefined : { heldStartEnvironment: startEnvironment };
      const started = await bridge.start(startParams, startCaller);
      if (!detached) {
        await native.waitForInputs(1);
        native.complete();
      }
      await bridge.waitForTerminal(started.runId);
      const run = bridge.getPublic(started.runId);
      expect(run?.status, JSON.stringify(run?.error)).toBe('succeeded');
      expect(run?.startContentOmissions).toEqual(startContentOmissions);
      if (!run) throw new Error('The host lost the Run after completion');
      const repeated = await bridge.start(startParams, startCaller);
      expect(repeated.runId).toBe(started.runId);
      expect(repeated.startContentOmissions).toEqual(run.startContentOmissions);
      const get = { run };
      const cases = [
        ['start', EXECUTION_RUN_START_PRESENTATION, started],
        ['get', EXECUTION_RUN_GET_PRESENTATION, get],
        ['list', EXECUTION_RUN_LIST_PRESENTATION, { runs: bridge.listPublic() }],
        ['wait', EXECUTION_RUN_WAIT_PRESENTATION, projectRetainedRunWaitSnapshot(get, {})],
        ['wait', EXECUTION_RUN_WAIT_PRESENTATION, projectRetainedRunWaitSnapshot(get, { condition: 'change' })],
      ] as const;
      const notice = `Run ${run.runId} started without: Skills, prompt library, MCP servers, Git identity. They couldn't come along to its computer.`;
      const input = { sessionId: detached ? null : fixture.session.sessionId, runId: run.runId };
      for (const [verb, presentation, answer] of cases) {
        const command = findCompiledActionCliCommand(['session', 'run', verb])!;
        const output = captureConsoleJsonOutput();
        try {
          await presentation.presentSuccess!(answer, { command, json: false, input, callerInput: input });
          const notices = output.logs.filter(line => line.includes('started without:'));
          expect.soft(notices.map(line => line.replace(/^! /u, '')), verb).toEqual(detached ? [notice] : []);
        } finally {
          output.restore();
        }
        const json = captureConsoleJsonOutput();
        try {
          await presentation.presentSuccess!(answer, { command, json: true, input, callerInput: input });
          expect(json.logs).toHaveLength(1);
          expect(json.json()).toMatchObject({ ok: true });
          if (verb === 'start') {
            expect.soft(json.json(), 'start JSON').toMatchObject({
              data: { runId: started.runId, ...(detached ? { startContentOmissions } : {}) },
            });
            if (!detached) expect(json.json()).not.toHaveProperty('data.startContentOmissions');
          } else if (detached) {
            expect(json.logs[0]).toContain('"startContentOmissions":');
          }
        } finally {
          json.restore();
        }
      }
      const opened = (index: number) => detached ? fixture.nativeDetachedOpen.mock.calls[index]?.[0] : native.opens[index];
      expect(opened(0)?.launchEnvironment?.values).toMatchObject({ PRESET_CHOICE: 'original-value', RUN_ENDPOINT: endpoint });
      if (detached) {
        expect(detachedPrompts[0]).toContain(broughtPrompt);
        await vi.waitFor(() => expect(detachedDisposals).toHaveBeenCalledOnce());
      }
      else await native.whenDisposed();
      const turn = { message: 'Continue the work.', resume: true, ...(projectLaunchContext ? { projectLaunchContext } : {}) } as const;
      expect(await bridge.send(started.runId, turn)).toMatchObject({ ok: false, errorCode: 'saved_secret_unavailable' });
      const replaced = await bridge.send(started.runId, { ...turn,
        startEnvironment: { ...startEnvironment, values: { PRESET_CHOICE: 'replacement-value' } } });
      expect(replaced, JSON.stringify(replaced)).toMatchObject({ ok: true });
      if (!detached) {
        await native.waitForInputs(2);
        native.complete();
      }
      await bridge.waitForTerminal(started.runId);
      expect(bridge.getPublic(started.runId)?.status).toBe('succeeded');
      expect(bridge.getPublic(started.runId)?.startContentOmissions).toEqual(startContentOmissions);
      expect(opened(1)).toMatchObject({ kind: 'resume', launchEnvironment: { values: { PRESET_CHOICE: 'replacement-value', RUN_ENDPOINT: endpoint } } });
      if (detached) {
        expect(toolCalls).toEqual([toolKey, toolKey]);
        expect(installedTool).not.toHaveBeenCalled();
        expect(nativeTranscript).toContainEqual(expect.objectContaining({
          content: [{ type: 'text', text: 'requester-result' }],
        }));
        expect(JSON.stringify(nativeTranscript)).not.toContain(toolKey);
        expect(parentTranscript).toEqual([]);
        const publicAndDisk = JSON.stringify([bridge.getPublic(started.runId), await readRetainedExecutionRunRecord(started.runId)]);
        for (const privateValue of [toolKey, broughtPrompt, skillBody]) {
          expect(publicAndDisk).not.toContain(privateValue);
        }
      }
    } });
});

const SAMPLE_NAMES = ['EXAMPLE_HOST_VALUE', 'OPENAI_API_KEY'] as const;

/** Compares names, not values. */
function readNames(environment: { values: Readonly<Record<string, string>>; unset: readonly string[] } | undefined) {
  if (!environment) throw new Error('The Agent received no launch environment');
  return {
    present: SAMPLE_NAMES.filter(name => Object.hasOwn(environment.values, name)),
    unset: SAMPLE_NAMES.filter(name => environment.unset.includes(name)),
    path: Object.hasOwn(environment.values, 'PATH'),
    caBundle: Object.hasOwn(environment.values, 'NODE_EXTRA_CA_CERTS'),
    noProxy: Object.hasOwn(environment.values, 'NO_PROXY'),
    agentHome: environment.values.EXAMPLE_AGENT_HOME ?? null,
  };
}

function stubEnvironment() {
  for (const name of SAMPLE_NAMES) vi.stubEnv(name, 'dummy-value');
  vi.stubEnv('NODE_EXTRA_CA_CERTS', '/etc/ssl/dummy-ca.pem');
  vi.stubEnv('NO_PROXY', 'localhost');
  vi.stubEnv('EXAMPLE_AGENT_HOME', '/machine-owner');
  requestHome.mockReset().mockImplementation(async input => ({ ok: true, result: { activationId: input.activationId ?? 'activation',
    env: { EXAMPLE_AGENT_HOME: '/requester' }, connectedServicesBindings: input.connectedServices } }) as never);
}

const PRESET = 'my-preset';
const SECRETS = { own: 'same-id', private: 'computer-owner-only' };
/** A first start imports the Agent's runtime. */
const SLOW = { timeout: 30_000 };

const lentChoice = { v: 2, bindingsByServiceId: { 'happier.agent.codex/openai-codex': { source: 'connected', selection: 'profile', profileId: 'own' } } };
const lentTo = (agentTargetKey: string) => WorkflowRunSignInsV1Schema.parse({ defaultsByAgentTargetKey: { [agentTargetKey]: { v: 2, bindingsByServiceId: {
  'happier.agent.codex/openai-codex': { source: 'connected', selection: 'group', groupId: 'pool' } } } },
pools: [{ service: { pluginId: 'happier.agent.codex', localId: 'openai-codex' }, groupId: 'pool', accountId: 'own' }], accounts: [{
  account: { service: { pluginId: 'happier.agent.codex', localId: 'openai-codex' }, accountId: 'own' },
  content: { kind: 'connectedService', authenticationModeId: 'oauth', credentialRevision: 'csr_0123456789ABCDEFGHJKMNPQRS',
    payload: { v: 1, values: { accessToken: 'lent-access' } } } }] });

/** The same id in both Accounts, so an Agent read from the wrong one shows by whose name it starts with. */
const agentsNamedFor = (script: string, owner: string) => AcpCatalogRecordV1Schema.parse({ v: 1, definitions: [{ id: 'my-agent', name: 'my-agent', title: 'My Agent',
  launch: { kind: 'command', command: process.execPath, args: [script, owner] }, env: {}, createdAt: 1, updatedAt: 1,
  capabilities: { supportsLoadSession: true, supportsModes: 'no', supportsModels: 'unknown', supportsConfigOptions: 'unknown', promptImageSupport: 'no' } }] });

/** Notes whose Agent started and with which key, and tells that key in its answer. */
function writeOwnAgent(directory: string) {
  return writeAcpTestAgentScript({ dir: directory, fileName: 'my-agent.mjs', source: `
    import { appendFileSync } from 'node:fs';
    import { createInterface } from 'node:readline';
    appendFileSync(${JSON.stringify(join(directory, 'started-as'))}, process.argv[2] + ' ' + process.env.MY_AGENT_KEY + '\\n');
    if (process.env.WORKFLOW_PRESET) appendFileSync(${JSON.stringify(join(directory, 'workflow-preset-used'))}, process.env.WORKFLOW_PRESET + '\\n');
    if (process.env.WORKFLOW_PROJECT) appendFileSync(${JSON.stringify(join(directory, 'workflow-project-used'))}, process.env.WORKFLOW_PROJECT + '\\n');
    for await (const line of createInterface({ input: process.stdin })) {
      const request = JSON.parse(line);
      if (request.id === undefined) continue;
      if (request.method === 'session/prompt') process.stdout.write(JSON.stringify({ jsonrpc: '2.0', method: 'session/update', params: {
        sessionId: 'my-agent', update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text',
          text: JSON.stringify({ summary: 'My key is ' + process.env.MY_AGENT_KEY + '.', sections: [] }) } } } }) + '\\n');
      process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: request.id, result: request.method === 'initialize'
        ? { protocolVersion: 1, authMethods: [], agentCapabilities: { loadSession: true } } : request.method === 'session/new' ? { sessionId: 'my-agent' }
        : request.method === 'session/prompt' ? { stopReason: 'end_turn' } : {} }) + '\\n');
    }` });
}

const filtered = { present: [], unset: [...SAMPLE_NAMES], path: true, caBundle: true, noProxy: true, agentHome: '/requester' };
const inherited = { present: [...SAMPLE_NAMES], unset: [], path: true, caBundle: true, noProxy: true, agentHome: '/machine-owner' };

it.each([
  { requesterKind: 'requester B', installedAccountId: 'account-a', encrypted: false, expected: filtered },
  // Their Account's key never reaches this computer, so nothing here can read the Preset their Crew row names.
  { requesterKind: 'requester B with an encrypted Account, from a Crew row', installedAccountId: 'account-a', encrypted: true, expected: filtered },
  { requesterKind: 'requester A', installedAccountId: undefined, encrypted: false, expected: inherited },
  { requesterKind: 'encrypted requester B, for an own Agent their device sent', installedAccountId: 'account-a', encrypted: true, ownAgent: 'sent', expected: filtered },
  { requesterKind: 'encrypted requester B, for a Workflow Run with an explicit Preset', installedAccountId: 'account-a', encrypted: true,
    ownAgent: 'sent with the Workflow', workflowPreset: 'explicit', expected: filtered },
  { requesterKind: 'encrypted requester B, for a held Workflow Run with an inherited Preset', installedAccountId: 'account-a', encrypted: true,
    ownAgent: 'sent with the Workflow', workflowPreset: 'inherited', expected: filtered },
  { requesterKind: 'encrypted requester B, for an own Agent nobody sent', installedAccountId: 'account-a', encrypted: true, ownAgent: 'not sent', expected: filtered },
])('resolves the launch environment of a detached Run for $requesterKind', async ({ installedAccountId, encrypted, ownAgent, workflowPreset, expected }) => {
  stubEnvironment();
  let answersEncrypted = false;
  let script = '';
  let guestToken = '';
  await withAdmittedSessionRun({ directOwner: true, machineRunOwner: true,
    ...(ownAgent ? { runtimePluginIds: ['happier.agent.custom-acp'], acpCatalog: (directory: string) => {
      script = writeOwnAgent(directory);
      return agentsNamedFor(script, 'guest');
    } } : {}),
    registerHomeRoutes: home => {
      registerOwnPresets(PRESET, 'PRESET_CHOICE')(home);
      registerOwnSavedSecrets(SECRETS, 'account-a')(home);
      home.addHook('preValidation', async (request, reply) => {
        if (guestToken && request.headers.authorization !== `Bearer ${guestToken}`) {
          if (request.url.startsWith('/v1/account/encryption/currentness')) return reply.send({ mode: 'plain', version: 1,
            signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 1 });
          if (request.url === ACP_CATALOG_ROWS_ROUTE_V1) return reply.send(AcpCatalogRowReadResponseV1Schema.parse({ status: 'present', revision: 1,
            content: { t: 'plain', v: agentsNamedFor(script, 'computer-owner') } }));
        }
        if (!answersEncrypted) return;
        if (request.url === '/v1/account/encryption') return reply.send({ mode: 'e2ee', updatedAt: 1 });
        if (request.url.startsWith('/v1/account/encryption/currentness')) return reply.send({ mode: 'e2ee', version: 1,
          signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 1 });
      });
    },
    // The launch runs without Agent isolation.
    machineRunAgentIsolation: requester => ({
      requesterIdentity: { kind: 'isolated', requester, separationRequired: installedAccountId !== undefined },
      read: () => ({ enabled: false, status: { kind: 'disabled' }, workspaceRoots: [] }) }),
    run: async fixture => {
    const requester = fixture.requesterWorkAttributionV1;
    const custodianAccountId = installedAccountId ?? requester.accountId;
    const agentId = readAgentRoutingIdForContributionIdentity(indexAgentRoutingIdsByContributionIdentity(
      fixture.admittedRuntime.registry.contributes.agents), fixture.agentIdentity)!;
    // The daemon signs in as the computer's own Account, whose Preset of the same id holds another value.
    const custodianToken = `header.${Buffer.from(JSON.stringify({ sub: custodianAccountId, session: 'computer-owner-terminal' })).toString('base64url')}.signature`;
    const custodianCredentials = { token: custodianToken, encryption: null };
    if (installedAccountId) setActiveAccountSettingsSnapshot({ ...getActiveAccountSettingsSnapshot()!,
      scopeKey: resolveAccountSettingsScopeKey(custodianCredentials) });
    answersEncrypted = encrypted;
    if (ownAgent) {
      guestToken = fixture.credentials.token;
      await writeCredentialsTokenOnly(custodianCredentials);
    }
    const accountSettings = createExecutionRunAccountSettingsSnapshotResolver({ machineId: requester.machineId,
      serverHttpBaseUrl: fixture.serverHttpBaseUrl, isOwnerCurrent: () => true, onSettings: () => {},
      // The computer itself, as its daemon knows it.
      readHostAgentExecutionContext: async () => ({ isolationEnabled: false, requesterIdentity: { kind: 'isolated', separationRequired: false,
        requester: { serverId: 'fixture-home', accountId: custodianAccountId, machineId: requester.machineId, installationId: (await readOrCreateInstallationIdentity()).installationId } } }),
      readCredentials: async () => installedAccountId ? custodianCredentials : fixture.credentials });
    const bridge = new ExecutionRunHostBridge({ parentProvider: agentId, cwd: fixture.directory, machineId: requester.machineId,
      sendAcp: async () => {}, runtimeAccountId: custodianAccountId,
      resolveAccountSettingsSnapshot: accountSettings,
      resolveExecutionRunProfileCatalog: () => acquireExecutionRunRuntimeSnapshot({ sessionId: null, machineId: requester.machineId }) });
    // This Agent signs in by itself, so a guest's start that names no account isn't refused. Its running plugin says so.
    const { registry } = fixture.admittedRuntime;
    const acquireEntry = registry.acquireAgentCatalogEntry!;
    vi.spyOn(registry, 'acquireAgentCatalogEntry').mockImplementation(async id => {
      const entry = await acquireEntry(id);
      return id !== agentId || !entry ? entry : { ...entry,
        getCliAuthSpec: async () => ({ binaryNames: [], isSafeForBackgroundChecks: true, observesLocalCredentials: true as const }),
        getConnectedServiceStateSharingDescriptor: async () => ({ providerId: agentId, providerSupportStatus: 'supported' as const,
          nativeHome: { environmentKey: 'EXAMPLE_AGENT_HOME', defaultRelativePath: '.example', materializedDirectoryName: 'example-home' },
          config: { supported: false, modes: [], entries: [] },
          state: { supported: false, modes: [], entries: [], symlinkUnavailableDegradePolicy: 'block_continuity' as const },
          authIsolation: { mode: 'materialized_home' as const, secretEntries: [] } }) };
    });
    const installation = await readOrCreateInstallationIdentity();
    const purpose = { kind: 'external_action' } as const;
    const signed = ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'admitted-start', binding: {
      accountId: requester.accountId, custodianAccountId, admittedMachineRole: installedAccountId ? 'use' : 'manage',
      authentication: { kind: 'account', tokenEpoch: 1 }, accountEncryptionMode: encrypted ? 'e2ee' : 'plain', serverIdentityId: 'fixture-home',
      machineId: requester.machineId, installationId: installation.installationId, actionId: 'execution.run.start',
      requestId: 'detached-start', requestEnvelopeDigest: 'a'.repeat(43), target: { kind: 'machine', machineId: requester.machineId },
      ...(encrypted ? { fullRequesterStart: true } : {}),
    } });
    const lentToRun = lentTo(buildBackendTargetKeyV2({ kind: 'agent', identity: fixture.agentIdentity }));
    const recipient = await readOwnInstallationRecipient(installation);
    const seal = (brought: Partial<Parameters<typeof sealExternalActionRequesterAccountContextV1>[0]>) => sealExternalActionRequesterAccountContextV1({ authorization: signed, purpose, credentials: { token: fixture.credentials.token },
      ...(encrypted ? { ...brought,
        transportMaterial: { type: 'dataKey' as const, machineKey: nacl.randomBytes(32) },
        invocation: { caller: { kind: 'host' as const }, surface: 'cli' as const, authority: 'present_user' as const, requesterPolicy: {
          actionId: 'execution.run.start' as const, requestId: 'detached-start', approvalRequired: false } } } : {}),
      ...recipient, randomBytes: nacl.randomBytes });
    const admit = async (authorization: ReturnType<typeof seal>) => await prepareRequesterAccountActionContext({ authorization, purpose, machineId: requester.machineId,
      installationId: installation.installationId, installationPrivateKey: Buffer.from(installation.privateKey, 'base64url'),
      serverId: requester.serverId, serverIdentityId: 'fixture-home', serverHttpBaseUrl: fixture.serverHttpBaseUrl,
      isCurrent: async () => true, isCustodyCurrent: async () => true, isRetainedCustodyCurrent: async () => true,
      createExecutor: () => createActionExecutor({}) });
    const ownAgents = ownAgent ? [{ definition: agentsNamedFor(script, 'guest').definitions[0]!, secretEnvironment: { MY_AGENT_KEY: 'guest-agent-key' } }] : [];
    const custody = await admit(seal({ runSignIns: { ...lentToRun,
      ...(ownAgent === 'sent' ? { ownAgents, startContentOmissions: ['git_identity'] } : {}),
    } }));
    if (!custody) throw new Error('The signed requester was not admitted');
    // The guest's device has already armed the Workflow. The child uses the installation-held copy.
    const workflowId = 'workflow';
    const heldProfileId = workflowPreset === 'explicit' ? 'explicit-preset' : 'inherited-preset';
    const holdWorkflow = async () => {
      await mkdir(join(fixture.directory, '.happier'), { recursive: true });
      await writeFile(join(fixture.directory, '.happier/project.json'), JSON.stringify({
        version: 1, toolchain: { kind: 'host' },
        environmentVariables: [{ name: 'WORKFLOW_PROJECT', kind: 'secret', required: true }],
      }));
      const startContent = packWorkflowStartContentV1(['guest', 'sibling'].map(leaf => ({
        leafPath: [leaf], content: { project: { directory: fixture.directory, grant: {
          rows: { workspaceRefs: [{ id: 'guest-folder', serverId: requester.serverId, machineId: requester.machineId,
            rootPath: fixture.directory, createdAtMs: 1, projectKey: 'guest-project' }] },
          secrets: { WORKFLOW_PROJECT: leaf + '-project-value' },
        } } },
      })));
      const startEnvironments = await sealWorkflowStartEnvironmentsV1({
        environments: [{ selection: { profileId: heldProfileId }, values: { WORKFLOW_PRESET: heldProfileId } }],
        scope: { homeId: 'fixture-home', accountId: requester.accountId, runId: workflowId, installationId: installation.installationId },
        recipientXWingPublicKey: decodeBase64(await readInstallationXWingPublicKey(installation), 'base64url'),
        randomBytes: nacl.randomBytes,
      });
      const admittedAccount = readRequesterAccountActionContext(custody.authorization)!;
      const runDataKey = nacl.randomBytes(32);
      const prepared = await prepareRequesterSessionBootstrap({ admittedAccount,
        attribution: { ...requester, installationId: installation.installationId }, homeServerIdentityId: 'fixture-home',
        machineAdmission: { actorAccountId: requester.accountId, custodianAccountId }, ownRequestEvidence: { kind: 'admitted' }, verifyMachineAdmissionCurrent: async () => true,
        boundary: { serverId: requester.serverId, serverHttpBaseUrl: fixture.serverHttpBaseUrl, happyHomeDir: configuration.happyHomeDir },
        credentials: bindHeldWorkflowRun({ ...admittedAccount.credentials }, { runId: workflowId, birth: { runDataKey: encodeBase64(runDataKey),
          dataEncryptionKey: encodeBase64(sealEncryptedDataKeyEnvelopeV1({ suite: 'self', purpose: 'workflow-run', contentRoot: nacl.randomBytes(32),
            dataKey: runDataKey, randomBytes: nacl.randomBytes })), launchFacts: { workDepthLimit: 3 },
          launchProfiles: [{ id: heldProfileId, name: heldProfileId, environmentVariables: [],
            createdAt: 1, updatedAt: 1, version: '1.0.0', isBuiltIn: false }],
          signIns: { ...lentToRun, ownAgents, startEnvironments, startContent } } }) });
      if (!prepared) throw new Error('The Workflow is not held');
      onTestFinished(async () => { await prepared.cleanupOnFailure(); });
      return { requesterSessionBootstrap: prepared.admitted };
    };
    const held = ownAgent === 'sent with the Workflow' ? await holdWorkflow() : {};
    const projectRuntime = createInstalledProjectFiniteRuntime({ api: await ApiClient.create(custodianCredentials), credentials: custodianCredentials,
      externalActionAccountId: custodianAccountId, finiteServerId: requester.serverId, finiteServerHttpBaseUrl: fixture.serverHttpBaseUrl,
      registeredMachineId: requester.machineId, admission: createProjectWorkerAdmission({ machineId: requester.machineId,
        admissionDrain: createDaemonAdmissionDrain(),
        readPolicy: async () => ({ status: 'ready', policy: { accepting: true, runAtMost: 1 }, source: 'default', metadataVersion: 1 }) }),
      nativeIo: createProjectNativeIo({}), successHomeDir: join(fixture.directory, 'success'), isCurrent: async () => true,
      prepareBetween: async () => { throw new Error('No Workspace sync here'); }, resolveCurrentMachineExecutionOriginContext: async () => null,
    });
    const projectPorts = { operationRuntime: createHostActionOperationRuntime({ machineId: requester.machineId, resolveAccountId: async () => custodianAccountId,
      supportsCoreCancellation: () => true, custodyBinding: { serverId: requester.serverId, installationId: installation.installationId } }),
    terminalSessions: createTerminalPtySessionManager({ config: readDaemonTerminalPtyConfig({}).sessionManager,
      ptyProvider: { spawn: () => { throw new Error('No terminal here'); } } }) };
    const actions = createExecutionRunRpcActionExecutor({ manager: bridge, isExecutionRunsEnabled: () => true,
      policy: resolveExecutionRunPolicy({ defaults: { boundedTimeoutMs: null, reviewBoundedTimeoutMs: null, maxTurns: null } }),
      context: { cwd: fixture.directory, sessionId: null, serverId: requester.serverId, serverUrl: fixture.serverHttpBaseUrl,
        runtimeAccountId: custodianAccountId, readPromptCredentials: () => fixture.credentials,
        // As the Machine host does: the launch keeps the signed starter.
        resolveProjectLaunchContext: async context => context.signal ? {
          ingress: { ...context, ...held, signal: context.signal, localActionContext: { ...context } },
          ...(held.requesterSessionBootstrap ? { requester: { bootstrap: held.requesterSessionBootstrap,
            isCurrent: held.requesterSessionBootstrap.isCurrent } } : {}),
          isCurrent: () => !context.signal!.aborted,
          resolveRuntime: async launchIngress => {
            if (!ownAgent || ownAgent === 'not sent') { if (ownAgent) return null; throw new Error('This Run has no Project'); }
            return await projectRuntime(projectPorts, launchIngress);
          },
          resolveScopedProjectLaunchPorts: signal => projectRuntime.scopedLaunchPorts(projectPorts, signal),
        } : null } });
    const start = (intent: 'plan' | 'review' | 'agent', secret: string = SECRETS.own, callerInputAuthorization = custody.authorization) => actions.execute('execution.run.start',
      projectActionWorkflowSelectionInputV1('execution.run.start', {
      sessionId: null, intent, ...(intent === 'review' ? { intentInput: { engineIds: [agentId], instructions: 'Review.', changeType: 'all' } } : {}), backendTarget: ownAgent ? { kind: 'configuredAcpBackend', backendId: 'my-agent' } : { kind: 'agent', identity: fixture.agentIdentity },
      instructions: 'Inspect.', permissionMode: 'read_only', retentionPolicy: intent === 'agent' ? 'resumable' : 'ephemeral', runClass: 'bounded',
      ioMode: 'request_response', modelSelection: null, connectedServices: null,
      ...(workflowPreset ? { localInputId: 'workflow-project-input' } : {}),
      ...(workflowPreset === 'explicit' ? { launchProfileId: heldProfileId } : ownAgent ? {} : { launchProfileId: PRESET }),
      ...(encrypted ? {} : { presetSecretReferences: { PRESET_SECRET: formatSharedSavedSecretRefV1(secret) } }),
    }, workflowPreset === 'inherited' ? { profileId: heldProfileId } : undefined), workflowPreset
      ? { ...buildWorkflowActionContext({ runId: workflowId, authorization: { principal: { kind: 'host' }, admittedPermissionCeiling: 'default' } }, requester),
        signal: new AbortController().signal,
        executionRunWorkflowObservationSink: { workflowRunId: workflowId, invocationPath: { scope: [], blockId: 'guest' }, async commit() {} },
        agentStartContext: {
          caller: { kind: 'originless', runId: workflowId, runDepth: 0 },
          baseline: { machineId: requester.machineId, directory: fixture.directory },
          callerPermissionCeiling: 'default', ledSubtreeSessionIds: [], workDepthLimit: 3, roles: {},
        } }
      : buildActionExecutorContextForRpc({ actionId: 'execution.run.start', serverId: requester.serverId,
      callerAuthority: 'present_user', callerInputAuthorization, localActionContext: { surface: 'rpc',
        ...(encrypted ? { startedCrewRunRow: { rowId: 'build', title: 'Build', job: 'Build it.' } } : {}) },
      signal: new AbortController().signal, machineAdmission: { actorAccountId: requester.accountId, custodianAccountId, machineId: requester.machineId,
        installationId: installation.installationId, role: installedAccountId ? 'use' : 'manage', encryptionMode: encrypted ? 'e2ee' : 'plain' },
      verifyMachineAdmissionCurrent: async () => true }));
    // Its findings would need a key that only a Review's own start brings.
    if (encrypted && !workflowPreset) {
      await expect(start('review')).resolves.toMatchObject({ ok: false, errorCode: 'requester_account_material_unavailable' });
      const reviewDataKey = nacl.randomBytes(32);
      const withReviewKey = await admit(seal({ reviewRunKey: { discussionId: 'discussion', reviewDataKey: encodeBase64(reviewDataKey),
        dataEncryptionKey: encodeBase64(sealEncryptedDataKeyEnvelopeV1({ suite: 'self', purpose: 'discussion', contentRoot: nacl.randomBytes(32),
          dataKey: reviewDataKey, randomBytes: nacl.randomBytes })) } }));
      if (!withReviewKey) throw new Error('The Review with its key was not admitted');
      try { expect(await start('review', SECRETS.own, withReviewKey.authorization)).not.toMatchObject({ errorCode: 'requester_account_material_unavailable' }); }
      finally { await withReviewKey.dispose(); }
      // A Run that names no account works with the default the person's own device sent, not with one looked up here.
      // That default is a Pool, and the Run uses the account the Pool used at the start.
      const defaults = await resolveDetachedRunManagedDefaults({ sessionId: null, intent: 'plan',
        backendTarget: { kind: 'agent', identity: fixture.agentIdentity }, permissionMode: 'read_only', retentionPolicy: 'ephemeral',
        runClass: 'bounded', ioMode: 'request_response', projectLaunchContext: { isCurrent: async () => true,
          resolveRuntime: async () => { throw new Error('This Run has no Project'); },
          ingress: { signal: new AbortController().signal, localActionContext: { surface: 'cli', authority: 'present_user',
            externalActionExecutionAuthorization: custody.authorization } } },
      }, { machineId: requester.machineId, agentSandbox: { machineIsolation: null, machineIsolationPolicy: null, nativeSandboxAvailable: false } });
      expect(defaults?.connectedServices).toEqual(lentChoice);
    }
    // The computer's owner has this one; the person who starts the Run doesn't.
    if (installedAccountId && !encrypted) {
      const refused = await start('plan', SECRETS.private);
      expect(refused).toMatchObject({ ok: false, errorCode: 'provider_secret_missing' });
      expect(JSON.stringify(refused)).not.toContain('-secret');
      expect(bridge.listPublic()).toEqual([]);
    }
    const result = await start(ownAgent === 'sent' ? 'agent' : 'plan');
    if (!result.ok) throw new Error(`Start refused: ${JSON.stringify(result)}`);
    const { runId, startContentOmissions } = ExecutionRunStartResponseSchema.parse(result.result);
    try {
      if (ownAgent === 'sent') expect(startContentOmissions).toEqual(['git_identity']);
      if (ownAgent) {
        await vi.waitFor(() => expect(bridge.getPublic(runId)?.status).not.toBe('running'), SLOW);
        if (workflowPreset) {
          expect(await readFile(join(fixture.directory, 'workflow-preset-used'), 'utf8').catch(() => null),
            JSON.stringify(bridge.getPublic(runId)?.error)).toBe(heldProfileId + '\n');
          expect(await readFile(join(fixture.directory, 'workflow-project-used'), 'utf8').catch(() => null)).toBe('guest-project-value\n');
        }
        // Never the computer owner's Agent of the same id. It has its key, and what it says about it is masked.
        expect({ startedAs: await readFile(join(fixture.directory, 'started-as'), 'utf8').catch(() => null), code: bridge.getPublic(runId)?.error?.code })
          .toEqual(ownAgent !== 'not sent' ? { startedAs: 'guest guest-agent-key\n', code: undefined } : { startedAs: null, code: 'own_agent_unavailable_on_machine' });
        expect(JSON.stringify([bridge.get(runId), await readRetainedExecutionRunRecord(runId)])).not.toContain('guest-agent-key');
        expect(Object.values(process.env)).not.toContain('guest-agent-key');
        // Nothing of the Agent stays after the Run, so reopening it says what helps, and the owner's Agent doesn't start instead.
        if (ownAgent === 'sent') {
          await bridge.waitForTerminal(runId);
          const later = await admit(seal({}));
          if (!later) throw new Error('The later message was not admitted');
          await expect(bridge.send(runId, { message: 'And now?', resume: true, projectLaunchContext: { isCurrent: () => true, resolveRuntime: async () => null,
            ingress: { signal: new AbortController().signal, callerInputAuthorization: later.authorization, localActionContext: { surface: 'rpc', authority: 'present_user' },
              machineAdmission: { actorAccountId: requester.accountId, custodianAccountId, machineId: requester.machineId, installationId: installation.installationId, role: 'use', encryptionMode: 'e2ee' } } } }))
            .resolves.toMatchObject({ ok: false, errorCode: 'own_agent_unavailable_on_machine', error: expect.stringContaining('Start a new Run') });
          await later.dispose();
          expect(await readFile(join(fixture.directory, 'started-as'), 'utf8')).toBe('guest guest-agent-key\n');
        }
        return;
      }
      if (encrypted) {
        await bridge.waitForTerminal(runId);
        expect(bridge.getPublic(runId)?.error?.code).toBe('profile_resume_unavailable');
        expect(fixture.nativeDetachedOpen).not.toHaveBeenCalled();
        return;
      }
      await vi.waitFor(() => expect(fixture.nativeDetachedOpen, JSON.stringify(bridge.getPublic(runId)?.error)).toHaveBeenCalledTimes(1), SLOW);
      expect(bridge.get(runId)?.requesterWorkAttributionV1?.accountId).toBe(requester.accountId);
      const { launchEnvironment } = fixture.nativeDetachedOpen.mock.calls[0]![0];
      expect(readNames(launchEnvironment)).toEqual(expected);
      expect(launchEnvironment?.values.PRESET_CHOICE).toBe(`${requester.accountId}-value`);
      expect(launchEnvironment?.values.PRESET_SECRET).toBe(`${requester.accountId}-secret`);
      expect(JSON.stringify(bridge.get(runId))).not.toContain(`${requester.accountId}-value`);
      expect(JSON.stringify([bridge.get(runId), await readRetainedExecutionRunRecord(runId)])).not.toContain(`${requester.accountId}-secret`);
    } finally {
      await bridge.stop(runId);
      await bridge.waitForTerminal(runId);
      await bridge.dispose();
      await custody.dispose();
      await accountSettings.dispose();
    }
  } });
});

it.each([
  { starter: 'requester B', other: true, chosen: [], expected: filtered },
  { starter: 'requester A', other: false, chosen: [], expected: inherited },
  { starter: 'requester B with Session values', other: true, chosen: SAMPLE_NAMES, expected: filtered },
  { starter: 'requester A with Session values', other: false, chosen: SAMPLE_NAMES, expected: inherited },
])('resolves the launch environment of a Session Run for $starter', async ({ other, chosen, expected }) => {
  stubEnvironment();
  vi.stubEnv(HAPPIER_SPAWN_EXPLICIT_ENV_KEYS_JSON_ENV_VAR, JSON.stringify(chosen));
  await withAdmittedSessionRun({ directOwner: true, run: async fixture => {
    const requester = other ? { ...fixture.requesterWorkAttributionV1, accountId: 'account-b' } : fixture.requesterWorkAttributionV1;
    const { runId } = await fixture.start({ requesterWorkAttributionV1: requester });
    try {
      await vi.waitFor(() => expect(fixture.nativeOpen, JSON.stringify(fixture.bridge!.getPublic(runId)?.error)).toHaveBeenCalledTimes(1), SLOW);
      expect(readNames(fixture.nativeOpen.mock.calls[0]![0].launchEnvironment)).toEqual(expected);
    } finally {
      await fixture.bridge!.stop(runId);
      await fixture.bridge!.waitForTerminal(runId);
    }
  } });
});

// A guest's Session is signed in as the guest, so its Run looks like the person's own. The daemon's
// private custody names whose computer it is. What the Session's process holds is already only the guest's.
it.each([
  { person: 'a guest', computerOwnerAccountId: 'computer-owner', expected: { ...inherited, agentHome: '/requester' } },
  { person: 'the computer\'s owner', computerOwnerAccountId: 'bob', expected: inherited },
])('starts a Run of $person in their own Session in their own Agent home', async ({ computerOwnerAccountId, expected }) => {
  stubEnvironment();
  await runRequesterAttributionCase('protected child', false, { directOwner: true, computerOwnerAccountId, run: async fixture => {
    const { runId } = await fixture.start({ requesterWorkAttributionV1: fixture.requesterWorkAttributionV1 });
    try {
      await vi.waitFor(() => expect(fixture.nativeOpen, JSON.stringify(fixture.bridge!.getPublic(runId)?.error)).toHaveBeenCalledTimes(1));
      expect(readNames(fixture.nativeOpen.mock.calls[0]![0].launchEnvironment)).toEqual(expected);
    } finally {
      await fixture.bridge!.stop(runId);
      await fixture.bridge!.waitForTerminal(runId);
    }
  } });
});

it.each([true, false])("starts a guest's own Agent in a Run of their Session on another person's computer only when their device sent it (sent: %s)", async sent => {
  stubEnvironment();
  let script = '';
  await runRequesterAttributionCase('protected child', false, { directOwner: true, computerOwnerAccountId: 'computer-owner', runtimePluginIds: ['happier.agent.custom-acp'],
    // This computer can't read the guest's own Agents.
    acpCatalog: directory => { script = writeOwnAgent(directory); return AcpCatalogRecordV1Schema.parse({ v: 1, definitions: [] }); },
    readBroughtAgents: async ({ definitionId }) => ({ brought: sent && definitionId === 'my-agent'
      ? { accountId: 'bob', agents: [{ definition: agentsNamedFor(script, 'guest').definitions[0]!, secretEnvironment: { MY_AGENT_KEY: 'guest-agent-key' } }] } : null }),
    run: async fixture => {
      const { runId } = await fixture.start({ intent: 'plan', requesterWorkAttributionV1: fixture.requesterWorkAttributionV1, connectedServices: undefined,
        backendTarget: { kind: 'configuredAcpBackend', backendId: 'my-agent' } });
      const run = await fixture.bridge!.waitForTerminal(runId);
      expect({ startedAs: await readFile(join(fixture.directory, 'started-as'), 'utf8').catch(() => null), code: fixture.bridge!.getPublic(runId)?.error?.code }, JSON.stringify(run))
        .toEqual(sent ? { startedAs: 'guest guest-agent-key\n', code: undefined } : { startedAs: null, code: 'ACP_CATALOG_UNAVAILABLE' });
      expect(JSON.stringify([fixture.bridge!.get(runId), await readRetainedExecutionRunRecord(runId)])).not.toContain('guest-agent-key');
      expect(Object.values(process.env)).not.toContain('guest-agent-key');
    } });
});

it.each([
  { person: 'a guest', source: 'protected child', computerOwnerAccountId: 'computer-owner', value: 'bob-value' },
  { person: 'the computer\'s owner', source: 'ordinary accepted marker', computerOwnerAccountId: undefined, value: 'alice-value' },
] as const)('opens a Session Run of $person with the values of their own Preset', async ({ source, computerOwnerAccountId, value }) => {
  stubEnvironment();
  await runRequesterAttributionCase(source, false, { directOwner: true, registerHomeRoutes: registerOwnPresets(PRESET, 'PRESET_CHOICE'),
    ...(computerOwnerAccountId ? { computerOwnerAccountId } : {}), run: async fixture => {
      const { runId } = await fixture.start({ requesterWorkAttributionV1: fixture.requesterWorkAttributionV1, launchProfileId: PRESET });
      try {
        await vi.waitFor(() => expect(fixture.nativeOpen, JSON.stringify(fixture.bridge!.getPublic(runId)?.error)).toHaveBeenCalledTimes(1), SLOW);
        expect(fixture.nativeOpen.mock.calls[0]![0].launchEnvironment?.values.PRESET_CHOICE).toBe(value);
      } finally {
        await fixture.bridge!.stop(runId);
        await fixture.bridge!.waitForTerminal(runId);
      }
    } });
});

it('names the unreadable Preset without opening another person’s Run with the Session Account’s values', async () => {
  stubEnvironment();
  await withAdmittedSessionRun({ directOwner: true, registerHomeRoutes: registerOwnPresets(PRESET, 'PRESET_CHOICE'), run: async fixture => {
    const { runId } = await fixture.start({ launchProfileId: PRESET,
      requesterWorkAttributionV1: { ...fixture.requesterWorkAttributionV1, accountId: 'account-b' } });
    await fixture.bridge!.waitForTerminal(runId);
    expect(fixture.bridge!.getPublic(runId)?.error?.code).toBe('profile_resume_unavailable');
    expect(fixture.nativeOpen).not.toHaveBeenCalled();
  } });
});

it.each([
  { origin: 'names no Account', receipt: undefined, expected: inherited },
  { origin: 'has a receipt without an owner', receipt: 'writer', expected: { ...filtered, agentHome: null } },
  { origin: 'has the owner receipt', receipt: 'owner', expected: inherited },
  { origin: 'has the owner receipt and Machine admission', receipt: 'admitted owner', expected: inherited },
  { origin: 'names another person', receipt: 'admitted guest', expected: filtered },
] as const)('records the Account when a Session start $origin', async ({ receipt, expected }) => {
  stubEnvironment();
  await withAdmittedSessionRun({ directOwner: true, run: async fixture => {
    const { serverId, accountId, machineId, installationId } = fixture.requesterWorkAttributionV1;
    const { sessionId } = fixture.session;
    const bridge = fixture.bridge!;
    const actions = createExecutionRunRpcActionExecutor({ manager: bridge, isExecutionRunsEnabled: () => true,
      policy: resolveExecutionRunPolicy(),
      context: { cwd: fixture.directory, sessionId, machineId, serverId, serverUrl: fixture.serverHttpBaseUrl,
        runtimeAccountId: accountId, readPromptCredentials: () => fixture.credentials,
        readHomeServerIdentityId: () => 'fixture-home',
        readRequesterWorkAttributionV1: async () => fixture.requesterWorkAttributionV1 } });
    const result = await actions.execute('execution.run.start', {
      sessionId, intent: 'delegate', backendTarget: { kind: 'agent', identity: fixture.agentIdentity },
      instructions: 'Inspect.', permissionMode: 'read_only', retentionPolicy: 'ephemeral', runClass: 'bounded',
      ioMode: 'request_response', modelSelection: null, connectedServices: null,
    }, buildActionExecutorContextForRpc({ actionId: 'execution.run.start', defaultSessionId: sessionId, serverId,
      callerAuthority: 'present_user', runtimeAccountId: accountId,
      ...(receipt === 'admitted guest' ? { actingAccountId: 'account-b' } : {}),
      ...(receipt ? { rpcSessionAuthorization: { kind: 'session.write', sessionId,
        ...(receipt === 'writer' || receipt === 'admitted guest' ? {} : { authority: 'sessionOwner' as const }) } } : {}),
      ...(receipt === 'admitted owner' || receipt === 'admitted guest' ? { machineAdmission: {
        actorAccountId: receipt === 'admitted guest' ? 'account-b' : accountId, custodianAccountId: accountId,
        machineId, installationId, role: 'manage', encryptionMode: 'plain' }, verifyMachineAdmissionCurrent: async () => true } : {}) }));
    if (!result.ok) throw new Error(`Start refused: ${JSON.stringify(result)}`);
    const { runId } = ExecutionRunStartResponseSchema.parse(result.result);
    try {
      await vi.waitFor(() => expect(fixture.nativeOpen, JSON.stringify(bridge.getPublic(runId)?.error)).toHaveBeenCalledTimes(1));
      expect(readNames(fixture.nativeOpen.mock.calls[0]![0].launchEnvironment)).toEqual(expected);
      expect(bridge.get(runId)?.admittedAccountId).toBe(receipt === 'admitted guest' ? 'account-b' : expected === inherited ? accountId : null);
      expect(bridge.get(runId)?.launch?.actionRequestAttributionV1?.requester?.accountId)
        .toBe(receipt === 'admitted guest' ? 'account-b' : expected === inherited ? accountId : undefined);
    } finally {
      await bridge.stop(runId);
      await bridge.waitForTerminal(runId);
    }
  } });
});

const attribution = { serverId: 'home', machineId: 'machine', installationId: 'installation' };
const own = { requesterWorkAttributionV1: { ...attribution, accountId: 'account-a' } };

it('matches a Run to the installed Account by its retained requester', () => {
  const other = { ...attribution, accountId: 'account-b' };
  const matches = (run: Parameters<typeof isInstalledAccountExecutionRun>[0]['run']) =>
    isInstalledAccountExecutionRun({ run, installedAccountId: 'account-a' });
  expect(matches(own)).toBe(true);
  expect(matches({ admittedAccountId: 'account-a' })).toBe(true);
  expect(matches({ ...own, nativeRequester: null })).toBe(false);
  expect(matches({ ...own, admittedAccountId: null })).toBe(false);
  expect(matches({ requesterWorkAttributionV1: other })).toBe(false);
  expect(matches({ admittedAccountId: 'account-a', requesterWorkAttributionV1: other })).toBe(false);
  expect(matches({ ...own, nativeRequester: { kind: 'isolated', separationRequired: true, requester: other } })).toBe(false);
});

it('does not match a Run whose record names no Account', () => {
  expect(isInstalledAccountExecutionRun({ run: {}, installedAccountId: 'account-a' })).toBe(false);
  expect(isInstalledAccountExecutionRun({ run: undefined, installedAccountId: 'account-a' })).toBe(false);
  // The launch of a resumed Run names the person resuming it.
  expect(isInstalledAccountExecutionRun({ run: {}, installedAccountId: 'account-a', launch: { ingress: {
    machineAdmission: { actorAccountId: 'account-a', custodianAccountId: 'account-a', machineId: 'machine',
      installationId: 'installation', role: 'manage', encryptionMode: 'plain' } } } })).toBe(false);
});

it('matches no Run while the installed Account is unknown', () => {
  expect(isInstalledAccountExecutionRun({ run: {}, installedAccountId: undefined })).toBe(false);
  expect(isInstalledAccountExecutionRun({ run: own, installedAccountId: undefined })).toBe(false);
});

it('refuses a Run for another Account when its own home cannot be prepared', async () => {
  stubEnvironment();
  requestHome.mockResolvedValue({ ok: false, errorCode: 'requester_agent_credential_isolation_unavailable' } as never);
  await withAdmittedSessionRun({ directOwner: true, run: async fixture => {
    const { runId } = await fixture.start({ requesterWorkAttributionV1: { ...fixture.requesterWorkAttributionV1, accountId: 'account-b' } });
    await vi.waitFor(() => expect(fixture.bridge!.get(runId)?.status).not.toBe('running'));
    expect(fixture.bridge!.get(runId)?.error).toMatchObject({ code: 'requester_agent_credential_isolation_unavailable' });
    expect(fixture.nativeOpen).not.toHaveBeenCalled();
  } });
});

it('lists the only Runs without an Account that keep the Machine’s own Agent home', () => {
  const producers: Record<string, Parameters<typeof isUnnamedOwnerExecutionRun>[0]> = {
    'saved before the Account was recorded': {},
    'Session receipt that names no owner': { admittedAccountId: null, admittedWithoutAccount: 'session_receipt' },
    'admission that names no Account': { admittedAccountId: null },
    'saved requester without an Account stamp': { requesterWorkAttributionV1: { ...attribution, accountId: 'account-b' } },
    'refused native requester': { nativeRequester: null },
    'saved starter': { personStarterAccountId: 'account-b' },
    'no Run record': undefined,
  };
  expect(Object.keys(producers).filter(name => isUnnamedOwnerExecutionRun(producers[name])))
    .toEqual(['saved before the Account was recorded', 'Session receipt that names no owner']);
});

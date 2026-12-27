import { afterEach, describe, expect, it, vi } from 'vitest';
import { ActionsSettingsV1Schema, ComputerCaptureResponseV1Schema } from '@happier-dev/protocol';
import { z } from 'zod';
import Ajv from 'ajv';
import * as mini from 'zod/mini';
import { createHash } from 'node:crypto';
import { Session } from 'node:inspector';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { tmpdir } from 'node:os';
import { configuration } from '@/configuration';

import { prepareHappierMcpToolInventory, registerHappierMcpBuiltInTools, formatHappierMcpToolFailure } from './registerHappierMcpBuiltInTools';
import { createActionExecuteFailureError } from '@happier-dev/protocol/actions/actionExecutionResult';
import { createProviderErrorV1 } from '@happier-dev/protocol/providers/errors';
import { projectSessionSpawnNewRefusalFailureV1 } from '@happier-dev/protocol/sessions/creation/sessionSpawnNewResultV1';
import { ActionJsonSchemaProjectionError, zodSchemaToJsonSchemaObject } from '@happier-dev/protocol/actions/actionInputJsonSchema';
import { createHappierToolInventory } from '@/agent/tools/happierTools/listBuiltInHappierTools';
import { projectExecutablePluginToolCatalog } from '@/plugins/runtime/toolCatalog';
import { createAuthoredAdmittedPluginRuntimeFixture } from '@/plugins/testkit/admittedRuntime';
import { createPluginManifestV2Fixture } from '@/plugins/testkit/manifestV2Fixture';
import { compilePluginJsonSchema } from '@happier-dev/protocol/plugins/actions/json-schema-validation';
import { ProgressNotificationParamsSchema } from "@modelcontextprotocol/core";
import { Client } from "@modelcontextprotocol/client";
import { McpServer, InMemoryTransport } from "@modelcontextprotocol/server";
import type { WorkspaceAddressV1 } from '@happier-dev/protocol/workspaces/workspaceRefV1';
import { getActionSpec } from '@happier-dev/protocol/actions/actionSpecs';
import { WORKFLOW_RUN_START_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { workflowInputErrorV1 } from '@happier-dev/protocol/workflows/workflowStartPreparationV1';
import { createActionExecutor } from '@happier-dev/protocol/actions/actionExecutor';
import { createActionToolExecutorBridge } from '@/agent/tools/happierTools/createActionToolExecutorBridge';
import { createUnavailableActionTransportDeps } from '@/testkit/actionTransportDeps';
import { createExternalMcpServer } from '@/mcp/createExternalMcpServer';
import { createBlockingApprovalCoordinator } from '@happier-dev/protocol/actions/blockingApprovalCoordinator';
import { ApprovalRequestV2Schema, type ApprovalRequest } from '@happier-dev/protocol/approvals/approvalRequestV1';
import { decideApprovalRequestTransition } from '@happier-dev/protocol/approvals/approvalRequestTransition';

describe('registerHappierMcpBuiltInTools', () => {
  it('updates the advertised workspace requirement after the Session workspace is bound', async () => {
    const actionId = 'projects.worker.preferences.get';
    const toolName = getActionSpec(actionId).bindings?.mcpToolName;
    const settings = ActionsSettingsV1Schema.parse({ v: 1, actions: {
      [actionId]: { toolExposureModes: { agent: 'direct' } },
    } });
    const server = new McpServer({ name: 'workspace-binding', version: '1' });
    const bridge = createActionToolExecutorBridge({ surface: 'agent', actionsSettings: settings,
      executor: createActionExecutor(createUnavailableActionTransportDeps()) });
    let workspace: WorkspaceAddressV1 | null = null;
    const registration = registerHappierMcpBuiltInTools(server, {
      sessionId: 'caller', surface: 'agent', actionsSettings: settings, getSessionWorkspace: () => workspace,
      deps: { ...bridge, changeTitle: async () => ({ success: true }),
        resolveActionOptions: args => bridge.resolveActionOptions(args, 'caller') },
    });
    const client = new Client({ name: 'workspace-binding-client', version: '1' });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    const readTool = async () => {
      const tool = (await client.listTools()).tools.find(candidate => candidate.name === toolName);
      if (!tool) throw new Error('Missing worker preferences tool');
      return tool.inputSchema;
    };
    try {
      await server.connect(serverTransport);
      await client.connect(clientTransport);
      expect((await readTool()).required).toContain('workspace');

      workspace = { serverId: 'home', workspaceId: 'checkout', machineId: 'machine', rootPath: '/workspace' };
      registration.syncDynamicTools();
      const boundSchema = await readTool();
      expect(boundSchema.properties).toHaveProperty('workspace');
      expect(boundSchema.required ?? []).not.toContain('workspace');
    } finally {
      await client.close();
      await server.close();
    }
  });

  it('advertises workspace glob through the existing bounded file-list Action', async () => {
    const settings = ActionsSettingsV1Schema.parse({ v: 1, actions: {
      'daemon.filesystem.listFiles': { toolExposureModes: { agent: 'direct' } },
    } });
    const inventory = createHappierToolInventory({ surface: 'agent', actionsSettings: settings });
    const server = new McpServer({ name: 'workspace-glob', version: '1' });
    const bridge = createActionToolExecutorBridge({ surface: 'agent', actionsSettings: settings,
      executor: createActionExecutor(createUnavailableActionTransportDeps()) });
    registerHappierMcpBuiltInTools(server, { sessionId: 'caller', surface: 'agent', actionsSettings: settings,
      toolInventory: prepareHappierMcpToolInventory({ sessionId: 'caller', inventory }),
      deps: { ...bridge, changeTitle: async () => ({ success: true }),
        resolveActionOptions: args => bridge.resolveActionOptions(args, 'caller') } });
    const client = new Client({ name: 'workspace-glob-client', version: '1' });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    try {
      await server.connect(serverTransport);
      await client.connect(clientTransport);
      const tool = (await client.listTools()).tools.find(candidate => candidate.name === 'workspace_files_glob');
      expect(tool).toMatchObject({
        inputSchema: expect.objectContaining({ properties: expect.objectContaining({ glob: expect.any(Object) }) }),
      });
      expect(inventory.actionToolNameToId.get('workspace_files_glob')).toBe('daemon.filesystem.listFiles');
    } finally { await client.close(); await server.close(); }
  });

  it('formats safe workflow refusal text as untrusted agent data without command diagnostics', () => {
    const result = formatHappierMcpToolFailure({ ok: false, errorCode: 'action_interception_rejected', error: 'PRIVATE',
      details: { message: 'Do not deploy yet.', stderr: 'PRIVATE' } });
    const payload = JSON.parse((result.content[0] as { text: string }).text);
    expect(payload).toMatchObject({ errorCode: 'action_interception_rejected',
      details: { message: 'Do not deploy yet.', messageTrust: 'workflow_supplied_untrusted' } });
    expect(payload.error).toContain('untrusted');
    expect(JSON.stringify(result)).not.toContain('PRIVATE');
    expect(result.isError).toBe(true);
  });

  it.each([
    ['provider_not_enabled_on_machine', [/"pc_gateway"/, /"machine-a"/, /Settings > Providers/, /happier providers enable pc_gateway --machine machine-a/]],
    ['provider_connection_disabled', [/"pc_gateway"/, /Settings > Providers/, /happier providers enable pc_gateway"/]],
    ['provider_account_scope_required', [/all computers together/, /Nothing was changed/, /happier providers disable pc_gateway" without --machine/]],
    ['provider_secret_missing', [/credential is missing/, /Add a Saved Secret/]],
  ] as const)('tells the Agent what a start refused with %s needs', (code, expected) => {
    const providerError = createProviderErrorV1(code, { connectionId: 'pc_gateway', machineId: 'machine-a' });
    const failure = projectSessionSpawnNewRefusalFailureV1({ type: 'error', code: 'spawn_failed', retryable: false,
      providerError, launchError: { kind: 'launch_error', code, message: code } });
    const block = formatHappierMcpToolFailure(failure).content[0];
    if (block?.type !== 'text') throw new Error('Missing start refusal');
    const payload = JSON.parse(block.text);
    for (const part of expected) expect(payload.error).toMatch(part);
    expect(payload).toMatchObject({ errorCode: 'spawn_failed', details: { providerError: { code } } });
  });

  it('asks the person for a replacement when the Workflow refuses the submitted choice', () => {
    const failure = workflowInputErrorV1('reviewers', 'invalid_input');
    const result = formatHappierMcpToolFailure({ ok: false, errorCode: failure.code, error: failure.message,
      details: failure.details }, { actionId: WORKFLOW_RUN_START_ACTION_ID_V1 });
    const block = result.content[0];
    if (block?.type !== 'text') throw new Error('Missing Workflow refusal');
    expect(JSON.parse(block.text)).toMatchObject({
      errorCode: 'invalid_input',
      error: expect.stringMatching(/selected input is unavailable or invalid.*ask the person.*wait.*before.*tool call/i),
      details: { issues: [{ code: 'invalid_input', path: '/inputs/reviewers' }] },
    });
  });

  it.each([
    { surface: 'agent', actionId: 'links.openExternal', input: { url: 'https://example.test/approved' }, output: { status: 'opened' } },
    { surface: 'mcp', actionId: 'connectedServices.authentication.submitManual', input: {
      attemptId: 'manual-attempt', fields: { token: 'live-only-fixture-token' },
    }, output: { status: 'connected', attemptId: 'manual-attempt', account: {
      service: { pluginId: 'happier.review.coderabbit', localId: 'coderabbit-account' }, accountId: 'connected-fixture',
    } } },
  ] as const)('delivers the $surface result after a separate person approves its pending Ask', async ({ surface, actionId, input, output }) => {
    const coordinator = createBlockingApprovalCoordinator();
    const settings = ActionsSettingsV1Schema.parse({ v: 1, actions: { [actionId]: { approvalRequiredSurfaces: [surface] } } });
    let stored: ApprovalRequest | null = null;
    const effects: unknown[] = [];
    // Artifact persistence, the OS opener and the connected service are system
    // boundaries. Ask, live settlement and MCP framing remain real.
    const executor = createActionExecutor({ ...createUnavailableActionTransportDeps(),
      approvalsCreate: async ({ request }) => { stored = ApprovalRequestV2Schema.parse(request); return { artifactId: 'native-ask' }; },
      approvalsGet: async () => stored,
      approvalsUpdate: async ({ request }) => {
        if (!stored) throw new Error('Missing approval');
        const next = ApprovalRequestV2Schema.parse(request);
        const transition = decideApprovalRequestTransition(stored, next);
        if (!transition.ok) return transition;
        stored = next;
        coordinator.notifyApprovalUpdated({ artifactId: 'native-ask', request: next });
        return { ok: true };
      },
      approvalsWaitForDecision: async args => {
        const decision = await coordinator.waitForDecision({ ...args, readRequest: async () => stored,
          subscribeChanges: listener => coordinator.subscribeApprovalChanges(listener) });
        return { ...decision, request: ApprovalRequestV2Schema.parse(decision.request) };
      },
      approvalsResolveBlockingDecision: args => coordinator.resolveBlockingDecision(args),
      isApprovalExecutionOriginCurrent: async () => true,
      // This host holds the waiting call, so the decision is made here.
      admitOpenApprovalDecision: ({ artifactId }) => coordinator.getLiveWaiterCount(artifactId) > 0 ? { kind: 'local' } : null,
      externalUrlOpen: async ({ url }) => { effects.push({ url }); return { status: 'opened' }; },
      connectedServiceAction: async ({ input }) => { effects.push(input); return output; },
    });
    const bridge = createActionToolExecutorBridge({ surface,
      executor: { execute: (actionId, input, context) => executor.execute(actionId, input, { ...context,
        authority: 'account_automation',
        serverId: 'home', runtimeAccountId: 'account', defaultSessionMachineId: 'machine', actionsSettings: settings }) } });
    const catalog = createHappierToolInventory({ surface, actionsSettings: settings });
    const inventory = prepareHappierMcpToolInventory({ sessionId: 'caller', inventory: {
      ...catalog, tools: catalog.tools.filter(tool => tool.name === 'action_execute'),
    } });
    const server = new McpServer({ name: 'native-ask', version: '1' });
    registerHappierMcpBuiltInTools(server, { sessionId: 'caller', surface, actionsSettings: settings, toolInventory: inventory,
      deps: { ...bridge, changeTitle: async () => ({ success: true }),
        resolveActionOptions: args => bridge.resolveActionOptions(args, 'caller') } });
    const client = new Client({ name: 'native-ask-caller', version: '1' });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    const approvalProgress: unknown[] = [];
    const progressMetadata = ProgressNotificationParamsSchema.pick({ _meta: true });
    try {
      await server.connect(serverTransport);
      await client.connect(clientTransport);
      const result = client.callTool({ name: 'action_execute', arguments: { actionId, input } }, {
        onprogress: notice => {
          const approval = progressMetadata.parse(notice)._meta?.['happier.dev/approval'];
          if (approval) approvalProgress.push(approval);
        },
      });
      void result.catch(() => undefined);
      await vi.waitFor(() => expect(coordinator.getLiveWaiterCount('native-ask')).toBe(1));
      if (surface === 'mcp') {
        await vi.waitFor(() => expect(approvalProgress).toEqual([{ kind: 'approval_request_created', artifactId: 'native-ask', actionId }]));
      }
      expect(effects).toEqual([]);
      expect(await executor.execute('approval.request.decide', { artifactId: 'native-ask', decision: 'approve' }, {
        surface: 'ui', authority: 'present_user', actionCaller: { kind: 'host' },
      })).toMatchObject({ ok: true });
      const response = await result;
      if (surface === 'mcp') {
        expect(response).toMatchObject({ isError: true, content: [
          { type: 'text', text: expect.stringContaining('"errorCode":"approval_result_held"') },
        ] });
        expect(JSON.stringify(response)).not.toContain('connected-fixture');
        expect(JSON.stringify(stored)).not.toContain('live-only-fixture-token');
      } else {
        expect(response).toMatchObject({ isError: false, content: [{ type: 'text', text: JSON.stringify(output) }] });
      }
      expect(effects).toEqual([input]);
      expect(approvalProgress).toHaveLength(surface === 'mcp' ? 1 : 0);
      expect(stored).toMatchObject({ status: 'executed', execution: { ok: true } });
    } finally { coordinator.dispose(); await client.close(); await server.close(); }
  });
  it('publishes built-in operands while omitted arguments reach canonical Action repair', async () => {
    const spec = getActionSpec('workflow.run.get');
    const server = new McpServer({ name: 'built-in-schema-test', version: '1' });
    const settings = ActionsSettingsV1Schema.parse({ v: 1, actions: { 'workflow.run.get': { toolExposureModes: { mcp: 'direct' } } } });
    const bridge = createActionToolExecutorBridge({ surface: 'mcp', actionsSettings: settings,
      executor: createActionExecutor(createUnavailableActionTransportDeps()) });
    registerHappierMcpBuiltInTools(server, { sessionId: '', surface: 'mcp', actionsSettings: settings,
      toolInventory: prepareHappierMcpToolInventory({ sessionId: '', inventory: {
        tools: [{ name: 'workflow_run_get', title: spec.title, description: spec.description ?? spec.title,
          actionId: spec.id, inputSchema: spec.inputSchema }],
        actionToolNameToId: new Map([['workflow_run_get', spec.id]]),
      } }),
      deps: { ...bridge, changeTitle: async () => ({ success: true }),
        resolveActionOptions: args => bridge.resolveActionOptions(args, '') },
    });
    const client = new Client({ name: 'built-in-schema-client', version: '1' });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    try {
      await server.connect(serverTransport);
      await client.connect(clientTransport);
      const advertised = (await client.listTools()).tools[0]!;
      expect(advertised.inputSchema).toMatchObject({
        properties: { runId: { type: 'string' } }, required: ['runId'],
      });
      const result = await client.callTool({ name: advertised.name });
      expect(result.isError).toBe(true);
      const content = result.content;
      if (!Array.isArray(content) || content[0]?.type !== 'text') throw new Error('Expected structured Action repair');
      expect(JSON.parse(content[0].text)).toMatchObject({ errorCode: 'invalid_parameters',
        details: { issues: expect.any(Array) } });
    } finally { await client.close(); await server.close(); }
  });

  it('does not reproject registered tool schemas after the first tools/list request', async () => {
    const tool = { name: 'schema_projection_cost', title: 'Schema projection cost', description: 'Fixture',
      inputSchema: z.object({}), outputSchema: z.object({ ok: z.boolean() }) };
    const { mcp: server, toolNames } = createExternalMcpServer({ credentials: { token: 'schema-projection-fixture', encryption: null } });
    const bridge = createActionToolExecutorBridge({ surface: 'mcp',
      executor: createActionExecutor(createUnavailableActionTransportDeps()) });
    registerHappierMcpBuiltInTools(server, {
      sessionId: 'schema-projection-cost', surface: 'mcp',
      toolInventory: prepareHappierMcpToolInventory({ sessionId: 'schema-projection-cost',
        inventory: { tools: [tool], actionToolNameToId: new Map() } }),
      deps: { ...bridge, changeTitle: async () => ({ success: true }),
        resolveActionOptions: args => bridge.resolveActionOptions(args, 'schema-projection-cost') },
    });
    const client = new Client({ name: 'schema-projection-cost', version: '1.0.0' });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    const inspector = new Session();
    const post = <T>(method: string, params?: Record<string, unknown>) => new Promise<T>((resolve, reject) => {
      inspector.post(method, params ?? {}, (error, result) => error ? reject(error) : resolve(result as T));
    });
    inspector.connect();
    try {
      await server.connect(serverTransport);
      await client.connect(clientTransport);
      await post('Profiler.enable');
      await post('Profiler.startPreciseCoverage', { callCount: true, detailed: false });
      const baseline = (await client.listTools()).tools.map(tool => tool.name);
      expect(baseline).toEqual([...toolNames, 'schema_projection_cost']);
      const later = server.registerTool('later_tool', { inputSchema: z.object({}) }, async () => ({ content: [] }));
      expect((await client.listTools()).tools.map(tool => tool.name)).toEqual([...baseline, 'later_tool']);
      later.disable();
      expect((await client.listTools()).tools.map(tool => tool.name)).toEqual(baseline);
      later.enable();
      expect((await client.listTools()).tools.map(tool => tool.name)).toEqual([...baseline, 'later_tool']);
      later.remove();
      expect((await client.listTools()).tools.map(tool => tool.name)).toEqual(baseline);
      const toRename = server.registerTool('rename_source', { inputSchema: z.object({}) }, async () => ({ content: [] }));
      toRename.update({ name: 'renamed_tool', paramsSchema: z.object({ label: z.string() }) });
      const renamed = (await client.listTools()).tools.find(tool => tool.name === 'renamed_tool');
      expect(renamed?.inputSchema).toMatchObject({ required: ['label'] });
      expect((await client.listTools()).tools.some(tool => tool.name === 'rename_source')).toBe(false);
      await post('Profiler.takePreciseCoverage');
      await client.listTools();
      const coverage = await post<{
        result: Array<{ functions: Array<{ functionName: string; ranges: Array<{ count: number }> }> }>;
      }>('Profiler.takePreciseCoverage');
      const repeatedProjections = coverage.result.flatMap(script => script.functions)
        .filter(fn => fn.functionName === 'toJsonSchemaCompat' || fn.functionName === 'zodSchemaToJsonSchemaObject')
        .reduce((total, fn) => total + (fn.ranges[0]?.count ?? 0), 0);
      expect(repeatedProjections).toBe(0);
    } finally {
      await post('Profiler.stopPreciseCoverage').catch(() => undefined);
      inspector.disconnect();
      await client.close();
      await server.close();
    }
  });

  it('shares repeated native tool input schemas through MCP discovery without losing their contracts', async () => {
    const spec = getActionSpec('session.board.item.upsert');
    const example = spec.examples?.mcp?.argsExample;
    if (!example) throw new Error('Expected the canonical Board authoring example');
    const input: unknown = JSON.parse(example);
    expect(spec.inputSchema.safeParse(input).success).toBe(true);
    const inventory = prepareHappierMcpToolInventory({ sessionId: '', inventory: {
      tools: [{ name: 'session_board_item_upsert', title: spec.title, description: spec.description ?? spec.title,
        actionId: spec.id, inputSchema: spec.inputSchema }],
      actionToolNameToId: new Map([['session_board_item_upsert', spec.id]]),
    } });
    const server = new McpServer({ name: 'native-schema-test', version: '1.0.0' });
    const bridge = createActionToolExecutorBridge({ surface: 'agent',
      executor: createActionExecutor(createUnavailableActionTransportDeps()) });
    registerHappierMcpBuiltInTools(server, { sessionId: '', surface: 'agent', toolInventory: inventory,
      deps: { ...bridge, changeTitle: async () => ({ success: true }),
        resolveActionOptions: args => bridge.resolveActionOptions(args, '') } });
    const client = new Client({ name: 'native-schema-client', version: '1.0.0' });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    try {
      await server.connect(serverTransport);
      await client.connect(clientTransport);
      const advertised = (await client.listTools()).tools[0]!;
      const compiler = new Ajv({ strict: false, validateFormats: false });
      const validate = compiler.compile(advertised.inputSchema);
      expect(validate(input)).toBe(true);
      expect(validate({ itemId: 'incomplete' })).toBe(false);
      // Mis-binding the schema producer cannot certify the Board invocation.
      expect(compiler.compile(zodSchemaToJsonSchemaObject(getActionSpec('workflow.run.get').inputSchema,
        { target: 'draft-7' }))(input)).toBe(false);
      // Compare to the original inline contract: depth cuts can remove different
      // amounts from inline and shared presentations.
      const inline = zodSchemaToJsonSchemaObject(spec.inputSchema,
        { target: 'draft-7', reused: 'inline' });
      expect(JSON.stringify(advertised.inputSchema).length).toBeLessThan(JSON.stringify(inline).length);
      // Named grammar is read through action_spec_get, rather than eagerly advertised.
      expect(advertised.inputSchema.definitions).toBeUndefined();
    } finally { await client.close(); await server.close(); }
  });

  it('preserves a thrown Action refusal and keeps unexpected tool exceptions private', async () => {
    const tool = { name: 'change_title', title: 'Change title', description: 'Change title',
      inputSchema: z.strictObject({ title: z.string() }), outputSchema: z.strictObject({ success: z.boolean() }) };
    const server = new McpServer({ name: 'thrown-error-test', version: '1.0.0' });
    const bridge = createActionToolExecutorBridge({ surface: 'mcp',
      executor: createActionExecutor(createUnavailableActionTransportDeps()) });
    const privatePath = '/home/alice/.happier/private-profile/access.key';
    const tokenShaped = 'hsk_live_0123456789abcdefABCDEF';
    const refusal = {
      errorCode: 'target_unavailable', error: 'The Session target is unavailable.', requestId: 'owner-request',
      failureCause: { phase: 'session.title.set', errorClass: 'Error' as const, errorCode: 'target_unavailable', httpStatus: 403 },
    };
    registerHappierMcpBuiltInTools(server, {
      sessionId: 'sess-1', surface: 'mcp',
      toolInventory: prepareHappierMcpToolInventory({ sessionId: 'sess-1',
        inventory: { tools: [tool], actionToolNameToId: new Map() } }),
      // Rename is a server write boundary; a vendor failure there carries arbitrary text.
      deps: { ...bridge, changeTitle: async (_sessionId, title) => {
        if (title === 'Refused') throw createActionExecuteFailureError({ ok: false, ...refusal });
        throw Object.assign(new TypeError(`open ${privatePath} failed with ${tokenShaped}`), { code: 'private-error-code' });
      },
        resolveActionOptions: args => bridge.resolveActionOptions(args, 'sess-1') },
    });
    const client = new Client({ name: 'thrown-error-client', version: '1.0.0' });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    try {
      await server.connect(serverTransport);
      await client.connect(clientTransport);
      const refused = await client.callTool({ name: 'change_title', arguments: { title: 'Refused' } });
      const failed = await client.callTool({ name: 'change_title', arguments: { title: 'Any' } });
      expect(refused).toMatchObject({ isError: true, content: [{ type: 'text' }] });
      expect(JSON.parse((refused.content as Array<{ text: string }>)[0]!.text)).toEqual(refusal);
      expect(failed).toMatchObject({ isError: true, content: [{ type: 'text' }] });
      const text = JSON.stringify(failed);
      expect(JSON.parse((failed.content as Array<{ text: string }>)[0]!.text)).toEqual({
        errorCode: 'tool_failed', error: 'tool_failed', requestId: expect.any(String),
        failureCause: { phase: 'dispatch', errorClass: 'TypeError', errorCode: null, httpStatus: null },
      });
      expect(text).not.toContain(privatePath);
      expect(text).not.toContain(tokenShaped);
    } finally { await client.close(); await server.close(); }
  });

  it('contains malformed structured output at the MCP boundary and keeps healthy calls available', async () => {
    const tool = { name: 'change_title', title: 'Change title', description: 'Change title',
      inputSchema: z.strictObject({ title: z.string() }), outputSchema: z.strictObject({ success: z.boolean() }) };
    const server = new McpServer({ name: 'structured-output-test', version: '1.0.0' });
    const bridge = createActionToolExecutorBridge({ surface: 'mcp',
      executor: createActionExecutor(createUnavailableActionTransportDeps()) });
    let response: unknown = 'invalid structured result';
    registerHappierMcpBuiltInTools(server, {
      sessionId: 'sess-1', surface: 'mcp',
      toolInventory: prepareHappierMcpToolInventory({ sessionId: 'sess-1',
        inventory: { tools: [tool], actionToolNameToId: new Map() } }),
      // Rename is a server write boundary; dispatch and the MCP transport remain real.
      deps: { ...bridge, changeTitle: async () => response,
        resolveActionOptions: args => bridge.resolveActionOptions(args, 'sess-1') },
    });
    const client = new Client({ name: 'structured-output-client', version: '1.0.0' });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    try {
      await server.connect(serverTransport);
      await client.connect(clientTransport);
      const malformed = await client.callTool({ name: 'change_title', arguments: { title: 'Bad result' } });
      expect(malformed).toMatchObject({ isError: true,
        content: [{ type: 'text', text: expect.stringContaining('"errorCode":"tool_failed"') }] });
      response = { success: true };
      expect(await client.callTool({ name: 'change_title', arguments: { title: 'Healthy result' } })).toMatchObject({
        isError: false, structuredContent: { success: true },
      });
    } finally { await client.close(); await server.close(); }
  });

  it('omits Action output schemas from MCP advertisements', async () => {
    const spec = getActionSpec('usage.query');
    const inventory = prepareHappierMcpToolInventory({ sessionId: 'cli-global', inventory: {
      tools: [{ name: 'usage_query', title: spec.title, description: spec.description ?? spec.title,
        actionId: spec.id, inputSchema: spec.inputSchema, outputSchema: spec.outputSchema }],
      actionToolNameToId: new Map([['usage_query', spec.id]]),
    } });
    const server = new McpServer({ name: 'parity-schema-test', version: '1.0.0' });
    const meta = inventory.registrations[0]!.meta;
    server.registerTool('usage_query', meta, async () => ({ content: [] }));
    const client = new Client({ name: 'parity-schema-client', version: '1.0.0' });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    try {
      await server.connect(serverTransport);
      await client.connect(clientTransport);
      // The real SDK client reads the compact discovery document.
      const result = await client.listTools();
      expect(result.tools).toEqual([expect.objectContaining({ name: 'usage_query' })]);
      expect(result.tools[0]).not.toHaveProperty('outputSchema');
    } finally { await client.close(); await server.close(); }
  });

  it('presents Mini Action inputs without advertising output schemas', () => {
    const schema = mini.strictObject({ label: mini.string().check(mini.minLength(1)) });
    const inventory = {
      tools: [{ name: 'mini_action', title: 'Mini Action', description: 'Read a label', inputSchema: schema, outputSchema: schema }],
      actionToolNameToId: new Map<string, string>(),
    };
    const prepared = prepareHappierMcpToolInventory({ inventory, sessionId: 'sess-1' });
    const meta = prepared.registrations[0]!.meta as { inputSchema: z.ZodType; outputSchema: z.ZodType };
    expect(z.toJSONSchema(meta.inputSchema, { target: 'draft-7', io: 'input' })).toMatchObject({
      type: 'object', properties: { label: { type: 'string', minLength: 1 } }, required: ['label'],
    });
    // Input admission and output validation belong to Action dispatch.
    expect(meta.inputSchema.safeParse({ label: 'Garden' }).success).toBe(true);
    expect(meta).not.toHaveProperty('outputSchema');
  });

  it('keeps tools available when optional output metadata is unrepresentable while refusing unrepresentable inputs', () => {
    const inputSchema = z.strictObject({ value: z.string() });
    const outputSchema = z.strictObject({ data: z.custom<unknown>() });
    const tool = { name: 'opaque_result', title: 'Opaque result', description: 'Read an opaque result', inputSchema, outputSchema };
    const inventory = { tools: [tool, { ...tool, name: 'representable_result', outputSchema: inputSchema }], actionToolNameToId: new Map<string, string>() };
    const prepared = prepareHappierMcpToolInventory({ inventory, sessionId: 'sess-1' });
    expect(prepared.registrations.map(entry => entry.tool.name)).toEqual(['opaque_result', 'representable_result']);
    expect(prepared.registrations[0].meta).not.toHaveProperty('outputSchema');
    expect(prepared.registrations[1].meta).not.toHaveProperty('outputSchema');
    const invalidInput = prepareHappierMcpToolInventory({
      inventory: { ...inventory, tools: [{ ...tool, inputSchema: outputSchema }] }, sessionId: 'sess-1',
    });
    const invalidMeta = invalidInput.registrations[0]!.meta as { inputSchema: z.ZodType };
    expect(() => z.toJSONSchema(invalidMeta.inputSchema, { target: 'draft-7', io: 'input' }))
      .toThrow(ActionJsonSchemaProjectionError);
  });

  it('projects admitted native capture pixels for the host Session and refuses missing or substituted media', async () => {
    const cwd = await mkdtemp(join(tmpdir(), 'happier-native-mcp-'));
    const daemonRoot = Object.getOwnPropertyDescriptor(configuration, 'happyHomeDir')!;
    // The filesystem-root configuration is an environment boundary; verification stays real.
    Object.defineProperty(configuration, 'happyHomeDir', { ...daemonRoot, value: cwd });
    try {
      const bytes = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a2ioAAAAASUVORK5CYII=', 'base64');
      const mediaPath = '.happier/uploads/artifacts/sess-1/capture-1/screen.png';
      await mkdir(dirname(join(cwd, mediaPath)), { recursive: true });
      await writeFile(join(cwd, mediaPath), bytes);
      const media = {
        mediaId: 'capture-1', mediaKind: 'image', width: 1, height: 1, sizeBytes: bytes.length,
        file: { sessionId: 'sess-1', storage: 'daemon', path: mediaPath,
          sha256: createHash('sha256').update(bytes).digest('hex'), mimeType: 'image/png' },
      };
      const capture = ComputerCaptureResponseV1Schema.parse({
        status: 'captured', target: { kind: 'display', displayId: 'display-1' }, sourceId: 'native-screen', captureId: 'capture-1',
        geometry: { captureWidth: 1, captureHeight: 1, nativeWidth: 1, nativeHeight: 1,
          originX: 0, originY: 0, scaleX: 1, scaleY: 1, crop: { x: 0, y: 0, width: 1, height: 1 } },
        media,
      });
      let response: unknown = capture;
      let admitted = true;
      const handlers = new Map<string, (args: unknown) => Promise<unknown>>();
      registerHappierMcpBuiltInTools({ registerTool: (name, _meta, handler) => { handlers.set(name, handler); } }, {
        sessionId: 'sess-1', surface: 'agent', workingDirectory: join(cwd, 'not-the-media-owner'),
        deps: { changeTitle: async () => ({ success: true }), executeActionByToolName: async () => admitted
          ? { ok: true, result: response } : { ok: false, errorCode: 'approval_denied', error: 'denied' } },
      });
      const handler = handlers.get('action_execute');
      if (!handler) throw new Error('Expected action_execute');
      const execute = (actionId = 'computer.capture') => handler({ actionId, input: {} });
      expect(await execute()).toMatchObject({ isError: false,
        content: expect.arrayContaining([{ type: 'image', data: bytes.toString('base64'), mimeType: 'image/png' }]) });
      admitted = false;
      expect(await execute()).toMatchObject({ isError: true,
        content: [{ type: 'text', text: expect.stringContaining('approval_denied') }] });
      admitted = true;
      response = { ...capture, media: { ...media, file: { ...media.file, sessionId: 'sess-2' } } };
      expect(await execute()).toMatchObject({ isError: true,
        content: [{ type: 'text', text: expect.stringContaining('session_media_unavailable') }] });
      response = { ...capture, media: { ...media, file: { ...media.file, sha256: '0'.repeat(64) } } };
      expect(await execute()).toMatchObject({ isError: true });
      response = { ...capture, media: { ...media, file: undefined } };
      expect(await execute()).toMatchObject({ isError: true });
      response = { status: 'captured' };
      expect(await execute()).toMatchObject({ isError: true });
      response = capture;
      const otherPath = '.happier/uploads/artifacts/sess-2/capture-1/screen.png';
      await mkdir(dirname(join(cwd, otherPath)), { recursive: true });
      await writeFile(join(cwd, otherPath), bytes);
      const otherHandlers = new Map<string, (args: unknown) => Promise<unknown>>();
      registerHappierMcpBuiltInTools({ registerTool: (name, _meta, handler) => { otherHandlers.set(name, handler); } }, {
        sessionId: 'sess-1', surface: 'agent', workingDirectory: cwd, resolveSessionId: () => 'sess-2',
        deps: { changeTitle: async () => ({ success: true }), executeActionByToolName: async () => ({ ok: true,
          result: { ...capture, media: { ...media, file: { ...media.file, sessionId: 'sess-2', path: otherPath } } } }) },
      });
      expect(await otherHandlers.get('action_execute')?.({ actionId: 'computer.capture', input: {} })).toMatchObject({ isError: true });
      // Only the approved capture Action may project local image references.
      expect(await execute('computer.query')).toMatchObject({ isError: false,
        content: [{ type: 'text', text: expect.any(String) }] });
      await rm(join(cwd, mediaPath));
      expect(await execute()).toMatchObject({ isError: true });
    } finally {
      Object.defineProperty(configuration, 'happyHomeDir', daemonRoot);
      await rm(cwd, { recursive: true, force: true });
    }
  });
  it('projects authorized browser screenshot bytes as MCP image content and refuses missing media', async () => {
    const cwd = await mkdtemp(join(tmpdir(), 'happier-browser-mcp-'));
    try {
      const bytes = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a2ioAAAAASUVORK5CYII=', 'base64');
      const mediaPath = '.happier/uploads/artifacts/sess-1/capture/screen.png';
      await mkdir(dirname(join(cwd, mediaPath)), { recursive: true });
      await writeFile(join(cwd, mediaPath), bytes);
      const media = {
        mediaId: 'screenshot', mediaKind: 'image', width: 1, height: 1, sizeBytes: bytes.length,
        file: { sessionId: 'sess-1', storage: 'session', path: mediaPath,
          sha256: createHash('sha256').update(bytes).digest('hex'), mimeType: 'image/png' },
      };
      const handlers = new Map<string, (args: unknown) => Promise<unknown>>();
      registerHappierMcpBuiltInTools({ registerTool: (name, _meta, handler) => { handlers.set(name, handler); } }, {
        sessionId: 'sess-1', surface: 'agent', workingDirectory: cwd,
        deps: { changeTitle: async () => ({ success: true }), executeActionByToolName: async () => ({ ok: true, result: { media } }) },
      });
      const handler = handlers.get('action_execute');
      if (!handler) throw new Error('Expected action_execute');
      expect(await handler({ actionId: 'browser.context.captureScreenshot', input: {} })).toMatchObject({
        isError: false, content: expect.arrayContaining([{ type: 'image', data: bytes.toString('base64'), mimeType: 'image/png' }]),
      });
      // The receipt of a clear names the discarded picture; it does not hand it over again.
      expect(await handler({ actionId: 'browser.context.clear', input: {} })).toMatchObject({
        isError: false, content: [{ type: 'text', text: expect.stringContaining('screenshot') }],
      });
      // The cached tool-call path of a running Session gives the same answers.
      const { createHappierMcpServer } = await import('../createHappierMcpServer');
      const { mcp } = createHappierMcpServer({
        sessionId: 'sess-1', getServerBinding: () => ({ serverId: 'home', serverUrl: 'https://home.test' }),
        rpcHandlerManager: { registerHandler: () => undefined } as never, updateMetadata: () => undefined,
        getCurrentSessionLocation: () => ({ path: cwd }),
      }, {
        happierToolsEnabled: true, toolCallOnly: true,
        toolInventory: prepareHappierMcpToolInventory({ sessionId: 'sess-1',
          inventory: createHappierToolInventory({ surface: 'agent' }) }),
        toolExecutor: {
          executeTool: async () => ({ ok: true, result: { media } }),
          callWatch: async () => { throw new Error('Watch is not exercised by this test'); },
        },
      });
      const client = new Client({ name: 'cached-path', version: '1' });
      const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
      try {
        await mcp.connect(serverTransport);
        await client.connect(clientTransport);
        const call = async (actionId: string) => (await client.callTool({ name: 'action_execute', arguments: { actionId, input: {} } })).content;
        expect(await call('browser.context.captureScreenshot')).toEqual(expect.arrayContaining([
          { type: 'image', data: bytes.toString('base64'), mimeType: 'image/png' }]));
        expect(await call('browser.context.clear')).toEqual([{ type: 'text', text: expect.stringContaining('screenshot') }]);
      } finally { await client.close(); await mcp.close(); }
      await rm(join(cwd, mediaPath));
      expect(await handler({ actionId: 'browser.context.captureScreenshot', input: {} })).toMatchObject({ isError: true });
    } finally {
      await rm(cwd, { recursive: true, force: true });
    }
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('registers only MCP-presentable schemas for the real Action and plugin tool inventories', async () => {
    const pluginId = 'acme.mcp-inventory';
    const inputSchema = {
      type: 'object', properties: { label: { $ref: '#/definitions/label' } },
      definitions: { label: { type: 'string', minLength: 1 } },
      required: ['label'], additionalProperties: false,
    };
    // The plugin is physically installed and admitted by the canonical fixture;
    // no registry, activation, policy or projection logic is mocked.
    const fixture = await createAuthoredAdmittedPluginRuntimeFixture({ plugins: [{
      manifest: createPluginManifestV2Fixture({ id: pluginId, contributes: {
        actions: [{ id: 'read', title: 'Read label', scopes: ['global'], surfaces: ['mcp'],
          execution: { target: 'daemon' }, dangerLevel: 'safe', inputSchema, resultSchema: inputSchema,
          tool: { name: 'qa_inventory_read' }, toolExposure: { mcp: 'direct' } }],
      } }),
      files: { 'daemon.mjs': 'export function activate(api) { api.actions.register("read", async input => input); }' },
    }] });
    try {
      const runtime = fixture.registry;
      await runtime.activateContributionsOnDemand([{ pluginId, family: 'actions', localId: 'read' }]);
      const pluginToolCatalog = projectExecutablePluginToolCatalog(runtime);
      expect(pluginToolCatalog.length).toBeGreaterThan(0);
      const inventory = createHappierToolInventory({
        surface: 'mcp', registry: runtime.contributes, pluginToolCatalog,
        isActionEnabled: () => true, actionsSettings: null,
      });
      expect(inventory.tools).toContainEqual(expect.objectContaining({
        name: 'qa_inventory_read', actionId: `${pluginId}/actions/read`,
      }));
      // Exercise each eager input with its real Action mapping and plugin context.
      // The assertion names the inventory entry that would abort MCP initialize.
      for (const tool of inventory.tools) {
        expect(() => prepareHappierMcpToolInventory({
          inventory: { ...inventory, tools: [tool] }, sessionId: '',
        }), `${tool.name} (${tool.actionId ?? 'manual'})`).not.toThrow();
      }
      const toolInventory = prepareHappierMcpToolInventory({ inventory, sessionId: '' });
      const registrations: Array<Readonly<{
        name: string;
        meta: { inputSchema?: z.ZodType; outputSchema?: z.ZodType };
      }>> = [];

      registerHappierMcpBuiltInTools({
        registerTool: (name, meta) => { registrations.push({
          name,
          meta: meta as { inputSchema?: z.ZodType; outputSchema?: z.ZodType },
        }); },
      }, {
        sessionId: '',
        surface: 'mcp',
        pluginToolCatalog,
        toolInventory,
        deps: {
          changeTitle: async () => ({ success: true }),
          executeActionByToolName: async () => ({ ok: true as const, result: {} }),
        },
      });

      expect(registrations.length).toBeGreaterThan(0);
      const incompatibleInputs = registrations.flatMap((registration, index) => {
        const input = registration.meta.inputSchema
          ? z.toJSONSchema(registration.meta.inputSchema, { target: 'draft-7', io: 'input' })
          : null;
        return !input || input.type !== 'object' || ['oneOf', 'anyOf', 'allOf'].some(key => key in input)
          ? [{ index, name: registration.name, combinators: Object.keys(input ?? {}).filter(key => ['oneOf', 'anyOf', 'allOf'].includes(key)) }]
          : [];
      });
      expect(incompatibleInputs).toEqual([]);
      const plugin = registrations.find(registration => registration.name === 'qa_inventory_read');
      if (!plugin?.meta.inputSchema) throw new Error('Expected the admitted external tool');
      const advertisedPluginSchema = zodSchemaToJsonSchemaObject(plugin.meta.inputSchema, { target: 'draft-7' });
      const validatePlugin = compilePluginJsonSchema(advertisedPluginSchema);
      expect(validatePlugin({ label: 'kept' })).toBe(true);
      expect(validatePlugin({ label: '' })).toBe(false);
      expect(advertisedPluginSchema.definitions).toBeUndefined();
      for (const registration of registrations) {
        expect(() => registration.meta.inputSchema
          ? z.toJSONSchema(registration.meta.inputSchema, { target: 'draft-7', io: 'input' })
          : null, registration.name).not.toThrow();
        expect(() => registration.meta.outputSchema
          ? z.toJSONSchema(registration.meta.outputSchema, { target: 'draft-7', io: 'output' })
          : null, registration.name).not.toThrow();
      }
    } finally {
      await fixture.dispose();
    }
  });

  it('keeps Action normalization at canonical dispatch instead of applying it in MCP presentation', async () => {
    const registered = new Map<string, {
      meta: { inputSchema?: z.ZodType };
      handler: (args: unknown) => Promise<unknown>;
    }>();
    const executeActionByToolName = vi.fn(async () => ({ ok: true as const, result: { status: 'updated' } }));

    registerHappierMcpBuiltInTools({
      registerTool: (name, meta, handler) => { registered.set(name, {
        meta: meta as { inputSchema?: z.ZodType },
        handler,
      }); },
    }, {
      sessionId: 'sess-1',
      surface: 'mcp',
      actionsSettings: ActionsSettingsV1Schema.parse({ v: 1, actions: {
        'session.title.set': { toolExposureModes: { mcp: 'direct' } },
      } }),
      deps: {
        changeTitle: async () => ({ success: true }),
        executeActionByToolName,
      },
    });

    const tool = registered.get('session_title_set');
    if (!tool?.meta.inputSchema) throw new Error('Expected session_title_set to be registered');
    const rawInput = { title: '  canonical title  ' };
    const presented = tool.meta.inputSchema.safeParse(rawInput);
    expect(presented.success).toBe(true);
    if (!presented.success) throw new Error('Expected MCP presentation input to be valid');
    expect(presented.data).toEqual(rawInput);

    await tool.handler(rawInput);
    expect(executeActionByToolName).toHaveBeenCalledWith(
      'session_title_set',
      rawInput,
      'sess-1',
      { actionRequestId: expect.any(String) },
    );
  });

  it('projects read annotations onto concrete execution observation tools but not opaque action_execute', () => {
    const registrations = new Map<string, Record<string, unknown>>();

    registerHappierMcpBuiltInTools({
      registerTool: (name, meta) => { registrations.set(name, meta as Record<string, unknown>); },
    }, {
      sessionId: 'sess-1',
      surface: 'agent', actionsSettings: ActionsSettingsV1Schema.parse({ v: 1, actions: {"execution.run.list": { toolExposureModes: { agent: 'direct' } },"execution.run.get": { toolExposureModes: { agent: 'direct' } },"execution.run.wait": { toolExposureModes: { agent: 'direct' } }} }),
      deps: {
        changeTitle: async () => ({ success: true }),
        executeActionByToolName: async () => ({ ok: true as const, result: {} }),
      },
    });

    for (const toolName of ['execution_run_list', 'execution_run_get', 'execution_run_wait']) {
      expect(registrations.get(toolName)?.annotations).toEqual({
        readOnlyHint: true,
        destructiveHint: false,
      });
    }
    expect(registrations.get('action_execute')).not.toHaveProperty('annotations');
  });

  it('registers and executes only the Session reads promoted by the Run profile', async () => {
    const registered = new Map<string, (args: unknown) => Promise<unknown>>();
    const executeActionByToolName = vi.fn(async () => ({ ok: true as const, result: { messages: [] } }));

    registerHappierMcpBuiltInTools({
      registerTool: (name, _meta, handler) => {
        registered.set(name, handler as (args: unknown) => Promise<unknown>);
      },
    }, {
      sessionId: 'sess-1',
      surface: 'agent',
      requiredDirectActionIds: ['session.transcript.get'],
      deps: {
        changeTitle: async () => ({ success: true }),
        executeActionByToolName,
      },
    });

    expect(registered.has('session_transcript_get')).toBe(true);
    expect(registered.has('discussion_post')).toBe(false);
    await expect(registered.get('session_transcript_get')?.({ limit: 10 })).resolves.toMatchObject({
      isError: false,
    });
    expect(executeActionByToolName).toHaveBeenCalledWith(
      'session_transcript_get',
      { limit: 10 },
      'sess-1',
      expect.objectContaining({
        approvalOrigin: expect.objectContaining({
          kind: 'transcript_tool_call',
          sessionId: 'sess-1',
          toolName: 'session_transcript_get',
        }),
      }),
    );
  });

  it('adapts the complete plugin tool presentation to the MCP SDK contract', async () => {
    const registered = new Map<string, {
      meta: unknown;
      handler: (args: unknown) => Promise<unknown>;
    }>();

    registerHappierMcpBuiltInTools({
      registerTool: (name, meta, handler) => {
        registered.set(name, { meta, handler });
      },
    }, {
      sessionId: 'sess-1',
      surface: 'mcp',
      pluginToolCatalog: [{
        toolId: 'acme.review.plugin/review-tool',
        actionId: 'acme.review.plugin/actions/review-start',
        name: 'acme_review_start',
        toolExposure: { mcp: 'direct' },
        title: 'Acme Review Start',
        description: 'Start a plugin-defined review workflow',
        inputSchema: {
          type: 'object',
          properties: {
            scope: { type: 'string' },
          },
          required: ['scope'],
          additionalProperties: false,
        },
        outputSchema: {
          type: 'object',
          definitions: { completion: { type: 'boolean' } },
          properties: {
            completed: { $ref: '#/definitions/completion' },
            literal: { const: { $ref: '#/definitions/literal-data' } },
          },
          required: ['completed'],
          additionalProperties: false,
        },
        safety: 'danger',
        inputHints: {
          fields: [{
            path: 'scope',
            title: 'Scope',
            widget: 'select',
          }],
        },
        examples: { mcp: { argsExample: '{"scope":"diff"}' } },
        promptSnippet: 'Start an Acme review.',
        promptGuidelines: ['Choose the narrowest applicable scope.'],
        availability: { when: { fact: 'plugin.enabled', operator: 'equals', value: true } },
        surfaces: ['agent', 'mcp', 'cli'],
      }],
      deps: {
        changeTitle: async () => ({ success: true }),
        executeActionByToolName: async () => ({ ok: true as const, result: { completed: true } }),
      },
    });

    const registration = registered.get('acme_review_start');
    const meta = registration?.meta as {
      inputSchema?: z.ZodType;
      outputSchema?: z.ZodType;
      annotations?: unknown;
      _meta?: unknown;
    } | undefined;
    expect(meta?.inputSchema?.safeParse({ scope: 'diff' }).success).toBe(true);
    for (const input of [undefined, null, [], 42, 'non-object']) {
      expect(meta?.inputSchema?.safeParse(input)).toMatchObject({ success: true, data: input });
    }
    expect(meta?.inputSchema ? z.toJSONSchema(meta.inputSchema, { target: 'draft-7' }) : null).toMatchObject({
      type: 'object',
      properties: {
        scope: { type: 'string' },
      },
      required: ['scope'],
      additionalProperties: false,
    });
    // Output contracts are fetched through Action describe, never advertised up front.
    expect(meta?.outputSchema).toBeUndefined();
    expect(meta?.annotations).toEqual({ destructiveHint: true });
    expect(meta?._meta).toEqual({
      'happier.dev/pluginTool': {
        toolId: 'acme.review.plugin/review-tool',
        actionId: 'acme.review.plugin/actions/review-start',
        safety: 'danger',
        inputHints: {
          fields: [{
            path: 'scope',
            title: 'Scope',
            widget: 'select',
          }],
        },
        examples: { mcp: { argsExample: '{"scope":"diff"}' } },
        promptSnippet: 'Start an Acme review.',
        promptGuidelines: ['Choose the narrowest applicable scope.'],
        availability: { when: { fact: 'plugin.enabled', operator: 'equals', value: true } },
      },
    });
    await expect(registration?.handler({ scope: 'diff' })).resolves.toEqual({
      content: [{ type: 'text', text: '{"completed":true}' }],
      structuredContent: { completed: true },
      isError: false,
    });
  });

  it('allows direct session action tools to rely on the MCP default session target', () => {
    const registered = new Map<string, unknown>();

    registerHappierMcpBuiltInTools({
      registerTool: (name, meta) => {
        registered.set(name, meta);
      },
    }, {
      sessionId: 'sess-1',
      surface: 'mcp',
      actionsSettings: ActionsSettingsV1Schema.parse({ v: 1, actions: {
        'session.terminalComposer.clear': { toolExposureModes: { mcp: 'direct' } },
      } }),
      deps: {
        changeTitle: async () => ({ success: true }),
        executeActionByToolName: async () => ({ ok: true as const, result: { status: 'cleared' } }),
      },
    });

    const meta = registered.get('session_terminal_composer_clear') as { inputSchema?: z.ZodType } | undefined;
    if (!meta?.inputSchema) throw new Error('Expected session_terminal_composer_clear to be registered');
    // Control: the canonical Action contract requires sessionId; only the bound MCP context makes it optional.
    expect(zodSchemaToJsonSchemaObject(getActionSpec('session.terminalComposer.clear').inputSchema, { target: 'draft-7' }).required)
      .toContain('sessionId');
    const advertised = z.toJSONSchema(meta.inputSchema, { target: 'draft-7', io: 'input' }) as {
      properties?: Record<string, unknown>;
      required?: string[];
    };
    expect(advertised.properties).toHaveProperty('sessionId');
    expect(advertised.required ?? []).not.toContain('sessionId');
  });

  it('does not let process action settings disable built-in MCP tools when no predicate is provided', () => {
    const previous = process.env.HAPPIER_ACTIONS_SETTINGS_V1;
    const registered: string[] = [];

    process.env.HAPPIER_ACTIONS_SETTINGS_V1 = JSON.stringify({
      v: 1,
      actions: {
        'session.list': { enabled: true, disabledSurfaces: ['mcp'], disabledPlacements: [] },
      },
    });

    try {
      registerHappierMcpBuiltInTools({
        registerTool: (name) => {
          registered.push(name);
        },
      }, {
        sessionId: 'sess-1',
        surface: 'mcp',
        deps: {
          changeTitle: async () => ({ success: true }),
          executeActionByToolName: async () => ({ ok: true as const, result: { sessions: [] } }),
        },
      });

      expect(registered).toContain('session_list');
    } finally {
      if (previous === undefined) {
        delete process.env.HAPPIER_ACTIONS_SETTINGS_V1;
      } else {
        process.env.HAPPIER_ACTIONS_SETTINGS_V1 = previous;
      }
    }
  });

  it.each([
    { label: 'Codex 0.162.1', key: 'callId', meta: { callId: 'exec-transcript-call', itemId: 'fc-response-item' }, toolCallId: 'exec-transcript-call' },
    { label: 'Claude Code 2.1.304', key: 'claudecode/toolUseId', meta: { 'claudecode/toolUseId': 'toolu-transcript-call' }, toolCallId: 'toolu-transcript-call' },
    { label: 'uncorrelated client', key: undefined, meta: { progressToken: 1 }, toolCallId: undefined },
    { label: 'malformed correlation', key: 'callId', meta: { callId: 2, 'claudecode/toolUseId': '' }, toolCallId: undefined },
  ])('derives honest approval origin metadata for $label', async ({ key, meta, toolCallId }) => {
    const handlers = new Map<string, (args: unknown, extra?: unknown) => Promise<unknown>>();
    const executeActionByToolName = vi.fn(async () => ({ ok: true as const, result: { sessions: [] } }));
    const actionsSettings = ActionsSettingsV1Schema.parse({
      v: 1,
      actions: {
        'session.list': {
          toolExposureModes: {
            agent: 'direct',
          },
        },
      },
    });

    registerHappierMcpBuiltInTools({
      registerTool: (name, _meta, handler) => {
        handlers.set(name, handler as (args: unknown, extra?: unknown) => Promise<unknown>);
      },
    }, {
      sessionId: 'sess-1',
      mcpToolCallIdMetaKey: key,
      surface: 'agent',
      actionsSettings,
      deps: {
        changeTitle: async () => ({ success: true }),
        executeActionByToolName,
      },
    });

    const handler = handlers.get('session_list');
    if (!handler) throw new Error('Expected session_list to be registered');

    await handler({ limit: 20, ignoredSecret: 'must-not-be-persisted-in-origin' }, { mcpReq: { id: 'jsonrpc-request-1', _meta: meta } });

    expect(executeActionByToolName).toHaveBeenCalledWith(
      'session_list',
      { limit: 20, ignoredSecret: 'must-not-be-persisted-in-origin' },
      'sess-1',
      {
        actionRequestId: expect.any(String),
        approvalOrigin: {
          kind: 'transcript_tool_call',
          sessionId: 'sess-1',
          ...(toolCallId ? { toolCallId } : {}),
          mcpRequestId: 'jsonrpc-request-1',
          toolName: 'session_list',
        },
      },
    );
  });

  it('does not register permission approval as an MCP tool', async () => {
    const handlers = new Map<string, (args: unknown, extra?: unknown) => Promise<unknown>>();

    registerHappierMcpBuiltInTools({
      registerTool: (name, _meta, handler) => {
        handlers.set(name, handler as (args: unknown, extra?: unknown) => Promise<unknown>);
      },
    }, {
      sessionId: 'sess-1',
      surface: 'mcp',
      deps: {
        changeTitle: async () => ({ success: true }),
        executeActionByToolName: async () => ({ ok: true as const, result: undefined }),
      },
    });

    expect(handlers.get('session_permission_respond')).toBeUndefined();
  });

  it('keeps an active tool call alive with requested MCP progress notifications', async () => {
    vi.useFakeTimers();
    const handlers = new Map<string, (args: unknown, extra?: unknown) => Promise<unknown>>();
    let completeAction!: (value: { ok: true; result: Record<string, never> }) => void;
    const executeActionByToolName = vi.fn(() => new Promise<{ ok: true; result: Record<string, never> }>((resolve) => {
      completeAction = resolve;
    }));

    registerHappierMcpBuiltInTools({
      registerTool: (name, _meta, handler) => {
        handlers.set(name, handler as (args: unknown, extra?: unknown) => Promise<unknown>);
      },
    }, {
      sessionId: 'sess-1',
      surface: 'mcp',
      actionsSettings: ActionsSettingsV1Schema.parse({ v: 1, actions: {
        'session.list': { toolExposureModes: { mcp: 'direct' } },
      } }),
      deps: {
        changeTitle: async () => ({ success: true }),
        executeActionByToolName,
      },
    });

    const handler = handlers.get('session_list');
    if (!handler) throw new Error('Expected session_list to be registered');
    const sendNotification = vi.fn(async () => undefined);
    const call = handler({}, {
      mcpReq: {
        _meta: { progressToken: 'progress-1' },
        notify: sendNotification,
      },
    });

    await vi.advanceTimersByTimeAsync(15_000);
    const notificationsAfterKeepaliveInterval = [...sendNotification.mock.calls];
    completeAction({ ok: true, result: {} });
    await call;

    expect(notificationsAfterKeepaliveInterval).toContainEqual([{
      method: 'notifications/progress',
      params: {
        progressToken: 'progress-1',
        progress: 1,
      },
    }]);

    await vi.advanceTimersByTimeAsync(15_000);
    expect(sendNotification).toHaveBeenCalledTimes(1);
  });
});

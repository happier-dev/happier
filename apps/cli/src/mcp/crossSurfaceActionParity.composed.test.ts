import { describe, expect, it } from 'vitest';
import { getActionSpec, listActionSpecMcpToolBindings } from '@happier-dev/protocol/actions/actionSpecs';
import type { ActionId } from '@happier-dev/protocol/actions/actionIds';
import { createActionExecutor } from '@happier-dev/protocol/actions/actionExecutor';
import { COMMUNITY_INDEX_ACTION_IDS_V1 } from '@happier-dev/protocol/actions/actionIds';
import { ApprovalRequestSchema, type ApprovalRequest } from '@happier-dev/protocol/approvals/approvalRequestV1';
import { createActionToolExecutorBridge } from '@/agent/tools/happierTools/createActionToolExecutorBridge';
import { ActionsSettingsV1Schema } from '@happier-dev/protocol/actions/actionSettings';
import { HOSTED_DATA_VIEW_READ_RESULT_ACTION_ID_V1 } from '@happier-dev/protocol/dataViews/hostedDataViewActionIdsV1';
import { REPORTS_BOARD_DIGEST_ACTION_ID_V1 } from '@happier-dev/protocol/reports/reportDigestActionV1';
import { createHappierToolInventory } from '@/agent/tools/happierTools/listBuiltInHappierTools';
import { HAPPIER_BUILT_IN_TOOLS } from '@/agent/tools/happierTools/catalog';
import { BUNDLED_ACTION_CLI_COMMAND_PATHS } from '@/plugins/projection/registry/sources/generatedBundledActionCliCommandPaths';
import { createCodeModeBroker, runCodeModeInProcess } from '@/codeMode/runCodeModeBroker';
import { Console } from 'node:console';
import { Writable } from 'node:stream';
import { compileActionCliCommands } from '@/cli/actions/compileSingleCommand';
import { parseActionCliCommandInput } from '@/cli/actions/parseCommandInput';
import { toMcpToolInputSchema, toMcpToolObjectSchema } from '@/mcp/server/toolSchemas';
import { zodSchemaToJsonSchemaObject } from '@happier-dev/protocol/actions/actionInputJsonSchema';
import { freezeWorkflowActionContractV1 } from '@happier-dev/protocol/actions/actionCatalog';
import { compilePluginJsonSchema } from '@happier-dev/protocol/plugins/actions/jsonSchemaValidation';
import { isValidPluginJsonSchemaValue } from '@happier-dev/protocol/plugins/actions/protocolComposableSchema';

describe('Cross-Surface Action Parity (CLI × Code Mode × Internal Session MCP)', () => {
  const cliPathByActionId = new Map(
    BUNDLED_ACTION_CLI_COMMAND_PATHS.map((entry) => [entry.actionId, entry.path]),
  );
  const builtInToolByActionId = new Map(
    HAPPIER_BUILT_IN_TOOLS.filter((t) => Boolean(t.actionId)).map((t) => [t.actionId!, t]),
  );
  const mcpBindingByActionId = new Map(
    listActionSpecMcpToolBindings().map(([name, id]) => [id, name]),
  );

  it('verifies CLI canonical paths and Internal Session MCP tool bindings for all landed 0.3 feature families', () => {
    const expectedEntries: ReadonlyArray<Readonly<{
      actionId: ActionId;
      cliPath: readonly string[];
      expectedMcpToolName: string | null;
      expectedAgentSurface: boolean;
    }>> = [
      // Side Chats Anywhere
      { actionId: 'ui.side_chat.open', cliPath: ['side-chat', 'open'], expectedMcpToolName: 'side_chat_open', expectedAgentSurface: true },
      { actionId: 'ui.side_chat.close', cliPath: ['side-chat', 'close'], expectedMcpToolName: 'side_chat_close', expectedAgentSurface: true },
      { actionId: 'ui.side_chat.focus', cliPath: ['side-chat', 'focus'], expectedMcpToolName: 'side_chat_focus', expectedAgentSurface: true },
      { actionId: 'ui.side_chat.switch', cliPath: ['side-chat', 'switch'], expectedMcpToolName: 'side_chat_switch', expectedAgentSurface: true },
      { actionId: 'ui.side_chat.list', cliPath: ['side-chat', 'list'], expectedMcpToolName: 'side_chat_list', expectedAgentSurface: true },
      // Workflows v2
      { actionId: 'workflow.run.start', cliPath: ['workflow', 'run', 'start'], expectedMcpToolName: 'workflow_run_start', expectedAgentSurface: true },
      { actionId: 'workflow.definition.edit', cliPath: ['workflow', 'definition', 'edit'], expectedMcpToolName: 'workflow_definition_edit', expectedAgentSurface: true },
      { actionId: 'workflow.trigger.list', cliPath: ['workflow', 'trigger', 'list'], expectedMcpToolName: 'workflow_trigger_list', expectedAgentSurface: true },
      { actionId: 'workflow.trigger.add', cliPath: ['workflow', 'trigger', 'add'], expectedMcpToolName: 'workflow_trigger_add', expectedAgentSurface: true },
      { actionId: 'workflow.trigger.update', cliPath: ['workflow', 'trigger', 'update'], expectedMcpToolName: 'workflow_trigger_update', expectedAgentSurface: true },
      { actionId: 'workflow.trigger.remove', cliPath: ['workflow', 'trigger', 'remove'], expectedMcpToolName: 'workflow_trigger_remove', expectedAgentSurface: true },
      { actionId: 'workflow.trigger.run_now', cliPath: ['workflow', 'trigger', 'run_now'], expectedMcpToolName: 'workflow_trigger_run_now', expectedAgentSurface: true },
      { actionId: 'workflow.trigger.test', cliPath: ['workflow', 'trigger', 'test'], expectedMcpToolName: 'workflow_trigger_test', expectedAgentSurface: true },
      { actionId: REPORTS_BOARD_DIGEST_ACTION_ID_V1, cliPath: ['reports', 'board', 'digest'], expectedMcpToolName: 'reports_board_digest', expectedAgentSurface: true },
      { actionId: HOSTED_DATA_VIEW_READ_RESULT_ACTION_ID_V1, cliPath: ['data-views', 'hosted', 'result', 'read'], expectedMcpToolName: 'data_views_hosted_result_read', expectedAgentSurface: true },
      // Plan B Store & Community Index
      // Store publication actions declare explicit mcp: true + bindings.mcpToolName.
      { actionId: 'store.publish', cliPath: ['store', 'publish'], expectedMcpToolName: 'store_publish', expectedAgentSurface: true },
      { actionId: 'store.listing.publish_version', cliPath: ['store', 'listing', 'publish-version'], expectedMcpToolName: 'store_listing_publish_version', expectedAgentSurface: true },
      { actionId: 'store.listing.update_metadata', cliPath: ['store', 'listing', 'update-metadata'], expectedMcpToolName: 'store_listing_update_metadata', expectedAgentSurface: true },
      { actionId: 'store.withdraw', cliPath: ['store', 'withdraw'], expectedMcpToolName: 'store_withdraw', expectedAgentSurface: true },
      // Agents can propose a present-user report or request approval for a publisher appeal.
      { actionId: 'community.following.list', cliPath: ['store', 'following', 'list'], expectedMcpToolName: null, expectedAgentSurface: true },
      { actionId: 'store.listing.report', cliPath: ['store', 'listing', 'report'], expectedMcpToolName: null, expectedAgentSurface: true },
      { actionId: COMMUNITY_INDEX_ACTION_IDS_V1.appeal, cliPath: ['store', 'listing', 'appeal'], expectedMcpToolName: null, expectedAgentSurface: true },
      { actionId: 'operator.community_index.reports.list', cliPath: ['operator', 'community-index', 'reports', 'list'], expectedMcpToolName: null, expectedAgentSurface: false },
      // Plan B Folders
      { actionId: 'artifact.folders.list', cliPath: ['artifact', 'folders', 'list'], expectedMcpToolName: 'artifact_folders_list', expectedAgentSurface: true },
      { actionId: 'artifact.folder.set', cliPath: ['artifact', 'folder', 'set'], expectedMcpToolName: 'artifact_folder_set', expectedAgentSurface: true },
      // Session Attention & Policy
      { actionId: 'actions.policy.get', cliPath: ['actions', 'policy', 'get'], expectedMcpToolName: 'actions_policy_get', expectedAgentSurface: true },
      { actionId: 'actions.policy.set', cliPath: ['actions', 'policy', 'set'], expectedMcpToolName: 'actions_policy_set', expectedAgentSurface: true },
      { actionId: 'actions.policy.reset', cliPath: ['actions', 'policy', 'reset'], expectedMcpToolName: 'actions_policy_reset', expectedAgentSurface: true },
    ];

    for (const entry of expectedEntries) {
      const spec = getActionSpec(entry.actionId);
      expect(spec.surfaces.cli, `${entry.actionId} surfaces.cli`).toBe(true);
      expect(spec.surfaces.agent, `${entry.actionId} surfaces.agent`).toBe(entry.expectedAgentSurface);
      expect(cliPathByActionId.get(entry.actionId), `${entry.actionId} CLI path`).toEqual(entry.cliPath);

      if (entry.expectedMcpToolName !== null) {
        expect(mcpBindingByActionId.get(entry.actionId), `${entry.actionId} MCP binding`).toBe(entry.expectedMcpToolName);
        expect(builtInToolByActionId.get(entry.actionId)?.name, `${entry.actionId} built-in tool`).toBe(entry.expectedMcpToolName);
      }
    }

    // Internal Session MCP exposes discovery + execution frontdoors so discoverable_only actions are reachable
    const agentInventory = createHappierToolInventory({
      surface: 'agent',
      isActionEnabled: () => true,
      actionsSettings: ActionsSettingsV1Schema.parse({ v: 1, actions: {} }),
    });
    const directNames = new Set(agentInventory.tools.map((t) => t.name));
    expect(directNames.has('action_spec_search')).toBe(true);
    expect(directNames.has('action_execute')).toBe(true);
  });

  it('keeps existing digest input valid in CLI, MCP and Workflows, and reserves estimates for interactive calls', () => {
    const actionId = REPORTS_BOARD_DIGEST_ACTION_ID_V1;
    const spec = getActionSpec(actionId);
    const plain = { boardId: 'revenue', machineId: 'chosen-machine' };
    const estimate = { ...plain, pricing: { kind: 'estimate' } };
    const [command] = compileActionCliCommands([{ spec, binding: spec.cli!.commands[0]! }]);
    const flags = [...command!.path, '--board-id', plain.boardId, '--machine-id', plain.machineId];
    expect(parseActionCliCommandInput(command!, flags)).toMatchObject({ ok: true, callerOverlay: plain });
    expect(parseActionCliCommandInput(command!, [...flags, '--pricing-json', '{"kind":"estimate"}']))
      .toMatchObject({ ok: true, callerOverlay: estimate });
    const tool = builtInToolByActionId.get(actionId)!;
    const mcp = toMcpToolInputSchema({ actionId, inputSchema: tool.inputSchema, contextualDefaults: tool.contextualDefaults });
    const advertised = compilePluginJsonSchema(zodSchemaToJsonSchemaObject(mcp, { target: 'draft-7', reused: 'ref' }));
    expect(isValidPluginJsonSchemaValue(advertised, plain)).toBe(true);
    expect(isValidPluginJsonSchemaValue(advertised, estimate)).toBe(true);
    const mcpOutput = toMcpToolObjectSchema(tool.outputSchema, 'outputSchema')!;
    expect(mcpOutput.safeParse({ artifactId: 'snapshot', attemptedChannels: 1, deliveredChannels: 1 }).success).toBe(true);
    expect(mcpOutput.safeParse({ kind: 'estimate', estimate: { kind: 'free' } }).success).toBe(true);
    const contract = freezeWorkflowActionContractV1({ id: actionId });
    const workflow = compilePluginJsonSchema(contract!.inputSchema as object);
    expect(isValidPluginJsonSchemaValue(workflow, plain)).toBe(true);
    expect(isValidPluginJsonSchemaValue(workflow, estimate)).toBe(false);
  });

  it('asks before an Agent submits a Store appeal and refuses a disabled Agent surface', async () => {
    const actionId = COMMUNITY_INDEX_ACTION_IDS_V1.appeal;
    const sessionId = 'publisher-session';
    const input = { slug: 'restricted-listing', details: 'Please review this restriction.' };
    let approval: ApprovalRequest | undefined;
    let submitted = false;
    const executor = createActionExecutor({
      // Approval storage and the Home transport are the system boundaries.
      approvalsCreate: async ({ request }) => {
        approval = ApprovalRequestSchema.parse(request);
        return { artifactId: 'appeal-review' };
      },
      homeDomainAction: async () => {
        submitted = true;
        return { id: 'appeal-receipt' };
      },
    });
    let settings = ActionsSettingsV1Schema.parse({ v: 1, actions: {
      [actionId]: { disabledSurfaces: ['agent'] },
    } });
    const bridge = createActionToolExecutorBridge({
      surface: 'agent',
      getActionsSettings: () => settings,
      executor: { execute: (id, args, context) => executor.execute(id, args, {
        ...context, serverId: 'home', serverIdentityId: 'home', runtimeAccountId: 'publisher',
        actionCaller: { kind: 'session', sessionId, starterDepth: 0, turnDepth: 0 },
      }) },
    });
    const submit = () => bridge.executeActionByToolName('action_execute', { actionId, input }, sessionId,
      { actionRequestId: 'agent-appeal' });

    expect(await submit()).toMatchObject({ ok: false, errorCode: 'action_disabled' });
    expect(approval).toBeUndefined();
    settings = ActionsSettingsV1Schema.parse({ v: 1 });
    const result = await submit();
    expect(result, JSON.stringify(result)).toMatchObject({
      ok: true, result: { kind: 'approval_request_created', artifactId: 'appeal-review', actionId },
    });
    expect(approval).toMatchObject({
      actionId, actionArgs: input, approval: { result: 'required', flow: 'deferred' },
      executionOriginV1: { accountId: 'publisher', sessionId },
    });
    expect(submitted).toBe(false);
  });

  it('executes happier.* and mcp.* invocations across feature families through the shared Code Mode broker', async () => {
    const recorded: Array<{ operation: string; source?: string; tool?: string; args?: unknown }> = [];
    const controller = new AbortController();
    const broker = createCodeModeBroker({
      signal: controller.signal,
      connection: {
        execute: async (operation, input) => {
          recorded.push({
            operation,
            source: typeof input.source === 'string' ? input.source : undefined,
            tool: typeof input.tool === 'string' ? input.tool : undefined,
            args: input.args,
          });
          return { ok: true, result: { operation, tool: input.tool, source: input.source, ok: true } };
        },
        close: () => undefined,
      },
    });
    const sink = new Writable({ write(_chunk, _enc, cb) { cb(); } });
    const result = await runCodeModeInProcess({
      broker,
      console: new Console({ stdout: sink, stderr: sink }),
      signal: controller.signal,
      code: `
        const sideChats = await happier.ui.side_chat.list({});
        const folders = await happier.artifact.folders.list({ artifactIds: ['a1'] });
        const following = await happier.community.following.list({});
        const policy = await happier.actions.policy.get({ profiles: true });
        const workflow = await happier.workflow.run.start({ runId: 'r1' });
        const external = await mcp.github.list_issues({ repo: 'happier' });
        return { sideChats, folders, following, policy, workflow, external };
      `,
    });

    expect(recorded).toEqual([
      { operation: 'call', source: 'happier', tool: 'ui.side_chat.list', args: {} },
      { operation: 'call', source: 'happier', tool: 'artifact.folders.list', args: { artifactIds: ['a1'] } },
      { operation: 'call', source: 'happier', tool: 'community.following.list', args: {} },
      { operation: 'call', source: 'happier', tool: 'actions.policy.get', args: { profiles: true } },
      { operation: 'call', source: 'happier', tool: 'workflow.run.start', args: { runId: 'r1' } },
      { operation: 'call', source: 'mcp' === 'mcp' ? 'github' : 'github', tool: 'list_issues', args: { repo: 'happier' } },
    ]);
    expect(broker.calls).toHaveLength(6);
    expect(result).toMatchObject({
      sideChats: { tool: 'ui.side_chat.list', ok: true },
      folders: { tool: 'artifact.folders.list', ok: true },
      following: { tool: 'community.following.list', ok: true },
      policy: { tool: 'actions.policy.get', ok: true },
      workflow: { tool: 'workflow.run.start', ok: true },
      external: { source: 'github', tool: 'list_issues', ok: true },
    });
  });
});

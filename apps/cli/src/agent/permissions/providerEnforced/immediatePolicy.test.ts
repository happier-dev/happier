import { tmpdir } from 'node:os';
import { expect, it } from 'vitest';
import { Client, InMemoryTransport } from '@modelcontextprotocol/client';
import { accountSettingsParse } from '@happier-dev/protocol';
import { createActionExecutor } from '@happier-dev/protocol/actions/actionExecutor';
import { readSessionWorkspaceWritesV1 } from '@happier-dev/protocol/prompts/roles/resolveRoleSelectionV1';

import { RpcHandlerManager } from '@/api/rpc/RpcHandlerManager';
import { createHappierMcpServer } from '@/mcp/createHappierMcpServer';
import { createSessionDaemonAuthorityFixture } from '@/mcp/runtime/sessionDaemonAuthority.testkit';
import { createCliActionDeps } from '@/session/actions/createCliActionDeps';
import { createTestMetadata } from '@/testkit/backends/sessionMetadata';

import { createHappierActionIngressExecutor } from '../happierActionPermission';
import { readSessionToolConfinement } from '../permissionToolIdentifier';
import { prepareRunToolPolicy, readToolPermissionFacts, resolveImmediateToolPermission, resolveSessionAnswer, sessionGrantCountsNow } from './immediatePolicy';

it('uses ordinary Ask for a Role write in Full access and respects the current permission ceiling', () => {
  const session = { readConfinement: () => undefined, readWorkspaceWrites: () => 'ask' as const,
    isTitleDenied: () => false, isAlwaysAutoApproved: () => false,
    acceptsListedToolApproval: false, readCallerSession: () => undefined };
  const makeFacts = (toolName: string, currentMode: 'yolo' | 'read-only' | 'plan') => readToolPermissionFacts({
    toolName, currentMode, readMcpToolContext: () => null,
  });
  const decides = (toolName: string, currentMode: 'yolo' | 'read-only' | 'plan') =>
    resolveImmediateToolPermission({ toolName, toolInput: {}, session, facts: makeFacts(toolName, currentMode) });

  expect(decides('Edit', 'yolo')).toBeNull();
  expect(decides('Read', 'yolo')).toMatchObject({ decision: 'approved' });
  expect(decides('Edit', 'read-only')).toMatchObject({ decision: 'denied' });
  expect(decides('Edit', 'plan')).toMatchObject({ decision: 'denied' });
  expect(resolveSessionAnswer({ toolName: 'Edit', toolInput: {}, facts: makeFacts('Edit', 'yolo'), recorded: new Set(['Edit']) }))
    .toMatchObject({ decision: 'approved_for_session' });
});

it('approves classified shell reads while a Role asks about writes', () => {
  const decide = (command: string) => {
    const toolName = 'Bash';
    const run = prepareRunToolPolicy({ permissionMode: 'default', workspaceWrites: 'ask', cwd: process.cwd() });
    return resolveImmediateToolPermission({
      toolName, toolInput: { command }, detachedRun: run,
      facts: readToolPermissionFacts({ toolName, currentMode: 'default', run, readMcpToolContext: () => null }),
    });
  };
  expect(decide('ls')).toMatchObject({ decision: 'approved' });
  expect(decide('git status')).toMatchObject({ decision: 'approved' });
  expect(decide('git add work.txt')).toBeNull();
});

it('judges a read-only Run\'s Git reads from the Run\'s own folder when an earlier Session answer covers the shell', () => {
  const runFolder = process.cwd();
  const facts = readToolPermissionFacts({
    toolName: 'Bash',
    currentMode: 'default',
    run: prepareRunToolPolicy({ permissionMode: 'read-only', cwd: runFolder }),
    readMcpToolContext: () => null,
  });
  const counts = (input: Readonly<{ command: string; cwd?: string }>) => sessionGrantCountsNow(facts, 'Bash', input);

  expect(counts({ command: 'git status', cwd: runFolder })).toBe(true);
  expect(counts({ command: 'git status', cwd: tmpdir() })).toBe(false);
  expect(counts({ command: 'git commit -m change' })).toBe(false);
});

it.each([
  ['yolo', 'default'],
  ['bypassPermissions', 'default'],
  ['acceptEdits', 'default'],
  ['read-only', 'read-only'],
] as const)('uses %s permissions at most up to %s for Ask first before deciding any tool', (currentMode, effectiveMode) => {
  const facts = readToolPermissionFacts({
    toolName: 'Edit',
    currentMode,
    sessionModeKind: 'ask-first',
    readMcpToolContext: () => null,
  });
  expect(facts.effective).toMatchObject({ ok: true, effectiveMode });
});

it.each([['the turn', 'yolo', 'read-only'], ['the message', 'read-only', 'yolo']] as const)('leaves a call that %s keeps read-only to the Action entry, which refuses it with the reason', async (_owner, currentMode, admittedPermissionCeiling) => {
  const admitted = { callerPermissionMode: currentMode, causalPermissionAuthority: { kind: 'admittedSessionInputV1' as const, admittedPermissionCeiling } };
  const readMcpToolContext = () => ({ catalog: null, mcpServerIdentities: {}, hasManagedHappierMcp: true as const });
  const callerSession = { sessionId: 'own-session', serverId: 'home' };
  const toolName = 'mcp__happier__action_execute';
  const session = { readConfinement: () => undefined, readWorkspaceWrites: () => 'allow' as const, isTitleDenied: () => false,
    isAlwaysAutoApproved: () => false, acceptsListedToolApproval: false, readCallerSession: () => callerSession };
  const input = { sessionId: 'another-session' };
  const run = prepareRunToolPolicy({ permissionMode: 'read-only' });
  const decide = (toolInput: unknown, context: Parameters<typeof resolveImmediateToolPermission>[0]['context'], mode: 'yolo' | 'read-only' = currentMode) => resolveImmediateToolPermission({ toolName, toolInput,
    context, session, facts: readToolPermissionFacts({ toolName, currentMode: mode, context, readMcpToolContext }) });
  const ran: string[] = [];
  // The Session itself allows more than this turn.
  const entry = createHappierActionIngressExecutor({ callerSession, callerIsSession: true,
    readPermission: () => ({ mode: 'yolo', witness: admitted }),
    executor: { execute: async actionId => { ran.push(actionId); return { ok: true, result: null }; } } });

  for (const sent of [input, JSON.stringify(input)]) {
    const call = { actionId: 'session.stop', input: sent };
    expect(decide(call, admitted)).toMatchObject({ decision: 'approved' });
    await expect(entry.execute('session.stop', sent)).resolves.toMatchObject({ ok: false, errorCode: 'permission_exceeds_ceiling' });
    // The entry can't know these limits, so nothing is left to it.
    expect(decide(call, { ...admitted, runToolPolicy: run })).toMatchObject({ decision: 'denied' });
    expect(decide(call, { ...admitted, requireExplicitApproval: 'provider' })).toMatchObject({ decision: 'denied' });
    expect(decide(call, {}, 'read-only')).toMatchObject({ decision: 'denied' });
  }
  expect(ran).toEqual([]);
});

it('lets a read-only Session or background Run ask for its own step’s draft, and no helper Run of that Session', () => {
  const toolName = 'mcp__happier__action_execute';
  const draft = { actionId: 'workflow.run.invocations.publish_draft',
    input: { runId: 'run', invocation: { recordId: 'step' }, expectedContentRevision: '1', value: 'One idea' } };
  const run = prepareRunToolPolicy({ permissionMode: 'read-only' });
  const session = { readConfinement: () => undefined, readWorkspaceWrites: () => 'deny' as const, isTitleDenied: () => false,
    isAlwaysAutoApproved: () => false, acceptsListedToolApproval: false, readCallerSession: () => ({ sessionId: 'step-session', serverId: 'home' }) };
  const decide = (caller: Pick<Parameters<typeof resolveImmediateToolPermission>[0], 'session' | 'detachedRun' | 'context'>, toolInput: unknown = draft) =>
    resolveImmediateToolPermission({ toolName, toolInput, ...caller, facts: readToolPermissionFacts({ toolName, currentMode: 'read-only',
      context: caller.context, run: caller.detachedRun, readMcpToolContext: () => null }) });

  expect(decide({ session })).toMatchObject({ decision: 'approved' });
  expect(decide({ detachedRun: run })).toMatchObject({ decision: 'approved' });
  expect(decide({ session, context: { runToolPolicy: run } })).toMatchObject({ decision: 'denied' });
  expect(decide({ detachedRun: run, context: { runToolPolicy: run } })).toMatchObject({ decision: 'denied' });
  const review = { ...draft, actionId: 'workflow.run.invocations.complete_review' };
  expect(decide({ session }, review)).toMatchObject({ decision: 'denied' });
  expect(decide({ detachedRun: run }, review)).toMatchObject({ decision: 'denied' });
});

it.each([
  ['unlisted_tool_denied', 'tool list'],
  ['workspace_write_denied', 'Workspace writes'],
] as const)('presents %s at the managed Happier tool instead of leaving the Agent with a native refusal', async (errorCode, explanation) => {
  const sessionId = 'own-session';
  const toolName = 'action_execute';
  const wireName = 'mcp__happier__action_execute';
  const write = {
    actionId: 'daemon.filesystem.writeFile',
    input: { rootPath: '/fixture', path: 'example.txt', content: 'cWE=' },
  };
  const unlisted = errorCode === 'unlisted_tool_denied';
  const metadata = createTestMetadata(unlisted
    ? { allowedTools: ['mcp__happier__action_spec_get'], unlistedTools: 'deny' }
    : { work: { sessionRolesV1: { roleId: 'builder', notes: '', overrides: {},
      sessionRoles: { builder: { roleId: 'builder', name: 'Builder', instructions: [], runsAs: { kind: 'session' },
        workspaceWrites: 'deny', secondOpinion: 'off', enabled: true } } } } });
  const readWorkspaceWrites = () => readSessionWorkspaceWritesV1(metadata);
  const readConfinement = () => readSessionToolConfinement(metadata, wireName, write);
  const readMcpToolContext = () => ({ catalog: null, mcpServerIdentities: {}, hasManagedHappierMcp: true as const });
  const session = { readConfinement, readWorkspaceWrites, isTitleDenied: () => false, isAlwaysAutoApproved: () => false,
    acceptsListedToolApproval: false, readCallerSession: () => ({ sessionId, serverId: 'fixture-home' }) };
  const decide = (context?: Parameters<typeof resolveImmediateToolPermission>[0]['context']) => resolveImmediateToolPermission({
    toolName: wireName, toolInput: write, context, session,
    facts: readToolPermissionFacts({ toolName: wireName, currentMode: 'yolo', context, readMcpToolContext }),
  });
  expect(decide()).toMatchObject({ decision: 'approved' });
  expect(decide({ requireExplicitApproval: 'provider' })).toMatchObject({ decision: 'denied', reasonCode: errorCode });
  expect(decide({ runToolPolicy: prepareRunToolPolicy({ permissionMode: 'yolo' }) })).toMatchObject({ decision: 'denied' });

  const daemon = unlisted ? null : await createSessionDaemonAuthorityFixture({
    sessionId,
    agentStartPolicy: accountSettingsParse({}),
    execute: (operation, signal) => createActionExecutor({
      ...createCliActionDeps({ token: 'fixture-token', sessionId: '', mode: 'plain', ctx: null }),
      filesystemActionExecute: async () => { throw new Error('A refused write must not reach the filesystem.'); },
    }).execute(operation.actionId, operation.input, {
      surface: 'agent', authority: 'account_automation', workspaceWrites: readWorkspaceWrites(),
      actionCaller: operation.witness.agentStartCaller, signal,
    }),
  });
  const rpcHandlerManager = new RpcHandlerManager({ scopeKind: 'session', scopePrefix: sessionId, encryptionMode: 'plain' });
  const runtime = createHappierMcpServer({ sessionId, rpcHandlerManager, updateMetadata() {},
    getServerBinding: () => ({ serverId: 'fixture-home', serverUrl: 'https://fixture.test' }),
    getMetadataSnapshot: () => metadata, getPermissionMode: () => 'yolo', getCurrentWorkspaceWrites: readWorkspaceWrites,
    getActiveTurnAdmissionWitness: () => ({ turnId: 'turn', inputId: 'message', userMessageSeq: 1, userMessageSeqs: [1],
      agentStartCaller: { kind: 'session', sessionId, starterDepth: 0, turnDepth: 0 }, callerPermissionMode: 'yolo' }),
  }, { credentials: null, authorityScope: 'session' });
  const client = new Client({ name: 'native-permission-client', version: '1' });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  try {
    await runtime.mcp.connect(serverTransport);
    await client.connect(clientTransport);
    const result = await client.callTool({ name: toolName, arguments: write });
    expect(result).toMatchObject({ isError: true, content: [{ type: 'text',
      text: expect.stringContaining(errorCode) }] });
    expect(result.content).toEqual([{ type: 'text', text: expect.stringContaining(explanation) }]);
    if (unlisted) {
      await expect(client.callTool({ name: 'action_spec_get', arguments: { id: 'action.spec.get' } })).resolves
        .toMatchObject({ isError: false });
    }
  } finally {
    await client.close();
    await runtime.mcp.close();
    await daemon?.close();
  }
});

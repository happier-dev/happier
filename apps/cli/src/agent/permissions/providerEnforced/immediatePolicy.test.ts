import { tmpdir } from 'node:os';
import { expect, it } from 'vitest';

import { createHappierActionIngressExecutor } from '../happierActionPermission';
import { prepareRunToolPolicy, readToolPermissionFacts, resolveImmediateToolPermission, sessionGrantCountsNow } from './immediatePolicy';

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

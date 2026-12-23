import { describe, expect, it } from 'vitest';

import { createActionExecutor, getActionSpec, listActionSpecsForSurface, type ActionExecutorDeps, type ActionId } from '@happier-dev/protocol';
import { clientActionUnavailable } from '@happier-dev/protocol/actions/clientDispatchV1';
import { createUnavailableActionTransportDeps } from '@/testkit/actionTransportDeps';

import { compileActionCliFields, listCompiledActionCliCommands } from './compiledCommands';
import { composeActionCliInput, parseActionCliCommandInput, parseActionCliInput } from './parseCommandInput';

const scope = { serverId: 'home-a', accountId: 'account-a' };
const composer = { scope, ref: { kind: 'newSession', instanceId: 'composer-a' } };
const position = { anchorId: null, placement: 'before' };
const cases = [
  { id: 'shell.column.get', input: { column: 'main' }, result: { present: true, visible: true, available: true, tabs: ['overview', 'changes'], activeTab: 'overview' } },
  { id: 'shell.column.set', input: { column: 'main', visible: true, tab: 'changes' }, result: { ok: true } },
  { id: 'session.list.view.reset', input: {}, result: { ok: true } },
  { id: 'discussion.list.view.reset', input: scope, result: { ok: true } },
  { id: 'notifications.webhooks.list', input: {}, result: { items: [] } },
  { id: 'notifications.push.tokens.list', input: {}, result: { tokens: [] } },
  { id: 'session.work.get', input: { sessionId: 'session-a' }, result: { status: 'ready', sessionId: 'session-a',
    summary: { outstanding: 0, needsYou: 0, stalled: 0, sessions: 0, runs: 0 }, items: [],
    managedRuns: { phase: 'loaded', refreshFailed: false } } },
  { id: 'inbox.get', input: {}, result: { status: 'ready', groups: [], items: [], coverage: { discussions: 'complete' }, approvalIds: [], usageNoticeIds: [],
    friendRequestIds: [], automationRunIds: [], readySessions: [], actionOperations: [], isLoading: false, refreshFailed: false } },
  { id: 'inbox.mark_all_read', input: { targets: [{ serverId: 'home-a', sessionId: 'session-a' }] },
    result: { results: [{ serverId: 'home-a', sessionId: 'session-a', status: 'succeeded' }] } },
  { id: 'session.draft.append', input: { sessionId: 'session-a', text: 'Follow-up' },
    result: { status: 'appended', sessionId: 'session-a', createdAtMs: 10 } },
  { id: 'session.draft.delete', input: { draftId: '00000000-0000-4000-8000-000000000001' }, result: { status: 'deleted' } },
  { id: 'session.draft.directory.set', input: { ref: composer.ref, directory: { kind: 'path', path: '/checkout' } }, result: { status: 'applied' } },
  { id: 'session.organization.move', input: { scope, sourceRowId: 'session-a', sourceKind: 'leaf', instructionKind: 'move-to-root', targetRowId: null, containerId: null, parentRowId: null, depth: null, edge: null }, result: { status: 'applied' } },
  { id: 'session.pending.reorder', input: { scope, sourceId: 'pending-a', position, sessionId: 'session-a', recipient: null }, result: { status: 'applied' } },
  { id: 'session.pending.retry', input: { sessionId: 'session-a', localId: 'pending-a' }, result: { status: 'retry_requested' } },
  { id: 'session.pending.edit', input: { sessionId: 'session-a', localId: 'pending-a', text: 'After', structuredInput: { v: 1 } },
    result: { status: 'accepted', localId: 'pending-a', structuredInput: { v: 1 }, settlement: 'complete' } },
  { id: 'workflow.authoring.conversation.bind', input: { scope, draftId: 'draft-a', stepId: null, address: { serverId: 'home-a', sessionId: 'session-a' } }, result: { status: 'applied' } },
  { id: 'composer.transaction.apply', input: { ...composer, transaction: { expectedRevision: 1, operations: [{ kind: 'text.set', text: 'Context' }] } }, result: { status: 'applied', revision: 2 } },
  { id: 'composer.attachments.pick', input: composer, result: { status: 'opened' } },
  { id: 'repository.upload.pick', input: { scope, workspace: { serverId: 'home-a', machineId: 'machine-a', rootPath: '/repo' }, destinationDir: 'src', kind: 'files' }, result: { status: 'requested' } },
  { id: 'session.presentation.apply', input: { intent: { kind: 'companion.show' } }, result: { status: 'applied', revision: 'client-a:2' } },
  { id: 'machines.metadata.update', input: { serverId: 'home-a', machineId: 'machine-a', expectedVersion: 2,
    patch: { displayName: 'Desk' } }, result: { version: 3 } },
] as const satisfies readonly { id: ActionId; input: unknown; result: unknown }[];

function cliInput(actionId: ActionId, input: unknown) {
  // Generic `actions invoke` uses the same schema compiler/parser as each
  // Action's canonical command declaration.
  const spec = getActionSpec(actionId);
  const compiled = compileActionCliFields(spec);
  const parsed = parseActionCliInput({ fields: compiled.fields, positionals: [] }, ['--input-json', JSON.stringify(input)]);
  expect(parsed.ok).toBe(true);
  if (!parsed.ok) throw new Error('invalid_cli_input');
  const composed = composeActionCliInput({ parsed, canonicalSchema: spec.inputSchema,
    wholeInputSchema: compiled.wholeInputSchema, callerSchema: compiled.callerSchema,
    bindInput: compiled.bindInput, context: { actionId, invocationId: 'cli-parity' } });
  expect(composed.ok).toBe(true);
  if (!composed.ok) throw new Error('invalid_cli_composition');
  return composed.input;
}

const context = { surface: 'cli', authority: 'account_automation', defaultSessionId: 'session-a', bypassApprovals: true } as const;
const commands = listCompiledActionCliCommands();
// The private Inbox read is admitted only for the host's own captured Account.
const contextFor = (id: ActionId) => id === 'inbox.get' ? { ...context, runtimeAccountId: scope.accountId } : context;

it('describes the options of every Action the CLI offers', () => {
  const failures = listActionSpecsForSurface('cli').flatMap(({ id }) => {
    try { compileActionCliFields(getActionSpec(id)); return []; }
    catch (error) { return [`${id}: ${error instanceof Error ? error.message : String(error)}`]; }
  });
  expect(failures).toEqual([]);
});

describe('mounted Action CLI parity', () => {
  it('exposes column read/select through canonical CLI declarations', () => {
    for (const id of ['shell.column.get', 'shell.column.set'] as const) {
      expect(getActionSpec(id).surfaces.cli).toBe(true);
      expect(commands.some(command => command.actionId === id && command.visibility === 'canonical')).toBe(true);
    }
  });
  it.each(cases)('$id admits CLI input and preserves the mounted responder outcome', async ({ id, input, result }) => {
    expect(listActionSpecsForSurface('cli').some(spec => spec.id === id)).toBe(true);
    const normalizedInput = cliInput(id, input);
    const command = commands.find(candidate => candidate.actionId === id && candidate.visibility === 'canonical');
    expect(command, id).toBeDefined();
    if (!command) throw new Error('missing_cli_command');
    const parsed = parseActionCliCommandInput(command, [...command.path, '--input-json', JSON.stringify(input)]);
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) throw new Error('invalid_friendly_cli_input');
    expect(command.wholeInputSchema.parse(parsed.canonicalBase)).toEqual(normalizedInput);
    const delivered: unknown[] = [];
    // These ports represent the cross-process mounted-client response. Only
    // that system boundary is substituted; parsing, admission and dispatch run.
    const respond = async (args: { input: unknown }) => { delivered.push(args.input); return result; };
    const mountedPorts = {
      clientActionExecute: async (args) => ({ ok: true as const, result: await respond(args) }),
      currentSessionPresentationApply: respond,
    } satisfies Partial<ActionExecutorDeps>;
    const executor = createActionExecutor({ ...createUnavailableActionTransportDeps(), ...mountedPorts });
    await expect(executor.execute(id, normalizedInput, contextFor(id))).resolves.toEqual({ ok: true, result });
    expect(delivered).toEqual([normalizedInput]);
  });

  it.each(cases)('$id reports typed unavailability without a mounted responder', async ({ id, input }) => {
    const normalizedInput = cliInput(id, input);
    // The mounted-client transport has no responder; no headless writer exists.
    const executor = createActionExecutor({
      ...createUnavailableActionTransportDeps(),
      clientActionExecute: async ({ actionId }) => clientActionUnavailable(actionId),
    });
    const expected = id === 'session.presentation.apply'
      ? { ok: false, errorCode: 'unsupported_action', error: `unsupported_action:${id}` }
      : id === 'session.draft.delete' || id === 'session.pending.retry' || id === 'session.pending.edit'
        ? { ok: false, errorCode: 'unavailable', error: 'noClient', details: { reason: 'client_unavailable',
          recovery: { kind: 'connect_client', rpcMethod: 'ui.actions.execute.v1', instruction: expect.any(String) } } }
      : id === 'workflow.authoring.conversation.bind' || id === 'session.work.get' || id === 'inbox.get'
        || id === 'session.draft.append' || id === 'session.draft.directory.set'
        ? { ok: true, result: { status: 'unavailable' } }
      : { ok: false, errorCode: 'unavailable', error: 'noClient' };
    await expect(executor.execute(id, normalizedInput, contextFor(id))).resolves.toEqual(expected);
  });
});

describe('named area layout selection CLI dispatch', () => {
  const surface = { serverId: 'home', accountId: 'viewer', owner: {
    kind: 'corePage', pageId: 'usage', area: 'main', layoutId: 'overview',
  } } as const;
  const scopePorts = { widgetAccountScope: () => ({ serverId: 'home', accountId: 'viewer' }) };

  it('forwards the selection to the mounted client rather than reading an Account layout', async () => {
    const result = getActionSpec('widgets.area.layout.select').outputSchema!.parse({
      surface,
    });
    const delivered: unknown[] = [];
    const ports = { ...scopePorts, clientActionExecute: async (args) => {
      delivered.push(args.input);
      return { ok: true as const, result };
    } } satisfies Partial<ActionExecutorDeps>;
    const executor = createActionExecutor({ ...createUnavailableActionTransportDeps(), ...ports });
    const input = cliInput('widgets.area.layout.select', { surface });
    await expect(executor.execute('widgets.area.layout.select', input, context)).resolves.toEqual({ ok: true, result });
    expect(delivered).toEqual([input]);
  });

  it('refuses selection without an answering mounted client', async () => {
    const ports = { ...scopePorts,
      clientActionExecute: async ({ actionId }) => clientActionUnavailable(actionId),
    } satisfies Partial<ActionExecutorDeps>;
    const executor = createActionExecutor({ ...createUnavailableActionTransportDeps(), ...ports });
    await expect(executor.execute('widgets.area.layout.select', cliInput('widgets.area.layout.select', { surface }), context))
      .resolves.toEqual({ ok: false, errorCode: 'unavailable', error: 'noClient' });
  });
});

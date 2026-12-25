import { ActionIdSchema } from '@happier-dev/protocol/actions/actionIds';
import type { SignedRootActionId } from '@happier-dev/protocol/actions';
import { getActionSpec } from '@happier-dev/protocol/actions/actionSpecs';
import { afterEach, expect, it, vi } from 'vitest';

import { compileActionCliFields } from '@/cli/actions/compileSingleCommand';
import type { StoredCredentials } from '@/persistence';
import { handleActionsCommand, resolveInvokeActionInput } from './actions';

afterEach(() => {
  vi.restoreAllMocks();
  process.exitCode = undefined;
});

const credentials: StoredCredentials = {
  token: 'token', encryption: { type: 'legacy', secret: new Uint8Array(32) }, credentialProvenance: 'stored_session',
};

function refusal(run: () => unknown): string {
  try {
    run();
    return '';
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
}

it('accepts every option its own usage line shows, for every Action', () => {
  const refused: string[] = [];
  for (const actionId of ActionIdSchema.options) {
    const spec = getActionSpec(actionId);
    // Every Action's usage line is read, also of those a signed request can't name.
    const compiled = { kind: 'local' as const, actionId: actionId as SignedRootActionId, spec, ...compileActionCliFields(spec) };
    const [, usage = ''] = refusal(() => resolveInvokeActionInput(['invoke', actionId, '--unknown-option'], compiled)).split('\n');
    const shown = [...usage.matchAll(/\[(--[a-z-]+)( <[^>]+>)?\]/gu)];
    expect(shown.length, `${actionId}: ${usage}`).toBeGreaterThan(5);
    const args = shown.flatMap(([, flag, value]) => [flag!, ...(value ? [flag === '--input-json' ? '{}' : 'value'] : [])]);
    const [reason = ''] = refusal(() => resolveInvokeActionInput(['invoke', actionId, ...args], compiled)).split('\n');
    if (reason.startsWith('Unknown option')) refused.push(`${actionId}: ${reason}`);
  }
  expect(refused).toEqual([]);
});

it('acts in the named Session when the Action has no Session field of its own', async () => {
  vi.spyOn(console, 'log').mockImplementation(() => undefined);
  const execute = vi.fn(async (_actionId: string, _input: unknown, _context: unknown) => ({ ok: true as const, result: {} }));
  await handleActionsCommand(['invoke', 'artifact.publish_from_file', '--session-id', 'prefix', '--path', 'notes.md'], {
    readCredentialsFn: async () => credentials,
    createExecutorFn: () => ({ execute, resolveSessionTarget: async selector => ({ ok: true, sessionId: `${selector}-exact` }) }),
  });
  expect(execute).toHaveBeenCalledOnce();
  const [actionId, input, context] = execute.mock.calls[0]!;
  expect(actionId).toBe('artifact.publish_from_file');
  expect(input).toEqual({ path: 'notes.md' });
  expect(context).toMatchObject({ defaultSessionId: 'prefix-exact' });
  // Naming a Session is context; it does not move the Action to another place.
  expect(context).not.toHaveProperty('externalActionTarget');
});

it('acts in the named Session for a contributed Action without a Session field', async () => {
  vi.spyOn(console, 'log').mockImplementation(() => undefined);
  const execute = vi.fn(async (actionId: string, _input: unknown, _context: unknown) => actionId === 'action.spec.get'
    ? { ok: true as const, result: { actionSpec: {
        kindVersion: 1, id: 'example.plugin/actions/do-work', title: 'Do work', description: 'Does work.', safety: 'safe',
        placements: [], slash: null, bindings: null, examples: null, inputHints: null,
        surfaces: { ui: false, voice: false, agent: false, mcp: false, cli: true, rpc: false, api: true, plugin: true },
        inputSchema: { type: 'object', additionalProperties: false, properties: { note: { type: 'string' } } },
      } } }
    : { ok: true as const, result: { ok: true } });
  await handleActionsCommand(['invoke', 'example.plugin/actions/do-work', '--note', 'hello', '--session-id', 'prefix'], {
    readCredentialsFn: async () => credentials,
    createExecutorFn: () => ({ execute, resolveSessionTarget: async selector => ({ ok: true, sessionId: `${selector}-exact` }) }),
  });
  expect(execute.mock.calls.at(-1)).toEqual(['action.invoke',
    expect.objectContaining({ input: { note: 'hello' } }), expect.objectContaining({ defaultSessionId: 'prefix-exact' })]);
});

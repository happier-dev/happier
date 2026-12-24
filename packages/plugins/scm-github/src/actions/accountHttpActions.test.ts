import { expect, it } from 'vitest';
import { createPluginActionPresentUserGate, PluginActionContributionV2Schema } from '@happier-dev/protocol';
import { defineGithubAccountHttpActions } from './accountHttpActions.js';

const { account, native } = defineGithubAccountHttpActions({
  'github/actions/example': {
    title: 'Example', scopes: ['global'], surfaces: ['ui', 'agent', 'mcp', 'cli', 'plugin'], placementBindings: [], dangerLevel: 'writesRemote',
    confirmation: { title: 'Run it', body: 'Runs once.', confirmLabel: 'Run' }, confirmationWhen: { presentUserUi: false },
    run: async () => ({ ok: true }),
  },
}, 'inheritPurpose');

const admit = async (declared: unknown, id: string, surface: string, invocationSurface: string, savedAsk?: boolean) => {
  const { run: _run, observeRead: _observeRead, ...declaration } = declared as Record<string, unknown>;
  const action = PluginActionContributionV2Schema.parse({ ...declaration, id, execution: { target: 'daemon' } });
  return await createPluginActionPresentUserGate({ resolve: () => ({ status: 'resolved' as const, action, policy: {
    qualifiedId: `happier.scm.forge.github/${id}`, occurrenceId: 'source', dangerLevel: action.dangerLevel, scopes: action.scopes, surfaces: action.surfaces,
    ...(action.confirmation === undefined ? {} : { confirmation: action.confirmation }),
    ...(action.confirmationWhen === undefined ? {} : { confirmationWhen: action.confirmationWhen }),
    ...(savedAsk === undefined ? {} : { approvalRequiredByActionSettings: savedAsk }),
    authorization: { generation: { targetGeneration: '1', desiredGeneration: '1', appliedGeneration: '1' }, resourceSelections: [], scopedGrants: [], serviceAvailability: [], operatingSystemAuthorization: [] },
  } }) }).admit({ surface, invocationSurface, input: {} });
};
const asks = { status: 'unavailable', code: 'plugin_action_current_intent_unavailable' };

it('asks once from the command line: at the Account Action, not again at its native step', async () => {
  const id = 'github/actions/example';
  const step = `${id}-native` as const;
  expect(await admit(account[id], id, 'cli', 'cli')).toMatchObject(asks);
  expect(await admit(native[step], step, 'plugin', 'cli')).toMatchObject({ status: 'admitted' });
  // Only a plugin may call the native step; a saved Ask for it, an Agent and MCP still ask.
  expect(await admit(native[step], step, 'cli', 'cli')).toMatchObject({ status: 'unavailable' });
  expect(await admit(native[step], step, 'plugin', 'cli', true)).toMatchObject(asks);
  for (const origin of ['agent', 'mcp']) expect(await admit(native[step], step, 'plugin', origin)).toMatchObject(asks);
});

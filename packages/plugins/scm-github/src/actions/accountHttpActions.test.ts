import type { JsonValue } from '@happier-dev/plugin-sdk';
import { PluginError } from '@happier-dev/plugin-sdk';
import { expect, it } from 'vitest';
import { createPluginActionPresentUserGate, PluginActionContributionV2Schema } from '@happier-dev/protocol';
import { createForgeCiAdapterV1 } from '@happier-dev/forge-ci/runtime';
import { defineGithubAccountHttpActions } from './accountHttpActions.js';
import { GITHUB_CI_ACTION_IDS_V1 } from './actionIds.js';
import { GITHUB_ACCOUNT_CI_ACTIONS_V1 } from './contribution.js';
import { GITHUB_CI_ACTION_REFS_V1 } from '../ui/actions/model.js';

const { account, native } = defineGithubAccountHttpActions({
  'github/actions/example': {
    title: 'Example', scopes: ['global'], surfaces: ['ui', 'agent', 'mcp', 'cli', 'plugin'], placementBindings: [], dangerLevel: 'writesRemote',
    confirmation: { title: 'Run it', body: 'Runs once.', confirmLabel: 'Run' }, confirmationWhen: { presentUserUi: false },
    run: async () => ({ ok: true }),
  },
}, 'inheritPurpose');

const admit = async (declared: unknown, id: string, surface: string, invocationSurface: string, savedAsk?: boolean,
  invocationAuthority?: 'present_user' | 'account_automation') => {
  const { run: _run, observeRead: _observeRead, ...declaration } = declared as Record<string, unknown>;
  const action = PluginActionContributionV2Schema.parse({ ...declaration, id, execution: { target: 'daemon' } });
  return await createPluginActionPresentUserGate({ resolve: () => ({ status: 'resolved' as const, action, policy: {
    qualifiedId: `happier.scm.forge.github/${id}`, occurrenceId: 'source', dangerLevel: action.dangerLevel, scopes: action.scopes, surfaces: action.surfaces,
    ...(action.confirmation === undefined ? {} : { confirmation: action.confirmation }),
    ...(action.confirmationWhen === undefined ? {} : { confirmationWhen: action.confirmationWhen }),
    ...(savedAsk === undefined ? {} : { approvalRequiredByActionSettings: savedAsk }),
    authorization: { generation: { targetGeneration: '1', desiredGeneration: '1', appliedGeneration: '1' }, resourceSelections: [], scopedGrants: [], serviceAvailability: [], operatingSystemAuthorization: [] },
  } }) }).admit({ surface, invocationSurface, input: {}, ...(invocationAuthority ? { invocationAuthority } : {}) });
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

it('asks once in the App: a merge or review the person just confirmed is not asked again at its native step', async () => {
  // Like Merge and Submit review: a question of its own, and no exemption for the person's press.
  const id = 'github/pull-request/example';
  const step = `${id}-native` as const;
  const confirmed = defineGithubAccountHttpActions({ [id]: {
    title: 'Example', scopes: ['global'], surfaces: ['ui', 'plugin'], placementBindings: [], dangerLevel: 'externalSideEffect',
    confirmation: { title: 'Merge this pull request?' }, run: async () => null,
  } }, 'explicitSource');
  expect(await admit(confirmed.account[id], id, 'ui', 'ui', undefined, 'present_user')).toMatchObject(asks);
  expect(await admit(confirmed.native[step], step, 'plugin', 'ui', undefined, 'present_user')).toMatchObject({ status: 'admitted' });
  // Without the person's press, or with a saved Ask for the step, it still asks.
  expect(await admit(confirmed.native[step], step, 'plugin', 'ui', undefined, 'account_automation')).toMatchObject(asks);
  expect(await admit(confirmed.native[step], step, 'plugin', 'ui', true, 'present_user')).toMatchObject(asks);
});

const own = 'github-connected-account';
const hosting = 'scm-hosting-account';
const removed = new PluginError({ code: 'plugin_connected_account_binding_unavailable', details: { reasonCode: 'target_unavailable' } });
const signedOut = Object.assign(new Error('signed out'), { code: 'connected_service_credential_reconnect_required', displayName: 'work' });
/** The host's Connected Accounts service, with the account chosen for each purpose. */
async function start(chosen: Readonly<Record<string, string | Error | undefined>>, dangerLevel: 'safe' | 'writesRemote' = 'safe') {
  const runs: unknown[] = [];
  const { account: { example } } = defineGithubAccountHttpActions({ example: {
    title: 'Example', scopes: ['global'], surfaces: ['ui'], placementBindings: [], dangerLevel, hostAccess: ['github-api', own],
    run: async (_input, context) => { runs.push([context.githubSelectedAccount?.accountId, context.githubSelectedPurpose]); return null; },
  } }, 'inheritPurpose');
  const resolveSelection = async (purpose: string) => {
    const choice = chosen[purpose];
    if (choice instanceof Error) throw choice;
    return choice === undefined ? { credentialSource: 'machineLogin' }
      : { credentialSource: 'connectedAccount', binding: {
        account: { service: { pluginId: 'happier.scm.forge.github', localId: 'github-account' }, accountId: choice }, target: { kind: 'account', displayName: choice } } };
  };
  const context = { signal: new AbortController().signal, services: { connectedAccounts: { resolveSelection },
    actions: { execute: async (target: Readonly<{ localId: string }>) => { runs.push(target.localId); return null; } } } };
  expect(example.hostAccess).toContain(hosting);
  const result = await example.run({} as JsonValue, context as unknown as Parameters<typeof example.run>[1]);
  return result ?? runs;
}

it('uses the account chosen for GitHub repositories, and never another login when that one fails', async () => {
  expect(await start({})).toEqual(['example-native']);
  expect(await start({ [hosting]: 'repositories' })).toEqual([['repositories', hosting]]);
  expect(await start({ [hosting]: 'repositories', [own]: 'action' })).toEqual([['action', own]]);
  expect(await start({ [own]: 'action', [hosting]: removed })).toEqual([['action', own]]);
  for (const chosen of [{ [hosting]: removed }, { [own]: removed, [hosting]: 'repositories' }]) {
    expect(await start(chosen)).toEqual({ kind: 'unavailable', failure: {
      class: 'authentication', code: 'plugin_connected_account_binding_unavailable', signIn: { kind: 'account' } } });
  }
});

it('says a write was refused, and for which account, when the chosen account can’t be used', async () => {
  expect(await start({ [hosting]: removed }, 'writesRemote')).toMatchObject({ kind: 'rejected', failure: { class: 'authentication', signIn: { kind: 'account' } } });
  expect(await start({ [hosting]: signedOut }, 'writesRemote')).toEqual({ kind: 'rejected', failure: {
    class: 'authentication', code: 'connected_service_credential_reconnect_required', signIn: { kind: 'account', login: 'work' } } });
  // A choice that could not be read is not a lost sign-in.
  expect(await start({ [hosting]: new PluginError({ code: 'plugin_connected_account_settings_unavailable' }) }, 'writesRemote'))
    .toEqual({ kind: 'rejected', failure: { class: 'transient', code: 'plugin_connected_account_settings_unavailable' } });
  // Every other refusal, such as one for another person, stays the host's own.
  for (const refusal of [new PluginError({ code: 'plugin_connected_account_binding_out_of_scope' }),
    new PluginError({ code: 'plugin_connected_account_binding_unavailable', details: { reasonCode: 'purpose_unauthorized' } })]) {
    await expect(start({ [hosting]: refusal })).rejects.toBe(refusal);
  }
});

it('reports a workflow start whose chosen account was refused as not sent', async () => {
  const context = { signal: new AbortController().signal, services: { connectedAccounts: { resolveSelection: async () => { throw signedOut; } } } };
  const adapter = createForgeCiAdapterV1({ actionRefs: GITHUB_CI_ACTION_REFS_V1, invoke: (_action, input) => {
    const { run } = GITHUB_ACCOUNT_CI_ACTIONS_V1[GITHUB_CI_ACTION_IDS_V1.dispatchWorkflow];
    return Promise.resolve(run(input, context as unknown as Parameters<typeof run>[1]));
  } });
  const repository = { kind: 'github', deployment: 'https://github.com', repository: 'acme/widgets' } as const;
  expect(await adapter.dispatchWorkflow({ repository, workflowId: '7', ref: 'main', inputs: {} } as Parameters<typeof adapter.dispatchWorkflow>[0]))
    .toMatchObject({ kind: 'rejected', failure: { class: 'authentication', signIn: { kind: 'account', login: 'work' } } });
});

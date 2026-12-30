import { describe, expect, it } from 'vitest';

import { invokeHostReviewedChildV1, type ActionExecutorContext } from '@happier-dev/protocol/actions/actionExecutor';
import type { JsonValue } from '@happier-dev/protocol';
import { pluginActionDeclarationChangesAccountForInput } from '@happier-dev/protocol/plugins/actions/readOnly';
import { PluginActionContributionV2Schema, type PluginActionContributionV2 } from '@happier-dev/protocol/plugins/actions/v2';
import type { PluginManifest } from '@happier-dev/plugin-sdk/manifest';
import { createExternalActionRuntime } from '@/daemon/externalActions/externalActionRuntime.testkit';
import { PLUGIN_MANIFEST as channels } from '../../../../../../../packages/plugins/channels/src/manifest.js';
import { PLUGIN_MANIFEST as database } from '../../../../../../../packages/plugins/database-workbench/src/manifest.js';
import { PLUGIN_MANIFEST as design } from '../../../../../../../packages/plugins/design/src/manifest.js';
import { PLUGIN_MANIFEST as neon } from '../../../../../../../packages/plugins/deployment-neon/src/manifest.js';
import { PLUGIN_MANIFEST as supabase } from '../../../../../../../packages/plugins/deployment-supabase/src/manifest.js';
import { PLUGIN_MANIFEST as machineServices } from '../../../../../../../packages/plugins/machine-services/src/manifest.js';
import { PLUGIN_MANIFEST as social } from '../../../../../../../packages/plugins/social/src/manifest.js';
import { PLUGIN_MANIFEST as telegram } from '../../../../../../../packages/plugins/channel-telegram/src/manifest.js';
import { PLUGIN_MANIFEST as triage } from '../../../../../../../packages/plugins/triage/src/manifest.js';
import { PLUGIN_MANIFEST as dockerSandboxes } from '../../../../../../../packages/plugins/machine-docker-sandboxes/src/manifest.js';
import { listRuntimeContributedActionDefinitions } from './createCommittedContributedActionDeps';
import { executeContributedAction } from './executeContributedAction';

const turnOf = (accountId: string | null, extra: Partial<ActionExecutorContext> = {}): ActionExecutorContext => ({
  surface: 'agent', authority: 'account_automation', defaultSessionId: 'shared',
  actionCaller: { kind: 'session', sessionId: 'shared', starterDepth: 0, turnDepth: 0 },
  runtimeAccountId: 'owner', serverId: 'home', serverIdentityId: 'home',
  ...(accountId ? { actionRequestAttributionV1: { requestRef: 'turn', requester: { serverId: 'home', accountId },
    persona: { serverId: 'home', sessionId: 'shared' }, origin: null } } : {}),
  ...extra,
});

async function run(changesAccount: PluginActionContributionV2['changesAccount'], approvalContext: ActionExecutorContext, input: JsonValue = {},
  readsAccountContent?: PluginActionContributionV2['readsAccountContent']) {
  const effects: JsonValue[] = [];
  const runtimeRegistry = createExternalActionRuntime('global', 'acme.sharing', undefined, undefined, undefined, undefined, undefined,
    'safe', undefined, { surfaces: ['agent', 'plugin'], onInput: value => { effects.push(value); },
      ...(changesAccount === undefined ? {} : { changesAccount }), ...(readsAccountContent === undefined ? {} : { readsAccountContent }) });
  const attempt = await executeContributedAction({ runtimeRegistry, actionId: 'acme.sharing/inspect', input,
    context: { surface: 'agent' }, approvalContext });
  if (!attempt.matched) throw new Error('Expected the contributed Action');
  return { result: attempt.result, effects: effects.length };
}

describe('a plugin Action that changes the Account it runs as', () => {
  it('runs for the Session owner and refuses another person before anything happens', async () => {
    expect(await run(true, turnOf('guest'))).toMatchObject({ effects: 0,
      result: { ok: false, errorCode: 'permission_denied', actionHandlerInvocation: 'notStarted',
        error: expect.stringContaining('Ask the Session owner to send this request.') } });
    for (const context of [turnOf('owner'), turnOf(null), turnOf('guest', { runtimeAccountId: 'guest' })]) {
      expect(await run(true, context)).toMatchObject({ effects: 1, result: { ok: true } });
    }
  });

  it('judges only a matching input, and leaves an Action that declares nothing as it was', async () => {
    const whenShared = { op: 'truthy', path: 'team' } as const;
    expect(await run(whenShared, turnOf('guest'), { team: 'design' })).toMatchObject({ effects: 0, result: { errorCode: 'permission_denied' } });
    expect(await run(whenShared, turnOf('guest'), {})).toMatchObject({ effects: 1, result: { ok: true } });
    expect(await run(undefined, turnOf('guest'), { team: 'design' })).toMatchObject({ effects: 1, result: { ok: true } });
  });

  it('lets a deployment another person was admitted to finish its own step, but not a request of their own', async () => {
    const asChildOf = (actionId: string, input: JsonValue) => new Promise<Awaited<ReturnType<typeof run>>>((resolve, reject) => {
      invokeHostReviewedChildV1({ parent: { actionId, input: input as Record<string, JsonValue> }, context: turnOf('guest'), reviewAdmitted: true,
        child: { action: { pluginId: 'acme.sharing', localId: 'inspect' }, role: 'data.connection', input: {} },
        execute: async (_input, context) => { resolve(await run(true, context)); return { ok: true, result: null }; },
      }).then(result => { if (!result.ok) reject(new Error(JSON.stringify(result))); }, reject);
    });
    expect(await asChildOf('deployments.environments.create', { environmentId: 'environment' })).toMatchObject({ effects: 1, result: { ok: true } });
    for (const own of ['action.invoke', 'workflow.run.start']) {
      expect(await asChildOf(own, { action: { pluginId: 'acme.sharing', localId: 'inspect' }, input: {} }), own)
        .toMatchObject({ effects: 0, result: { errorCode: 'permission_denied' } });
    }
  });

  it('runs the step of a Workflow the owner saved with the Saved Secret the owner chose', async () => {
    const whenSecret = { op: 'truthy', path: 'headers.0' } as const;
    const input = { headers: [{ name: 'Authorization' }] };
    const step = (savedByAccountId: string, actionId = 'acme.sharing/actions/inspect') =>
      turnOf('guest', { admittedWorkflowStepSecrets: { actionId, savedByAccountId } });
    expect(await run(whenSecret, step('owner'), input)).toMatchObject({ effects: 1, result: { ok: true } });
    for (const context of [step('guest'), step('owner', 'acme.sharing/actions/other'), turnOf('guest')]) {
      expect(await run(whenSecret, context, input)).toMatchObject({ effects: 0, result: { errorCode: 'permission_denied' } });
    }
    // An Action that always changes the Account isn't about the secret.
    expect(await run(true, step('owner'), input)).toMatchObject({ effects: 0, result: { errorCode: 'permission_denied' } });
  });
});

describe('a plugin Action that reads what the Account keeps outside the Session', () => {
  const read = (declared: PluginActionContributionV2['readsAccountContent'], context: ActionExecutorContext, input: JsonValue = {}) =>
    run(undefined, context, input, declared);

  it('answers the Session owner and refuses another person before anything is read', async () => {
    const afterGuest = turnOf(null, { actionRequestAttributionV1: { requestRef: 'turn', requester: null, fromAnotherPerson: true,
      persona: { serverId: 'home', sessionId: 'shared' }, origin: null } });
    for (const context of [turnOf('guest'), afterGuest]) {
      expect(await read(true, context)).toMatchObject({ effects: 0, result: { ok: false, errorCode: 'permission_denied',
        actionHandlerInvocation: 'notStarted', error: expect.stringContaining('Ask the Session owner to send this request.') } });
    }
    for (const context of [turnOf('owner'), turnOf(null), turnOf('guest', { runtimeAccountId: 'guest' })]) {
      expect(await read(true, context)).toMatchObject({ effects: 1, result: { ok: true } });
    }
  });

  it.each([{ changesAccount: true as const }, { readsAccountContent: true as const }])('tells a Workflow start what the Action declares: %o', declared => {
    const registry = createExternalActionRuntime('global', 'acme.sharing', undefined, undefined, undefined, undefined, undefined, 'safe', undefined,
      { surfaces: ['agent', 'plugin'], ...declared });
    expect(listRuntimeContributedActionDefinitions(registry, { id: 'acme.sharing/actions/inspect' })).toEqual([expect.objectContaining(declared)]);
  });

  it('judges only a matching input, and a Saved Secret of the owner\u2019s Workflow opens no list of the Account', async () => {
    const withoutSite = { op: 'not', predicate: { op: 'truthy', path: 'siteId' } } as const;
    expect(await read(withoutSite, turnOf('guest'), {})).toMatchObject({ effects: 0, result: { errorCode: 'permission_denied' } });
    expect(await read(withoutSite, turnOf('guest'), { siteId: 'site' })).toMatchObject({ effects: 1, result: { ok: true } });
    const step = turnOf('guest', { admittedWorkflowStepSecrets: { actionId: 'acme.sharing/actions/inspect', savedByAccountId: 'owner' } });
    expect(await read(true, step)).toMatchObject({ effects: 0, result: { errorCode: 'permission_denied' } });
  });
});

describe('a plugin that signs in at a hosting service', () => {
  async function runAtHost(dangerLevel: 'safe' | 'writesRemote', approvalContext: ActionExecutorContext, input: JsonValue = {}, signsIn = false) {
    let effects = 0;
    const runtime = createExternalActionRuntime('global', 'acme.sharing', undefined, undefined, undefined, undefined, undefined,
      dangerLevel, undefined, { surfaces: ['agent', 'plugin'], onInput: () => { effects += 1; }, ...(signsIn ? { hostAccess: [{
        capability: 'connectedAccounts' as const, id: 'account', reason: 'Read as the connected account.',
        scope: { materializationKinds: ['httpHeaders' as const], operations: ['select' as const, 'use' as const], serviceRefs: ['account'] } }] } : {}) });
    const hosting = { pluginId: 'acme.sharing' } as NonNullable<typeof runtime.contributes.scmHostingProviders>[number];
    const attempt = await executeContributedAction({ runtimeRegistry: { ...runtime, contributes: { ...runtime.contributes, scmHostingProviders: [hosting] } },
      actionId: 'acme.sharing/inspect', input, context: { surface: 'agent' }, approvalContext });
    if (!attempt.matched) throw new Error('Expected the contributed Action');
    return { effects, result: attempt.result };
  }

  it('reads for another person only the repository this Session works in', async () => {
    const readSessionRepository = async () => ({ kind: 'github' as const, deployment: 'https://github.com', repository: 'acme/fern' });
    const guest = turnOf('guest', { readSessionRepository });
    const named = (repository: string) => ({ repository: { kind: 'github', deployment: 'https://github.com', repository } });
    const provider = (nameWithOwner: string) => ({ id: 'github', kind: 'github', displayName: 'GitHub', baseUrl: 'https://github.com', nameWithOwner });
    const refusal = { effects: 0, result: { ok: false, errorCode: 'permission_denied', actionHandlerInvocation: 'notStarted',
      error: expect.stringContaining('Ask the Session owner to send this request.') } };
    const reads = async (context: ActionExecutorContext, input: JsonValue) => JSON.stringify((await runAtHost('safe', context, input, true)).result)
      .includes('permission_denied') ? 'refused' : 'read';
    for (const input of [named('acme/fern'), { provider: provider('Acme/Fern'), reference: { number: 7 } }]) expect(await reads(guest, input)).toBe('read');
    const elsewhere: JsonValue[] = [{}, named('acme/private'), { provider: provider('acme/private') }, { instance: { id: 'all' } },
      { provider: provider('acme/fern'), owner: 'acme', repositoryName: 'private' }, { provider: provider('acme/fern'), repository: { nameWithOwner: 'acme/private' } },
      { provider: provider('acme/fern'), reference: { url: 'https://github.com/acme/private/pull/7' } },
      { provider: provider('acme/fern'), defaultRepositoryName: 'fern' }];
    for (const input of elsewhere) {
      expect(await runAtHost('safe', guest, input, true), JSON.stringify(input)).toMatchObject(refusal);
    }
    expect(await runAtHost('safe', turnOf('guest'), named('acme/fern'), true)).toMatchObject(refusal);
    for (const context of [turnOf('owner'), turnOf(null)]) expect(await reads(context, named('acme/private'))).toBe('read');
  });

  it('sends no comment or merge of another person with the owner\u2019s account', async () => {
    expect(await runAtHost('writesRemote', turnOf('guest'))).toMatchObject({ effects: 0, result: { ok: false, errorCode: 'permission_denied',
      actionHandlerInvocation: 'notStarted', error: expect.stringContaining('your own hosting account') } });
    for (const context of [turnOf('owner'), turnOf(null), turnOf('guest', { runtimeAccountId: 'guest' })]) {
      expect(JSON.stringify((await runAtHost('writesRemote', context)).result)).not.toContain('hosting account');
    }
    expect(await runAtHost('safe', turnOf('guest'))).toMatchObject({ effects: 1, result: { ok: true } });
  });
});

describe('which of our own plugin Actions say so', () => {
  const declarationOf = (manifest: PluginManifest, id: string) => {
    const action = manifest.contributes?.actions?.find(entry => entry.id === id);
    if (!action) throw new Error(`Expected Action ${id}`);
    return PluginActionContributionV2Schema.parse(action);
  };
  const changes = (manifest: PluginManifest, id: string, input: unknown = {}) =>
    pluginActionDeclarationChangesAccountForInput(declarationOf(manifest, id), input);

  it.each([
    'conversation/start-v1', 'connection/pairing-create-v1', 'connection/pairing-finalize-v1', 'connection/pairing-cancel-v1',
    'connection/create-v1', 'connection/update-v1', 'connection/delete-v1', 'connection/transfer-v1', 'connection/setup-remediate-v1',
    'binding/create-v1', 'binding/update-v1', 'binding/set-enabled-v1', 'binding/delete-v1',
  ])('Channels %s', id => { expect(changes(channels, id)).toBe(true); });

  it.each([[social, 'post-publish'], [social, 'post-reply'], [neon, 'projects-delete'], [supabase, 'projects-delete']] as const)(
    'refuses it for a guest in the owner\u2019s Session, not in their own: %#', async (manifest, id) => {
      const declared = declarationOf(manifest, id).changesAccount;
      expect(await run(declared, turnOf('guest'))).toMatchObject({ effects: 0, result: { errorCode: 'permission_denied',
        error: expect.stringContaining('Ask the Session owner to send this request.') } });
      for (const context of [turnOf('guest', { runtimeAccountId: 'guest' }), turnOf('owner'), turnOf(null)]) {
        expect(await run(declared, context)).toMatchObject({ effects: 1, result: { ok: true } });
      }
    });

  it('lets a guest link a pull request, but not start Workflows or change the watch from it', () => {
    const link = 'session-pull-request-binding-v1';
    expect(changes(channels, link, { kind: 'attach', pullRequestUrl: 'https://example.test/pull/1' })).toBe(false);
    expect(changes(channels, link, { kind: 'unlink' })).toBe(false);
    expect(changes(channels, link, { kind: 'attach', target: { automationId: 'a', triggerId: 't' } })).toBe(true);
    expect(changes(channels, link, { kind: 'removeTrigger', triggerId: 't' })).toBe(true);
    expect(changes(channels, 'session-pull-request-watch-v1', { kind: 'configure' })).toBe(true);
    expect(changes(channels, 'session-pull-request-watch-v1', { kind: 'retryFix' })).toBe(false);
  });

  it.each(['targets/connect', 'targets/forget', 'access/set', 'read-access/attach', 'connections/save-for-team',
    'connections/share-read-only', 'connections/unshare', 'queries/save', 'queries/share'])('Database %s', id => { expect(changes(database, id)).toBe(true); });

  it.each(['sources/administer-v1', 'views/administer-v1', 'actions/administer-v1'])('Triage %s', id => { expect(changes(triage, id)).toBe(true); });
  it('Telegram remove-webhook', () => { expect(changes(telegram, 'telegram/remove-webhook')).toBe(true); });
  it.each(['install-runtime', 'sign-in', 'sign-out'])('Docker Sandboxes %s', id => { expect(changes(dockerSandboxes, id)).toBe(true); });

  it('sending a Saved Secret to an address, and saving a database connection', () => {
    expect(changes(machineServices, 'http/request', { headers: [{ name: 'Authorization', secret: { ref: 'secret', resourceRevision: 1 } }] })).toBe(true);
    for (const manifest of [neon, supabase]) expect(changes(manifest, 'connections-save')).toBe(true);
  });

  it.each(['work/create', 'import/figma', 'store/adopt', 'panel/start', 'system/attach', 'system/blocks/put', 'work/insert-block'])(
    'Design %s saves in the Account, so a guest is refused before any question', async id => {
      expect(changes(design, id)).toBe(true);
      const declared = declarationOf(design, id).changesAccount;
      expect(await run(declared, turnOf('guest'))).toMatchObject({ effects: 0, result: { errorCode: 'permission_denied',
        error: expect.stringContaining('Ask the Session owner to send this request.') } });
      expect(await run(declared, turnOf('owner'))).toMatchObject({ effects: 1, result: { ok: true } });
    });

  it('changes a Design on the Home as the Account, and one in a repository as files', () => {
    const files = { ref: { kind: 'repo', workspaceId: 'w', machineId: 'm', path: 'home.html' } };
    for (const id of ['work/update', 'layers/edit', 'frame/put', 'pages/update', 'tokens/set', 'turn/restore', 'work/duplicate', 'assets/add', 'assets/import', 'fonts/add']) {
      expect([{ ref: { kind: 'artifact', serverId: 'home', artifactId: 'a' } }, files].map(input => changes(design, id, input)), id).toEqual([true, false]);
    }
    expect(changes(design, 'work/copy-to-account', files)).toBe(true);
    expect(changes(design, 'work/copy-to-repo', { ref: { kind: 'artifact', serverId: 'home', artifactId: 'a' } })).toBe(false);
  });

  it('starts a Design discussion as the Account, while a reply or the hand-over stays open to the Session', () => {
    const parentMessageRef = { discussionId: 'd', messageId: 'm' };
    for (const id of ['comments/reply', 'comments/ask-agent', 'proposals/create']) {
      expect([{}, { parentMessageRef }].map(input => changes(design, id, input)), id).toEqual([true, false]);
    }
    expect([{}, { proposal: { localId: 'l' } }, { proposal: { localId: 'l', parentMessageRef } }].map(input => changes(design, 'mix/apply', input))).toEqual([true, true, false]);
    expect(changes(design, 'mix/handoff', { sessionId: 'shared' })).toBe(false);
  });

  it('leaves database work itself, and previews, to everyone in the Session', () => {
    for (const id of ['statement/run', 'edits/apply', 'rows/read']) expect(changes(database, id), id).toBe(false);
    expect(changes(database, 'read-access/create', { mode: 'preview' })).toBe(false);
    expect(changes(database, 'read-access/create', { mode: 'apply' })).toBe(true);
    expect(changes(machineServices, 'http/request', { destination: 'https://example.test', headers: [] })).toBe(false);
    expect(changes(machineServices, 'http/request', { destination: 'https://example.test' })).toBe(false);
    expect(changes(machineServices, 'health/setup', { mode: 'preview' })).toBe(false);
    expect(changes(machineServices, 'health/setup', { checks: [] })).toBe(true);
    expect(changes(machineServices, 'health/heartbeat/manage', { operation: 'status' })).toBe(false);
    expect(changes(machineServices, 'health/heartbeat/manage', { operation: 'rotate' })).toBe(true);
  });
});

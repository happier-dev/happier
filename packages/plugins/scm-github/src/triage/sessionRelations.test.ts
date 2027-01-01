import { describe, expect, it, vi } from 'vitest';
import { PluginError, type PluginInvocationContext } from '@happier-dev/plugin-sdk';
import type { ActionsService, PluginActionReadInvalidation } from '@happier-dev/plugin-sdk/actions';
import { SESSION_PULL_REQUEST_BINDING_ACTION_ID_V1, SESSION_PULL_REQUEST_WATCH_ACTION_ID_V1,
  SessionPullRequestBindingResultV1Schema, SessionPullRequestWatchResultV1Schema } from '@happier-dev/channels-protocol/v1';
import { createTriageSourceV1Fixture } from '@happier-dev/triage-protocol/testing/v1';
import { encodeGithubTriageConfiguration } from './configuration.js';
import { GITHUB_REPOSITORY_RESPONSE } from './__fixtures__/githubResponses.js';
import { GITHUB_TEST_ACCOUNT, createStubGithubTransport } from './testkit/githubTriage.test-support.js';
import { createGithubSessionRelationTestkit } from '../../testkit/sessionRelations.test-support.js';
import { githubNativeActionId } from '../actions/actionIds.js';
import { GITHUB_TRIAGE_ACTION_IDS_V1 } from './contribution.js';
import { linkGithubTriageSession, readGithubTriageSessionLinks } from './sessionRelations.js';
import * as sessionRelations from './sessionRelations.js';

function fixture(respond: (input: unknown) => unknown) {
  const source = createTriageSourceV1Fixture().configuredInstance;
  const token = encodeGithubTriageConfiguration({ v: 1, selection: { kind: 'selected', unitIds: ['octo-org/example-app'] } });
  if (token === null) throw new Error('Invalid fixture');
  const instance = { ...source, instance: { ...source.instance, source: { pluginId: 'happier.scm.forge.github', localId: 'github-forge' } },
    binding: { purpose: 'github-connected-account', account: GITHUB_TEST_ACCOUNT },
    localInstanceKey: 'github.com', configuration: { v: 1 as const, token } };
  const calls: unknown[] = [];
  const transport = createStubGithubTransport({ respond: request => new URL(request.url).pathname === '/repositories/4210'
    ? { status: 200, body: GITHUB_REPOSITORY_RESPONSE } : undefined });
  // The cross-plugin Action transport is the system boundary; the GitHub
  // parser, exact account, routing, identity and result logic remain real.
  const actions = { async execute(action: unknown, input: unknown) {
    expect(action).toMatchObject({ pluginId: 'happier.channels' });
    calls.push(input); return respond(input);
  } } as unknown as ActionsService;
  const context: PluginInvocationContext = { ...transport.context, services: { ...transport.context.services, actions } };
  const localRef = { kindId: 'pull-request', collisionScope: 'github:4210', entryId: '12' };
  const relation = { sessionId: 'session-1', bindingId: 'binding-1', revision: 3,
    pullRequest: { repository: 'octo-org/example-app', number: 12 }, repositoryId: '4210', linkedAtMs: 42 };
  return { instance, localRef, relation, calls, context, transport };
}

describe('GitHub PR source relationship adapter', () => {
  it('retains the repository HTTP refusal and request identity before any binding write', async () => {
    const journey = await createGithubSessionRelationTestkit({ refuseRepositoryRead: true });
    try {
      await expect(journey.source.invokeAction(GITHUB_TRIAGE_ACTION_IDS_V1.linkSession, {
        v: 1, instance: journey.instance, localRef: journey.localRef, sessionId: 'session-1', linked: true,
      }, { surface: 'plugin', requestId: 'relation-write-request-403' })).rejects.toMatchObject({ code: 'github_forbidden',
          details: { phase: 'repository_read', requestId: 'relation-write-request-403' } });
      expect(await journey.invokeBinding('session-pull-request-binding-v1', { kind: 'readRelations',
        credentialRef: GITHUB_TEST_ACCOUNT, sessionId: 'session-1',
      })).toEqual({ kind: 'relations', links: [] });
    } finally { await journey.dispose(); }
  });
  it('names a non-applied binding result instead of erasing it', async () => {
    const state = fixture(() => ({ kind: 'removed' }));
    await expect(linkGithubTriageSession({ v: 1, instance: state.instance, localRef: state.localRef,
      sessionId: 'session-1', linked: true }, state.context)).rejects.toMatchObject({
        code: 'github_session_relation_attach_not_applied', details: { phase: 'attach' },
      });
  });
  it('retains an unclassified binding exception as a typed internal failure', async () => {
    const cause = new Error('PRIVATE_BOUNDARY_CONTENT');
    const state = fixture(() => { throw cause; });
    const error = await linkGithubTriageSession({ v: 1, instance: state.instance, localRef: state.localRef,
      sessionId: 'session-1', linked: true }, state.context).catch((error: unknown) => error);
    expect(error).toMatchObject({ code: 'github_session_relation_write_failed', cause,
      data: { failureCause: { phase: 'github.session_relation_write', errorClass: 'Error', errorCode: null } } });
    if (!(error instanceof PluginError)) throw new Error('Expected a typed relationship failure');
    expect(JSON.stringify(error.data)).not.toContain('PRIVATE_BOUNDARY_CONTENT');
  });
  it('preserves a typed relationship read refusal instead of reporting a removed connection', async () => {
    const refusal = new PluginError({ code: 'plugin_action_machine_required', retryable: false });
    const state = fixture(() => { throw refusal; });
    await expect(readGithubTriageSessionLinks({ v: 1, instance: state.instance, localRef: state.localRef }, state.context))
      .rejects.toBe(refusal);
  });
  it('preserves a typed binding refusal through the existing Action error result', async () => {
    const refusal = new PluginError({ code: 'channels_pr_link_binding_not_ready', retryable: false });
    const state = fixture(() => { throw refusal; });
    await expect(linkGithubTriageSession({ v: 1, instance: state.instance, localRef: state.localRef,
      sessionId: 'session-1', linked: true }, state.context)).rejects.toBe(refusal);
    expect(state.calls).toHaveLength(1);
  });
  it.each(['account', 'native'] as const)('observes canonical %s membership without executing reads or acquiring credentials', async mode => {
    const state = fixture(() => { throw new Error('Observation must not execute the read handler'); });
    const instance = mode === 'account' ? state.instance : { ...state.instance, binding: {
      purpose: 'github-connected-account', source: 'native', service: { pluginId: 'happier.scm.forge.github', localId: 'github-account' } } };
    const ownRouting = { serverIdentityId: 'server-1', machineId: 'machine-1', pluginId: 'happier.scm.forge.github' };
    const targetDispose = vi.fn(() => { notify = undefined; });
    const purposeDispose = vi.fn();
    let notify: PluginActionReadInvalidation | undefined;
    const observe = vi.fn(async (_action: unknown, _input: unknown, invalidate: PluginActionReadInvalidation, _options: unknown) => {
      notify = invalidate; return { dispose: targetDispose };
    });
    const actions = { ...state.context.services.actions, observe, async getCurrentExecutionRouting() { return ownRouting; } } as unknown as ActionsService;
    const context = { ...state.context, services: { ...state.context.services, actions,
      connectedAccounts: { ...state.context.services.connectedAccounts, watch: () => ({ dispose: purposeDispose }) } } };
    const changed = Object.assign(vi.fn(), { retire: vi.fn() });
    const observer = mode === 'native' ? sessionRelations.observeGithubTriageSessionLinks : sessionRelations.observeAccountGithubTriageSessionLinks;
    const observation = await observer({ v: 1, instance, sessionIds: ['session-1', 'session-2', 'session-1'] }, changed, context);
    expect(observe).toHaveBeenCalledWith({ pluginId: 'happier.channels',
      localId: mode === 'native' ? 'session-pull-request-relations-native-v1' : 'session-pull-request-relations-v1' },
      { kind: 'readRelations', credentialRef: mode === 'native' ? null : GITHUB_TEST_ACCOUNT, sessionIds: ['session-1', 'session-2'] }, changed, {
        signal: context.signal, ...(mode === 'native' ? { expectedExecutionRouting: { ...ownRouting, pluginId: 'happier.channels' } } : {}),
      });
    notify?.();
    expect(changed).toHaveBeenCalledOnce();
    notify?.retire();
    expect(changed.retire).toHaveBeenCalledOnce();
    await observation.dispose();
    expect(targetDispose).toHaveBeenCalledOnce();
    expect(purposeDispose).toHaveBeenCalledTimes(mode === 'native' ? 1 : 0);
    changed.mockClear();
    notify?.();
    expect(changed).not.toHaveBeenCalled();
    expect(state.calls).toEqual([]);
    expect(state.transport.requests).toEqual([]);
    expect(state.transport.materializeCount()).toBe(0);
  });
  it('retires the credential lifetime when canonical observation is unavailable instead of falling back to snapshots', async () => {
    const state = fixture(() => { throw new Error('No snapshot fallback'); });
    const dispose = vi.fn();
    const unavailable = Object.assign(new Error('No admitted observer'), { code: 'plugin_action_read_observation_unavailable' });
    const actions = { ...state.context.services.actions, async observe() { throw unavailable; } } as unknown as ActionsService;
    const context = { ...state.context, services: { ...state.context.services, actions,
      connectedAccounts: { ...state.context.services.connectedAccounts, watch: () => ({ dispose }) } } };
    await expect(sessionRelations.observeGithubTriageSessionLinks({ v: 1, instance: state.instance, localRef: state.localRef }, Object.assign(vi.fn(), { retire: vi.fn() }), context)).rejects.toBe(unavailable);
    expect(dispose).toHaveBeenCalledOnce();
    expect(state.calls).toEqual([]);
    expect(state.transport.materializeCount()).toBe(0);
  });
  it('disposes a late observer acquisition after cancellation', async () => {
    const state = fixture(() => { throw new Error('No handler during observation'); });
    const controller = new AbortController();
    const purposeDispose = vi.fn();
    const targetDispose = vi.fn();
    let release: ((value: { dispose(): void }) => void) | undefined;
    let started: (() => void) | undefined;
    const acquired = new Promise<void>(resolve => { started = resolve; });
    const actions = { ...state.context.services.actions, observe: () => {
      started?.(); return new Promise<{ dispose(): void }>(resolve => { release = resolve; });
    } } as unknown as ActionsService;
    const context = { ...state.context, signal: controller.signal, services: { ...state.context.services, actions,
      connectedAccounts: { ...state.context.services.connectedAccounts, watch: () => ({ dispose: purposeDispose }) } } };
    const pending = sessionRelations.observeGithubTriageSessionLinks({ v: 1, instance: state.instance, localRef: state.localRef }, Object.assign(vi.fn(), { retire: vi.fn() }), context);
    await acquired;
    controller.abort();
    release?.({ dispose: targetDispose });
    await expect(pending).rejects.toMatchObject({ name: 'AbortError' });
    expect(purposeDispose).toHaveBeenCalledOnce();
    expect(targetDispose).toHaveBeenCalledOnce();
  });
  it('reads exact native binding identities and original clocks without GitHub IO', async () => {
    const state = fixture(() => ({ kind: 'relations', links: [state.relation] }));
    expect(await readGithubTriageSessionLinks({ v: 1, instance: state.instance, localRef: state.localRef }, state.context))
      .toMatchObject({ kind: 'complete', links: [{ localRef: state.localRef, sessionId: 'session-1', linkedAtMs: 42,
        displayPath: 'octo-org/example-app#12', locator: { routingToken: 'octo-org/example-app' } }] });
    expect(state.calls).toEqual([{ kind: 'readRelations', credentialRef: GITHUB_TEST_ACCOUNT,
      pullRequest: { repositoryId: '4210', number: 12 } }]);
    expect(state.transport.requests).toEqual([]);
    expect(state.transport.materializeCount()).toBe(0);
  });

  it('projects a mixed read-set with one Channels call, leaving foreign and out-of-set links hidden', async () => {
    const state = fixture(() => ({ kind: 'sessionReadSet',
      result: { kind: 'relations', links: [state.relation, { ...state.relation, sessionId: 'outside' }, { ...state.relation, sessionId: 'absent' }],
        failures: [{ sessionId: 'unreadable', code: 'channels_pr_link_connection_missing', requestId: 'pr-relation-request' }] },
      failures: [
        { sessionId: 'refused', result: { ok: false, errorCode: 'session_target_unavailable', error: 'session_target_unavailable' } },
        { sessionId: 'absent', result: { ok: false, errorCode: 'session_target_unavailable', error: 'session_target_unavailable',
          details: { cause: 'session_not_found' } } },
      ],
    }));
    const result = await readGithubTriageSessionLinks({ v: 1, instance: state.instance,
      sessionIds: ['session-1', 'empty', 'refused', 'absent', 'unreadable', 'session-1'] }, state.context);
    expect(state.calls).toEqual([{ kind: 'readRelations', credentialRef: GITHUB_TEST_ACCOUNT,
      sessionIds: ['session-1', 'empty', 'refused', 'absent', 'unreadable'] }]);
    expect(result).toMatchObject({ kind: 'sessionSet', slices: [
      { sessionId: 'session-1', result: { kind: 'complete', links: [{ localRef: state.localRef, sessionId: 'session-1', linkedAtMs: 42 }] } },
      { sessionId: 'empty', result: { kind: 'complete', links: [] } },
      { sessionId: 'refused', result: { kind: 'failed', failure: { class: 'permission', code: 'session_target_unavailable' } } },
      { sessionId: 'absent', result: { kind: 'complete', links: [] } },
      { sessionId: 'unreadable', result: { kind: 'failed', failure: { class: 'transient', code: 'channels_pr_link_connection_missing', requestId: 'pr-relation-request' } } },
    ] });
  });

  it('propagates cancellation while the Channels read is pending', async () => {
    const controller = new AbortController();
    const state = fixture(() => {
      controller.abort();
      return { kind: 'relations', links: [] };
    });
    await expect(readGithubTriageSessionLinks({ v: 1, instance: state.instance, sessionIds: ['session-1'] },
      { ...state.context, signal: controller.signal })).rejects.toMatchObject({ name: 'AbortError' });
    expect(state.calls).toHaveLength(1);
  });

  it('links an Account GitHub pull request with zero Machines and reads the retained relationship', async () => {
    const journey = await createGithubSessionRelationTestkit({ sessionWorkspace: 'none' });
    const input = { v: 1, instance: journey.instance, localRef: journey.localRef };
    try {
      await expect(journey.source.invokeAction(GITHUB_TRIAGE_ACTION_IDS_V1.linkSession,
        { ...input, sessionId: 'session-1', linked: true }, { surface: 'plugin' })).resolves.toEqual({ status: 'linked' });
      await expect(journey.source.invokeAction(GITHUB_TRIAGE_ACTION_IDS_V1.readSessionLinks, input, { surface: 'plugin' }))
        .resolves.toMatchObject({ kind: 'complete', links: [{ localRef: journey.localRef, sessionId: 'session-1', linkedAtMs: expect.any(Number) }] });
      expect([...journey.state.rows.values()].filter(row => !row.deleted && row.value['record-kind'] === 'connection')).toEqual([]);
      const membership = SessionPullRequestBindingResultV1Schema.parse(await journey.invokeBinding(
        SESSION_PULL_REQUEST_BINDING_ACTION_ID_V1, { kind: 'readRelations', sessionId: 'session-1', credentialRef: GITHUB_TEST_ACCOUNT },
      ));
      if (membership.kind !== 'relations' || !membership.links[0]) throw new Error('Expected the retained relationship in the compatibility reader');
      const { bindingId, revision } = membership.links[0];
      await expect(journey.invokeBinding(SESSION_PULL_REQUEST_BINDING_ACTION_ID_V1, {
        kind: 'unlink', sessionId: 'session-1', bindingId, expectedRevision: revision,
      })).resolves.toEqual({ kind: 'removed' });
      await expect(journey.source.invokeAction(GITHUB_TRIAGE_ACTION_IDS_V1.readSessionLinks, input, { surface: 'plugin' }))
        .resolves.toEqual({ kind: 'complete', links: [] });
    } finally { await journey.dispose(); }
  });

  it('preserves the typed Machine-required refusal when starting Watch with zero Machines', async () => {
    const journey = await createGithubSessionRelationTestkit({ sessionWorkspace: 'none' });
    try {
      await expect(journey.source.invokeAction(GITHUB_TRIAGE_ACTION_IDS_V1.linkSession, {
        v: 1, instance: journey.instance, localRef: journey.localRef, sessionId: 'session-1', linked: true,
      }, { surface: 'plugin' })).resolves.toEqual({ status: 'linked' });
      const metadata = await journey.invokeBinding(SESSION_PULL_REQUEST_WATCH_ACTION_ID_V1, { kind: 'get', sessionId: 'session-1' });
      expect(metadata).toMatchObject({ kind: 'ready', bindings: [{ watch: { policy: { mode: 'off' }, watchingMachine: null } }] });
      const verified = SessionPullRequestWatchResultV1Schema.parse(metadata);
      if (verified.kind !== 'ready' || !('bindings' in verified)) throw new Error('Expected retained Watch metadata');
      const { bindingId, revision } = verified.bindings[0]!;
      await expect(journey.invokeBinding(SESSION_PULL_REQUEST_WATCH_ACTION_ID_V1, {
        kind: 'configure', sessionId: 'session-1', bindingId, expectedRevision: revision, policy: { mode: 'notify', archiveAfterMerge: false },
      })).rejects.toMatchObject({ code: 'plugin_action_machine_required', retryable: false });
    } finally { await journey.dispose(); }
  });

  it('attaches through registered GitHub and Channels writers and reads the persisted exact relationship', async () => {
    const journey = await createGithubSessionRelationTestkit();
    const input = { v: 1, instance: journey.instance, localRef: journey.localRef, sessionId: 'session-1' };
    try {
      expect(await journey.source.invokeAction(GITHUB_TRIAGE_ACTION_IDS_V1.linkSession, { ...input, linked: true }, { surface: 'plugin' }))
        .toEqual({ status: 'linked' });
      const result = await journey.invokeBinding('session-pull-request-binding-v1', {
        kind: 'readRelations', credentialRef: GITHUB_TEST_ACCOUNT, sessionId: input.sessionId,
        pullRequest: { repositoryId: '4210', number: 1284 },
      });
      expect(result).toMatchObject({ kind: 'relations', links: [{ sessionId: input.sessionId, repositoryId: '4210',
        pullRequest: { repository: 'octo-org/example-app', number: 1284 }, linkedAtMs: expect.any(Number) }] });
      expect(result !== null && typeof result === 'object' && 'links' in result && result.links).toHaveLength(1);
      expect([...journey.state.rows.values()].filter(row => !row.deleted && row.value['record-kind'] === 'binding'))
        .toHaveLength(1);
      expect(journey.transport.requests.some(request => new URL(request.url).pathname === '/repositories/4210')).toBe(true);
      expect(journey.transport.materializations.every(request => request.account.accountId === GITHUB_TEST_ACCOUNT.accountId)).toBe(true);
      // Replayed dispatches acknowledge the same persisted relation and retain its original clock.
      await journey.source.invokeAction(GITHUB_TRIAGE_ACTION_IDS_V1.linkSession, { ...input, linked: true }, { surface: 'plugin' });
      expect(await journey.invokeBinding('session-pull-request-binding-v1', {
        kind: 'readRelations', credentialRef: GITHUB_TEST_ACCOUNT, sessionId: input.sessionId,
      })).toEqual(result);
      expect(await journey.source.invokeAction(GITHUB_TRIAGE_ACTION_IDS_V1.linkSession,
        { ...input, sessionId: 'outside', linked: true }, { surface: 'plugin' })).toEqual({ status: 'linked' });
      expect(await journey.source.invokeAction(GITHUB_TRIAGE_ACTION_IDS_V1.readSessionLinks, {
        v: 1, instance: journey.instance, sessionIds: ['session-1', 'empty'],
      }, { surface: 'plugin' })).toEqual({ kind: 'sessionSet', slices: [
        { sessionId: 'session-1', result: { kind: 'complete', links: [expect.objectContaining({ sessionId: 'session-1', localRef: journey.localRef })] } },
        { sessionId: 'empty', result: { kind: 'complete', links: [] } },
      ] });
    } finally { await journey.dispose(); }
  });

  const selectedAccount = { ...GITHUB_TEST_ACCOUNT, accountId: 'selected-for-channels' };
  it.each([
    { name: 'Machine sign-in without a selected Account', daemonSource: 'native', setupDefault: undefined,
      expected: null, authorization: 'Bearer fixture-machine' },
    { name: 'requester-selected Account for a native source', daemonSource: 'native', setupDefault: selectedAccount,
      expected: selectedAccount, authorization: 'Bearer fixture-selected-for-channels' },
    { name: 'exact source Account despite a different default', daemonSource: 'account', setupDefault: selectedAccount,
      expected: GITHUB_TEST_ACCOUNT, authorization: 'Bearer fixture-account-under-test' },
  ] as const)('links through the $name and polls the retained connection', async ({ daemonSource, setupDefault, expected, authorization }) => {
    const journey = await createGithubSessionRelationTestkit({ daemonSource, setupDefault, firstPoll: true });
    try {
      await expect(journey.source.invokeAction(githubNativeActionId(GITHUB_TRIAGE_ACTION_IDS_V1.linkSession), {
        v: 1, instance: journey.instance, localRef: journey.localRef, sessionId: 'session-1', linked: true,
      }, { surface: 'plugin' })).resolves.toEqual({ status: 'linked' });
      const connection = [...journey.state.rows.values()].find(row => !row.deleted && row.value['record-kind'] === 'connection');
      expect(connection?.value.payload).toMatchObject({
        credentialRef: expected, transportOrigin: { machineId: 'relation-machine' },
      });
      const poll = journey.readFirstPoll();
      expect(poll.result).toMatchObject({ kind: 'committed', connectionId: connection?.rowId });
      const read = poll.requests.find(request => new URL(request.url).pathname === '/repositories/4210/pulls/1284');
      expect(new Headers(read?.headers).get('authorization')).toBe(authorization);
    } finally { await journey.dispose(); }
  });

  it('refuses the native link for a guest before any GitHub read or connection write', async () => {
    const journey = await createGithubSessionRelationTestkit({ daemonSource: 'native', guest: true });
    try {
      await expect(journey.source.invokeAction(githubNativeActionId(GITHUB_TRIAGE_ACTION_IDS_V1.linkSession), {
        v: 1, instance: journey.instance, localRef: journey.localRef, sessionId: 'session-1', linked: true,
      }, { surface: 'plugin' })).rejects.toMatchObject({
        code: 'plugin_host_access_resource_not_selected', data: { details: { phase: 'credential_acquisition' } },
      });
      expect(journey.transport.requests).toEqual([]);
      expect([...journey.state.rows.values()].some(row => row.value['record-kind'] === 'connection')).toBe(false);
    } finally { await journey.dispose(); }
  });

  it('keeps a native read at the source’s admitted placement and refuses a missing placement', async () => {
    const state = fixture(() => { throw new Error('Native reads must not use the default Account transport'); });
    const native = { ...state.instance, binding: { purpose: 'github-connected-account', source: 'native',
      service: { pluginId: 'happier.scm.forge.github', localId: 'github-account' } } };
    const ownRouting = { serverIdentityId: 'server-1', machineId: 'machine-1', pluginId: 'happier.scm.forge.github' };
    const nativeCalls: unknown[] = [];
    // Host routing and the cross-plugin RPC are genuine boundaries; the
    // adapter must provide the incumbent exact-placement precondition.
    const actions = { ...state.context.services.actions,
      async getCurrentExecutionRouting() { return ownRouting; },
      async executeWithExecutionOrigin(action: unknown, input: unknown, options: unknown) {
        nativeCalls.push({ action, input, options });
        return { result: { kind: 'relations', links: [state.relation] } };
      },
    } as unknown as ActionsService;
    const context = { ...state.context, services: { ...state.context.services, actions } };
    expect(await readGithubTriageSessionLinks({ v: 1, instance: native, localRef: state.localRef }, context))
      .toMatchObject({ kind: 'complete', links: [{ localRef: state.localRef }] });
    expect(nativeCalls).toMatchObject([{ input: { kind: 'readRelations', credentialRef: null },
      options: { expectedExecutionRouting: { ...ownRouting, pluginId: 'happier.channels' } } }]);
    await expect(readGithubTriageSessionLinks({ v: 1, instance: native, sessionIds: ['session-1'] }, state.context))
      .rejects.toMatchObject({ code: 'github_session_relations_native_origin_unavailable' });
    expect(state.transport.requests).toEqual([]);
  });

  it('unlinks every exact canonical row by retained revision, without GitHub IO', async () => {
    const state = fixture(input => typeof input === 'object' && input !== null && 'kind' in input && input.kind === 'readRelations'
      ? { kind: 'relations', links: [state.relation] } : { kind: 'removed' });
    expect(await linkGithubTriageSession({ v: 1, instance: state.instance, localRef: state.localRef,
      sessionId: 'session-1', linked: false }, state.context)).toEqual({ status: 'unlinked' });
    expect(state.calls[1]).toEqual({ kind: 'unlink', sessionId: 'session-1', bindingId: 'binding-1', expectedRevision: 3 });
    expect(state.transport.requests).toEqual([]);
  });

  it('retains native placement for unlink even though the canonical unlink operand has no credential field', async () => {
    const state = fixture(() => { throw new Error('A native unlink must not fall through the default transport'); });
    const native = { ...state.instance, binding: { purpose: 'github-connected-account', source: 'native',
      service: { pluginId: 'happier.scm.forge.github', localId: 'github-account' } } };
    const calls: Array<Readonly<{ input: unknown; options: unknown }>> = [];
    const actions = { ...state.context.services.actions,
      async getCurrentExecutionRouting() { return { serverIdentityId: 'server-1', machineId: 'machine-1', pluginId: 'happier.scm.forge.github' }; },
      async executeWithExecutionOrigin(_action: unknown, input: unknown, options: unknown) {
        calls.push({ input, options });
        return { result: typeof input === 'object' && input !== null && 'kind' in input && input.kind === 'readRelations'
          ? { kind: 'relations', links: [state.relation] } : { kind: 'removed' } };
      },
    } as unknown as ActionsService;
    expect(await linkGithubTriageSession({ v: 1, instance: native, localRef: state.localRef, sessionId: 'session-1', linked: false },
      { ...state.context, services: { ...state.context.services, actions } })).toEqual({ status: 'unlinked' });
    expect(calls).toMatchObject([{ input: { kind: 'readRelations' } }, { input: { kind: 'unlink', sessionId: 'session-1' },
      options: { expectedExecutionRouting: { serverIdentityId: 'server-1', machineId: 'machine-1', pluginId: 'happier.channels' } } }]);
    expect(state.transport.requests).toEqual([]);
  });

  it('refuses foreign PR identity and leaves Issues outside the PR role', async () => {
    const state = fixture(() => ({ kind: 'relations', links: [{ ...state.relation, repositoryId: '99' }] }));
    expect(await readGithubTriageSessionLinks({ v: 1, instance: state.instance, localRef: state.localRef }, state.context))
      .toMatchObject({ kind: 'failed' });
    const count = state.calls.length;
    expect(await linkGithubTriageSession({ v: 1, instance: state.instance, localRef: { ...state.localRef, kindId: 'issue' },
      sessionId: 'session-1', linked: true }, state.context)).toEqual({ status: 'failed' });
    expect(state.calls).toHaveLength(count);
    expect(state.transport.requests).toEqual([]);
  });
});

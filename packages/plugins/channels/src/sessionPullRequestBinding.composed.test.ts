import { describe, expect, it, vi } from 'vitest';
import { definePlugin, PluginError, type JsonValue, type PluginInvocationContext, type PluginServices } from '@happier-dev/plugin-sdk';
import type { TargetedContributionPointRef } from '@happier-dev/plugin-sdk/contributions';
import { createPluginHttpFixture, createPluginTestkit } from '@happier-dev/plugin-sdk/testing';
import { derivePluginCollectionIdentityTagV1, type AccountScopedContentCryptoMaterial } from '@happier-dev/protocol/crypto/accountScopedCipher';
import {
  CONVERSATION_MANAGEMENT_ACTION_IDS_V1,
  SessionPullRequestBindingResultV1Schema,
  SessionPullRequestLinkCompletionsContributionProtocolV1,
  SESSION_PULL_REQUEST_LINK_COMPLETIONS_CONTRIBUTION_POINT_ID_V1,
  SESSION_PULL_REQUEST_LINK_COMPLETIONS_CONTRIBUTION_POINT_REF_V1,
  SessionPullRequestLinkCompletionInputV1Schema,
  SessionPullRequestLinkCompletionResultV1Schema,
} from '@happier-dev/channels-protocol/v1';

import { GITHUB_PLUGIN } from '../../scm-github/src/manifest.js';
import { CHANNELS_PLUGIN, CHANNELS_PROVIDER_POINT_REF, collectionMigrations, PLUGIN_MANIFEST } from './manifest.js';
import { CHANNEL_DELIVERIES_COLLECTION, CHANNEL_STATE_COLLECTION, CHANNEL_STATE_FIELD, CHANNEL_STATE_FIXED_ROW_ID, CHANNEL_STATE_RECORD_KIND } from './collections.js';
import { MemoryCollection } from './testkit/memoryCollection.js';
import { createConversationSessionProjectionFrontierRowId } from './sessionProjection.js';
import { isChannelStateJsonRecord, readConversationBindingUpdateRow } from './accountLocalBindingPolicy.js';
import { createConversationOutwardDeliveryCollectionStore } from './outwardDelivery.js';
import { startConversationDeliveryAttempt } from './deliveryCustody.js';
import { manageSessionPullRequestBindingForInvocation } from './management.js';
import { channelsOperationOnlyTargetedContributionsFixture } from './testkit/operationOnlyTargetedContributionsFixture.js';

function createDeferredSignal() {
  let resolve!: () => void;
  const promise = new Promise<void>(complete => { resolve = complete; });
  return { promise, resolve };
}

function expectLinkedPullRequests(result: unknown, numbers: number[]): void {
  const links = SessionPullRequestBindingResultV1Schema.parse(result);
  if (links.kind !== 'links') throw new Error('Expected retained Session PR links');
  expect(links.pullRequestLinks.map(link => link.number).sort((left, right) => left - right)).toEqual(numbers);
}

describe('registered Session PR URL attach', () => {
  it('attaches the detected URL with exact Account credentials and retains its original relationship clock', async () => {
    let currentMachineId = 'machine-1';
    let viewer = { id: 99, login: 'native-user' };
    const materializedAccounts: unknown[] = [];
    const credential = { service: { pluginId: 'happier.scm.forge.github', localId: 'github-account' }, accountId: '99' };
    const requests: Array<Readonly<{ method?: string; url: string }>> = [];
    let waitForRepositoryRead: (() => Promise<void>) | undefined;
    const http = createPluginHttpFixture({ request: async (request) => {
      requests.push(request);
      if (request.method !== undefined && request.method !== 'GET') throw new Error('Linking an existing PR must not write to GitHub');
      const path = new URL(request.url).pathname;
      if (path === '/repos/acme/widgets' && waitForRepositoryRead) {
        const wait = waitForRepositoryRead;
        waitForRepositoryRead = undefined;
        await wait();
      }
      const body = path === '/repos/acme/widgets' ? { id: 77, name: 'widgets', full_name: 'acme/widgets', owner: { login: 'acme' } }
        : path === '/user' ? viewer
        : path === '/repositories/77/issues/comments' ? []
        : /^\/(?:repos\/acme\/widgets|repositories\/77)\/issues\/[0-9]+$/.test(path) ? { id: 288 + Number(path.split('/').at(-1)), number: Number(path.split('/').at(-1)), title: 'Existing PR', pull_request: {} }
        : path === '/search/users' ? { items: [{ id: 99, login: 'native-user', type: 'User' }] }
        : undefined;
      if (body === undefined) throw new Error(`Unexpected GitHub read ${path}`);
      return { status: 200, headers: { 'content-type': 'application/json' }, body: new TextEncoder().encode(JSON.stringify(body)) };
    } });
    const provider = await createPluginTestkit({ manifest: GITHUB_PLUGIN.manifest, module: GITHUB_PLUGIN,
      resolveCurrentPluginMaterializationRef: () => ({ pluginId: GITHUB_PLUGIN.manifest.id,
        machineId: currentMachineId, materializationId: 'github-native-provider' }),
      services: { http: { ...http, async openWebSocket() { throw new Error('PR attach must not open a socket'); } }, connectedAccounts: {
        getBinding: async () => { throw new Error('An explicit account must never fall back to the selected account'); },
        materialize: async (...args: Parameters<PluginServices['connectedAccounts']['materialize']>) => {
          materializedAccounts.push(args[2]?.expectedAccount);
          return { kind: 'httpHeaders', headers: { authorization: 'Bearer fixture-token' } };
        },
      // The Connected Account materializer is the external secret boundary.
      } as unknown as PluginServices['connectedAccounts'] },
    });
    const state = new MemoryCollection<Record<string, JsonValue>>();
    const deliveries = new MemoryCollection<Record<string, JsonValue>>();
    await state.put({ id: CHANNEL_STATE_FIXED_ROW_ID.connectionIdentityKey,
      [CHANNEL_STATE_FIELD.recordKind]: CHANNEL_STATE_RECORD_KIND.connectionIdentityKey, v: 1,
      payload: { connectionIdentityKey: 'A'.repeat(43) } }, { expectedRevision: 'absent' });
    const completions: JsonValue[] = [];
    const peerCompletions: JsonValue[] = [];
    const completionCallers: PluginInvocationContext['caller'][] = [];
    const committedBindingCounts: number[] = [];
    const warnings = vi.fn();
    let completionFailure: 'approval_required' | 'outcome_uncertain' | undefined;
    let completionUnavailable = false;
    let baselineFailure: PluginError | undefined;
    let baselineReadCount = 0;
    const completionPlugin = definePlugin({ id: 'example.first-link-completion', version: '1.0.0',
      actions: { complete: {
        title: 'Complete an explicitly linked Session', execution: { target: 'daemon' }, surfaces: ['plugin'],
        dangerLevel: 'safe', inputSchema: SessionPullRequestLinkCompletionInputV1Schema,
        resultSchema: SessionPullRequestLinkCompletionResultV1Schema,
        run: async (input, context) => {
          completions.push(input);
          completionCallers.push(context.caller);
          committedBindingCounts.push([...state.rows.values()].filter(row => !row.deleted
            && row.value[CHANNEL_STATE_FIELD.recordKind] === CHANNEL_STATE_RECORD_KIND.binding).length);
          if (completionFailure) throw new PluginError({ code: completionFailure, details: { requestId: 'completion-51' } });
          return { kind: completionUnavailable ? 'unavailable' as const : 'added' as const };
        },
      } },
      contributesTo: { 'happier.channels': {
        [SESSION_PULL_REQUEST_LINK_COMPLETIONS_CONTRIBUTION_POINT_ID_V1]: {
          external: SessionPullRequestLinkCompletionsContributionProtocolV1.contribute({ descriptor: {},
            operations: { complete: SessionPullRequestLinkCompletionsContributionProtocolV1.operations.complete.bind('complete') } }),
        },
      } },
    });
    const completion = await createPluginTestkit({ manifest: completionPlugin.manifest, module: completionPlugin });
    const peerPlugin = definePlugin({ id: 'example.second-link-completion', version: '1.0.0', actions: {
      complete: { title: 'Complete another link presentation', execution: { target: 'daemon' }, surfaces: ['plugin'],
        dangerLevel: 'safe', inputSchema: SessionPullRequestLinkCompletionInputV1Schema,
        resultSchema: SessionPullRequestLinkCompletionResultV1Schema,
        run: input => { peerCompletions.push(input); return { kind: 'present' as const }; } },
    }, contributesTo: { 'happier.channels': {
      [SESSION_PULL_REQUEST_LINK_COMPLETIONS_CONTRIBUTION_POINT_ID_V1]: {
        peer: SessionPullRequestLinkCompletionsContributionProtocolV1.contribute({ descriptor: {}, operations: {
          complete: SessionPullRequestLinkCompletionsContributionProtocolV1.operations.complete.bind('complete'),
        } }),
      },
    } } });
    const peer = await createPluginTestkit({ manifest: peerPlugin.manifest, module: peerPlugin });
    const execute = vi.fn(async (actionId: string, input: JsonValue) => {
      const sessionId = input !== null && typeof input === 'object' && 'sessionId' in input ? input.sessionId : undefined;
      if (actionId === 'session.transcript.get') {
        if (input !== null && typeof input === 'object' && 'cursor' in input) {
          baselineReadCount += 1;
          if (baselineFailure !== undefined) throw baselineFailure;
        }
        return { ok: true, projection: 'externalShareableV1', sessionId, items: [], scannedThroughSeq: 0, hasMore: false };
      }
      if (actionId === 'session.targets.resolve') return { coverage: 'complete', addresses: [{ serverId: 'srv_plugin_testkit', sessionId: 'session-1' }], error: null };
      if (actionId === 'plugins.settings.list') return { ok: true, kind: 'plugins.settings.list', data: {
        scope: { kind: 'account' }, target: { kind: 'account' }, revision: '1', fields: [],
      } };
      if (actionId === 'session.status.get') {
        expect(input).toEqual({ sessionId, includeAcceptedWorkspace: true });
        return { session: { id: sessionId }, acceptedWorkspace: {
          checkout: { serverId: 'srv_plugin_testkit', workspaceId: 'workspace-1', machineId: currentMachineId, rootPath: '/accepted/repo' },
          repository: { kind: 'github', deployment: 'https://github.com', repository: 'acme/widgets' },
        } };
      }
      throw new Error(`Unexpected host Action ${actionId}`);
    });
    // Only Account persistence and host Session reads are supplied here; the
    // real manifests, Action handlers, provider selection and codecs compose.
    const core = await createPluginTestkit({ manifest: PLUGIN_MANIFEST, module: CHANNELS_PLUGIN,
      targetedContributionContributors: [provider, completion, peer],
      resolveCurrentPluginMaterializationRef: () => ({ pluginId: PLUGIN_MANIFEST.id,
        machineId: currentMachineId, materializationId: 'channels-native-core' }),
      services: { logger: { debug() {}, info() {}, warn: warnings, error() {}, diagnostic() {} },
      storage: { account: { collection(definition: { id: string }) {
        if (definition.id === CHANNEL_DELIVERIES_COLLECTION.id) return deliveries;
        if (definition.id !== CHANNEL_STATE_COLLECTION.id) throw new Error('Unexpected Collection');
        return state;
      } } } as unknown as PluginServices['storage'],
      // Account settings persistence is a host boundary; declaration/default
      // selection remains the production Watch policy owner.
      settings: { forScope: () => ({
        snapshot: async () => ({ scope: { kind: 'account' as const }, revision: '1', values: {} }),
        get: async <T extends JsonValue>() => 3 as T,
        describe: () => [],
        watch: () => ({ dispose() {} }),
        set: async () => { throw new Error('Watch must not mutate Settings'); },
        reset: async () => { throw new Error('Watch must not mutate Settings'); },
      }) },
      actions: { execute } as unknown as PluginServices['actions'] },
    });
    let completionObservations = 0;
    let disposedCompletionObservations = 0;
    const services = { targetedContributions: {
      observeForSelf<T>(point: TargetedContributionPointRef<T>, options: Readonly<{ onInvalidated: () => void }>) {
        const isCompletion = point.id === SESSION_PULL_REQUEST_LINK_COMPLETIONS_CONTRIBUTION_POINT_ID_V1;
        const observation = channelsOperationOnlyTargetedContributionsFixture(core,
          isCompletion ? SESSION_PULL_REQUEST_LINK_COMPLETIONS_CONTRIBUTION_POINT_REF_V1 : CHANNELS_PROVIDER_POINT_REF, [GITHUB_PLUGIN.manifest])
          .observeForSelf(point, options);
        if (isCompletion) completionObservations += 1;
        return { ...observation, dispose() {
          if (isCompletion) disposedCompletionObservations += 1;
          observation.dispose();
        } };
      },
    } };
    try {
      const credentialRef = credential;
      const input = { kind: 'attach', sessionId: 'session-1', pullRequestUrl: 'https://github.com/acme/widgets/pull/12', credentialRef };
      const stateReads = vi.spyOn(state, 'get');
      const result = SessionPullRequestBindingResultV1Schema.parse(await core.invokeAction('session-pull-request-binding-v1', input, {
        surface: 'mcp', services,
      }));
      expect(result).toMatchObject({ kind: 'attached', bindingId: expect.any(String) });
      if (result.kind !== 'attached') throw new Error('Expected an attached PR');
      const connectionId = state.rows.get(result.bindingId)?.value[CHANNEL_STATE_FIELD.connectionId];
      // Cold create consumes the write receipt; only the binding's final CAS
      // admission reads the connection. Resolvers reuse the admitted facts.
      expect(stateReads.mock.calls.filter(([id]) => id === connectionId)).toHaveLength(1);
      // Setup reads repository/viewer; test reads viewer/comment access. The
      // admitted endpoint and audience each need only their own native read.
      expect(requests.map(request => new URL(request.url).pathname).sort()).toEqual([
        '/repos/acme/widgets', '/repositories/77/issues/12', '/repositories/77/issues/comments',
        '/search/users', '/user', '/user',
      ]);
      expect(completions).toEqual([{ v: 1, session: { serverId: 'srv_plugin_testkit', sessionId: 'session-1' } }]);
      expect(peerCompletions).toEqual(completions);
      expect(completionCallers[0]).toMatchObject({ kind: 'plugin', pluginId: 'happier.channels' });
      expect(committedBindingCounts).toEqual([1]);
      expect(completionObservations).toBe(1);
      expect(disposedCompletionObservations).toBe(completionObservations);
      if (result.kind !== 'attached') throw new Error('Expected the existing PR link');
      const initialBindingRow = await state.get(result.bindingId);
      if (!initialBindingRow) throw new Error('Expected the retained PR binding');
      const linkedAtMs = readConversationBindingUpdateRow({ row: initialBindingRow, bindingId: result.bindingId }).binding.createdAt;
      expect(linkedAtMs).toEqual(expect.any(Number));
      expect((await state.get(result.bindingId))?.value.payload).toMatchObject({ enabled: false, target: {
        kind: 'session', sessionId: 'session-1', pullRequestLink: { repository: 'acme/widgets', number: 12 },
      } });
      expect(requests.some(request => new URL(request.url).pathname === '/repositories/77/issues/12')).toBe(true);
      expect(requests.every(request => request.method === undefined || request.method === 'GET')).toBe(true);
      await expect(core.invokeAction('session-pull-request-binding-v1', { ...input, expectedRepositoryId: '88' }, {
        surface: 'mcp', services,
      })).rejects.toMatchObject({ code: 'channels_pr_link_repository_mismatch' });
      await expect(core.invokeAction('session-pull-request-binding-v1', { ...input, credentialRef: null }, {
        surface: 'mcp', services,
      })).rejects.toMatchObject({ code: 'channels_pr_link_native_origin_unavailable' });
      const read = () => core.invokeAction('session-pull-request-binding-v1', {
        kind: 'readRelations', credentialRef, pullRequest: { repositoryId: '77', number: 12 },
      }, { surface: 'plugin', services });
      const beforeRead = requests.length;
      expect(await read()).toMatchObject({ kind: 'relations', links: [{ bindingId: result.bindingId,
        sessionId: 'session-1', repositoryId: '77', pullRequest: { repository: 'acme/widgets', number: 12 }, linkedAtMs }] });
      expect(requests).toHaveLength(beforeRead);
      expect(await core.invokeAction('session-pull-request-binding-v1', { kind: 'list', sessionId: 'session-1' },
        { surface: 'mcp', services })).toMatchObject({ kind: 'links', sessionId: 'session-1' });
      expect(completions).toHaveLength(1);
      expect(await core.invokeAction('session-pull-request-binding-v1', { kind: 'readRelations',
        credentialRef: { ...credential, accountId: 'another-account' },
        pullRequest: { repositoryId: '77', number: 12 },
      }, { surface: 'plugin', services })).toMatchObject({ kind: 'relations', links: [{ sessionId: 'session-1' }] });
      expect(await core.invokeAction('session-pull-request-binding-v1', input, {
        surface: 'mcp', services,
      })).toEqual(result);
      expect(completions).toHaveLength(2);
      expect(await read()).toMatchObject({ kind: 'relations', links: [{ linkedAtMs }] });
      const retained = await state.get(result.bindingId);
      if (!retained) throw new Error('Missing attached binding');
      const setupStarted = createDeferredSignal();
      const resumeSetup = createDeferredSignal();
      waitForRepositoryRead = async () => {
        setupStarted.resolve();
        await resumeSetup.promise;
      };
      const reattach = core.invokeAction('session-pull-request-binding-v1', input, { surface: 'mcp', services });
      try {
        await Promise.race([
          setupStarted.promise,
          reattach.then(() => { throw new Error('Reattach completed without the provider setup read'); }),
        ]);
        const configured = await core.invokeAction('session-pull-request-watch-v1', {
          kind: 'configure', sessionId: 'session-1', bindingId: result.bindingId, expectedRevision: retained.revision,
          policy: { mode: 'notify', archiveAfterMerge: false },
        }, { surface: 'ui' });
        expect(configured).toMatchObject({ kind: 'updated', bindingId: result.bindingId });
      } finally {
        resumeSetup.resolve();
      }
      await expect(reattach).resolves.toEqual(result);
      expect(completions).toHaveLength(3);
      const watched = await state.get(result.bindingId);
      expect(watched?.value.payload).toMatchObject({ enabled: true,
        target: { pullRequestWatch: { policy: { mode: 'notify' } } } });
      if (!watched) throw new Error('Missing retained Watch binding');
      const migration = collectionMigrations['channel-state'].find(step => step.fromSchemaVersion === 40);
      expect(migration?.toSchemaVersion).toBe(41);
      expect(await migration?.migrate(watched.value, { currentRevision: watched.revision })).toEqual(watched.value);
      expect(await read()).toMatchObject({ kind: 'relations', links: [{ linkedAtMs }] });
      const metadata = await core.invokeAction('session-pull-request-watch-v1', { kind: 'get', sessionId: 'session-1' }, { surface: 'ui', services });
      expect(metadata).toMatchObject({ kind: 'ready', sessionId: 'session-1', bindings: [{ bindingId: result.bindingId,
        watch: { policy: { mode: 'notify' }, reason: null, fixAttemptLimit: 0, roundsStarted: 0 }, latestUpdate: null,
      }] });
      await state.put({ id: 'retained-pr-update', 'record-kind': 'ingress-obligation',
        'session-id': 'session-1', 'binding-id': result.bindingId, 'pr-update-at': 20,
        payload: { occurrenceIds: ['provider-cycle-1'], sessionInput: { sessionId: 'session-1', localId: 'accepted-input-1' },
          prUpdate: { v: 1, bindingId: result.bindingId, sessionId: 'session-1',
            pullRequest: { repository: 'acme/widgets', number: 12 }, head: { sha: 'head-sha', ref: 'feature' },
            events: [{ kind: 'comment', id: 'comment-1', revision: '1', occurredAt: 20,
              author: { principalId: 'reviewer', kind: 'person' }, body: 'Please update this.' }] } },
      }, { expectedRevision: 'absent' });
      expect(await core.invokeAction('session-pull-request-watch-v1', { kind: 'get', sessionId: 'session-1' }, { surface: 'ui', services }))
        .toMatchObject({ kind: 'ready', bindings: [{ latestUpdate: { occurrenceId: 'provider-cycle-1', occurredAtMs: 20,
          kinds: ['comment'], location: { kind: 'sessionInput', localId: 'accepted-input-1' } } }] });
      await expect(core.invokeAction('session-pull-request-watch-v1', {
        kind: 'configure', sessionId: 'session-1', bindingId: result.bindingId, expectedRevision: retained.revision,
        policy: { mode: 'autoFix', archiveAfterMerge: false },
      }, { surface: 'ui' })).rejects.toMatchObject({ code: 'channels_pr_watch_conflict' });
      expect(completions).toHaveLength(3);
      expect(peerCompletions).toHaveLength(3);
      warnings.mockClear();
      completionUnavailable = true;
      expect(await core.invokeAction('session-pull-request-binding-v1', input, { surface: 'mcp', services })).toEqual(result);
      expect(completions).toHaveLength(4);
      expect(peerCompletions).toHaveLength(4);
      expect(warnings).toHaveBeenCalledTimes(1);
      expect(warnings.mock.calls[0]?.[1]).toMatchObject({ sessionId: 'session-1',
        pluginId: completionPlugin.manifest.id, contributionId: 'external' });
      completionUnavailable = false;
      for (const failure of ['approval_required', 'outcome_uncertain'] as const) {
        completionFailure = failure;
        const before = completions.length;
        expect(await core.invokeAction('session-pull-request-binding-v1', input, { surface: 'mcp', services })).toEqual({
          ...result, completionFailures: [{ code: failure, requestId: 'completion-51' }],
        });
        expect(completions).toHaveLength(before + 1);
        expect(peerCompletions).toHaveLength(completions.length);
        expect(disposedCompletionObservations).toBe(completionObservations);
      }
      await completion.dispose();
      const beforeRetirement = completions.length;
      const peerBeforeRetirement = peerCompletions.length;
      expect(await core.invokeAction('session-pull-request-binding-v1', input, { surface: 'mcp', services })).toEqual(result);
      expect(completions).toHaveLength(beforeRetirement);
      expect(peerCompletions).toHaveLength(peerBeforeRetirement + 1);
      expect(disposedCompletionObservations).toBe(completionObservations);
      // The same Account/repository/principal rejoins on another Machine with
      // its own selected credential, without transferring the retained Watch.
      const retainedConnection = await state.get(String(connectionId));
      const retainedBinding = await state.get(result.bindingId);
      currentMachineId = 'machine-2';
      const rejoinCredential = { ...credential, accountId: '100' };
      materializedAccounts.length = 0;
      requests.length = 0;
      expect(await core.invokeAction('session-pull-request-binding-v1', {
        ...input, credentialRef: rejoinCredential,
      }, { surface: 'mcp', services })).toEqual(result);
      expect(materializedAccounts.length).toBeGreaterThan(0);
      for (const account of materializedAccounts) expect(account).toEqual(rejoinCredential);
      expect(requests.map(request => new URL(request.url).pathname).sort()).toEqual([
        '/repos/acme/widgets', '/repositories/77/issues/12', '/repositories/77/issues/comments',
        '/search/users', '/user', '/user',
      ]);
      expect(await state.get(String(connectionId))).toEqual(retainedConnection);
      expect([...state.rows.values()].filter(row => row.value[CHANNEL_STATE_FIELD.recordKind] === 'connection')).toHaveLength(1);
      expect((await state.get(result.bindingId))?.value.payload).toEqual(retainedBinding?.value.payload);
      expect(await read()).toMatchObject({ kind: 'relations', links: [{ linkedAtMs }] });
      viewer = { id: 101, login: 'second-authorized-viewer' };
      await expect(core.invokeAction('session-pull-request-binding-v1', {
        ...input, sessionId: 'session-2', credentialRef: { ...credential, accountId: '101' },
      }, { surface: 'mcp', services })).rejects.toMatchObject({
        code: 'channels_connection_reserved_by_another_connection',
        details: { recommendedRecovery: {
          action: { pluginId: PLUGIN_MANIFEST.id, localId: CONVERSATION_MANAGEMENT_ACTION_IDS_V1.connectionList },
          input: {},
        } },
      });
      viewer = { id: 99, login: 'native-user' };
      expect(await state.get(String(connectionId))).toEqual(retainedConnection);
      for (const failure of [{ code: 'unsupported_action', retryable: false }, { code: 'connection_unavailable', retryable: true }]) {
        baselineFailure = new PluginError({ ...failure, message: 'PRIVATE_TRANSCRIPT_DIAGNOSTIC', details: { private: 'PRIVATE_TRANSCRIPT_DETAIL' } });
        const before = peerCompletions.length;
        const beforeBaselineReads = baselineReadCount;
        const rejected = core.invokeAction('session-pull-request-binding-v1', {
          ...input, sessionId: 'session-2', credentialRef: rejoinCredential,
        }, { surface: 'mcp', services });
        await expect(rejected).rejects.toMatchObject({ ...failure,
          details: { reason: 'transcriptUnavailable' },
        });
        await expect(rejected).rejects.not.toHaveProperty('message', 'PRIVATE_TRANSCRIPT_DIAGNOSTIC');
        await expect(rejected).rejects.not.toHaveProperty('details.private');
        expect(baselineReadCount - beforeBaselineReads).toBe(1);
        expect(peerCompletions).toHaveLength(before);
        expect(await read()).toMatchObject({ kind: 'relations', links: [{ sessionId: 'session-1', bindingId: result.bindingId }] });
      }
      baselineFailure = undefined;
      const second = SessionPullRequestBindingResultV1Schema.parse(await core.invokeAction('session-pull-request-binding-v1', {
        ...input, sessionId: 'session-2', credentialRef: rejoinCredential,
      }, { surface: 'mcp', services }));
      expect(second).toMatchObject({ kind: 'attached' });
      if (second.kind !== 'attached') throw new Error('Expected the second Session PR link');
      expect(second.bindingId).not.toBe(result.bindingId);
      expect(await state.get(String(connectionId))).toEqual(retainedConnection);
      expect((await state.get(result.bindingId))?.value.payload).toEqual(retainedBinding?.value.payload);
      expect((await state.get(second.bindingId))?.value.payload).toMatchObject({ enabled: false,
        target: { kind: 'session', sessionId: 'session-2', pullRequestLink: { repository: 'acme/widgets', number: 12 } },
      });
      expect(await read()).toMatchObject({ kind: 'relations', links: expect.arrayContaining([
        expect.objectContaining({ bindingId: result.bindingId, sessionId: 'session-1', linkedAtMs }),
        expect.objectContaining({ bindingId: second.bindingId, sessionId: 'session-2' }),
      ]) });
      execute.mockClear();
      requests.length = 0;
      const beforeBulkCompletion = peerCompletions.length;
      const bulk = SessionPullRequestBindingResultV1Schema.parse(await core.invokeAction('session-pull-request-binding-v1', {
        kind: 'attach', sessionId: 'session-1', credentialRef: rejoinCredential,
        pullRequests: [...[12, 13, 14, 15].map(number => ({ repository: 'acme/widgets', number })),
          { repository: 'ACME/Widgets', number: 13 }],
      }, { surface: 'mcp', services }));
      expectLinkedPullRequests(bulk, [12, 13, 14, 15]);
      // Request admission and repository setup are shared; only endpoint work
      // scales with distinct PRs. A recursive singular Action would multiply both.
      expect(execute.mock.calls.filter(([id, input]) => id === 'session.transcript.get'
        && input !== null && typeof input === 'object' && !('cursor' in input))).toHaveLength(1);
      expect(execute.mock.calls.filter(([id]) => id === 'session.status.get')).toHaveLength(1);
      expect(requests.filter(request => new URL(request.url).pathname === '/repos/acme/widgets')).toHaveLength(1);
      expect(requests.filter(request => new URL(request.url).pathname === '/repositories/77/issues/13')).toHaveLength(1);
      expect(peerCompletions).toHaveLength(beforeBulkCompletion + 1);
      expectLinkedPullRequests(await core.invokeAction('session-pull-request-binding-v1', {
        kind: 'attach', sessionId: 'session-1', credentialRef: rejoinCredential,
        pullRequestUrls: ['https://github.com/acme/widgets/pull/13', 'https://github.com/acme/widgets/pull/14'],
      }, { surface: 'mcp', services }), [12, 13, 14, 15]);
      const beforeInvalidAttach = requests.length;
      await expect(core.invokeAction('session-pull-request-binding-v1', {
        kind: 'attach', sessionId: 'session-1', credentialRef: rejoinCredential,
        pullRequests: [{ repository: 'acme/widgets', number: 13 }, { repository: 'acme/another', number: 22 }],
      }, { surface: 'mcp', services })).rejects.toMatchObject({ code: 'channels_pr_link_checkout_not_verified' });
      expect(requests).toHaveLength(beforeInvalidAttach);
      const bulkRelations = SessionPullRequestBindingResultV1Schema.parse(await core.invokeAction('session-pull-request-binding-v1', {
        kind: 'readRelations', sessionId: 'session-1', credentialRef,
      }, { surface: 'plugin', services }));
      if (bulkRelations.kind !== 'relations') throw new Error('Expected retained bulk relationships');
      for (const relation of bulkRelations.links) {
        const stateName = relation.pullRequest.number === 12 ? 'merged' : relation.pullRequest.number === 13 ? 'closed'
          : relation.pullRequest.number === 14 ? 'open' : undefined;
        if (stateName === undefined) continue;
        const row = await state.get(relation.bindingId);
        if (!row || typeof row.value.payload !== 'object' || row.value.payload === null || !('endpoint' in row.value.payload)) throw new Error('Missing bulk binding');
        const endpoint = row.value.payload.endpoint;
        if (typeof endpoint !== 'object' || endpoint === null || Array.isArray(endpoint)) throw new Error('Missing PR endpoint');
        await state.put({ ...row.value, payload: { ...row.value.payload, endpoint: { ...endpoint,
          pullRequestState: { state: stateName, observedAt: 40 } } } }, { expectedRevision: row.revision });
        if (relation.pullRequest.number === 14) await state.put({ ...row.value, id: 'stale-merged-pr-14',
          'binding-id': 'stale-merged-pr-14', payload: { ...row.value.payload, endpoint: { ...endpoint,
            pullRequestState: { state: 'merged', observedAt: 39 } } } }, { expectedRevision: 'absent' });
      }
      const beforeFilteredUnlink = requests.length;
      execute.mockClear();
      expect(await core.invokeAction('session-pull-request-binding-v1', {
        kind: 'unlink', sessionId: 'session-1', states: ['merged', 'closed'],
      }, { surface: 'mcp', services })).toEqual({ kind: 'removed' });
      expect(execute.mock.calls.filter(([id]) => id === 'session.transcript.get')).toHaveLength(1);
      expect(requests).toHaveLength(beforeFilteredUnlink);
      expectLinkedPullRequests(await core.invokeAction('session-pull-request-binding-v1', { kind: 'list', sessionId: 'session-1' },
        { surface: 'mcp', services }), [14, 15]);
      const remaining = bulkRelations.links.filter(link => link.pullRequest.number >= 14);
      const operands = await Promise.all(remaining.map(async link => ({ bindingId: link.bindingId,
        expectedRevision: (await state.get(link.bindingId))!.revision })));
      await expect(core.invokeAction('session-pull-request-binding-v1', { kind: 'unlink', sessionId: 'session-1',
        bindings: [...operands, { bindingId: second.bindingId, expectedRevision: (await state.get(second.bindingId))!.revision }],
      }, { surface: 'mcp', services })).rejects.toMatchObject({ code: 'channels_pr_link_binding_not_verified' });
      await expect(core.invokeAction('session-pull-request-binding-v1', { kind: 'unlink', sessionId: 'session-1',
        bindings: operands.map((operand, index) => index === 1 ? { ...operand, expectedRevision: operand.expectedRevision + 1 } : operand),
      }, { surface: 'mcp', services })).rejects.toMatchObject({ code: 'channels_pr_link_conflict' });
      expectLinkedPullRequests(await core.invokeAction('session-pull-request-binding-v1', { kind: 'list', sessionId: 'session-1' },
        { surface: 'mcp', services }), [14, 15]);
      const heldLink = remaining.find(link => link.pullRequest.number === 15);
      if (!heldLink) throw new Error('Missing PR 15 relationship');
      const heldBindingRow = await state.get(heldLink.bindingId);
      if (!heldBindingRow) throw new Error('Missing binding before delivery admission');
      const heldBinding = readConversationBindingUpdateRow({ row: heldBindingRow, bindingId: heldLink.bindingId }).binding;
      const deliveryStore = createConversationOutwardDeliveryCollectionStore({
        stateCollection: state, deliveriesCollection: deliveries, signal: new AbortController().signal,
      });
      const heldDelivery = await deliveryStore.ensure({ connectionId: heldBinding.connectionId, bindingId: heldBinding.id,
        routeAuthority: { connectionAuthorityEpoch: 1, bindingRevision: heldBindingRow.revision, bindingAuthorityEpoch: heldBinding.authorityEpoch },
        source: { kind: 'sessionProjection', sessionId: 'session-1', semanticItemId: 'in-flight-before-unlink' },
        endpoint: heldBinding.endpoint, content: { text: 'Already admitted response' }, deliveryKey: 'in-flight-before-unlink', linkPreviewPolicy: 'suppress',
      });
      if (heldDelivery.kind !== 'created') throw new Error('Expected admitted delivery custody');
      const attempt = startConversationDeliveryAttempt({ custody: heldDelivery.record.custody, attemptId: 'held-at-unlink', startedAt: Date.now() });
      if (attempt.kind !== 'started') throw new Error('Expected an in-flight delivery');
      expect(await deliveryStore.compareAndSwap({ custodyId: heldDelivery.record.custodyId,
        expectedRevision: heldDelivery.record.revision, custody: attempt.custody })).toMatchObject({ kind: 'updated' });
      expect(await core.invokeAction('session-pull-request-binding-v1', { kind: 'unlink', sessionId: 'session-1',
        bindings: operands }, { surface: 'mcp', services })).toEqual({ kind: 'removed' });
      expect(await core.invokeAction('session-pull-request-binding-v1', { kind: 'list', sessionId: 'session-1' },
        { surface: 'mcp', services })).toEqual({ kind: 'links', sessionId: 'session-1', pullRequestLinks: [] });
      expect(await core.invokeAction('session-pull-request-binding-v1', { kind: 'list', sessionId: 'session-2' },
        { surface: 'mcp', services })).toMatchObject({ kind: 'links', pullRequestLinks: [{ number: 12 }] });
      expect(requests.every(request => request.method === undefined || request.method === 'GET')).toBe(true);
      const beforeUnlink = peerCompletions.length;
      const current = await state.get(result.bindingId);
      if (!current) throw new Error('Missing retained link before explicit unlink');
      expect(await core.invokeAction('session-pull-request-binding-v1', { kind: 'unlink', sessionId: 'session-1',
        bindingId: result.bindingId, expectedRevision: current.revision }, { surface: 'mcp', services })).toEqual({ kind: 'removed' });
      expect(peerCompletions).toHaveLength(beforeUnlink);
      const heldDeletedBinding = await state.get(heldBinding.id);
      const heldCustodyRow = await deliveries.get(heldDelivery.record.custodyId);
      await expect(core.invokeAction('session-pull-request-binding-v1', {
        ...input, pullRequestUrl: 'https://github.com/acme/widgets/pull/15', credentialRef: rejoinCredential,
      }, { surface: 'mcp', services })).rejects.toMatchObject({ code: 'channels_binding_create_conflict' });
      expect(await state.get(heldBinding.id)).toEqual(heldDeletedBinding);
      expect(await deliveries.get(heldDelivery.record.custodyId)).toEqual(heldCustodyRow);
      const pending = bulkRelations.links.find(link => link.pullRequest.number === 14);
      if (!pending) throw new Error('Missing PR 14 relationship');
      expect((await state.get(pending.bindingId))?.value.payload).toMatchObject({ deletionState: 'finalizingDelete', authorityEpoch: 2 });
      const pendingRelink = { ...input, pullRequestUrl: 'https://github.com/acme/widgets/pull/14', credentialRef: rejoinCredential };
      const reattachedPending = SessionPullRequestBindingResultV1Schema.parse(await core.invokeAction('session-pull-request-binding-v1', pendingRelink,
        { surface: 'mcp', services }));
      expect(reattachedPending).toMatchObject({ kind: 'attached', bindingId: pending.bindingId });
      expect(await core.invokeAction('session-pull-request-binding-v1', pendingRelink, { surface: 'mcp', services })).toEqual(reattachedPending);
      expect((await state.get(pending.bindingId))?.value.payload).toMatchObject({ deletionState: 'none', enabled: false });
      const finalized = bulkRelations.links.find(link => link.pullRequest.number === 13);
      if (!finalized) throw new Error('Missing PR 13 relationship');
      // Model the Data boundary after the incumbent finalizer has tombstoned
      // both owned identities. Reads hide tombstones; CAS still observes them.
      for (const rowId of [finalized.bindingId, createConversationSessionProjectionFrontierRowId(finalized.bindingId)]) {
        const row = await state.get(rowId);
        if (!row) throw new Error('Missing finalizing relationship artifact');
        await state.delete(rowId, { expectedRevision: row.revision });
      }
      const relink = { ...input, pullRequestUrl: 'https://github.com/acme/widgets/pull/13', credentialRef: rejoinCredential };
      const reattached = SessionPullRequestBindingResultV1Schema.parse(await core.invokeAction('session-pull-request-binding-v1', relink,
        { surface: 'mcp', services }));
      expect(reattached).toMatchObject({ kind: 'attached', bindingId: finalized.bindingId });
      expect(await core.invokeAction('session-pull-request-binding-v1', relink, { surface: 'mcp', services })).toEqual(reattached);
      const relinked = SessionPullRequestBindingResultV1Schema.parse(await core.invokeAction('session-pull-request-binding-v1',
        { kind: 'list', sessionId: 'session-1' }, { surface: 'mcp', services }));
      expect(relinked).toMatchObject({ kind: 'links' });
      if (relinked.kind !== 'links') throw new Error('Missing relinked relationships');
      expect(relinked.pullRequestLinks.map(link => link.number).sort((a, b) => a - b)).toEqual([13, 14]);
      expect(await core.invokeAction('session-pull-request-binding-v1', { kind: 'list', sessionId: 'session-2' },
        { surface: 'mcp', services })).toMatchObject({ kind: 'links', pullRequestLinks: [{ number: 12 }] });
      const commit = state.batch.bind(state);
      const driveRacingAttach = async (number: number, sameTarget: boolean) => {
        const create = vi.spyOn(state, 'batch').mockImplementationOnce(async operations => {
          const winner = sameTarget ? operations : operations.map(operation => {
            const value = operation.value;
            if (!isChannelStateJsonRecord(value) || value['record-kind'] !== CHANNEL_STATE_RECORD_KIND.binding) return operation;
            const payload = value.payload;
            if (!isChannelStateJsonRecord(payload) || !isChannelStateJsonRecord(payload.target)
              || !isChannelStateJsonRecord(payload.target.policy)) throw new Error('Missing binding target policy');
            const target = { ...payload.target, policy: { ...payload.target.policy, deliveryMode: 'mirrorSession' } };
            return { ...operation, value: { ...value, payload: { ...payload, target } } };
          });
          expect(await commit(winner)).toMatchObject({ status: 'updated' });
          return commit(operations);
        });
        try {
          return await core.invokeAction('session-pull-request-binding-v1', {
            ...input, pullRequestUrl: `https://github.com/acme/widgets/pull/${number}`, credentialRef: rejoinCredential,
          }, { surface: 'mcp', services });
        } finally {
          create.mockRestore();
        }
      };
      const raced = await driveRacingAttach(16, true);
      expect(raced).toMatchObject({ kind: 'attached', bindingId: expect.any(String) });
      expect(await core.invokeAction('session-pull-request-binding-v1', {
        ...input, pullRequestUrl: 'https://github.com/acme/widgets/pull/16', credentialRef: rejoinCredential,
      }, { surface: 'mcp', services })).toEqual(raced);
      await expect(driveRacingAttach(17, false)).rejects.toMatchObject({ code: 'channels_binding_create_conflict' });
    } finally { await core.dispose(); await completion.dispose(); await peer.dispose(); await provider.dispose(); }
  });

  it('unlinks multiple enabled notifying PR links sharing one connection without connection revision conflict', async () => {
    const credential = { service: { pluginId: 'happier.scm.forge.github', localId: 'github-account' }, accountId: '99' };
    const http = createPluginHttpFixture({ request: async (request) => {
      const path = new URL(request.url).pathname;
      const body = path === '/repos/acme/widgets' ? { id: 77, name: 'widgets', full_name: 'acme/widgets', owner: { login: 'acme' } }
        : path === '/user' ? { id: 99, login: 'native-user' }
        : path === '/repositories/77/issues/comments' ? []
        : /^\/(?:repos\/acme\/widgets|repositories\/77)\/issues\/[0-9]+$/.test(path) ? { id: 288 + Number(path.split('/').at(-1)), number: Number(path.split('/').at(-1)), title: 'Existing PR', pull_request: {} }
        : path === '/search/users' ? { items: [{ id: 99, login: 'native-user', type: 'User' }] }
        : undefined;
      if (body === undefined) throw new Error(`Unexpected GitHub read ${path}`);
      return { status: 200, headers: { 'content-type': 'application/json' }, body: new TextEncoder().encode(JSON.stringify(body)) };
    } });
    const provider = await createPluginTestkit({ manifest: GITHUB_PLUGIN.manifest, module: GITHUB_PLUGIN,
      resolveCurrentPluginMaterializationRef: () => ({ pluginId: GITHUB_PLUGIN.manifest.id,
        machineId: 'machine-1', materializationId: 'github-native-provider' }),
      services: { http: { ...http, async openWebSocket() { throw new Error('PR attach must not open a socket'); } }, connectedAccounts: {
        getBinding: async () => { throw new Error('An explicit account must never fall back to the selected account'); },
        materialize: async () => ({ kind: 'httpHeaders', headers: { authorization: 'Bearer fixture-token' } }),
      } as unknown as PluginServices['connectedAccounts'] },
    });
    const state = new MemoryCollection<Record<string, JsonValue>>();
    const deliveries = new MemoryCollection<Record<string, JsonValue>>();
    await state.put({ id: CHANNEL_STATE_FIXED_ROW_ID.connectionIdentityKey,
      [CHANNEL_STATE_FIELD.recordKind]: CHANNEL_STATE_RECORD_KIND.connectionIdentityKey, v: 1,
      payload: { connectionIdentityKey: 'A'.repeat(43) } }, { expectedRevision: 'absent' });
    const execute = vi.fn(async (actionId: string, input: JsonValue) => {
      const sessionId = input !== null && typeof input === 'object' && 'sessionId' in input ? input.sessionId : undefined;
      if (actionId === 'session.transcript.get') {
        return { ok: true, projection: 'externalShareableV1', sessionId, items: [], scannedThroughSeq: 0, hasMore: false };
      }
      if (actionId === 'session.targets.resolve') return { coverage: 'complete', addresses: [{ serverId: 'srv_plugin_testkit', sessionId: 'session-1' }], error: null };
      if (actionId === 'plugins.settings.list') return { ok: true, kind: 'plugins.settings.list', data: {
        scope: { kind: 'account' }, target: { kind: 'account' }, revision: '1', fields: [],
      } };
      if (actionId === 'session.status.get') {
        return { session: { id: sessionId }, acceptedWorkspace: {
          checkout: { serverId: 'srv_plugin_testkit', workspaceId: 'workspace-1', machineId: 'machine-1', rootPath: '/accepted/repo' },
          repository: { kind: 'github', deployment: 'https://github.com', repository: 'acme/widgets' },
        } };
      }
      throw new Error(`Unexpected host Action ${actionId}`);
    });
    const core = await createPluginTestkit({ manifest: PLUGIN_MANIFEST, module: CHANNELS_PLUGIN,
      targetedContributionContributors: [provider],
      resolveCurrentPluginMaterializationRef: () => ({ pluginId: PLUGIN_MANIFEST.id,
        machineId: 'machine-1', materializationId: 'channels-native-core' }),
      services: {
        logger: { debug() {}, info() {}, warn() {}, error() {}, diagnostic() {} },
        storage: { account: { collection(definition: { id: string }) {
          if (definition.id === CHANNEL_DELIVERIES_COLLECTION.id) return deliveries;
          if (definition.id !== CHANNEL_STATE_COLLECTION.id) throw new Error('Unexpected Collection');
          return state;
        } } } as unknown as PluginServices['storage'],
        settings: { forScope: () => ({
          snapshot: async () => ({ scope: { kind: 'account' as const }, revision: '1', values: {} }),
          get: async <T extends JsonValue>() => 3 as T,
          describe: () => [],
          watch: () => ({ dispose() {} }),
          set: async () => { throw new Error('Watch must not mutate Settings'); },
          reset: async () => { throw new Error('Watch must not mutate Settings'); },
        }) },
        actions: { execute } as unknown as PluginServices['actions'],
      },
    });
    const services = { targetedContributions: channelsOperationOnlyTargetedContributionsFixture(core, CHANNELS_PROVIDER_POINT_REF, [GITHUB_PLUGIN.manifest]) };
    try {
      const bulk = SessionPullRequestBindingResultV1Schema.parse(await core.invokeAction('session-pull-request-binding-v1', {
        kind: 'attach', sessionId: 'session-1', credentialRef: credential,
        pullRequests: [{ repository: 'acme/widgets', number: 21 }, { repository: 'acme/widgets', number: 22 }],
      }, { surface: 'mcp', services }));
      expectLinkedPullRequests(bulk, [21, 22]);
      const relations = SessionPullRequestBindingResultV1Schema.parse(await core.invokeAction('session-pull-request-binding-v1', {
        kind: 'readRelations', sessionId: 'session-1', credentialRef: credential,
      }, { surface: 'plugin', services }));
      if (relations.kind !== 'relations') throw new Error('Expected retained PR relations');
      expect(relations.links).toHaveLength(2);
      for (const relation of relations.links) {
        const row = await state.get(relation.bindingId);
        if (!row) throw new Error('Missing attached binding');
        await core.invokeAction('session-pull-request-watch-v1', {
          kind: 'configure', sessionId: 'session-1', bindingId: relation.bindingId, expectedRevision: row.revision,
          policy: { mode: 'notify', archiveAfterMerge: false },
        }, { surface: 'ui' });
        const enabledRow = await state.get(relation.bindingId);
        if (!enabledRow || typeof enabledRow.value.payload !== 'object' || enabledRow.value.payload === null || !('endpoint' in enabledRow.value.payload)) {
          throw new Error('Missing enabled PR binding');
        }
        expect(enabledRow.value.payload).toMatchObject({ enabled: true });
        const endpoint = enabledRow.value.payload.endpoint;
        if (typeof endpoint !== 'object' || endpoint === null || Array.isArray(endpoint)) throw new Error('Missing PR endpoint');
        const stateName = relation.pullRequest.number === 21 ? 'merged' : 'closed';
        await state.put({ ...enabledRow.value, payload: { ...enabledRow.value.payload, endpoint: { ...endpoint,
          pullRequestState: { state: stateName, observedAt: 50 } } } }, { expectedRevision: enabledRow.revision });
      }
      expect(await core.invokeAction('session-pull-request-binding-v1', {
        kind: 'unlink', sessionId: 'session-1', states: ['merged', 'closed'],
      }, { surface: 'mcp', services })).toEqual({ kind: 'removed' });
      expect(await core.invokeAction('session-pull-request-binding-v1', {
        kind: 'list', sessionId: 'session-1',
      }, { surface: 'mcp', services })).toEqual({ kind: 'links', sessionId: 'session-1', pullRequestLinks: [] });
    } finally { await core.dispose(); await provider.dispose(); }
  });

  const githubAccount = (accountId: string) => ({ service: { pluginId: 'happier.scm.forge.github', localId: 'github-account' }, accountId });
  const triggerTarget = { automationId: '4981b786-5777-4d86-a618-423f85da2108', triggerId: 'trigger-1', triggerRevision: 0,
    triggerKind: 'prComment', origin: 'automatic' } as const;

  /**
   * One invoking Account: the host hands each requester its own Account storage and its own
   * Connected Accounts owner, so this fixture is built once per requester.
   */
  async function createRequesterPrAttach(requester: Readonly<{
    ownAccountId: string; selectedDefaultAccountId: string; accountIdentityMaterial?: AccountScopedContentCryptoMaterial;
  }>) {
    const selectedDefaults: unknown[] = [];
    const materializedAccounts: unknown[] = [];
    const http = createPluginHttpFixture({ request: async (request) => {
      const path = new URL(request.url).pathname;
      const body = path === '/repos/acme/widgets' ? { id: 77, name: 'widgets', full_name: 'acme/widgets', owner: { login: 'acme' } }
        : path === '/user' ? { id: 99, login: 'native-user' }
        : path === '/repositories/77/issues/comments' ? []
        : /^\/(?:repos\/acme\/widgets|repositories\/77)\/issues\/[0-9]+$/.test(path) ? { id: 288 + Number(path.split('/').at(-1)), number: Number(path.split('/').at(-1)), title: 'Existing PR', pull_request: {} }
        : path === '/search/users' ? { items: [{ id: 99, login: 'native-user', type: 'User' }] }
        : undefined;
      if (body === undefined) throw new Error(`Unexpected GitHub read ${path}`);
      return { status: 200, headers: { 'content-type': 'application/json' }, body: new TextEncoder().encode(JSON.stringify(body)) };
    } });
    const provider = await createPluginTestkit({ manifest: GITHUB_PLUGIN.manifest, module: GITHUB_PLUGIN,
      resolveCurrentPluginMaterializationRef: () => ({ pluginId: GITHUB_PLUGIN.manifest.id,
        machineId: 'machine-1', materializationId: 'github-native-provider' }),
      services: { http: { ...http, async openWebSocket() { throw new Error('PR attach must not open a socket'); } }, connectedAccounts: {
        // The requester's purpose default; the host never lists another Account's credentials.
        getBinding: async (purpose: string) => {
          selectedDefaults.push(purpose);
          const account = githubAccount(requester.selectedDefaultAccountId);
          return { purpose, account, service: account.service, target: { kind: 'account' as const, displayName: 'GitHub fixture' } };
        },
        materialize: async (...args: Parameters<PluginServices['connectedAccounts']['materialize']>) => {
          const expected = args[2]?.expectedAccount;
          if (expected !== undefined && expected.accountId !== requester.ownAccountId) {
            throw new PluginError({ code: 'plugin_connected_account_binding_out_of_scope' });
          }
          materializedAccounts.push(expected);
          return { kind: 'httpHeaders', headers: { authorization: 'Bearer fixture-token' } };
        },
      // The Connected Account owner is the external secret boundary; it serves only the requester's own Accounts.
      } as unknown as PluginServices['connectedAccounts'] },
    });
    const state = new MemoryCollection<Record<string, JsonValue>>({ accountIdentityMaterial: requester.accountIdentityMaterial });
    const deliveries = new MemoryCollection<Record<string, JsonValue>>();
    await state.put({ id: CHANNEL_STATE_FIXED_ROW_ID.connectionIdentityKey,
      [CHANNEL_STATE_FIELD.recordKind]: CHANNEL_STATE_RECORD_KIND.connectionIdentityKey, v: 1,
      payload: { connectionIdentityKey: 'A'.repeat(43) } }, { expectedRevision: 'absent' });
    const execute = vi.fn(async (actionId: string, input: JsonValue) => {
      const sessionId = input !== null && typeof input === 'object' && 'sessionId' in input ? input.sessionId : undefined;
      // The host Automation owner verifies the trigger target before the binding write.
      if (actionId === 'automation.conversation.target.verify') return { kind: 'verified' };
      if (actionId === 'session.transcript.get') {
        return { ok: true, projection: 'externalShareableV1', sessionId, items: [], scannedThroughSeq: 0, hasMore: false };
      }
      if (actionId === 'session.targets.resolve') return { coverage: 'complete', addresses: [{ serverId: 'srv_plugin_testkit', sessionId: 'session-1' }], error: null };
      if (actionId === 'plugins.settings.list') return { ok: true, kind: 'plugins.settings.list', data: {
        scope: { kind: 'account' }, target: { kind: 'account' }, revision: '1', fields: [],
      } };
      if (actionId === 'session.status.get') {
        return { session: { id: sessionId }, acceptedWorkspace: {
          checkout: { serverId: 'srv_plugin_testkit', workspaceId: 'workspace-1', machineId: 'machine-1', rootPath: '/accepted/repo' },
          repository: { kind: 'github', deployment: 'https://github.com', repository: 'acme/widgets' },
        } };
      }
      throw new Error(`Unexpected host Action ${actionId}`);
    });
    const core = await createPluginTestkit({ manifest: PLUGIN_MANIFEST, module: CHANNELS_PLUGIN,
      targetedContributionContributors: [provider],
      resolveCurrentPluginMaterializationRef: () => ({ pluginId: PLUGIN_MANIFEST.id,
        machineId: 'machine-1', materializationId: 'channels-native-core' }),
      services: {
        logger: { debug() {}, info() {}, warn() {}, error() {}, diagnostic() {} },
        storage: { account: { collection(definition: { id: string }) {
          if (definition.id === CHANNEL_DELIVERIES_COLLECTION.id) return deliveries;
          if (definition.id !== CHANNEL_STATE_COLLECTION.id) throw new Error('Unexpected Collection');
          return state;
        } } } as unknown as PluginServices['storage'],
        settings: { forScope: () => ({
          snapshot: async () => ({ scope: { kind: 'account' as const }, revision: '1', values: {} }),
          get: async <T extends JsonValue>() => 3 as T,
          describe: () => [],
          watch: () => ({ dispose() {} }),
          set: async () => { throw new Error('Attach must not mutate Settings'); },
          reset: async () => { throw new Error('Attach must not mutate Settings'); },
        }) },
        actions: { execute } as unknown as PluginServices['actions'],
      },
    });
    const services = { targetedContributions: channelsOperationOnlyTargetedContributionsFixture(core, CHANNELS_PROVIDER_POINT_REF, [GITHUB_PLUGIN.manifest]) };
    const invoke = (input: Record<string, JsonValue>) => core.invokeAction('session-pull-request-binding-v1', {
      sessionId: 'session-1', ...input,
    }, { surface: 'mcp', services });
    const attach = (input: Record<string, JsonValue>) => invoke({
      kind: 'attach', pullRequest: { repository: 'acme/widgets', number: 31 }, ...input,
    }).then(result => ({ result }), (error: unknown) => ({ error }));
    return { selectedDefaults, materializedAccounts, state, attach, invoke,
      dispose: async () => { await core.dispose(); await provider.dispose(); } };
  }

  it.each(['plain', 'e2ee'] as const)('retains and unlinks one PR binding in a %s Account', async (accountEncryptionMode) => {
    const material = accountEncryptionMode === 'e2ee'
      ? { type: 'dataKey' as const, machineKey: new Uint8Array(32).fill(7), contentRoot: new Uint8Array(32).fill(8) }
      : null;
    const requester = await createRequesterPrAttach({
      ownAccountId: '99', selectedDefaultAccountId: '99', ...(material && { accountIdentityMaterial: material }),
    });
    try {
      const input = { credentialRef: githubAccount('99') };
      const outcome = await requester.attach(input);
      if ('error' in outcome) throw outcome.error;
      const link = SessionPullRequestBindingResultV1Schema.parse(outcome.result);
      if (link.kind !== 'attached') throw new Error('Expected the Session PR link');
      const repeat = await requester.attach(input);
      expect(repeat).toMatchObject({ result: { kind: 'attached', bindingId: link.bindingId } });
      const stored = [...requester.state.rows.values()].filter(row =>
        !row.deleted && row.value[CHANNEL_STATE_FIELD.recordKind] === CHANNEL_STATE_RECORD_KIND.binding);
      expect(stored.map(row => row.rowId)).toEqual([link.bindingId]);
      const row = stored[0]!;
      const { binding } = readConversationBindingUpdateRow({ row, bindingId: row.rowId });
      const { endpoint } = binding;
      const identity = {
        pluginId: PLUGIN_MANIFEST.id, collectionId: CHANNEL_STATE_COLLECTION.id, field: CHANNEL_STATE_FIELD.id,
        components: [binding.connectionId, endpoint.kind, endpoint.audience, endpoint.id, endpoint.parentId ?? '',
          'session-1', 'acme/widgets', '31', ''],
      };
      expect(row.rowId).toBe(`binding-pr-${derivePluginCollectionIdentityTagV1({ ...identity, accountEncryptionMode, material })}`);
      if (material !== null) {
        expect(row.rowId).not.toBe(`binding-pr-${derivePluginCollectionIdentityTagV1({
          ...identity, accountEncryptionMode: 'plain', material: null,
        })}`);
      }
      expectLinkedPullRequests(await requester.invoke({ kind: 'list' }), [31]);
      expect(await requester.invoke({ kind: 'unlink', bindingId: link.bindingId, expectedRevision: row.revision }))
        .toEqual({ kind: 'removed' });
      expectLinkedPullRequests(await requester.invoke({ kind: 'list' }), []);
    } finally { await requester.dispose(); }
  });

  it('attaches a Session-scoped PR trigger through the credential of the Session’s existing PR link', async () => {
    const requester = await createRequesterPrAttach({ ownAccountId: '99', selectedDefaultAccountId: '55' });
    try {
      const linked = await requester.attach({ credentialRef: githubAccount('99') });
      expect(linked).not.toHaveProperty('error');
      const link = SessionPullRequestBindingResultV1Schema.parse('result' in linked ? linked.result : null);
      if (link.kind !== 'attached') throw new Error('Expected the Session PR link');
      const linkConnectionId = requester.state.rows.get(link.bindingId)?.value[CHANNEL_STATE_FIELD.connectionId];
      requester.selectedDefaults.length = 0;
      requester.materializedAccounts.length = 0;
      // Workflow trigger admission names the Session and PR, never a credential.
      const outcome = await requester.attach({ target: triggerTarget });
      expect(requester.selectedDefaults).toEqual([]);
      expect(outcome).not.toHaveProperty('error');
      const trigger = SessionPullRequestBindingResultV1Schema.parse('result' in outcome ? outcome.result : null);
      if (trigger.kind !== 'attached') throw new Error('Expected the trigger binding');
      expect(requester.materializedAccounts.length).toBeGreaterThan(0);
      expect(requester.materializedAccounts.every(account => JSON.stringify(account) === JSON.stringify(githubAccount('99')))).toBe(true);
      expect(requester.state.rows.get(trigger.bindingId)?.value[CHANNEL_STATE_FIELD.connectionId]).toBe(linkConnectionId);
      expect(requester.state.rows.get(trigger.bindingId)?.value.payload).toMatchObject({ enabled: true, target: {
        kind: 'automation', scopedTrigger: { sessionId: 'session-1', triggerId: 'trigger-1', pullRequest: { repository: 'acme/widgets', number: 31 } },
      } });
    } finally { await requester.dispose(); }
  });

  it('never authenticates a Team member’s PR trigger with the Account credential that linked the PR', async () => {
    // Account A links the Session's PR through A's own Connected Account.
    const accountA = await createRequesterPrAttach({ ownAccountId: 'account-a-github', selectedDefaultAccountId: 'account-a-github' });
    try {
      expect(await accountA.attach({ credentialRef: githubAccount('account-a-github') })).not.toHaveProperty('error');
    } finally { await accountA.dispose(); }
    // Team member B edits the same Session from B's own Account; one GitHub plugin generation is active at a time.
    const memberB = await createRequesterPrAttach({ ownAccountId: 'member-b-github', selectedDefaultAccountId: 'member-b-github' });
    try {
      // B's credential-free trigger attach authenticates with B's own selection.
      const credentialFree = await memberB.attach({ target: triggerTarget });
      expect(credentialFree).not.toHaveProperty('error');
      expect(memberB.materializedAccounts.length).toBeGreaterThan(0);
      expect(memberB.materializedAccounts.every(account => account === undefined
        || JSON.stringify(account) === JSON.stringify(githubAccount('member-b-github')))).toBe(true);
      // Naming A's credential outright is refused with a typed cause, never authenticated.
      const named = await memberB.attach({ target: { ...triggerTarget, triggerId: 'trigger-2' }, credentialRef: githubAccount('account-a-github') });
      expect(named).toHaveProperty('error');
      expect(typeof ('error' in named && named.error instanceof Error && 'code' in named.error ? named.error.code : undefined)).toBe('string');
      expect(memberB.materializedAccounts.some(account => JSON.stringify(account) === JSON.stringify(githubAccount('account-a-github')))).toBe(false);
    } finally { await memberB.dispose(); }
  });

  it('dispatches provider and transcript reads concurrently and defers session.status.get until after Session verification', async () => {
    let inFlight = 0;
    let maxConcurrent = 0;
    const seen: string[] = [];
    const execute = vi.fn(async (actionId: string) => {
      seen.push(actionId);
      inFlight += 1;
      maxConcurrent = Math.max(maxConcurrent, inFlight);
      await new Promise((resolve) => setTimeout(resolve, 15));
      inFlight -= 1;
      if (actionId === 'session.transcript.get') {
        throw new PluginError({ code: 'session_forbidden', message: 'Caller cannot read Session.' });
      }
      if (actionId === 'session.status.get') {
        return {
          session: { id: 'session-1' },
          acceptedWorkspace: { repository: { kind: 'github', deployment: 'github.com', repository: 'acme/widgets' } },
        };
      }
      throw new Error(`Unexpected action: ${actionId}`);
    });
    const observeForSelf = vi.fn(() => ({
      async readCurrent() {
        seen.push('targetedContributions.readCurrent');
        inFlight += 1;
        maxConcurrent = Math.max(maxConcurrent, inFlight);
        await new Promise((resolve) => setTimeout(resolve, 15));
        inFlight -= 1;
        return {
          sourceCustody: 'host',
          contributions: [{
            protocol: CHANNELS_PROVIDER_POINT_REF.protocol,
            contributor: { pluginId: 'happier.scm.forge.github', contributionId: 'github-provider', sourceCustody: 'host' },
            descriptor: {
              v: 1,
              displayName: 'GitHub',
              pullRequests: {
                repositoryKind: 'github',
                deployment: 'github.com',
                repositoryConnectionKeyPrefix: 'github:repo:',
                urlHosts: ['github.com'],
                urlPathPrefix: '/pull/',
              },
            },
            operations: {},
          }],
        };
      },
      dispose() {},
    }));
    const context = {
      signal: new AbortController().signal,
      services: {
        actions: { execute },
        targetedContributions: { observeForSelf },
      },
    } as unknown as PluginInvocationContext;

    await expect(manageSessionPullRequestBindingForInvocation({
      kind: 'attach',
      sessionId: 'session-1',
      pullRequest: { repository: 'acme/widgets', number: 12 },
      credentialRef: { service: { pluginId: 'happier.scm.forge.github', localId: 'github-account' }, accountId: '99' },
    }, context)).rejects.toMatchObject({ code: 'session_forbidden' });

    expect(seen).toContain('session.transcript.get');
    expect(seen).toContain('targetedContributions.readCurrent');
    expect(seen).not.toContain('session.status.get');
    expect(maxConcurrent).toBe(2);
  });
});

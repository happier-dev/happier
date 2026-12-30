import { expect, it } from 'vitest';
import { createInMemoryAccountCollection } from '@happier-dev/plugin-sdk/collections';
import type { HttpRequest } from '@happier-dev/plugin-sdk/http';
import { createPluginTestkit } from '@happier-dev/plugin-sdk/testing';
import { manifest, plugin } from '@happier-dev/plugins-social/manifest';
import { scheduledPosts, SOCIAL_ACTIONS } from '@happier-dev/plugins-social/scheduled-posts';
import { buildQualifiedPluginContributionKey } from '@happier-dev/protocol';
import { createHostActionOperationRuntime } from '@/daemon/actionOperations/createHostActionOperationRuntime';
import { executeContributedAction } from '@/plugins/runtime/invocation/actions/executeContributedAction';
import { createExternalActionRuntime } from './externalActionRuntime.testkit';

it('records each slow Social publish after the App stops waiting and joins a repeated request', async () => {
  const localId = SOCIAL_ACTIONS.publishOnComputer;
  const declaration = manifest.contributes.actions.find(action => action.id === localId)!;
  const did = 'did:plc:gamma';
  const blueHost = 'bsky.social';
  const origins = ['alpha.example', 'delta.example', blueHost];
  const accounts = origins.map(host => ({
    accountId: host === blueHost ? did : host,
    service: { pluginId: manifest.id, localId: host === blueHost ? 'bluesky' : 'mastodon' },
  }));
  const requests = new Map<string, number>();
  const allStarted = Promise.withResolvers<void>();
  const firstReceipt = Promise.withResolvers<'recorded' | 'storage aborted'>();
  const publishedAccounts: string[] = [];
  const replies = new Map(origins.map(origin => [origin, Promise.withResolvers<void>()]));
  const { collection } = createInMemoryAccountCollection({ definition: scheduledPosts, pluginId: manifest.id });
  const put = async (
    value: Parameters<typeof collection.put>[0],
    options: Parameters<typeof collection.put>[1] & { signal?: AbortSignal },
  ) => {
    if (options.signal?.aborted) {
      firstReceipt.resolve('storage aborted');
      options.signal.throwIfAborted();
    }
    const row = await collection.put(value, options);
    const stored = scheduledPosts.schema.parse(row.value);
    expect(stored.outcome).toMatchObject({ status: 'published' });
    publishedAccounts.push(stored.account.accountId);
    firstReceipt.resolve('recorded');
    return row;
  };
  const pluginHost = await createPluginTestkit({ manifest, module: plugin, services: {
    storage: { account: { collection: () => ({ ...collection, put }) } },
    connectedAccounts: {
      async materialize(_purpose: string, _request: unknown, options?: { expectedAccount?: { accountId: string } }) {
        const accountId = options?.expectedAccount?.accountId;
        if (!accountId) throw new Error('Expected an exact account');
        return { kind: 'environment', env: { HAPPIER_SOCIAL_GRANT: JSON.stringify(accountId === did ? {
          serviceUrl: 'https://' + blueHost,
          session: { did, handle: 'gamma.bsky.social', accessJwt: 'access', refreshJwt: 'refresh' },
        } : {
          origin: 'https://' + accountId, token: 'access', scopes: [],
          identity: { id: accountId, handle: 'fixture', displayName: 'Fixture', profileUrl: 'https://' + accountId + '/@fixture' },
        }) } };
      },
    },
    http: {
      async request(request: HttpRequest) {
        const host = new URL(request.url).hostname;
        requests.set(host, (requests.get(host) ?? 0) + 1);
        if (requests.size === origins.length) allStarted.resolve();
        // Let the fixtures finish even after the caller disconnects, as a remote provider can.
        await replies.get(host)!.promise;
        const body = host === blueHost ? { uri: `at://${did}/app.bsky.feed.post/1`, cid: 'cid' }
          : { id: '1', url: `https://${host}/@fixture/1` };
        return { status: 200, finalUrl: request.url, headers: {}, body: Buffer.from(JSON.stringify(body)) };
      },
    },
  } as NonNullable<Parameters<typeof createPluginTestkit>[0]['services']> });
  const runtime = createExternalActionRuntime('global', manifest.id, undefined, undefined, undefined, undefined, undefined,
    'writesRemote', undefined, {
      localId, surfaces: ['plugin'], inputSchema: declaration.inputSchema, operation: declaration.operation,
      placementBindings: declaration.placementBindings, confirmationWhen: declaration.confirmationWhen,
      run: (input, context) => pluginHost.invokeAction(localId, input, { surface: 'plugin', signal: context.signal }),
    });
  const accountId = 'account';
  const machineId = 'machine';
  const host = createHostActionOperationRuntime({ machineId, serverId: 'home', resolveAccountId: async () => accountId });
  const actionId = buildQualifiedPluginContributionKey({ pluginId: manifest.id, localId });
  const requestId = 'social-publish-from-app';
  const input = { targets: accounts.map(account => ({ account, parts: [{ text: 'Slow fixture post' }] })) };
  const invoke = (signal?: AbortSignal) => executeContributedAction({
    runtimeRegistry: runtime, actionId, input,
    approvalContext: { surface: 'plugin', authority: 'present_user', actionCaller: { kind: 'host' },
      runtimeAccountId: accountId, serverId: 'home', actionRequestId: requestId },
    context: { surface: 'plugin', invocationSurface: 'plugin', signal, operationRequestId: requestId,
      observePluginExecution: host.observePluginExecution },
  });
  const app = new AbortController();
  const first = invoke(app.signal);
  let replay: ReturnType<typeof invoke> | undefined;
  try {
    expect(await Promise.race([allStarted.promise.then(() => 'started'), first])).toBe('started');
    const appWait = Promise.race([first, new Promise(resolve => app.signal.addEventListener('abort', () => resolve('disconnected'), { once: true }))]);
    app.abort();
    expect(await appWait).toBe('disconnected');
    replies.get(origins[0]!)!.resolve();
    expect(await Promise.race([firstReceipt.promise, first])).toBe('recorded');
    expect(publishedAccounts).toEqual([accounts[0]!.accountId]);
    const targetResults = accounts.map(account => ({ account, outcome: { status: 'published' } }));
    replay = invoke();
    for (const reply of replies.values()) reply.resolve();
    await expect(first).resolves.toMatchObject({ matched: true, result: { ok: true, result: { targets: targetResults } } });
    await expect(replay).resolves.toEqual(await first);
    expect(publishedAccounts.sort()).toEqual(accounts.map(account => account.accountId).sort());
    expect([...requests.entries()].sort()).toEqual(origins.slice().sort().map(host => [host, 1]));
  } finally {
    for (const reply of replies.values()) reply.resolve();
    await Promise.allSettled([first, replay]);
    await Promise.all([pluginHost.dispose(), runtime.dispose()]);
  }
});

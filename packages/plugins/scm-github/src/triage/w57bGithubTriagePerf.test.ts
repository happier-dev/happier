import { describe, expect, it } from 'vitest';
import { createTriageSourceV1Fixture } from '@happier-dev/triage-protocol/testing/v1';
import type { PluginInvocationContext } from '@happier-dev/plugin-sdk';
import type { ActionsService } from '@happier-dev/plugin-sdk/actions';
import { GITHUB_CONNECTED_ACCOUNT_PURPOSE, GITHUB_PLUGIN_ID } from '../observations/githubProviderContracts.js';
import { encodeGithubTriageConfiguration } from './configuration.js';
import { GITHUB_PULL_REQUEST_RESPONSE, GITHUB_FIXTURE_REPOSITORY_ID } from './__fixtures__/githubResponses.js';
import { createStubGithubTransport, GITHUB_TEST_ACCOUNT } from './testkit/githubTriage.test-support.js';
import { readGithubAttention } from './attention.js';
import { linkGithubTriageSession } from './sessionRelations.js';

function configuredInstance() {
  const fixture = createTriageSourceV1Fixture();
  const token = encodeGithubTriageConfiguration({ v: 1, scope: { kind: 'account' } });
  if (token === null) throw new Error('Valid fixture configuration');
  return {
    ...fixture.configuredInstance,
    instance: { ...fixture.configuredInstance.instance, source: { pluginId: GITHUB_PLUGIN_ID, localId: 'github-forge' } },
    binding: { purpose: GITHUB_CONNECTED_ACCOUNT_PURPOSE, account: GITHUB_TEST_ACCOUNT },
    configuration: { v: 1 as const, token },
  };
}

describe('W57-B GitHub triage attention & sessionRelations cost contracts', () => {
  it('deduplicates repeated PR notifications and overlaps PR fetches with bounded concurrency 4', async () => {
    const instance = configuredInstance();
    // 8 notification rows referencing 6 distinct PRs (101 and 102 duplicated).
    const prNumbers = [101, 102, 103, 104, 105, 106, 101, 102];
    let inFlight = 0;
    let maxInFlight = 0;
    let prGets = 0;

    const transport = createStubGithubTransport({
      respond: async (request) => {
        const url = new URL(request.url);
        if (url.pathname === '/notifications') {
          return {
            status: 200,
            headers: { 'last-modified': 'Fri, 30 Oct 2026 19:00:00 GMT' },
            body: prNumbers.map((num) => ({
              reason: 'review_requested',
              repository: { id: GITHUB_FIXTURE_REPOSITORY_ID },
              subject: { type: 'PullRequest', url: `https://api.github.com/repos/octo-org/example-app/pulls/${num}` },
            })),
          };
        }
        const match = /^\/repos\/octo-org\/example-app\/pulls\/(\d+)$/.exec(url.pathname);
        if (match) {
          prGets += 1;
          inFlight += 1;
          maxInFlight = Math.max(maxInFlight, inFlight);
          await new Promise((r) => setTimeout(r, 25));
          inFlight -= 1;
          return {
            status: 200,
            body: { ...GITHUB_PULL_REQUEST_RESPONSE, number: Number(match[1]), title: `PR #${match[1]}` },
          };
        }
        return undefined;
      },
    });

    const result = await readGithubAttention({ v: 1, instance }, transport.context);
    expect(result.kind).toBe('page');
    if (result.kind !== 'page') throw new Error('expected page');
    expect(result.items.map((item) => item.localRef.entryId)).toEqual(prNumbers.map(String));
    // Cost contract: deduplicated to 6 unique PR GETs (not 8) and overlapped with concurrency 4 (not 1).
    expect(prGets).toBe(6);
    expect(maxInFlight).toBe(4);
  });

  it('batches multi-binding PR unlink into 1 Channels action call instead of N sequential calls', async () => {
    const source = createTriageSourceV1Fixture().configuredInstance;
    const token = encodeGithubTriageConfiguration({ v: 1, selection: { kind: 'selected', unitIds: ['octo-org/example-app'] } });
    if (token === null) throw new Error('Invalid fixture');
    const instance = {
      ...source,
      instance: { ...source.instance, source: { pluginId: 'happier.scm.forge.github', localId: 'github-forge' } },
      binding: { purpose: 'github-connected-account', account: GITHUB_TEST_ACCOUNT },
      localInstanceKey: 'github.com',
      configuration: { v: 1 as const, token },
    };
    const unlinkCalls: unknown[] = [];
    const links = Array.from({ length: 5 }, (_, i) => ({
      sessionId: 'session-1',
      bindingId: `binding-${i + 1}`,
      revision: i + 1,
      pullRequest: { repository: 'octo-org/example-app', number: 12 },
      repositoryId: '4210',
      linkedAtMs: 42,
    }));
    const transport = createStubGithubTransport({ respond: () => undefined });
    const actions = {
      async execute(_action: unknown, input: { kind: string }) {
        if (input.kind === 'readRelations') return { kind: 'relations', links };
        if (input.kind === 'unlink') {
          unlinkCalls.push(input);
          return { kind: 'removed' };
        }
        throw new Error(`unexpected action ${input.kind}`);
      },
    } as unknown as ActionsService;
    const context: PluginInvocationContext = { ...transport.context, services: { ...transport.context.services, actions } };

    const res = await linkGithubTriageSession({
      v: 1,
      instance,
      localRef: { kindId: 'pull-request', collisionScope: 'github:4210', entryId: '12' },
      sessionId: 'session-1',
      linked: false,
    }, context);

    expect(res).toEqual({ status: 'unlinked' });
    expect(unlinkCalls).toHaveLength(1);
    expect(unlinkCalls[0]).toEqual({
      kind: 'unlink',
      sessionId: 'session-1',
      bindings: links.map((l) => ({ bindingId: l.bindingId, expectedRevision: l.revision })),
    });
  });
});

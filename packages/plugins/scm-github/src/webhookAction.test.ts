import { describe, expect, it, vi } from 'vitest';
import {
  CONVERSATION_CORE_PLUGIN_ID_V1,
  CONVERSATION_CORE_PROVIDER_ACTION_IDS_V1,
  conversationConnectionWebhookSourceInstanceIdV1,
} from '@happier-dev/channels-protocol/v1';

import { activate } from './activate.js';
import { PLUGIN_MANIFEST } from './manifest.js';
import {
  createGithubWebhookActionHandlerV1,
  type GithubWebhookActionHandlerV1,
} from './webhookAction.js';

const GITHUB_WEBHOOK_ACTION_ID = 'github/accept-webhook';

async function disposeActivation(cleanup: Awaited<ReturnType<typeof activate>>): Promise<void> {
  if (typeof cleanup === 'function') await cleanup();
}

const rawBody = new TextEncoder().encode(JSON.stringify({
  ref: 'refs/heads/main',
  before: 'a',
  after: 'b',
  head_commit: { timestamp: '2026-08-10T12:01:02Z' },
  repository: { id: 77, full_name: 'acme/widgets' },
  sender: { id: 99, login: 'octocat', type: 'User' },
}));

const issueCommentRawBody = new TextEncoder().encode(JSON.stringify({
  action: 'created',
  repository: { id: 77, full_name: 'acme/widgets' },
  issue: { id: 300, number: 12 },
  comment: {
    id: 444,
    body: 'Please investigate this failure.',
    created_at: '2026-08-10T12:00:00Z',
    updated_at: '2026-08-10T12:00:00Z',
    user: { id: 99, login: 'octocat', type: 'User' },
  },
}));

const input = {
  v: 1 as const,
  endpoint: {
    webhookContribution: { pluginId: 'happier.scm.forge.github', localId: 'github-events' },
    sourceInstanceId: 'github-source-1',
  },
  delivery: {
    deliveryId: 'delivery-1',
    attempt: 1,
    replay: 0,
    receivedAtMs: 1,
    providerDeliveryId: 'github-delivery-1',
  },
  request: {
    contentType: 'application/json',
    headers: [{ name: 'x-github-event' as const, value: 'push' }],
    rawBodyBytes: rawBody.byteLength,
    rawBodyBase64: Buffer.from(rawBody).toString('base64'),
  },
  verified: { verifier: 'github_hmac_sha256_v1' as const, eventType: 'push' },
};

const issueCommentInput = {
  ...input,
  request: {
    ...input.request,
    headers: [{ name: 'x-github-event' as const, value: 'issue_comment' }],
    rawBodyBytes: issueCommentRawBody.byteLength,
    rawBodyBase64: Buffer.from(issueCommentRawBody).toString('base64'),
  },
  verified: { verifier: 'github_hmac_sha256_v1' as const, eventType: 'issue_comment' },
};

describe('GitHub webhook Action', () => {
  it('admits two opened pull requests with their own review subjects', async () => {
    const admissions: unknown[] = [];
    const lifecycleRef = { pluginId: 'happier.scm.forge.github', localId: 'automation/pull-request-lifecycle-v1' };
    const openedRef = { pluginId: 'happier.scm.forge.github', localId: 'automation/pull-request-opened-v1' };
    const execute = vi.fn(async (actionId: string, value: unknown) => {
      if (actionId === 'automation.event.sources.list') return { kind: 'page', revision: '7', nextCursor: null,
        definitions: [{ ...sourceDefinition('automation-1', 'github:repository:77'), eventRef: openedRef },
          { ...sourceDefinition('automation-2', 'github:repository:77'), eventRef: lifecycleRef }] };
      if (actionId === 'automation.event.admit') { admissions.push(value); return { results: [{ kind: 'admitted', runId: 'run-1', checkpointSafe: true }] }; }
      if (actionId === 'automation.event.source.status.report') return {};
      throw new Error(`unexpected Action ${actionId}`);
    });
    const handler = createGithubWebhookActionHandlerV1();
    const deliver = (number: number) => {
      const body = Buffer.from(JSON.stringify({ action: 'opened', repository: { id: 77, full_name: 'acme/widgets' },
        pull_request: { id: 455 + number, number, title: 'Preview', created_at: '2026-08-10T12:04:05Z',
          labels: [{ name: 'agent-ok' }], assignees: [{ login: 'octocat' }],
          user: { id: 99, login: 'octocat', type: 'User' },
          head: { sha: 'a'.repeat(40), ref: 'preview', repo: { id: 77, full_name: 'acme/widgets' } },
          base: { ref: 'main', repo: { id: 77, full_name: 'acme/widgets' } } } }));
      return handler({ ...input, delivery: { ...input.delivery, providerDeliveryId: `pr-${number}` },
        request: { ...input.request, headers: [{ name: 'x-github-event', value: 'pull_request' }], rawBodyBytes: body.byteLength, rawBodyBase64: body.toString('base64') },
        verified: { verifier: 'github_hmac_sha256_v1', eventType: 'pull_request' },
      }, contextWithActions(execute));
    };
    for (const number of [33, 34]) {
      await expect(deliver(number)).resolves.toEqual({ kind: 'settled', disposition: 'accepted' });
    }
    expect(admissions).toMatchObject([33, 34].flatMap(number => {
      const reviewTarget = { entryRef: { source: { pluginId: PLUGIN_MANIFEST.id },
        kindId: 'pull-request', collisionScope: 'github:77', entryId: String(number) } };
      return [
        { eventRef: openedRef, payload: { pullRequest: { number, labels: ['agent-ok'], assignees: ['octocat'] }, reviewTarget } },
        { eventRef: lifecycleRef, payload: { pullRequest: { number, headSha: 'a'.repeat(40), action: 'opened' }, reviewTarget } },
      ];
    }));
    expect(execute.mock.calls.filter(([actionId]) => actionId === 'automation.event.sources.list')).toHaveLength(2);
  });

  it.each([true, false])('settles a replay conflict only when the synchronize identifies both commits (%s)', async hasBefore => {
    const lifecycleRef = { pluginId: 'happier.scm.forge.github', localId: 'automation/pull-request-lifecycle-v1' };
    const repository = { id: 77, full_name: 'acme/widgets' };
    const head = 'b'.repeat(40);
    const body = Buffer.from(JSON.stringify({
      action: 'synchronize', repository, ...(hasBefore ? { before: 'a'.repeat(40), after: head } : {}),
      pull_request: { id: 455, number: 33, updated_at: '2026-08-10T12:04:05Z',
        user: { id: 99, login: 'octocat', type: 'User' },
        head: { sha: head, ref: 'branch', repo: repository }, base: { ref: 'main', repo: repository } },
    }));
    const execute = vi.fn(async (actionId: string) => {
      if (actionId === 'automation.event.sources.list') return { kind: 'page', revision: '7', nextCursor: null,
        definitions: [{ ...sourceDefinition('automation-1', 'github:repository:77'), eventRef: lifecycleRef }] };
      if (actionId === 'automation.event.admit') return { results: [
        { kind: 'blocked', reason: 'occurrenceConflict', checkpointSafe: false },
      ] };
      if (actionId === 'automation.event.source.status.report') return {};
      throw new Error(`unexpected Action ${actionId}`);
    });
    const handler = createGithubWebhookActionHandlerV1();
    await expect(handler({ ...input,
      request: { ...input.request, headers: [{ name: 'x-github-event', value: 'pull_request' }],
        rawBodyBytes: body.byteLength, rawBodyBase64: body.toString('base64') },
      verified: { verifier: 'github_hmac_sha256_v1', eventType: 'pull_request' },
    }, contextWithActions(execute))).resolves.toMatchObject({ kind: hasBefore ? 'settled' : 'retry' });
  });

  it('admits only the issue label addition and preserves the provider delivery identity on redelivery', async () => {
    const admissions: unknown[] = [];
    const issueOpenedRef = { pluginId: PLUGIN_MANIFEST.id, localId: 'automation/issue-opened-v1' };
    const issueLabeledRef = { pluginId: PLUGIN_MANIFEST.id, localId: 'automation/issue-labeled-v1' };
    const execute = vi.fn(async (actionId: string, value: unknown) => {
      if (actionId === 'automation.event.sources.list') return { kind: 'page', revision: '7', nextCursor: null,
        definitions: [{ ...sourceDefinition('automation-1', 'github:repository:77'), eventRef: issueOpenedRef },
          { ...sourceDefinition('automation-2', 'github:repository:77'), eventRef: issueLabeledRef }] };
      if (actionId === 'automation.event.admit') { admissions.push(value); return { results: [{ kind: 'admitted', runId: 'run-1', checkpointSafe: true }] }; }
      if (actionId === 'automation.event.source.status.report') return {};
      throw new Error(`unexpected Action ${actionId}`);
    });
    const handler = createGithubWebhookActionHandlerV1();
    const deliver = (action: 'labeled' | 'unlabeled', providerDeliveryId: string) => {
      const body = Buffer.from(JSON.stringify({ action, repository: { id: 77, full_name: 'acme/widgets' },
        label: { name: 'agent-ok' }, issue: {
          id: 455, number: 33, title: 'Queue for an agent', created_at: '2026-08-10T12:03:05Z', updated_at: '2026-08-10T12:04:05Z',
          labels: [{ name: 'bug' }, ...(action === 'labeled' ? [{ name: 'agent-ok' }] : [])], assignees: [{ login: 'octocat' }],
        } }));
      return handler({ ...input,
        delivery: { ...input.delivery, providerDeliveryId },
        request: { ...input.request, headers: [{ name: 'x-github-event', value: 'issues' }], rawBodyBytes: body.byteLength, rawBodyBase64: body.toString('base64') },
        verified: { verifier: 'github_hmac_sha256_v1', eventType: 'issues' },
      }, contextWithActions(execute));
    };

    expect(await deliver('labeled', 'first-addition')).toEqual({ kind: 'settled', disposition: 'accepted' });
    expect(await deliver('labeled', 'first-addition')).toEqual({ kind: 'settled', disposition: 'accepted' });
    expect(await deliver('unlabeled', 'removed')).toEqual({ kind: 'settled', disposition: 'ignored' });
    expect(await deliver('labeled', 'second-addition')).toEqual({ kind: 'settled', disposition: 'accepted' });
    expect(admissions).toMatchObject(['first-addition', 'first-addition', 'second-addition'].map(providerDeliveryId => ({
      eventRef: issueLabeledRef,
      occurrenceId: `github:repository:77:delivery:${providerDeliveryId}`,
      occurredAt: Date.parse('2026-08-10T12:04:05Z'),
      definitions: [{ automationId: 'automation-2' }],
      payload: { label: 'agent-ok', issue: { id: '455', labels: ['bug', 'agent-ok'], assignees: ['octocat'] } },
    })));
  });
  it('declares separate account and Home installation routes to the same webhook handler', async () => {
    expect(PLUGIN_MANIFEST.contributes.webhooks).toHaveLength(2);
    expect(PLUGIN_MANIFEST.contributes.webhooks).toEqual(expect.arrayContaining([expect.objectContaining({
      id: 'github-events',
      verifier: { kind: 'github_hmac_sha256_v1', routing: 'accountEndpoint' },
      handlerAction: { localId: GITHUB_WEBHOOK_ACTION_ID },
    }), expect.objectContaining({
      id: 'github-app-events',
      verifier: { kind: 'github_hmac_sha256_v1', routing: 'providerInstallation' },
      handlerAction: { localId: GITHUB_WEBHOOK_ACTION_ID },
    })]));
    const declaredAction = (PLUGIN_MANIFEST.contributes.actions ?? []).find(
      (action) => action.id === GITHUB_WEBHOOK_ACTION_ID,
    );
    expect(declaredAction).toEqual(expect.objectContaining({
      id: GITHUB_WEBHOOK_ACTION_ID,
      inputSchema: expect.objectContaining({
        $schema: 'http://json-schema.org/draft-07/schema#',
        type: 'object',
        properties: expect.objectContaining({
          v: expect.objectContaining({ const: 1 }),
          endpoint: expect.objectContaining({ properties: expect.objectContaining({ webhookEndpointId: expect.any(Object) }) }),
        }),
        additionalProperties: false,
      }),
      resultSchema: expect.objectContaining({
        $schema: 'http://json-schema.org/draft-07/schema#',
        oneOf: expect.any(Array),
      }),
    }));
    const register = vi.fn();

    const cleanup = await activate({
      actions: { register },
      resources: { registerDynamicResource: vi.fn() },
      backgroundServices: { register: vi.fn() },
      connectedAccounts: { register: vi.fn() },
      scm: { registerHostingProvider: vi.fn() },
    } as never);

    try {
      expect(register).toHaveBeenCalledWith(
        GITHUB_WEBHOOK_ACTION_ID,
        expect.any(Function),
        undefined,
      );
    } finally {
      await disposeActivation(cleanup);
    }
  });

  it('re-reads the complete current source set for every delivery without retaining provider-local membership', async () => {
    const register = vi.fn();
    const cleanup = await activate({
      actions: { register },
      resources: { registerDynamicResource: vi.fn() },
      backgroundServices: { register: vi.fn() },
      connectedAccounts: { register: vi.fn() },
      scm: { registerHostingProvider: vi.fn() },
    } as never);
    try {
      const registered = register.mock.calls.find(([actionId]) => actionId === GITHUB_WEBHOOK_ACTION_ID);
      expect(registered).toBeDefined();
      const handler = registered?.[1] as GithubWebhookActionHandlerV1;
      const firstExecute = vi.fn(async (actionId: string) => {
        if (actionId === 'automation.event.sources.list') {
          return {
            kind: 'page' as const,
            revision: '7',
            definitions: [sourceDefinition('automation-1', 'github:repository:77')],
            nextCursor: null,
          };
        }
        if (actionId === 'automation.event.admit') {
          return { results: [{ kind: 'admitted' as const, runId: 'run-1', checkpointSafe: true as const }] };
        }
        throw new Error(`unexpected Action ${actionId}`);
      });
      const secondExecute = vi.fn(async (actionId: string, actionInput: unknown) => {
        if (actionId === 'automation.event.sources.list') {
          expect(actionInput).toEqual({
            transport: { kind: 'durablePush' },
            source: {
              eventRef: {
                pluginId: 'happier.scm.forge.github',
                localId: 'automation/repository-pushed-v1',
              },
              sourceContractVersion: 1,
              sourceInstanceId: 'github:repository:77',
            },
          });
          return {
            kind: 'page' as const,
            revision: '8',
            definitions: [sourceDefinition('automation-1', 'github:repository:77')],
            nextCursor: null,
          };
        }
        if (actionId === 'automation.event.admit') {
          return { results: [{ kind: 'rejoined' as const, runId: 'run-1', checkpointSafe: true as const }] };
        }
        throw new Error(`unexpected Action ${actionId}`);
      });

      await expect(handler(input, contextWithActions(firstExecute))).resolves.toEqual({
        kind: 'settled',
        disposition: 'accepted',
      });
      await expect(handler(input, contextWithActions(secondExecute))).resolves.toEqual({
        kind: 'settled',
        disposition: 'accepted',
      });
    } finally {
      await disposeActivation(cleanup);
    }
  });

  it('does not carry source membership across activated plugin generations', async () => {
    const firstRegister = vi.fn();
    const firstCleanup = await activate({
      actions: { register: firstRegister },
      resources: { registerDynamicResource: vi.fn() },
      backgroundServices: { register: vi.fn() },
      connectedAccounts: { register: vi.fn() },
      scm: { registerHostingProvider: vi.fn() },
    } as never);

    try {
      const firstHandler = (
        firstRegister.mock.calls.find(([actionId]) => actionId === GITHUB_WEBHOOK_ACTION_ID)?.[1]
      ) as GithubWebhookActionHandlerV1;
      await expect(firstHandler(input, contextWithActions(vi.fn(async (actionId: string) => {
        if (actionId === 'automation.event.sources.list') {
          return {
            kind: 'page' as const,
            revision: '7',
            definitions: [sourceDefinition('automation-1', 'github:repository:77')],
            nextCursor: null,
          };
        }
        if (actionId === 'automation.event.admit') {
          return { results: [{ kind: 'admitted' as const, runId: 'run-1', checkpointSafe: true as const }] };
        }
        throw new Error(`unexpected Action ${actionId}`);
      })))).resolves.toEqual({ kind: 'settled', disposition: 'accepted' });
    } finally {
      await disposeActivation(firstCleanup);
    }

    const secondRegister = vi.fn();
    const secondCleanup = await activate({
      actions: { register: secondRegister },
      resources: { registerDynamicResource: vi.fn() },
      backgroundServices: { register: vi.fn() },
      connectedAccounts: { register: vi.fn() },
      scm: { registerHostingProvider: vi.fn() },
    } as never);

    try {
      const secondHandler = (
        secondRegister.mock.calls.find(([actionId]) => actionId === GITHUB_WEBHOOK_ACTION_ID)?.[1]
      ) as GithubWebhookActionHandlerV1;
      const secondExecute = vi.fn(async (actionId: string, actionInput: unknown) => {
        if (actionId === 'automation.event.sources.list') {
          expect(actionInput).toEqual({
            transport: { kind: 'durablePush' },
            source: {
              eventRef: {
                pluginId: 'happier.scm.forge.github',
                localId: 'automation/repository-pushed-v1',
              },
              sourceContractVersion: 1,
              sourceInstanceId: 'github:repository:77',
            },
          });
          return {
            kind: 'page' as const,
            revision: '8',
            definitions: [sourceDefinition('automation-1', 'github:repository:77')],
            nextCursor: null,
          };
        }
        if (actionId === 'automation.event.admit') {
          return { results: [{ kind: 'admitted' as const, runId: 'run-2', checkpointSafe: true as const }] };
        }
        throw new Error(`unexpected Action ${actionId}`);
      });

      await expect(secondHandler(input, contextWithActions(secondExecute))).resolves.toEqual({
        kind: 'settled',
        disposition: 'accepted',
      });
    } finally {
      await disposeActivation(secondCleanup);
    }
  });

  it('reads every current durable-push source page and fans one normalized delivery into the canonical admission owner', async () => {
    const execute = vi.fn(async (actionId: string, actionInput: unknown) => {
      if (actionId === 'automation.event.sources.list') {
        const input = actionInput as Readonly<{ cursor?: string }>;
        return input.cursor === undefined
          ? {
            kind: 'page' as const,
            revision: '7',
            definitions: [sourceDefinition('automation-1', 'github:repository:77')],
            nextCursor: 'page-2',
          }
          : {
            kind: 'page' as const,
            revision: '7',
            definitions: [
              sourceDefinition('automation-2', 'github:repository:77'),
              sourceDefinition('automation-ignored', 'github:repository:88'),
            ],
            nextCursor: null,
          };
      }
      if (actionId === 'automation.event.admit') {
        return {
          results: [
            { kind: 'admitted' as const, runId: 'run-1', checkpointSafe: true as const },
            { kind: 'rejoined' as const, runId: 'run-2', checkpointSafe: true as const },
          ],
        };
      }
      throw new Error(`unexpected Action ${actionId}`);
    });
    const handler = createGithubWebhookActionHandlerV1();

    await expect(handler(input, contextWithActions(execute))).resolves.toEqual({
      kind: 'settled',
      disposition: 'accepted',
    });
    expect(execute).toHaveBeenNthCalledWith(1, 'automation.event.sources.list', {
      transport: { kind: 'durablePush' },
      source: {
        eventRef: {
          pluginId: 'happier.scm.forge.github',
          localId: 'automation/repository-pushed-v1',
        },
        sourceContractVersion: 1,
        sourceInstanceId: 'github:repository:77',
      },
    }, { signal: expect.any(AbortSignal) });
    expect(execute).toHaveBeenNthCalledWith(2, 'automation.event.sources.list', {
      transport: { kind: 'durablePush' },
      source: {
        eventRef: {
          pluginId: 'happier.scm.forge.github',
          localId: 'automation/repository-pushed-v1',
        },
        sourceContractVersion: 1,
        sourceInstanceId: 'github:repository:77',
      },
      cursor: 'page-2',
    }, { signal: expect.any(AbortSignal) });
    expect(execute).toHaveBeenNthCalledWith(3, 'automation.event.admit', {
      eventRef: {
        pluginId: 'happier.scm.forge.github',
        localId: 'automation/repository-pushed-v1',
      },
      occurrenceId: 'github:repository:77:delivery:github-delivery-1',
      occurredAt: 1,
      observationReceivedAt: 1,
      payload: {
        repository: { repositoryId: '77', nameWithOwner: 'acme/widgets' },
        ref: 'refs/heads/main',
        before: 'a',
        after: 'b',
      },
      definitions: [
        definitionSelector('automation-1'),
        definitionSelector('automation-2'),
      ],
    }, { signal: expect.any(AbortSignal) });
  });

  it('uses a revision-confirmed endpoint-local lookup and retries instead of settling when any admission is unsafe', async () => {
    const execute = vi.fn(async (actionId: string) => {
      if (actionId === 'automation.event.sources.list') {
        return {
          kind: 'page' as const,
          revision: '7',
          definitions: [sourceDefinition('automation-1', 'github:repository:77')],
          nextCursor: null,
        };
      }
      if (actionId === 'automation.event.admit') {
        return {
          results: [{ kind: 'blocked' as const, reason: 'temporarilyUnavailable' as const, checkpointSafe: false as const }],
        };
      }
      throw new Error(`unexpected Action ${actionId}`);
    });
    const context = contextWithActions(execute);
    const handler = createGithubWebhookActionHandlerV1();

    await expect(handler(input, context)).resolves.toEqual({
      kind: 'retry',
      code: 'github.automation-unavailable',
    });
    execute.mockClear();

    await expect(handler(input, context)).resolves.toEqual({
      kind: 'retry',
      code: 'github.automation-unavailable',
    });
    expect(execute).toHaveBeenNthCalledWith(1, 'automation.event.sources.list', {
      transport: { kind: 'durablePush' },
      source: {
        eventRef: {
          pluginId: 'happier.scm.forge.github',
          localId: 'automation/repository-pushed-v1',
        },
        sourceContractVersion: 1,
        sourceInstanceId: 'github:repository:77',
      },
    }, { signal: expect.any(AbortSignal) });
  });

  it('returns a generic retry without admitting or retaining members when the authoritative source lookup fails', async () => {
    const execute = vi.fn(async (actionId: string) => {
      if (actionId === 'automation.event.sources.list') throw new Error('source_unavailable');
      throw new Error(`unexpected Action ${actionId}`);
    });

    await expect(createGithubWebhookActionHandlerV1()(input, contextWithActions(execute))).resolves.toEqual({
      kind: 'retry',
      code: 'github.automation-unavailable',
    });
    expect(execute).toHaveBeenCalledTimes(1);
    expect(execute).toHaveBeenCalledWith('automation.event.sources.list', {
      transport: { kind: 'durablePush' },
      source: {
        eventRef: {
          pluginId: 'happier.scm.forge.github',
          localId: 'automation/repository-pushed-v1',
        },
        sourceContractVersion: 1,
        sourceInstanceId: 'github:repository:77',
      },
    }, { signal: expect.any(AbortSignal) });
  });

  it('passes every current source page to one complete semantic admission', async () => {
    const firstPage = ['automation-001', 'automation-002'].map((automationId) => sourceDefinition(
      automationId,
      'github:repository:77',
    ));
    const finalPage = [sourceDefinition('automation-003', 'github:repository:77')];
    const execute = vi.fn(async (actionId: string, actionInput: unknown) => {
      if (actionId === 'automation.event.sources.list') {
        const listInput = actionInput as Readonly<{ cursor?: string }>;
        return listInput.cursor === undefined
          ? { kind: 'page' as const, revision: '7', definitions: firstPage, nextCursor: 'page-2' }
          : { kind: 'page' as const, revision: '7', definitions: finalPage, nextCursor: null };
      }
      if (actionId === 'automation.event.admit') {
        const admission = actionInput as Readonly<{ definitions: readonly unknown[] }>;
        return {
          results: admission.definitions.map((_, index) => ({
            kind: 'admitted' as const,
            runId: `run-${index}`,
            checkpointSafe: true as const,
          })),
        };
      }
      throw new Error(`unexpected Action ${actionId}`);
    });
    const handler = createGithubWebhookActionHandlerV1();

    await expect(handler(input, contextWithActions(execute))).resolves.toEqual({
      kind: 'settled',
      disposition: 'accepted',
    });
    const admissions = execute.mock.calls.filter(([actionId]) => actionId === 'automation.event.admit');
    expect(admissions).toHaveLength(1);
    expect((admissions[0]![1] as Readonly<{ definitions: readonly unknown[] }>).definitions).toHaveLength(3);
  });

  it('exhausts an opaque durable-push cursor chain beyond the former page ceiling before admitting the full source set', async () => {
    const definitions = Array.from({ length: 21 }, (_, index) => sourceDefinition(
      `automation-${String(index + 1).padStart(3, '0')}`,
      'github:repository:77',
    ));
    const sourceListInputs: unknown[] = [];
    const execute = vi.fn(async (actionId: string, actionInput: unknown) => {
      if (actionId === 'automation.event.sources.list') {
        sourceListInputs.push(actionInput);
        const pageIndex = sourceListInputs.length - 1;
        return {
          kind: 'page' as const,
          revision: '7',
          definitions: [definitions[pageIndex]!],
          nextCursor: pageIndex === definitions.length - 1 ? null : `page-${pageIndex + 1}`,
        };
      }
      if (actionId === 'automation.event.admit') {
        const admission = actionInput as Readonly<{ definitions: readonly unknown[] }>;
        return {
          results: admission.definitions.map((_, index) => ({
            kind: 'admitted' as const,
            runId: `run-${index}`,
            checkpointSafe: true as const,
          })),
        };
      }
      throw new Error(`unexpected Action ${actionId}`);
    });

    await expect(createGithubWebhookActionHandlerV1()(input, contextWithActions(execute))).resolves.toEqual({
      kind: 'settled',
      disposition: 'accepted',
    });

    const expectedSource = {
      eventRef: {
        pluginId: 'happier.scm.forge.github',
        localId: 'automation/repository-pushed-v1',
      },
      sourceContractVersion: 1,
      sourceInstanceId: 'github:repository:77',
    };
    expect(sourceListInputs).toEqual(definitions.map((_, index) => (
      index === 0
        ? { transport: { kind: 'durablePush' }, source: expectedSource }
        : { transport: { kind: 'durablePush' }, source: expectedSource, cursor: `page-${index}` }
    )));
    const admissions = execute.mock.calls.filter(([actionId]) => actionId === 'automation.event.admit');
    expect(admissions).toHaveLength(1);
    expect((admissions[0]![1] as Readonly<{ definitions: readonly unknown[] }>).definitions).toHaveLength(
      definitions.length,
    );
  });

  it('retries an empty continuation page instead of acknowledging from a partial current-source scan', async () => {
    const execute = vi.fn(async (actionId: string) => {
      if (actionId !== 'automation.event.sources.list') throw new Error(`unexpected Action ${actionId}`);
      return {
        kind: 'page' as const,
        revision: '7',
        definitions: [],
        nextCursor: 'page-2',
      };
    });

    await expect(createGithubWebhookActionHandlerV1()(input, contextWithActions(execute))).resolves.toEqual({
      kind: 'retry',
      code: 'github.automation-unavailable',
    });
    expect(execute).toHaveBeenCalledOnce();
  });

  it('retries the delivery when one result in the complete semantic admission is checkpoint-unsafe', async () => {
    const firstPage = ['automation-001', 'automation-002'].map((automationId) => sourceDefinition(
      automationId,
      'github:repository:77',
    ));
    const finalPage = [sourceDefinition('automation-003', 'github:repository:77')];
    const execute = vi.fn(async (actionId: string, actionInput: unknown) => {
      if (actionId === 'automation.event.sources.list') {
        const listInput = actionInput as Readonly<{ cursor?: string }>;
        return listInput.cursor === undefined
          ? { kind: 'page' as const, revision: '7', definitions: firstPage, nextCursor: 'page-2' }
          : { kind: 'page' as const, revision: '7', definitions: finalPage, nextCursor: null };
      }
      if (actionId === 'automation.event.admit') {
        const admission = actionInput as Readonly<{ definitions: readonly unknown[] }>;
        return {
          results: admission.definitions.map((_, index) => (
            index === 0
              ? {
              kind: 'blocked' as const,
              reason: 'temporarilyUnavailable' as const,
              checkpointSafe: false as const,
              }
              : {
              kind: 'admitted' as const,
              runId: `run-safe-${index}`,
              checkpointSafe: true as const,
              }
          )),
        };
      }
      throw new Error(`unexpected Action ${actionId}`);
    });

    await expect(createGithubWebhookActionHandlerV1()(input, contextWithActions(execute))).resolves.toEqual({
      kind: 'retry',
      code: 'github.automation-unavailable',
    });
    const admissions = execute.mock.calls.filter(([actionId]) => actionId === 'automation.event.admit');
    expect(admissions).toHaveLength(1);
    expect((admissions[0]![1] as Readonly<{ definitions: readonly unknown[] }>).definitions).toHaveLength(3);
  });

  it('does not settle an unmatched valid repository delivery until the host source-list has confirmed its current scope', async () => {
    const execute = vi.fn(async (actionId: string) => {
      if (actionId !== 'automation.event.sources.list') throw new Error(`unexpected Action ${actionId}`);
      return { kind: 'page' as const, revision: '7', definitions: [], nextCursor: null };
    });
    const handler = createGithubWebhookActionHandlerV1();

    await expect(handler(input, contextWithActions(execute))).resolves.toEqual({
      kind: 'settled',
      disposition: 'ignored',
    });
    expect(execute).toHaveBeenCalledOnce();
  });

  it('settles a delivery no consumer exists for instead of retrying it into a dead letter', async () => {
    const execute = vi.fn();
    const handler = createGithubWebhookActionHandlerV1();
    // An issue comment normalizes cleanly but reaches no Channels or Automation
    // owner. Retrying it would consume every attempt and then dead-letter, so
    // the handler settles it and invokes no feature Action at all.
    await expect(handler(issueCommentInput, contextWithActions(execute))).resolves.toEqual({
      kind: 'settled',
      disposition: 'ignored',
    });
    expect(execute).not.toHaveBeenCalled();
  });

  it('settles an issue-comment delivery the dormant parser would reject instead of dead-lettering it', async () => {
    const execute = vi.fn();
    const handler = createGithubWebhookActionHandlerV1();
    // `comment` carries no timestamps and no actor, so the dormant issue-comment
    // parser would throw and the handler's catch would dead-letter the delivery.
    // No route consumes that projection, and twelve retries followed by a dead
    // letter is the wrong answer for a delivery that settles as ignored.
    const unparsableComment = new TextEncoder().encode(JSON.stringify({
      action: 'created',
      repository: { id: 77, full_name: 'acme/widgets' },
      issue: { id: 300, number: 12 },
      comment: { id: 444 },
    }));

    await expect(handler({
      ...issueCommentInput,
      request: {
        ...issueCommentInput.request,
        rawBodyBytes: unparsableComment.byteLength,
        rawBodyBase64: Buffer.from(unparsableComment).toString('base64'),
      },
    }, contextWithActions(execute))).resolves.toEqual({
      kind: 'settled',
      disposition: 'ignored',
    });
    expect(execute).not.toHaveBeenCalled();
  });

  it('ingests an exact Team App issue comment and ignores the bot and another installation', async () => {
    const connectionId = 'github-channel';
    const webhookEndpointId = 'wh_ep_AAECAwQFBgcICQoLDA0ODw';
    const admissions: unknown[] = [];
    const execute = vi.fn(async (action: { pluginId: string; localId: string }, value: unknown) => {
      expect(action.pluginId).toBe(CONVERSATION_CORE_PLUGIN_ID_V1);
      if (action.localId === CONVERSATION_CORE_PROVIDER_ACTION_IDS_V1.connectionRead) {
        expect(value).toEqual({ connectionId, webhookEndpointId });
        return { [connectionId]: {
          v: 1, connectionId, enabled: true, deletionState: 'none', authorityEpoch: 5,
          requiresFullSharedMessageContent: true, providerConnectionKey: 'github:repository:77', providerConfigVersion: 1,
          providerConfig: { v: 1, githubAppInstallationId: '301',
            repository: { v: 1, repositoryId: '77', owner: 'acme', name: 'widgets', nameWithOwner: 'acme/widgets' },
            integrationPrincipal: { id: '98', label: 'channels-team[bot]' } },
          credentialRef: null,
        } };
      }
      expect(action.localId).toBe(CONVERSATION_CORE_PROVIDER_ACTION_IDS_V1.observationIngest);
      admissions.push(value);
    });
    const deliver = (installationId: number, user: { id: number; login: string; type: string }, repositoryId = 77) => {
      const body = JSON.parse(new TextDecoder().decode(issueCommentRawBody));
      body.repository.id = repositoryId;
      body.comment.user = user;
      body.installation = { id: installationId };
      const bytes = Buffer.from(JSON.stringify(body));
      return createGithubWebhookActionHandlerV1()({ ...issueCommentInput,
        endpoint: { ...input.endpoint, webhookEndpointId, sourceInstanceId: conversationConnectionWebhookSourceInstanceIdV1(connectionId) },
        request: { ...issueCommentInput.request, rawBodyBytes: bytes.length, rawBodyBase64: bytes.toString('base64') },
      }, contextWithActions(execute));
    };
    const human = { id: 99, login: 'octocat', type: 'User' };
    await expect(deliver(301, human)).resolves.toEqual({ kind: 'settled', disposition: 'accepted' });
    await expect(deliver(302, human)).resolves.toEqual({ kind: 'settled', disposition: 'ignored' });
    await expect(deliver(301, human, 78)).resolves.toEqual({ kind: 'settled', disposition: 'ignored' });
    await expect(deliver(301, { id: 98, login: 'channels-team[bot]', type: 'Bot' }))
      .resolves.toEqual({ kind: 'settled', disposition: 'ignored' });
    expect(admissions).toMatchObject([{ connectionId, authorityEpoch: 5, entry: { eventCandidate: null, observation: {
      kind: 'fullText', observation: {
        occurrenceId: 'github:repository:77:issue-comment:444', actor: { principalId: '99', isIntegrationSelf: false },
        message: { text: 'Please investigate this failure.' },
      },
    } } }]);
  });

  it('carries GitHub repository permission evidence into pull request comment admission', async () => {
    const connectionId = 'github-pr-channel';
    const webhookEndpointId = 'wh_ep_AAECAwQFBgcICQoLDA0ODw';
    const credentialRef = {
      accountId: 'repository-app',
      service: { pluginId: 'happier.scm.forge.github', localId: 'github-account' },
    };
    const snapshots = { [connectionId]: {
      v: 1, connectionId, enabled: true, deletionState: 'none', authorityEpoch: 5,
      requiresFullSharedMessageContent: true, providerConnectionKey: 'github:repository:77', providerConfigVersion: 1,
      providerConfig: { v: 1, githubAppInstallationId: '301',
        repository: { v: 1, repositoryId: '77', owner: 'acme', name: 'widgets', nameWithOwner: 'acme/widgets' },
        integrationPrincipal: { id: '98', label: 'channels-team[bot]' } },
      credentialRef,
    } };
    const admissions: unknown[] = [];
    let repositoryWriteAccess = false;
    const execute = vi.fn(async (action: { pluginId: string; localId: string }, value: unknown) => {
      if (action.localId === CONVERSATION_CORE_PROVIDER_ACTION_IDS_V1.connectionRead) return snapshots;
      if (action.localId === CONVERSATION_CORE_PROVIDER_ACTION_IDS_V1.observationIngest) {
        admissions.push(value);
        return;
      }
      expect(action.pluginId).toBe('happier.scm.forge.github');
      expect(value).toMatchObject({ connection: { credentialRef } });
      expect((value as { actor: { id: string } }).actor.id).not.toBe('102');
      return { repositoryWriteAccess };
    });
    const body = JSON.parse(new TextDecoder().decode(issueCommentRawBody));
    body.issue.pull_request = { url: 'https://api.github.com/repos/acme/widgets/pulls/4' };
    body.installation = { id: 301 };
    const bytes = Buffer.from(JSON.stringify(body));
    const delivery = { ...issueCommentInput,
      endpoint: { ...input.endpoint, webhookEndpointId, sourceInstanceId: conversationConnectionWebhookSourceInstanceIdV1(connectionId) },
      request: { ...issueCommentInput.request, rawBodyBytes: bytes.length, rawBodyBase64: bytes.toString('base64') },
    };
    const handler = createGithubWebhookActionHandlerV1();
    await expect(handler(delivery, contextWithActions(execute))).resolves.toMatchObject({ kind: 'settled', disposition: 'accepted' });
    repositoryWriteAccess = true;
    await expect(handler(delivery, contextWithActions(execute))).resolves.toMatchObject({ kind: 'settled', disposition: 'accepted' });
    expect(admissions).toMatchObject([false, true].map((writeAccess) => ({
      entry: { observation: { kind: 'fullText', observation: {
        scopedTriggerKind: 'prComment', actor: { principalId: '99', repositoryWriteAccess: writeAccess },
      } } },
    })));

    admissions.length = 0;
    const author = body.comment.user;
    const deliver = (action: 'created' | 'edited', minute: number, sender: unknown, user: unknown = author) => {
      const changed = Buffer.from(JSON.stringify({ ...body, action, sender,
        comment: { ...body.comment, user, body: `Text of minute ${minute}`, updated_at: action === 'created' ? body.comment.created_at : `2026-08-10T12:0${minute}:00Z` } }));
      return handler({ ...delivery,
        request: { ...delivery.request, rawBodyBytes: changed.length, rawBodyBase64: changed.toString('base64') } }, contextWithActions(execute));
    };
    const maintainer = { id: 102, login: 'maintainer', type: 'User' };
    const reviewBot = { id: 103, login: 'status[bot]', type: 'Bot' };
    await deliver('created', 0, author);
    await deliver('edited', 1, author);
    await deliver('edited', 1, author);
    await deliver('edited', 2, author);
    // The author isn't the one who said this, whether or not the comment was taken in before.
    await expect(deliver('edited', 3, maintainer)).resolves.toEqual({ kind: 'settled', disposition: 'ignored' });
    await expect(deliver('edited', 4, maintainer, { id: 98, login: 'channels-team[bot]', type: 'Bot' }))
      .resolves.toEqual({ kind: 'settled', disposition: 'ignored' });
    await deliver('edited', 5, reviewBot, reviewBot);
    const base = 'github:repository:77:issue-comment:444';
    expect(admissions.map(admission => {
      const { observation } = (admission as { entry: { observation: { observation: {
        occurrenceId: string; actor: { principalId: string }; message: { text: string } } } } }).entry.observation;
      return [observation.occurrenceId.replace(/:edit:.*/, ':edit'), observation.actor.principalId, observation.message.text];
    })).toEqual([
      [base, '99', 'Text of minute 0'],
      [`${base}:edit`, '99', 'Text of minute 1'],
      [`${base}:edit`, '99', 'Text of minute 1'],
      [`${base}:edit`, '99', 'Text of minute 2'],
      [base, '103', 'Text of minute 5'],
    ]);
    const occurrences = admissions.map(admission => (admission as { entry: { observation: { observation: { occurrenceId: string } } } })
      .entry.observation.observation.occurrenceId);
    expect(occurrences[1]).toBe(occurrences[2]);
    expect(occurrences[1]).not.toBe(occurrences[3]);
  });

  it('reports the canonical durable-push source health the pull twin already reports', async () => {
    const reports: unknown[] = [];
    const execute = vi.fn(async (actionId: string, actionInput: unknown) => {
      if (actionId === 'automation.event.sources.list') {
        return {
          kind: 'page' as const,
          revision: '7',
          definitions: [sourceDefinition('automation-1', 'github:repository:77')],
          nextCursor: null,
        };
      }
      if (actionId === 'automation.event.admit') {
        return { results: [{ kind: 'admitted' as const, runId: 'run-1', checkpointSafe: true as const }] };
      }
      if (actionId === 'automation.event.source.status.report') {
        reports.push(actionInput);
        return {};
      }
      throw new Error(`unexpected Action ${actionId}`);
    });
    const handler = createGithubWebhookActionHandlerV1();
    const context = contextWithActions(execute);

    await expect(handler(input, context)).resolves.toEqual({
      kind: 'settled',
      disposition: 'accepted',
    });
    expect(reports).toEqual([
      {
        kind: 'catalogReconciliation',
        scope: { kind: 'durablePush', webhookEndpointId: 'wh_ep_AAECAwQFBgcICQoLDA0ODw' },
        observedRevision: '7',
        adoptedRevision: '7',
        state: 'current',
        scanStartedAt: null,
        nextRetryAt: null,
      },
      {
        kind: 'source',
        ...definitionSelector('automation-1'),
        eventRef: {
          pluginId: 'happier.scm.forge.github',
          localId: 'automation/repository-pushed-v1',
        },
        state: 'observing',
        code: 'none',
        lastObservedAt: 1,
        lastDispositionAt: 1,
        nextRetryAt: null,
        observedDelta: 1,
        admittedDelta: 1,
        skippedDelta: 0,
      },
    ]);

    // Every delivery adopts one complete current scan; the provider retains no
    // source membership that could route a later delivery after an edit.
    reports.length = 0;
    await expect(handler(input, context)).resolves.toEqual({
      kind: 'settled',
      disposition: 'accepted',
    });
    expect(reports).toEqual([
      expect.objectContaining({ kind: 'catalogReconciliation', adoptedRevision: '7' }),
      expect.objectContaining({ kind: 'source', state: 'observing' }),
    ]);
  });

  it.each([
    [['noEnabledAssignment'], 'settled'],
    [['noEnabledAssignment', 'temporarilyUnavailable'], 'retry'],
  ] as const)('repeats a delivery only for Workflows that can start later (%s)', async (reasons, kind) => {
    const execute = vi.fn(async (actionId: string) => {
      if (actionId === 'automation.event.sources.list') {
        return { kind: 'page' as const, revision: '7', nextCursor: null,
          definitions: reasons.map((_, index) => sourceDefinition(`automation-${index}`, 'github:repository:77')) };
      }
      if (actionId === 'automation.event.admit') {
        return { results: reasons.map(reason => ({ kind: 'blocked' as const, reason, checkpointSafe: false as const })) };
      }
      if (actionId === 'automation.event.source.status.report') return {};
      throw new Error(`unexpected Action ${actionId}`);
    });
    await expect(createGithubWebhookActionHandlerV1()(input, contextWithActions(execute))).resolves.toMatchObject({ kind });
  });

  it('reports one missed event when the same delivery is replayed', async () => {
    const reports: unknown[] = [];
    let attempt = 0;
    const context = contextWithActions(vi.fn(async (actionId: string, value: unknown) => {
      if (actionId === 'automation.event.sources.list') {
        return { kind: 'page', revision: '7', definitions: [sourceDefinition('automation-1', 'github:repository:77')], nextCursor: null };
      }
      if (actionId === 'automation.event.admit') {
        return { results: [++attempt === 1
          ? { kind: 'blocked', reason: 'noEnabledAssignment', checkpointSafe: false }
          : { kind: 'skipped', reason: 'occurrenceRejected', checkpointSafe: true }] };
      }
      if (actionId === 'automation.event.source.status.report') {
        if ((value as { kind: string }).kind === 'source') reports.push(value);
        return {};
      }
      throw new Error(`unexpected Action ${actionId}`);
    }));
    const handler = createGithubWebhookActionHandlerV1();
    await expect(handler(input, context)).resolves.toMatchObject({ kind: 'settled', disposition: 'accepted' });
    await expect(handler({ ...input, delivery: { ...input.delivery, replay: 1 } }, context))
      .resolves.toMatchObject({ kind: 'settled', disposition: 'accepted' });
    expect(reports).toEqual([1, 0].map(delta => expect.objectContaining({
      kind: 'source', state: 'observing', code: 'none', lastDispositionAt: input.delivery.receivedAtMs,
      observedDelta: delta, admittedDelta: 0, skippedDelta: delta,
    })));
  });

  it('uses the canonical attention status when the admission the delivery needs is unavailable', async () => {
    const reports: unknown[] = [];
    let attempt = 0;
    const execute = vi.fn(async (actionId: string, actionInput: unknown) => {
      if (actionId === 'automation.event.sources.list') {
        return {
          kind: 'page' as const,
          revision: '7',
          definitions: [sourceDefinition('automation-1', 'github:repository:77')],
          nextCursor: null,
        };
      }
      if (actionId === 'automation.event.admit') {
        return {
          results: [++attempt === 1
            ? { kind: 'blocked', reason: 'temporarilyUnavailable', checkpointSafe: false }
            : { kind: 'admitted', runId: 'run-1', checkpointSafe: true }],
        };
      }
      if (actionId === 'automation.event.source.status.report') {
        reports.push(actionInput);
        return {};
      }
      throw new Error(`unexpected Action ${actionId}`);
    });
    const handler = createGithubWebhookActionHandlerV1();

    const context = contextWithActions(execute);
    await expect(handler(input, context)).resolves.toEqual({
      kind: 'retry',
      code: 'github.automation-unavailable',
    });
    expect(reports).toContainEqual(expect.objectContaining({
      kind: 'source',
      automationId: 'automation-1',
      state: 'attention',
      code: 'admissionUnavailable',
      // A retried delivery is re-observed, so the terminal counters stay put
      // rather than double counting the same occurrence on every attempt.
      observedDelta: 0,
      admittedDelta: 0,
      skippedDelta: 0,
    }));

    await expect(handler({ ...input, delivery: { ...input.delivery, attempt: 2 } }, context))
      .resolves.toMatchObject({ kind: 'settled', disposition: 'accepted' });
    expect(reports).toContainEqual(expect.objectContaining({
      kind: 'source', state: 'observing', code: 'none', observedDelta: 1, admittedDelta: 1,
    }));
  });

  it('maps admitted, rejoined, and skipped result positions to their exact trigger health counters', async () => {
    const reports: unknown[] = [];
    const execute = vi.fn(async (actionId: string, actionInput: unknown) => {
      if (actionId === 'automation.event.sources.list') {
        return {
          kind: 'page' as const,
          revision: '7',
          definitions: [
            sourceDefinition('automation-1', 'github:repository:77'),
            sourceDefinition('automation-2', 'github:repository:77'),
            sourceDefinition('automation-3', 'github:repository:77'),
          ],
          nextCursor: null,
        };
      }
      if (actionId === 'automation.event.admit') {
        return {
          results: [
            { kind: 'admitted' as const, runId: 'run-1', checkpointSafe: true as const },
            { kind: 'rejoined' as const, runId: 'run-2', checkpointSafe: true as const },
            { kind: 'skipped' as const, reason: 'filtered' as const, checkpointSafe: true as const },
          ],
        };
      }
      if (actionId === 'automation.event.source.status.report') {
        reports.push(actionInput);
        return {};
      }
      throw new Error(`unexpected Action ${actionId}`);
    });

    await expect(createGithubWebhookActionHandlerV1()(input, contextWithActions(execute))).resolves.toEqual({
      kind: 'settled',
      disposition: 'accepted',
    });
    expect(reports).toContainEqual(expect.objectContaining({
      kind: 'source',
      triggerId: 'trigger-automation-1',
      observedDelta: 1,
      admittedDelta: 1,
      skippedDelta: 0,
    }));
    expect(reports).toContainEqual(expect.objectContaining({
      kind: 'source',
      triggerId: 'trigger-automation-2',
      observedDelta: 1,
      admittedDelta: 0,
      skippedDelta: 0,
    }));
    expect(reports).toContainEqual(expect.objectContaining({
      kind: 'source',
      triggerId: 'trigger-automation-3',
      observedDelta: 1,
      admittedDelta: 0,
      skippedDelta: 1,
    }));
  });

  it('settles an admitted delivery even when its health report cannot be recorded', async () => {
    // Failing the delivery to fix telemetry would re-deliver an occurrence the
    // admission owner has already accepted.
    const execute = vi.fn(async (actionId: string) => {
      if (actionId === 'automation.event.sources.list') {
        return {
          kind: 'page' as const,
          revision: '7',
          definitions: [sourceDefinition('automation-1', 'github:repository:77')],
          nextCursor: null,
        };
      }
      if (actionId === 'automation.event.admit') {
        return { results: [{ kind: 'admitted' as const, runId: 'run-1', checkpointSafe: true as const }] };
      }
      if (actionId === 'automation.event.source.status.report') {
        throw new Error('status_unavailable');
      }
      throw new Error(`unexpected Action ${actionId}`);
    });
    const handler = createGithubWebhookActionHandlerV1();

    await expect(handler(input, contextWithActions(execute))).resolves.toEqual({
      kind: 'settled',
      disposition: 'accepted',
    });
  });

  it('does not settle a delivery whose invocation is cancelled while its health is being reported', async () => {
    // The health report is the last step before `accepted`, and it deliberately
    // swallows a failed report so telemetry never re-delivers an occurrence the
    // admission owner already accepted. Cancellation is the one exception: an
    // aborted invocation must not settle, so the report's error handling has to
    // distinguish the two rather than swallowing both.
    const controller = new AbortController();
    const execute = vi.fn(async (actionId: string) => {
      if (actionId === 'automation.event.sources.list') {
        return {
          kind: 'page' as const,
          revision: '7',
          definitions: [sourceDefinition('automation-1', 'github:repository:77')],
          nextCursor: null,
        };
      }
      if (actionId === 'automation.event.admit') {
        return { results: [{ kind: 'admitted' as const, runId: 'run-1', checkpointSafe: true as const }] };
      }
      if (actionId === 'automation.event.source.status.report') {
        controller.abort();
        throw new Error('status_unavailable');
      }
      throw new Error(`unexpected Action ${actionId}`);
    });
    const handler = createGithubWebhookActionHandlerV1();

    await expect(handler(input, contextWithActions(execute, controller.signal))).rejects
      .toThrow('status_unavailable');
  });

  it('does not settle a delivery after invocation cancellation', async () => {
    const controller = new AbortController();
    controller.abort();
    const handler = createGithubWebhookActionHandlerV1();

    await expect(handler(input, {
      signal: controller.signal,
    } as never)).rejects.toMatchObject({ name: 'AbortError' });
  });

  it('reports automation webhook status concurrently and isolates non-abort report failures', async () => {
    const createDeferred = <T,>() => {
      let resolve!: (value: T) => void;
      let reject!: (reason?: unknown) => void;
      const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej; });
      return { promise, resolve, reject };
    };
    const reportGates: Array<ReturnType<typeof createDeferred<unknown>>> = [];
    const execute = vi.fn(async (actionId: string) => {
      if (actionId === 'automation.event.sources.list') {
        return {
          kind: 'page' as const,
          revision: '7',
          definitions: [
            sourceDefinition('automation-1', 'github:repository:77'),
            sourceDefinition('automation-2', 'github:repository:77'),
          ],
          nextCursor: null,
        };
      }
      if (actionId === 'automation.event.admit') {
        return {
          results: [
            { kind: 'admitted' as const, runId: 'run-1', checkpointSafe: true as const },
            { kind: 'admitted' as const, runId: 'run-2', checkpointSafe: true as const },
          ],
        };
      }
      if (actionId === 'automation.event.source.status.report') {
        const gate = createDeferred<unknown>();
        reportGates.push(gate);
        return await gate.promise;
      }
      throw new Error(`unexpected Action ${actionId}`);
    });

    const running = createGithubWebhookActionHandlerV1()(input, contextWithActions(execute));
    await new Promise<void>((resolve) => setTimeout(resolve, 0));

    // 1 catalog report + 2 source status reports must all be in flight concurrently.
    expect(reportGates).toHaveLength(3);

    // Reject the first report with a non-abort error; siblings still succeed and delivery settles.
    reportGates[0]!.reject(new Error('transient_status_failure'));
    reportGates[1]!.resolve({});
    reportGates[2]!.resolve({});

    await expect(running).resolves.toEqual({ kind: 'settled', disposition: 'accepted' });
  });

  it('admits independent normalized webhook events concurrently while preserving deterministic disposition', async () => {
    const createDeferred = <T,>() => {
      let resolve!: (value: T) => void;
      const promise = new Promise<T>((res) => { resolve = res; });
      return { promise, resolve };
    };
    const lifecycleRef = { pluginId: 'happier.scm.forge.github', localId: 'automation/pull-request-lifecycle-v1' };
    const openedRef = { pluginId: 'happier.scm.forge.github', localId: 'automation/pull-request-opened-v1' };
    const admitGates = new Map<string, ReturnType<typeof createDeferred<unknown>>>();
    const startedEventIds: string[] = [];

    const execute = vi.fn(async (actionId: string, value: unknown) => {
      if (actionId === 'automation.event.sources.list') {
        return {
          kind: 'page' as const,
          revision: '7',
          nextCursor: null,
          definitions: [
            { ...sourceDefinition('automation-1', 'github:repository:77'), eventRef: openedRef },
            { ...sourceDefinition('automation-2', 'github:repository:77'), eventRef: lifecycleRef },
          ],
        };
      }
      if (actionId === 'automation.event.admit') {
        const localId = (value as { eventRef: { localId: string } }).eventRef.localId;
        startedEventIds.push(localId);
        const gate = createDeferred<unknown>();
        admitGates.set(localId, gate);
        return await gate.promise;
      }
      if (actionId === 'automation.event.source.status.report') return {};
      throw new Error(`unexpected Action ${actionId}`);
    });

    const body = Buffer.from(JSON.stringify({
      action: 'opened',
      repository: { id: 77, full_name: 'acme/widgets' },
      pull_request: {
        id: 455,
        number: 33,
        title: 'Preview',
        created_at: '2026-08-10T12:04:05Z',
        labels: [{ name: 'agent-ok' }],
        assignees: [{ login: 'octocat' }],
        user: { id: 99, login: 'octocat', type: 'User' },
        head: { sha: 'a'.repeat(40), ref: 'preview', repo: { id: 77, full_name: 'acme/widgets' } },
        base: { ref: 'main', repo: { id: 77, full_name: 'acme/widgets' } },
      },
    }));

    const running = createGithubWebhookActionHandlerV1()({
      ...input,
      request: {
        ...input.request,
        headers: [{ name: 'x-github-event', value: 'pull_request' }],
        rawBodyBytes: body.byteLength,
        rawBodyBase64: body.toString('base64'),
      },
      verified: { verifier: 'github_hmac_sha256_v1', eventType: 'pull_request' },
    }, contextWithActions(execute));

    await new Promise<void>((resolve) => setTimeout(resolve, 0));

    // Both independent normalized events must enter admit concurrently before either settles.
    expect(startedEventIds).toEqual([openedRef.localId, lifecycleRef.localId]);

    // Settle out of order: lifecycle first, then opened.
    admitGates.get(lifecycleRef.localId)!.resolve({ results: [{ kind: 'admitted', runId: 'run-2', checkpointSafe: true }] });
    admitGates.get(openedRef.localId)!.resolve({ results: [{ kind: 'admitted', runId: 'run-1', checkpointSafe: true }] });

    await expect(running).resolves.toEqual({ kind: 'settled', disposition: 'accepted' });
  });
});

function definitionSelector(automationId: string) {
  return {
    automationId,
    triggerId: `trigger-${automationId}`,
    triggerRevision: 1,
    sourceSelectorId: `00000000-0000-4000-8000-${automationId.replace(/[^0-9]/gu, '').padStart(12, '0').slice(-12)}`,
  };
}

function sourceDefinition(automationId: string, sourceInstanceId: string) {
  return {
    ...definitionSelector(automationId),
    eventRef: {
      pluginId: 'happier.scm.forge.github',
      localId: 'automation/repository-pushed-v1',
    },
    sourceInstanceId,
    sourceContractVersion: 1,
    sourceConfig: {},
    observationTransport: {
      kind: 'durablePush' as const,
      webhookEndpointId: 'wh_ep_AAECAwQFBgcICQoLDA0ODw',
      endpointMaterializationRef: {
        pluginId: 'happier.scm.forge.github',
        machineId: 'machine-1',
        materializationId: 'materialization-1',
      },
      observationStartsAt: 0,
    },
    filter: null,
    maximumObservationAgeMs: null,
  };
}

function contextWithActions(execute: ReturnType<typeof vi.fn>, signal?: AbortSignal) {
  return {
    surface: 'plugin',
    caller: {
      kind: 'host',
      domain: 'ingress',
      originSurface: 'webhook',
      contribution: {
        id: 'github-events',
        qualifiedId: 'happier.scm.forge.github/github-events',
      },
    },
    signal: signal ?? new AbortController().signal,
    services: {
      actions: { execute },
    },
  } as never;
}

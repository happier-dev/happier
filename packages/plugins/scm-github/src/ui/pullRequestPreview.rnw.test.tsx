// @vitest-environment jsdom
import React, { act } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  createPluginTestkit,
  createPluginUiTestkit,
  createPluginUiActionControlTestHost,
  createSurfaceContextFixture,
  type PluginUiTestkit,
} from '@happier-dev/plugin-sdk/testing';
import { createPluginUiRnwSemanticSurfaceAdapter } from '@happier-dev/plugin-ui/testing';
import { ReviewCommentV1Schema } from '@happier-dev/protocol/reviews/comments/v1';
import { TriageDetailSurfaceInputV1Schema } from '@happier-dev/triage-protocol/v1';
import { activate, activateAccount } from '../activate.js';
import { PLUGIN_MANIFEST } from '../manifest.js';
import { GITHUB_PLUGIN_ID } from '../observations/githubProviderContracts.js';
import { GITHUB_TRIAGE_DETAIL_ACTION_IDS_V1, GITHUB_TRIAGE_MUTATION_ACTION_IDS_V1 } from '../triage/contribution.js';
import { GithubPreviewResultV1Schema } from '../triage/detail/contracts.js';
import {
  ADVANCED_HEAD,
  OBSERVED_HEAD,
  previewStatusInput,
  previewStatusTransport,
} from '../triage/testkit/githubMutation.test-support.js';
import { renderSurface } from './renderSurface.js';
import type { PluginUiResourceReference } from '@happier-dev/plugin-ui/hostApi';
import type { PluginUiActionControlExecution } from '@happier-dev/plugin-sdk/ui';

(
  globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;
const mounted: PluginUiTestkit[] = [];
const plugins: Awaited<ReturnType<typeof createPluginTestkit>>[] = [];
afterEach(async () => {
  for (const surface of mounted.splice(0)) await act(() => surface.dispose());
  for (const plugin of plugins.splice(0)) await plugin.dispose();
});

const SHA = OBSERVED_HEAD.slice(0, 7);
const PR_NUMBER = previewStatusInput().localRef.entryId;

/** The PR Overview, mounted over the real plugin Actions; only GitHub HTTP and Home Actions are stubbed. */
async function mountOverview(
  options: Parameters<typeof previewStatusTransport>[0],
  serverId: string | null = 'srv_preview',
  directTabs = false,
  settlement?: PluginUiActionControlExecution,
  admittedReview?: Readonly<{ reviewId: string }>,
  beforePreviewRead?: (signal?: AbortSignal) => Promise<void>,
  environmentsResourcePayload?: Record<string, unknown> | ((resource: PluginUiResourceReference) => Record<string, unknown>),
  machineDisplayNames?: Readonly<Record<string, string>>,
) {
  const transportOptions = {
    pullRequestState: 'open',
    ...options,
  } satisfies Parameters<typeof previewStatusTransport>[0];
  const transport = previewStatusTransport(transportOptions);
  const plugin = await createPluginTestkit({
    manifest: PLUGIN_MANIFEST,
    module: { activate, activateAccount },
    services: transport.context.services,
  });
  plugins.push(plugin);
  const publication = previewStatusInput();
  const request = {
    v: 1,
    instance: publication.instance,
    localRef: publication.localRef,
    routingToken: publication.routingToken,
  };
  const input = TriageDetailSurfaceInputV1Schema.parse({
    v: 1,
    ...(directTabs ? {} : { panel: 'overview' }),
    instance: publication.instance,
    observation: {
      entryRef: {
        source: publication.instance.instance.source,
        ...publication.localRef,
      },
      observedAtMs: 1,
      locator: { v: 1, routingToken: publication.routingToken },
      snapshot: {
        v: 1,
        title: 'Keep the cart after sign-in',
        scopeLabel: 'octo-org/example-app',
        state: { presentation: 'active', nativeLabel: 'Open' },
        facts: [],
        reviewRevision: {
          headSha: OBSERVED_HEAD,
          baseSha: 'a'.repeat(40),
          nativeRevision: OBSERVED_HEAD,
        },
        branches: { head: 'keep-cart-sign-in', base: 'main' },
      },
      viewer: { involvement: [] },
    },
    linkedSessions: [],
    ...(admittedReview ? { admittedReview: { ...admittedReview, roundOrdinal: 1 } } : {}),
  });
  const previewReads: unknown[] = [];
  const previewRequestIds: string[] = [];
  const resourceReads: unknown[] = [];
  let resourceReference: PluginUiResourceReference | undefined;
  let digest = `sha256:${'1'.repeat(64)}`;
  const opened: unknown[] = [];
  const controls = createPluginUiActionControlTestHost(async ({ action, input }) => {
    if (typeof action === 'string' || action.localId !== GITHUB_TRIAGE_MUTATION_ACTION_IDS_V1.pullRequestPreviewStatus || input === undefined)
      throw new Error('Expected the declared Preview publication Action with prepared input');
    return settlement ?? { ok: true, result: await plugin.invokeAction(action.localId, input, { surface: 'ui' }) };
  });
  let detail!: PluginUiTestkit;
  await act(async () => {
    detail = await createPluginUiTestkit({
      identity: { instanceId: 'pr-preview', mountNonce: 'pr-preview-mount' },
      authorPlugin: { id: GITHUB_PLUGIN_ID, version: '0.0.0' },
      surface: renderSurface,
      launchInput: input,
      surfaceContext: {
        ...createSurfaceContextFixture(),
        ...(directTabs ? { page: { columnVisible: true, navigation: {
          pageKind: { pluginId: GITHUB_PLUGIN_ID, localId: 'github-detail/pull-request' },
          presentation: 'top', tabIds: ['overview', 'files'],
        } } } : {}),
        ...(serverId === null
          ? {}
          : { accountScope: { serverId, accountId: 'preview-owner' } }),
      },
      adapter: createPluginUiRnwSemanticSurfaceAdapter(),
      handlers: {
        actionControl: controls.handler,
        readResource: async ({ resource }) => {
          resourceReads.push(resource);
          if (typeof resource !== 'string' && 'hostRead' in resource && resource.hostRead === 'review.get') {
            return { contentType: 'application/json', bytes: new TextEncoder().encode(JSON.stringify({
              review: { reviewId: 'embedded-review', state: 'completed', counts: { total: 1, needsDecision: 1 } },
              human: { needsYou: { needsYou: true } },
            })), digest };
          }
          if (typeof resource !== 'string' && 'hostRead' in resource && String(resource.hostRead) === 'reviews.comments.list') {
            const finding = {
              id: 'engine-finding', title: 'Preserve the persisted finding',
              severity: 'high', category: 'correctness', summary: 'A finding shared with the native Review.',
            } as const;
            const comment = ReviewCommentV1Schema.parse({
              v: 1, id: 'same-finding', threadId: 'same-finding', accountId: 'preview-account',
              reviewId: 'embedded-review', finding, state: 'open', serverRevision: 3,
              reviewTriageStatus: 'accept', body: 'The current finding explanation.', bodyVersion: 2,
              author: { kind: 'plugin', pluginId: 'review-engine' },
              anchor: { kind: 'file', filePath: 'cart.ts' }, snapshot: { kind: 'none', capturedAt: 1 },
              transitions: [], edits: [], flags: {}, dispositions: {}, createdAt: 1, updatedAt: 2,
            });
            return { contentType: 'application/json', bytes: new TextEncoder().encode(JSON.stringify({
              status: 'loaded', cursor: 'next-page', pending: {}, comments: [], unavailableFindings: [],
              rows: [{ rowId: comment.id, finding, comment }],
            })), digest };
          }
          const payload = typeof environmentsResourcePayload === 'function' ? environmentsResourcePayload(resource) : environmentsResourcePayload;
          return { contentType: 'application/json', bytes: new TextEncoder().encode(JSON.stringify(payload ?? { digest })), digest };
        },
        watchResource: async ({ resource }) => {
          if (typeof resource !== 'string' && 'readAuthority' in resource)
            throw new Error('Expected the Preview receipt Resource watch');
          resourceReference = resource;
          return { digest };
        },
        openDeployment: ({ request }) => { opened.push(request); },
        ...(machineDisplayNames ? {
          readMachineDisplayName: async ({ request: target }) => {
            const displayName = machineDisplayNames[target.machineId];
            return displayName ? { status: 'ready' as const, displayName } : { status: 'unavailable' as const };
          },
        } : {}),
        executeAction: async ({ action, input: actionInput, signal, requestId }) => {
          if (typeof action === 'string' || actionInput === undefined)
            throw new Error('Expected registered GitHub Action');
          if (action.localId === GITHUB_TRIAGE_MUTATION_ACTION_IDS_V1.pullRequestPreviewStatus)
            throw new Error('Person writes must use the host Action control');
          if (action.localId === GITHUB_TRIAGE_DETAIL_ACTION_IDS_V1.readPreview) {
            previewReads.push(actionInput);
            previewRequestIds.push(requestId);
            await beforePreviewRead?.(signal);
          }
          return plugin.invokeAction(action.localId, actionInput, {
            surface: 'ui',
            signal,
            requestId,
          });
        },
      },
    });
  });
  mounted.push(detail);
  // The agent path: the same registered Action, with the same exact entry and Home.
  const agentRead = (requestId?: string) =>
    plugin.invokeAction(GITHUB_TRIAGE_DETAIL_ACTION_IDS_V1.readPreview, {
      ...request,
      serverId: 'srv_preview',
    }, { requestId });
  const changed = async (patch: Parameters<typeof previewStatusTransport>[0] = {}) => {
    Object.assign(transportOptions, patch);
    digest = `sha256:${'2'.repeat(64)}`;
    await act(async () => {
      if (resourceReference) detail.invalidateResource(resourceReference, digest);
    });
  };
  const lastPreviewRequestId = () => {
    const requestId = previewRequestIds.at(-1);
    if (requestId === undefined) throw new Error('Expected an issued Preview request');
    return requestId;
  };
  return { detail, controls, previewReads, agentRead, opened, resourceReads, changed, lastPreviewRequestId, requests: transport.requests };
}

describe('the PR Overview Preview step', () => {
  it('watches the durable PR ID and opens the child from the controller collection', async () => {
    const pullRequestId = '987654321';
    const { detail, previewReads } = await mountOverview({ pullRequestId, operation: 'deploy', domainState: 'active' },
      'srv_preview', false, undefined, undefined, undefined, resource => {
        const request = typeof resource !== 'string' && 'hostRead' in resource && resource.hostRead === 'deployments.environments.list'
          ? resource.input as { previewPullRequestIds?: readonly string[] } : undefined;
        const items = request?.previewPullRequestIds?.[0] === pullRequestId ? [{ environment: {
          id: 'preview-child', purpose: 'preview', previewTemplateEnvironmentId: 'preview-template',
          previewRepositoryId: 'preview-source', previewPullRequestId: pullRequestId, previewTargetLinkId: 'template-runtime',
        } }] : [];
        return { items, coverage: 'complete', hasNextPage: false, hasPreviousPage: false };
      });
    await vi.waitFor(() => expect(previewReads).toEqual([expect.objectContaining({ environmentIds: ['preview-child'] })]));
    await vi.waitFor(() => detail.getByText('pr-1284.example.test'));
  });

  it('opens the admitted persisted finding through the production PR summary and shared finding body', async () => {
    const { detail, resourceReads } = await mountOverview({}, 'srv_preview', false, undefined, { reviewId: 'embedded-review' });
    await vi.waitFor(() => detail.getByText('1 finding to decide'));
    await expect(detail.getByText('Preserve the persisted finding')).resolves.toBeDefined();
    await detail.press(await detail.getByRole('button', { name: 'Preserve the persisted finding' }));
    await expect(detail.getByText('The current finding explanation.')).resolves.toBeDefined();
    await expect(detail.getByText('Implement fix')).resolves.toBeDefined();
    expect(resourceReads.filter(resource => typeof resource === 'object' && resource !== null
      && 'hostRead' in resource && resource.hostRead === 'reviews.comments.list')).toEqual([
      { hostRead: 'reviews.comments.list', input: { reviewId: 'embedded-review' } },
    ]);
  });
  it('keeps the native Preview refusal and issued request identity in Details', async () => {
    const { detail, agentRead, changed, lastPreviewRequestId } = await mountOverview({ operation: 'deploy', domainState: 'active' });
    await vi.waitFor(() => detail.getByText(`Deployed ${SHA}`));
    // The deployment Resource push rereads Preview, leaving the successful Overview in place.
    await changed({ previewQueryError: 'deployment_access_denied' });
    const result = GithubPreviewResultV1Schema.parse(await agentRead(lastPreviewRequestId()));
    expect(result.kind).toBe('unavailable');
    if (result.kind !== 'unavailable') {
      throw new Error('Expected the registered Preview producer refusal');
    }
    expect(result.failure.requestId).toBe(lastPreviewRequestId());
    await detail.press(await vi.waitFor(() => detail.getByRole('button', { name: 'Details' })));
    await expect(detail.getByText(result.failure.code)).resolves.toBeDefined();
    await expect(detail.getByText('Request ID')).resolves.toBeDefined();
    await expect(detail.getByText(lastPreviewRequestId())).resolves.toBeDefined();
  });

  it.each([false, true])('keeps an unavailable Preview child in Details (multiple=%s)', async (multiplePreviews) => {
    const { detail, agentRead, lastPreviewRequestId } = await mountOverview({
      operation: 'deploy', domainState: 'active', unavailableFirstPreview: true, multiplePreviews,
    });
    await vi.waitFor(lastPreviewRequestId);
    const result = GithubPreviewResultV1Schema.parse(await agentRead(lastPreviewRequestId()));
    expect(result.kind).toBe('preview');
    if (result.kind !== 'preview' || result.previews[0]?.kind !== 'unavailable') {
      throw new Error('Expected the registered child read refusal');
    }
    expect(result.previews[0].failure.requestId).toBe(lastPreviewRequestId());
    await detail.press(await vi.waitFor(() => detail.getByRole('button', { name: 'Details' })));
    await expect(detail.getByText(result.previews[0].failure.code)).resolves.toBeDefined();
    await expect(detail.getByText('Request ID')).resolves.toBeDefined();
    await expect(detail.getByText(lastPreviewRequestId())).resolves.toBeDefined();
  });

  it('reads a ready Preview as its address with Logs and Open, and says what a push and the close do', async () => {
    const { detail, opened } = await mountOverview({ operation: 'deploy', domainState: 'active' });
    await vi.waitFor(() => detail.getByText('pr-1284.example.test'));
    await expect(detail.getByText(`Every push to keep-cart-sign-in redeploys it · removed when #${PR_NUMBER} closes`)).resolves.toBeDefined();
    await expect(detail.getByRole('button', { name: 'Open' })).resolves.toBeDefined();
    await expect(detail.getByRole('button', { name: 'Copy URL' })).rejects.toThrow();
    await detail.press(await detail.getByRole('button', { name: 'Logs' }));
    expect(opened.at(-1)).toMatchObject({ receiptId: expect.any(String) });
  });

  it.each(['permission', 'transport', 'malformed'] as const)('keeps a ready Preview when its publication read fails (%s) and exposes that refusal in Details', async (failure) => {
    const { detail, agentRead, changed, lastPreviewRequestId } = await mountOverview({
      operation: 'deploy', domainState: 'active',
    });
    await vi.waitFor(() => detail.getByText('pr-1284.example.test'));
    await changed(failure === 'permission'
      ? { publicationReadDenied: true } : { publicationReadFailure: failure });
    const result = GithubPreviewResultV1Schema.parse(await agentRead(lastPreviewRequestId()));
    if (result.kind !== 'preview' || result.previews[0]?.kind !== 'preview'
      || result.previews[0].publication?.kind !== 'unavailable') {
      throw new Error('Expected a ready Preview with a failed publication read');
    }
    expect(result.previews[0].state).toBe('ready');
    expect(result.previews[0].publication.failure.requestId).toBe(lastPreviewRequestId());
    await detail.press(await vi.waitFor(() => detail.getByRole('button', { name: 'Details' })));
    await expect(detail.getByText(result.previews[0].publication.failure.code)).resolves.toBeDefined();
    await expect(detail.getByText('Request ID')).resolves.toBeDefined();
    await expect(detail.getByText(lastPreviewRequestId())).resolves.toBeDefined();
    expect(await detail.getByText('pr-1284.example.test')).toBeDefined();
  });

  it('shows a paused controller separately from the ready app and opens its existing settings', async () => {
    const { detail, agentRead, opened, requests, changed } = await mountOverview({
      operation: 'deploy', domainState: 'active', controllerState: 'paused', existing: true,
    });
    await vi.waitFor(() => detail.getByText(`Deployed ${SHA}`));
    await vi.waitFor(() => detail.getByText('Controller paused'));
    expect(await detail.getByText('pr-1284.example.test')).toBeDefined();
    expect(await agentRead()).toMatchObject({ kind: 'preview', previews: [{ state: 'ready',
      controller: { machineId: 'preview-controller', state: 'paused' } }] });
    await detail.press(await detail.getByRole('button', { name: 'Choose another controller' }));
    expect(opened).toEqual([{ environmentId: 'preview-child', tab: 'settings', serverId: 'srv_preview' }]);
    await changed({ controllerState: 'available' });
    await vi.waitFor(async () => { await expect(detail.getByText('Controller paused')).rejects.toThrow(); });
    expect(await agentRead()).toMatchObject({ previews: [{ state: 'ready', controller: { state: 'available' } }] });
    expect(await detail.getByText('pr-1284.example.test')).toBeDefined();
    expect(requests.filter(request => request.method === 'POST'
      && new URL(request.url).pathname.endsWith(`/statuses/${OBSERVED_HEAD}`))).toHaveLength(0);
  });

  it('keeps unknown controller presence distinct from paused work', async () => {
    const { detail, agentRead } = await mountOverview({ operation: 'teardown', receiptState: 'running', controllerState: 'unknown' });
    await vi.waitFor(() => detail.getByText('Removing the preview'));
    await vi.waitFor(() => detail.getByText('Controller availability unknown'));
    await expect(detail.getByText('Controller paused')).rejects.toThrow();
    expect(await agentRead()).toMatchObject({ previews: [{ operation: 'teardown', state: 'deploying',
      controller: { machineId: 'preview-controller', state: 'unknown' } }] });
  });

  it('offers controller recovery for a created child before its first deployment receipt', async () => {
    const { detail, agentRead } = await mountOverview({ noReceipt: true, controllerState: 'paused' });
    await vi.waitFor(() => detail.getByText('Controller paused'));
    expect(await agentRead()).toMatchObject({ previews: [{ kind: 'unavailable',
      controller: { machineId: 'preview-controller', state: 'paused' } }] });
    expect(await detail.getByRole('button', { name: 'Choose another controller' })).toBeDefined();
  });

  it('retries the PR update while keeping the ready preview and its address', async () => {
    const { detail, requests, controls } = await mountOverview({ operation: 'deploy', domainState: 'active' });
    await vi.waitFor(() => detail.getByText(`Deployed ${SHA}`));
    await act(() => controls.press('Retry PR update'));
    await vi.waitFor(() => detail.getByText('PR updated'));
    expect(await detail.getByText('pr-1284.example.test')).toBeDefined();
    expect(requests.filter(request => request.method === 'POST'
      && new URL(request.url).pathname.endsWith(`/statuses/${OBSERVED_HEAD}`))).toHaveLength(1);
  });
  it.each(['approval_rejected', 'approval_canceled'])('keeps a declined PR update quiet (%s)', async errorCode => {
    const { detail, requests, controls } = await mountOverview({ operation: 'deploy', domainState: 'active' }, 'srv_preview', false,
      { ok: false, errorCode, error: 'Confirmation declined' });
    await vi.waitFor(() => detail.getByText('PR update pending'));
    await act(() => controls.press('Retry PR update'));
    await expect(detail.getByText('PR update pending')).resolves.toBeDefined();
    expect(requests.filter(request => request.method === 'POST'
      && new URL(request.url).pathname.endsWith(`/statuses/${OBSERVED_HEAD}`))).toHaveLength(0);
  });

  it('keeps the exact domain refusal instead of reporting a successful PR update', async () => {
    const { detail, controls } = await mountOverview({ operation: 'deploy', domainState: 'active' }, 'srv_preview', false,
      { ok: true, result: { kind: 'refused', reason: 'head_advanced' } });
    await vi.waitFor(() => detail.getByText('PR update pending'));
    await act(() => controls.press('Retry PR update'));
    await expect(detail.getByText('PR update unavailable')).resolves.toBeDefined();
    await expect(detail.getByText('head_advanced')).resolves.toBeDefined();
    await expect(detail.getByText('pr-1284.example.test')).resolves.toBeDefined();
  });

  it.each([
    { ok: true, result: { kind: 'uncertain' } },
    { ok: false, errorCode: 'action_outcome_unknown', error: 'Receipt unavailable', requestId: 'preview-status-uncertain' },
  ] satisfies PluginUiActionControlExecution[])('keeps an uncertain PR update distinct from a failure (%j)', async settlement => {
    const { detail, controls } = await mountOverview({ operation: 'deploy', domainState: 'active' }, 'srv_preview', false, settlement);
    await vi.waitFor(() => detail.getByText('PR update pending'));
    await act(() => controls.press('Retry PR update'));
    await expect(detail.getByText('PR update not confirmed')).resolves.toBeDefined();
    await expect(detail.getByText('pr-1284.example.test')).resolves.toBeDefined();
    if (!settlement.ok) {
      await detail.press(await detail.getByRole('button', { name: 'Details' }));
      await expect(detail.getByText('preview-status-uncertain')).resolves.toBeDefined();
    }
  });

  it.each(['deploy', 'teardown'] as const)('updates a same-head %s receipt after its deployment collection changes', async operation => {
    const options: Parameters<typeof previewStatusTransport>[0] = { operation, receiptState: 'running', domainState: 'active' };
    const { detail, previewReads, changed } = await mountOverview(options);
    await vi.waitFor(() => detail.getByText(operation === 'deploy' ? `Deploying ${SHA}` : 'Removing the preview'));
    await changed({ receiptState: undefined });
    await vi.waitFor(() => detail.getByText(operation === 'deploy' ? `Deployed ${SHA}` : 'Removed'));
    expect(previewReads).toHaveLength(2);
    await changed();
    expect(previewReads).toHaveLength(2);
  });

  it('settles the replacement Preview read after a deployment push cancels an in-flight read', async () => {
    let release!: () => void;
    const held = new Promise<void>(resolve => { release = resolve; });
    let started!: () => void;
    const firstRead = new Promise<void>(resolve => { started = resolve; });
    let firstSignal: AbortSignal | undefined;
    let reads = 0;
    const { detail, previewReads, changed } = await mountOverview(
      { operation: 'deploy', receiptState: 'running', domainState: 'active' },
      'srv_preview', false, undefined, undefined,
      async signal => {
        if (++reads !== 1) return;
        firstSignal = signal;
        started();
        await held;
      },
    );
    await firstRead;
    await changed({ receiptState: undefined });
    expect(firstSignal?.aborted).toBe(true);
    await act(async () => { release(); });
    await vi.waitFor(() => detail.getByText(`Deployed ${SHA}`));
    expect(previewReads).toHaveLength(2);
  });

  it('reads no previews or deployment Resource while hidden and observes current state on return', async () => {
    const pullRequestId = '987654321';
    const { detail, previewReads, resourceReads, changed } = await mountOverview({
      pullRequestId, operation: 'deploy', receiptState: 'running', domainState: 'active',
    }, 'srv_preview', true);
    await vi.waitFor(() => detail.getByText(`Deploying ${SHA}`));
    await vi.waitFor(() => expect(resourceReads).toContainEqual(expect.objectContaining({
      hostRead: 'deployments.environments.list', input: expect.objectContaining({ previewPullRequestIds: [pullRequestId] }),
    })));
    await act(async () => { await detail.press(await detail.getByRole('tab', { name: 'Files' })); });
    const before = [previewReads.length, resourceReads.length];
    await changed({ receiptState: undefined });
    expect([previewReads.length, resourceReads.length]).toEqual(before);
    await act(async () => { await detail.press(await detail.getByRole('tab', { name: 'Overview' })); });
    await vi.waitFor(() => detail.getByText(`Deployed ${SHA}`));
  });
  it('shows a ready preview with the owner URL, from one read the agent makes too', async () => {
    const { detail, previewReads, agentRead } = await mountOverview({
      operation: 'deploy',
      domainState: 'active',
      domainPath: '/app',
    });
    await vi.waitFor(() => detail.getByText(`Deployed ${SHA}`));
    await vi.waitFor(() => detail.getByText('pr-1284.example.test/app'));
    expect(previewReads).toHaveLength(1);
    expect(await agentRead()).toMatchObject({ kind: 'preview', previews: [{ state: 'ready', targetUrl: 'https://pr-1284.example.test/app' }] });
  });

  it('says a preview is deploying and gives no address yet', async () => {
    const { detail, agentRead } = await mountOverview({
      operation: 'deploy',
      receiptState: 'running',
      domainState: 'active',
    });
    await vi.waitFor(() => detail.getByText(`Deploying ${SHA}`));
    await expect(
      detail.getByText('pr-1284.example.test'),
    ).rejects.toThrow();
    expect(await agentRead()).toMatchObject({ kind: 'preview', previews: [{ state: 'deploying', targetUrl: null }] });
  });

  it('says the last run failed', async () => {
    const { detail, agentRead } = await mountOverview({
      operation: 'deploy',
      receiptState: 'failed',
    });
    await vi.waitFor(() => detail.getByText('Last run failed'));
    expect(await agentRead()).toMatchObject({ kind: 'preview', previews: [{ state: 'failed' }] });
  });

  it.each([
    ['the failed commit is the head', OBSERVED_HEAD],
    ['a newer push has not deployed yet', ADVANCED_HEAD],
  ] as const)('says which commit failed and keeps the address of the one still served (%s)', async (_name, headSha) => {
    const servingSha = 'a1b2c3d4'.repeat(5);
    const { detail, agentRead, requests } = await mountOverview({
      operation: 'deploy', receiptState: 'failed', stillServingSha: servingSha, headSha,
    });
    await vi.waitFor(() => detail.getByText('pr-1284.example.test'));
    await detail.getByText('Last run failed');
    await detail.getByText(`${OBSERVED_HEAD.slice(0, 7)} didn’t deploy. Its log says which step stopped.`);
    await detail.getByText('a1b2c3d is still live');
    await detail.getByRole('button', { name: 'Open' });
    expect(await agentRead()).toMatchObject({ kind: 'preview', previews: [{ state: 'failed', targetUrl: null,
      serving: { sha: servingSha, targetUrl: 'https://pr-1284.example.test/' } }] });
    expect(requests.filter(request => request.method === 'POST' && request.url.includes('/statuses'))).toHaveLength(0);
  });

  it('keeps the address of the earlier commit while the new one deploys', async () => {
    const servingSha = 'a1b2c3d4'.repeat(5);
    const { detail, agentRead } = await mountOverview({ operation: 'deploy', receiptState: 'running', stillServingSha: servingSha });
    await vi.waitFor(() => detail.getByText('pr-1284.example.test'));
    await detail.getByText(`Deploying ${SHA}`);
    await detail.getByText('a1b2c3d is still live');
    expect(await agentRead()).toMatchObject({ kind: 'preview', previews: [{ state: 'deploying', targetUrl: null,
      serving: { sha: servingSha, targetUrl: 'https://pr-1284.example.test/' } }] });
  });

  it('shows an unconfirmed outcome for the same head and keeps the earlier live preview', async () => {
    const servingSha = 'a1b2c3d4'.repeat(5);
    const { detail, changed, agentRead, requests } = await mountOverview({
      operation: 'deploy', receiptState: 'running', stillServingSha: servingSha,
    });
    expect(await agentRead()).toMatchObject({ kind: 'preview', previews: [{ state: 'deploying', targetUrl: null }] });
    const statusPath = /\/(?:statuses|status)\b/u;
    const before = requests.filter(request => statusPath.test(request.url)).length;
    await changed({ receiptState: 'outcome_unknown' });
    const result = GithubPreviewResultV1Schema.parse(await agentRead());
    expect(result).toMatchObject({ kind: 'preview', previews: [{ state: 'outcome_unknown', targetUrl: null,
      serving: { sha: servingSha, targetUrl: 'https://pr-1284.example.test/' } }] });
    if (result.kind !== 'preview') throw new Error('Expected the preview read');
    expect(result.previews[0]).not.toHaveProperty('publication');
    await vi.waitFor(() => detail.getByText('Preview outcome not confirmed'));
    await detail.getByText('a1b2c3d is still live');
    expect(requests.filter(request => statusPath.test(request.url))).toHaveLength(before);
  });

  it('keeps the address of the live commit while a newer push has no deploy yet', async () => {
    const { detail, agentRead } = await mountOverview({ operation: 'deploy', domainState: 'active', headSha: ADVANCED_HEAD });
    await vi.waitFor(() => detail.getByText('pr-1284.example.test'));
    await detail.getByText(`${OBSERVED_HEAD.slice(0, 7)} is live. The newest push, ${ADVANCED_HEAD.slice(0, 7)}, hasn’t deployed yet.`);
    expect(await agentRead()).toMatchObject({ kind: 'preview', previews: [{ state: 'outdated', targetUrl: null,
      serving: { sha: OBSERVED_HEAD, targetUrl: 'https://pr-1284.example.test/' } }] });
  });

  it('says a preview without a domain is deployed', async () => {
    const { detail, agentRead } = await mountOverview({ operation: 'deploy' });
    await vi.waitFor(() => detail.getByText(`Deployed ${SHA}`));
    await detail.getByText('This preview has no domain, so there is no address to open.');
    expect(await agentRead()).toMatchObject({ kind: 'preview', previews: [{ state: 'ready', targetUrl: null }] });
  });

  it('says a preview cleaned up after the pull request is removed', async () => {
    const { detail, agentRead } = await mountOverview({});
    await vi.waitFor(() => detail.getByText('Removed'));
    expect(await agentRead()).toMatchObject({ kind: 'preview', previews: [{ state: 'removed' }] });
  });

  it('keeps a ready preview beside a sibling that could not be read', async () => {
    const { detail, agentRead } = await mountOverview({ operation: 'deploy', domainState: 'active',
      multiplePreviews: true, unavailableFirstPreview: true });
    await vi.waitFor(() => detail.getByText('2 previews'));
    await vi.waitFor(() => detail.getByText('second.example.test'));
    await vi.waitFor(() => detail.getByText('Unavailable'));
    expect(await agentRead()).toMatchObject({ kind: 'preview', previews: [{ kind: 'unavailable' }, { state: 'ready' }] });
  });

  it.each([
    [false, 'preview-child', 'preview-teardown'],
    [true, 'preview-second', 'preview-second-deployment'],
  ] as const)('opens the ready preview receipt (grouped: %s)', async (
    multiplePreviews, environmentId, receiptId,
  ) => {
    const { detail, opened } = await mountOverview({
      operation: 'deploy', domainState: 'active',
      multiplePreviews, unavailableFirstPreview: multiplePreviews,
    });
    await detail.press(await vi.waitFor(() => detail.getByRole('button', { name: 'Logs' })));
    expect(opened).toEqual([{ environmentId, receiptId, serverId: 'srv_preview' }]);
  });

  it('opens a failed deploy\'s receipt in Happier', async () => {
    const { detail, opened } = await mountOverview({ operation: 'deploy', receiptState: 'failed' });
    await detail.press(await vi.waitFor(() => detail.getByRole('button', { name: 'Logs' })));
    expect(opened).toEqual([{ environmentId: 'preview-child', receiptId: 'preview-teardown', serverId: 'srv_preview' }]);
  });

  it('says cleanup stopped and retries it at the Environment', async () => {
    const { detail, opened, agentRead } = await mountOverview({ receiptState: 'failed', pullRequestState: undefined });
    await vi.waitFor(() => detail.getByText('Cleanup stopped'));
    await detail.press(await detail.getByRole('button', { name: 'Retry cleanup' }));
    expect(opened).toEqual([{ environmentId: 'preview-child', serverId: 'srv_preview' }]);
    expect(await agentRead()).toMatchObject({ previews: [{ operation: 'teardown', state: 'failed' }] });
  });

  it('offers Clean up for a closed pull request whose preview is still up', async () => {
    const { detail, opened } = await mountOverview({ operation: 'deploy', domainState: 'active', pullRequestState: undefined });
    await detail.press(await vi.waitFor(() => detail.getByRole('button', { name: 'Clean up' })));
    expect(opened).toEqual([{ environmentId: 'preview-child', serverId: 'srv_preview' }]);
  });

  it('says when a removed preview went and opens its last deployment', async () => {
    const { detail, opened } = await mountOverview({});
    await vi.waitFor(() => detail.getByText(`Removed when #${PR_NUMBER} closed`));
    await detail.press(await detail.getByRole('button', { name: 'View last deployment' }));
    expect(opened).toEqual([{ environmentId: 'preview-child', receiptId: 'preview-teardown', serverId: 'srv_preview' }]);
  });

  it('does not read a preview without an active Home', async () => {
    const { detail, previewReads } = await mountOverview(
      { operation: 'deploy', domainState: 'active' },
      null,
    );
    await vi.waitFor(() => detail.getByText('The ask'));
    expect(previewReads).toHaveLength(0);
  });

  it('skips readPreview when the UI environments collection is already complete and empty', async () => {
    const { detail, previewReads, resourceReads } = await mountOverview(
      { operation: 'deploy', domainState: 'active' },
      'srv_preview',
      false,
      undefined,
      undefined,
      undefined,
      { items: [], coverage: 'complete', hasNextPage: false, hasPreviousPage: false },
    );
    await vi.waitFor(() => expect(resourceReads).toContainEqual(expect.objectContaining({ hostRead: 'deployments.environments.list' })));
    await expect(detail.getByText('The ask')).resolves.toBeDefined();
    expect(previewReads).toHaveLength(0);
  });

  it('opens the native Preview step for an admitted provider when the collection has no Happier child', async () => {
    const { detail, previewReads, requests, resourceReads } = await mountOverview(
      { nativeProviderPreview: { v: 1, kind: 'matched', providerDeploymentId: 'native-preview',
        url: 'https://native-preview.example.test/', state: 'succeeded' } },
      'srv_preview', false, undefined, undefined, undefined,
      { items: [], coverage: 'complete', hasNextPage: false, hasPreviousPage: false, nativePreviewAvailable: true },
    );
    await vi.waitFor(() => detail.getByText('native-preview.example.test'));
    await expect(detail.getByRole('button', { name: 'Open' })).resolves.toBeDefined();
    expect(previewReads).toEqual([expect.objectContaining({ environmentIds: [], nativePreviewAvailable: true })]);
    expect(resourceReads).toContainEqual(expect.objectContaining({ hostRead: 'deployments.environments.list',
      input: expect.objectContaining({ includeNativePreviewAvailability: true }) }));
    expect(requests.some(request => request.method === 'POST' && new URL(request.url).pathname.endsWith(`/statuses/${OBSERVED_HEAD}`))).toBe(false);
  });

  it('watches the durable PR ID and preserves Own Server publication when a native preview is also available', async () => {
    const pullRequestId = '987654321';
    const { detail, previewReads, requests, controls } = await mountOverview({ pullRequestId, operation: 'deploy', domainState: 'active',
      nativeProviderPreview: { v: 1, kind: 'matched', providerDeploymentId: 'native-preview', url: 'https://native-preview.example.test/' },
    }, 'srv_preview', false, undefined, undefined, undefined, resource => {
      const request = typeof resource !== 'string' && 'hostRead' in resource && resource.hostRead === 'deployments.environments.list'
        ? resource.input as { previewPullRequestIds?: readonly string[] } : undefined;
      const items = request?.previewPullRequestIds?.[0] === pullRequestId ? [{ environment: { id: 'preview-child', purpose: 'preview',
        previewTemplateEnvironmentId: 'preview-template', previewRepositoryId: 'preview-source', previewPullRequestId: pullRequestId,
        previewTargetLinkId: 'template-runtime' } }] : [];
      return { items, coverage: 'complete', hasNextPage: false, hasPreviousPage: false, nativePreviewAvailable: true };
    });
    await vi.waitFor(() => detail.getByText('native-preview.example.test'));
    await expect(detail.getByText('pr-1284.example.test')).resolves.toBeDefined();
    await act(() => controls.press('Retry PR update'));
    await vi.waitFor(() => detail.getByText('PR updated'));
    expect(requests.filter(request => request.method === 'POST'
      && new URL(request.url).pathname.endsWith(`/statuses/${OBSERVED_HEAD}`))).toHaveLength(1);
    expect(previewReads).toHaveLength(1);
  });

  it('leaves the ordinary PR Overview in place when the admitted provider returns unmatched', async () => {
    const { detail, previewReads } = await mountOverview(
      { nativeProviderPreview: { v: 1, kind: 'unmatched' } }, 'srv_preview', false, undefined, undefined, undefined,
      { items: [], coverage: 'complete', hasNextPage: false, hasPreviousPage: false, nativePreviewAvailable: true },
    );
    await vi.waitFor(() => expect(previewReads).toHaveLength(1));
    await expect(detail.getByText('The ask')).resolves.toBeDefined();
    await expect(detail.getByRole('button', { name: 'Open' })).rejects.toThrow();
  });

  it('keeps the ordinary preview and publication retry while a native provider read is refused', async () => {
    const { detail, controls } = await mountOverview({ nativeProviderFailure: 'refused', operation: 'deploy', domainState: 'active' });
    await vi.waitFor(() => detail.getByText('pr-1284.example.test'));
    // The App draws this control, so it is offered to the host rather than in the plugin's own tree.
    await vi.waitFor(() => expect(controls.presentation('Retry PR update')).toBeDefined());
    await expect(detail.getByText('Couldn’t read this pull request’s preview')).resolves.toBeDefined();
  });

  it('projects Machine, health, and services from the existing receipt read and draws "Machine · health · services" under the preview host', async () => {
    const { detail, agentRead } = await mountOverview(
      {
        operation: 'deploy',
        domainState: 'active',
        receiptHealth: ['healthy'],
        receiptServices: ['web', 'worker', 'postgres'],
      },
      'srv_preview',
      false,
      undefined,
      undefined,
      undefined,
      undefined,
      { 'preview-machine': 'vps-1' },
    );
    await vi.waitFor(() => detail.getByText('pr-1284.example.test'));
    await vi.waitFor(() => detail.getByText('vps-1 · health check passing · web, worker, postgres'));
    const projected = GithubPreviewResultV1Schema.parse(await agentRead());
    expect(projected).toMatchObject({
      kind: 'preview',
      previews: [{
        kind: 'preview',
        state: 'ready',
        machineId: 'preview-machine',
        health: 'healthy',
        services: ['web', 'worker', 'postgres'],
      }],
    });
  });

  it('draws failing health in the facts line when any member reports unhealthy', async () => {
    const { detail, agentRead } = await mountOverview(
      {
        operation: 'deploy',
        domainState: 'active',
        receiptHealth: ['healthy', 'unhealthy'],
        receiptServices: ['web', 'worker'],
      },
      'srv_preview',
      false,
      undefined,
      undefined,
      undefined,
      undefined,
      { 'preview-machine': 'vps-1' },
    );
    await vi.waitFor(() => detail.getByText('vps-1 · health check failing · web, worker'));
    const projected = GithubPreviewResultV1Schema.parse(await agentRead());
    expect(projected).toMatchObject({
      kind: 'preview',
      previews: [{ kind: 'preview', health: 'unhealthy' }],
    });
  });

  it('omits health cleanly when health is unknown or absent and never renders "—"', async () => {
    const { detail, agentRead } = await mountOverview(
      {
        operation: 'deploy',
        domainState: 'active',
        receiptHealth: ['unknown'],
        receiptServices: ['web', 'worker', 'postgres'],
      },
      'srv_preview',
      false,
      undefined,
      undefined,
      undefined,
      undefined,
      { 'preview-machine': 'vps-1' },
    );
    await vi.waitFor(() => detail.getByText('vps-1 · web, worker, postgres'));
    expect(document.body.textContent).not.toContain('—');
    const projected = GithubPreviewResultV1Schema.parse(await agentRead());
    expect(projected.kind).toBe('preview');
    if (projected.kind !== 'preview' || projected.previews[0]?.kind !== 'preview') {
      throw new Error('Expected a ready preview projection');
    }
    expect(projected.previews[0].health).toBeUndefined();
  });

  it('omits Machine cleanly when display name is unavailable instead of leaking raw machineId', async () => {
    const { detail } = await mountOverview(
      {
        operation: 'deploy',
        domainState: 'active',
        receiptHealth: ['healthy'],
        receiptServices: ['web', 'api'],
      },
      'srv_preview',
    );
    await vi.waitFor(() => detail.getByText('health check passing · web, api'));
    expect(document.body.textContent).not.toContain('preview-machine');
  });
});

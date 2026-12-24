import { describe, expect, it } from 'vitest';
import type { PluginInvocationContext } from '@happier-dev/plugin-sdk';
import { encodeBase64 } from '@happier-dev/plugin-sdk/protocol';
import { gitlabRepositoryEventSourceInstanceId } from '@happier-dev/plugin-sdk/scm';
import {
  TriagePrepareReviewWorkspaceInputV1Schema,
  TriagePrepareReviewWorkspaceResultV1Schema,
  TriagePullRequestReviewTargetV1Schema,
} from '@happier-dev/triage-protocol/v1';
import { createPullRequestComparisonPageReader, readPullRequestComparison } from '../../../../apps/cli/src/scm/comparisons/readPullRequestComparisonPage';

import { receiveGitlabWebhook } from './eventActions.js';
import { GITLAB_EVENT_LOCAL_IDS, GITLAB_WEBHOOK_CONTRIBUTION_ID } from './events.js';
import { PLUGIN_MANIFEST } from './manifest.js';
import { GITLAB_EVENT_ACTION_IDS } from './eventActionIds.js';
import { GITLAB_PLUGIN_ID } from './triage/contribution.js';
import { GitlabChangesResultV1Schema } from './triage/detail/contracts.js';
import { listGitlabChanges } from './triage/detailOperations.js';
import { prepareGitlabReviewWorkspaceAction } from './triage/operations.js';
import { createStubGitlabTransport, gitlabTestConfiguredInstance, GITLAB_TEST_ACCOUNT } from './triage/testkit/gitlabTriage.test-support.js';

const baseUrl = 'https://forge.example/gitlab';
const item = '/gitlab/api/v4/projects/acme%2Fwidgets/merge_requests/4';
const sourceInstanceId = gitlabRepositoryEventSourceInstanceId(baseUrl, '77');
const endpointId = 'wh_ep_AAECAwQFBgcICQoLDA0ODw';
const queuedBase = 'a'.repeat(40), queuedHead = 'b'.repeat(40), targetTip = 'c'.repeat(40);
const newerBase = 'd'.repeat(40), newerHead = 'e'.repeat(40);
const project = { id: 77, path_with_namespace: 'acme/widgets' };
const queuedVersion = { id: 23, base_commit_sha: queuedBase, start_commit_sha: targetTip, head_commit_sha: queuedHead,
  state: 'collected', real_size: '1' };
const newerVersion = { ...queuedVersion, id: 24, base_commit_sha: newerBase, head_commit_sha: newerHead };
const file = (path: string) => ({ old_path: path, new_path: path, new_file: false, renamed_file: false, deleted_file: false,
  collapsed: false, too_large: false, diff: '@@ -1 +1 @@\n-old\n+new\n' });

/** GitLab after the push that followed the queued one: only its version list still knows the queued head. */
function gitlabAfterNewerPush(versions: readonly Readonly<{ id: number }>[] = [newerVersion, queuedVersion]) {
  return createStubGitlabTransport({ origin: baseUrl, respond: ({ url }) => {
    const path = new URL(url).pathname;
    if (path === item) return { status: 200, body: { id: 123, iid: 4, project_id: 77, source_project_id: 77,
      title: 'Update widgets', state: 'opened', source_branch: 'feature', target_branch: 'main',
      references: { full: 'acme/widgets!4' }, web_url: `${baseUrl}/acme/widgets/-/merge_requests/4`, sha: newerHead, changes_count: '1',
      diff_refs: { base_sha: newerBase, start_sha: targetTip, head_sha: newerHead } } };
    if (path === `${item}/versions`) return { status: 200, body: versions };
    if (path === `${item}/versions/23`) return { status: 200, body: { ...queuedVersion, diffs: [file('queued.ts')] } };
    if (path === `${item}/diffs`) return { status: 200, body: [file('newer.ts')] };
    if (path === '/gitlab/api/v4/projects/77') return { status: 200, body: { ...project, http_url_to_repo: `${baseUrl}/acme/widgets.git` } };
    return undefined;
  } });
}

async function deliver(transport: ReturnType<typeof createStubGitlabTransport>) {
  const body = new TextEncoder().encode(JSON.stringify({ project, user: { id: 99 }, object_attributes: { id: 123, iid: 4,
    action: 'open', state: 'opened', author_id: 12, source_project_id: 77, target_project_id: 77, source_branch: 'feature',
    target_branch: 'main', source: project, last_commit: { id: queuedHead } } }));
  const admitted: { payload: { reviewTarget: unknown } }[] = [];
  // The authenticated ingress and the host Action transport are the system boundaries.
  const context = { ...transport.context, surface: 'plugin', caller: { kind: 'host', domain: 'ingress', originSurface: 'webhook',
    contribution: { id: GITLAB_WEBHOOK_CONTRIBUTION_ID, qualifiedId: `${GITLAB_PLUGIN_ID}/${GITLAB_WEBHOOK_CONTRIBUTION_ID}` } },
    services: { ...transport.context.services, actions: { execute: async (id: string, input: { payload: { reviewTarget: unknown } }) => {
      if (id === 'automation.event.sources.list') return { kind: 'page', revision: '1', nextCursor: null, definitions: [{
        automationId: 'automation-1', triggerId: 'trigger-1', triggerRevision: 1, sourceSelectorId: '00000000-0000-4000-8000-000000000001',
        eventRef: { pluginId: GITLAB_PLUGIN_ID, localId: GITLAB_EVENT_LOCAL_IDS.pullRequestLifecycle }, sourceInstanceId, sourceContractVersion: 1,
        sourceConfig: { v: 1, credentialRef: GITLAB_TEST_ACCOUNT, repository: { repositoryId: '77', nameWithOwner: 'acme/widgets', baseUrl } },
        filter: null, maximumObservationAgeMs: null, observationTransport: { kind: 'durablePush', webhookEndpointId: endpointId,
          endpointMaterializationRef: { pluginId: GITLAB_PLUGIN_ID, machineId: 'machine-1', materializationId: 'materialization-1' }, observationStartsAt: 0 },
      }] };
      if (id === 'automation.event.source.status.report') return {};
      if (id !== 'automation.event.admit') throw new Error(`Unexpected Action ${id}`);
      admitted.push(input);
      return { results: [{ kind: 'admitted', runId: 'run-1', checkpointSafe: true }] };
    } } } } as unknown as PluginInvocationContext;
  const result = await receiveGitlabWebhook({ v: 1,
    endpoint: { webhookContribution: { pluginId: GITLAB_PLUGIN_ID, localId: GITLAB_WEBHOOK_CONTRIBUTION_ID }, sourceInstanceId, webhookEndpointId: endpointId },
    delivery: { deliveryId: 'delivery-1', attempt: 1, replay: 0, receivedAtMs: 1000, providerDeliveryId: 'gitlab-delivery-1' },
    request: { contentType: 'application/json', headers: [{ name: 'x-gitlab-event', value: 'Merge Request Hook' }],
      rawBodyBytes: body.byteLength, rawBodyBase64: encodeBase64(body, 'base64') },
    verified: { verifier: 'gitlab_token_v1', eventType: 'Merge Request Hook' } }, context);
  return { result, target: admitted[0] && TriagePullRequestReviewTargetV1Schema.parse(admitted[0].payload.reviewTarget) };
}

async function prepareQueued(observed: Readonly<{ baseSha: string; headSha: string; nativeRevision: string }>,
  transport: ReturnType<typeof createStubGitlabTransport>, target: Awaited<ReturnType<typeof deliver>>['target']) {
  const tips: unknown[] = [];
  const context = { ...transport.context, services: { ...transport.context.services, actions: { execute: async (_id: string, input: { sourceTip: unknown }) => {
    tips.push(input.sourceTip);
    return { success: true, targetPath: '/work/widgets', branchName: 'review', created: true, currentness: { kind: 'currentAtObservedHead' } };
  } } } } as unknown as PluginInvocationContext;
  const result = TriagePrepareReviewWorkspaceResultV1Schema.parse(await prepareGitlabReviewWorkspaceAction(
    TriagePrepareReviewWorkspaceInputV1Schema.parse({ v: 1, instance: gitlabTestConfiguredInstance({ localInstanceKey: baseUrl }),
      entryRef: target!.entryRef, lastKnownLocator: target!.lastKnownLocator,
      observed: { ...observed, observedAtMs: 1000, pinnedOccurrence: true },
      workspace: { serverId: 'home-1', machineId: 'machine-1', rootPath: '/work/widgets' } }), context));
  return { result, tips };
}

describe('GitLab Review queued before a newer push', () => {
  it('reviews the version its event named, not the newer one', async () => {
    const transport = gitlabAfterNewerPush();
    const { result, target } = await deliver(transport);
    expect(result).toEqual({ kind: 'settled', disposition: 'accepted' });
    if (target?.comparisonSource.kind !== 'pullRequest' || target.occurrenceNativeRevision === undefined) throw new Error('The queued version was not kept');
    expect(target.comparisonSource.locator).toMatchObject({ baseOid: queuedBase, headOid: queuedHead });

    const prepared = await prepareQueued({ baseSha: queuedBase, headSha: queuedHead,
      nativeRevision: target.occurrenceNativeRevision }, transport, target);
    // The branch already points at the newer push, so the checkout must ask for the commit itself.
    expect(prepared.tips).toEqual([expect.objectContaining({ sourceHeadSha: queuedHead, fetchRef: queuedHead })]);
    if (prepared.result.kind !== 'prepared' || prepared.result.comparisonSource?.kind !== 'pullRequest') throw new Error('The queued Review was not prepared');
    const captured = await readPullRequestComparison({ source: prepared.result.comparisonSource,
      readPage: createPullRequestComparisonPageReader(async (_action, input) =>
        GitlabChangesResultV1Schema.parse(await listGitlabChanges(input, transport.context))) });
    expect(captured).toMatchObject({ state: 'complete', before: queuedBase, after: queuedHead, files: [{ path: 'queued.ts' }] });
  });

  it('refuses a pinned commit pair the merge request never had', async () => {
    const transport = gitlabAfterNewerPush();
    const { target } = await deliver(transport);
    const { result, tips } = await prepareQueued({ baseSha: newerBase, headSha: queuedHead, nativeRevision: queuedHead }, transport, target);
    expect(result).toEqual({ kind: 'refused', reason: 'observedHeadMoved' });
    expect(tips).toEqual([]);
  });

  it('still starts the Review when GitLab has not recorded the version yet', async () => {
    const { result, target } = await deliver(gitlabAfterNewerPush([]));
    expect(result).toEqual({ kind: 'settled', disposition: 'accepted' });
    expect(target?.occurrenceNativeRevision).toBeUndefined();
    expect(target?.comparisonSource).toMatchObject({ locator: { headOid: queuedHead } });
  });

  it('lets the webhook use the connected account it reads the version with', () => {
    const actions = PLUGIN_MANIFEST.contributes.actions;
    const webhook = actions.find(action => action.id === GITLAB_EVENT_ACTION_IDS.webhook);
    const setup = actions.find(action => action.id === GITLAB_EVENT_ACTION_IDS.setup);
    expect(webhook?.hostAccess).toEqual(setup?.hostAccess);
  });
});

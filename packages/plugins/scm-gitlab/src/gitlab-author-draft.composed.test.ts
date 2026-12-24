import { describe, expect, it } from 'vitest';
import { TriagePullRequestReviewTargetV1Schema } from '@happier-dev/triage-protocol/v1';
import type { PluginInvocationContext } from '@happier-dev/plugin-sdk';

import { TriagePreparePullRequestReviewResultV1Schema } from '../../triage/src/actions/entrySessionProtocol.js';
import { readReviewOutcome } from '../../triage/src/corpus/marks/setPinned.js';
import {
  createTriagePullRequestReviewActionTestkit,
  TESTKIT_OBSERVED_REVISION,
  TESTKIT_SELECTED_WORKSPACE,
} from '../../triage/src/sessions/testkit/entrySessionTestkit.test-support.js';
import { GITLAB_EVENT_LOCAL_IDS, normalizeGitlabWebhookDelivery } from './events.js';
import { getGitlabSourceEntryAction, prepareGitlabReviewWorkspaceAction } from './triage/operations.js';
import { createStubGitlabTransport, gitlabTestConfiguredInstance } from './triage/testkit/gitlabTriage.test-support.js';

const project = { id: 77, path_with_namespace: 'team/widgets' };
const gitlabUrl = 'https://gitlab.example/GitLab';

async function prepareGitlabMergeRequest(input: Readonly<{
  author: Readonly<{ id: number; username: string; name: string; bot?: boolean }>;
  action?: 'open' | 'reopen';
  draft: boolean;
  baseRules: Record<string, unknown>;
  webhookAuthorId?: number;
}>) {
  const event = normalizeGitlabWebhookDelivery({
    eventType: 'Merge Request Hook', baseUrl: gitlabUrl, providerDeliveryId: `delivery-${input.action ?? 'open'}-${input.author.id}`,
    receivedAtMs: 1000, rawBody: new TextEncoder().encode(JSON.stringify({
      project,
      user: { id: 99, username: 'maintainer', name: 'Maintainer' },
      object_attributes: {
        id: 123, iid: 17, action: input.action ?? 'open', state: 'opened',
        author_id: input.webhookAuthorId ?? input.author.id,
        source_project_id: 77, target_project_id: 77, source_branch: 'feature', target_branch: 'main',
        source: project, last_commit: { id: TESTKIT_OBSERVED_REVISION.headSha }, draft: input.draft,
      },
    })),
  });
  if (event?.eventRef.localId !== GITLAB_EVENT_LOCAL_IDS.pullRequestLifecycle || !('reviewTarget' in event.payload)) {
    throw new Error('Expected GitLab merge request lifecycle delivery');
  }
  const target = TriagePullRequestReviewTargetV1Schema.parse(event.payload.reviewTarget);
  const { baseSha, headSha } = TESTKIT_OBSERVED_REVISION;
  const transport = createStubGitlabTransport({ origin: gitlabUrl, respond: ({ url }) => {
    const path = new URL(url).pathname;
    if (path === '/GitLab/api/v4/projects/team%2Fwidgets/merge_requests/17') return { status: 200, body: {
      id: 123, iid: 17, project_id: 77, source_project_id: 77, target_project_id: 77,
      title: 'Update widgets', state: 'opened', draft: !input.draft, author: input.author,
      source_branch: 'feature', target_branch: 'main', references: { full: 'team/widgets!17' },
      web_url: `${gitlabUrl}/team/widgets/-/merge_requests/17`, sha: headSha,
      diff_refs: { base_sha: baseSha, head_sha: headSha },
    } };
    if (path.endsWith('/merge_requests/17/pipelines')) return { status: 200, body: [] };
    if (path.endsWith('/api/v4/user')) return { status: 200, body: { id: 99, username: 'maintainer' } };
    if (path.endsWith('/api/v4/projects/77')) return { status: 200, body: {
      ...project, http_url_to_repo: `${gitlabUrl}/team/widgets.git`,
    } };
    return undefined;
  } });
  // The host filesystem/SCM boundary supplies the workspace materialized by the source.
  const context = { ...transport.context, services: { ...transport.context.services,
    actions: { execute: async () => ({ success: true, targetPath: TESTKIT_SELECTED_WORKSPACE.rootPath,
      branchName: 'feature', created: false, currentness: { kind: 'currentAtObservedHead' } }) },
  } } as PluginInvocationContext;
  const h = await createTriagePullRequestReviewActionTestkit({ baseRules: input.baseRules,
    caller: { kind: 'automationRun', runId: 'gitlab-review-run', automationId: 'gitlab-review', cause: { kind: 'event' } },
    forge: {
      target,
      instance: gitlabTestConfiguredInstance({ localInstanceKey: gitlabUrl }),
      get: (request) => getGitlabSourceEntryAction(request, transport.context),
      prepare: (request) => prepareGitlabReviewWorkspaceAction(request, context),
    },
  });
  const result = TriagePreparePullRequestReviewResultV1Schema.parse(await h.invoke('entries/prepare-pull-request-review-v1', {
    ...h.savedInput, reviewTarget: target, expectedHeadSha: event.payload.pullRequest.headSha,
    ruleOccurrence: event.payload.pullRequest,
  }));
  return { result, outcome: await readReviewOutcome({ collections: h.collections, entryRef: target.entryRef }),
    requests: transport.requests.map(({ method, url }) => `${method} ${url}`).sort() };
}

describe('GitLab merge request review rules', () => {
  it('skips a draft and prepares a ready occurrence', async () => {
    const baseRules = { skipDrafts: true };
    const author = { id: 12, username: 'alex', name: 'Alex' };
    const draft = await prepareGitlabMergeRequest({ author, draft: true, baseRules });
    const ready = await prepareGitlabMergeRequest({ author, action: 'reopen', draft: false, baseRules });
    expect(ready.result.status).toBe('prepared');
    expect(draft.result).toMatchObject({ status: 'skipped', reason: 'draft' });
    expect(draft.outcome.reviewSkip).toMatchObject({ reason: 'draft', occurrence: { baseRef: 'main' } });
  });

  it('prepares a bot-only rule using the existing merge request read', async () => {
    const author = { id: 13, username: 'review-service', name: 'Review service', bot: true };
    const unfiltered = await prepareGitlabMergeRequest({ author, draft: false, baseRules: {} });
    const filtered = await prepareGitlabMergeRequest({ author, draft: false, baseRules: { authorKinds: ['bot'] } });
    expect(filtered.result.status).toBe('prepared');
    expect(filtered.requests).toEqual(unfiltered.requests);
  });

  it.each([false, undefined])('keeps the author unknown when REST bot is %s', async (bot) => {
    const { result, outcome } = await prepareGitlabMergeRequest({
      author: { id: 12, username: 'alex', name: 'Alex', ...(bot === undefined ? {} : { bot }) },
      draft: false, baseRules: { authorKinds: ['human'] },
    });
    expect(result).toMatchObject({ status: 'skipped', reason: 'authorKind' });
    expect(outcome.reviewSkip).toMatchObject({ reason: 'authorKind', occurrence: { authorKind: 'unsupported' } });
  });

  it('does not use a bot flag for a different author from the webhook author', async () => {
    const { result, outcome } = await prepareGitlabMergeRequest({
      author: { id: 13, username: 'review-service', name: 'Review service', bot: true },
      webhookAuthorId: 12, draft: false, baseRules: { authorKinds: ['bot'] },
    });
    expect(result).toMatchObject({ status: 'skipped', reason: 'authorKind' });
    expect(outcome.reviewSkip).toMatchObject({ reason: 'authorKind', occurrence: { authorKind: 'unsupported' } });
  });
});

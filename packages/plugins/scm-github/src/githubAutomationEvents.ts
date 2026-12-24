import { GITHUB_MANAGED_PREVIEW_EVENT_LOCAL_ID_V1, GITHUB_MANAGED_PUSH_EVENT_LOCAL_ID_V1 } from '@happier-dev/plugin-sdk/events';
import type { PluginJsonSchema } from '@happier-dev/plugin-sdk/protocol';
import { ScmHostingPullRequestLifecycleActionV1ProtocolSchema, ScmHostingPullRequestLifecycleV1ProtocolSchema } from '@happier-dev/plugin-sdk/protocol';
import { TriagePullRequestReviewTargetV1Schema, type TriagePullRequestReviewTargetV1 } from '@happier-dev/triage-protocol/v1';

import { GITHUB_PLUGIN_ID } from './observations/githubProviderContracts.js';
import type { GithubWorkItemEventMetadata } from './observations/githubWorkItemEventMetadata.js';
import type { GithubChecksConditionSnapshotV1 } from './triage/checksCondition.js';
import { GithubDeploymentReviewEventV1Schema } from './actions/deploymentReviewProtocol.js';
import { GITHUB_TRIAGE_CONTRIBUTION_LOCAL_ID_V1 } from './triage/contribution.js';
import { buildGithubEntryLocalRef } from './triage/identity.js';
import { buildGithubEntryLocator, parseGithubRoutingToken } from './triage/locator.js';
import { toTriageLocator } from './triage/mapping/protocol.js';

export const GITHUB_AUTOMATION_EVENT_LOCAL_IDS = Object.freeze({
  issueLabeled: 'automation/issue-labeled-v1',
  issueOpened: 'automation/issue-opened-v1',
  pullRequestMerged: 'automation/pull-request-merged-v1',
  pullRequestOpened: 'automation/pull-request-opened-v1',
  pullRequestLifecycle: GITHUB_MANAGED_PREVIEW_EVENT_LOCAL_ID_V1,
  push: GITHUB_MANAGED_PUSH_EVENT_LOCAL_ID_V1,
  checksCompleted: 'automation/pull-request-checks-completed-v1',
  checksFailed: 'automation/pull-request-checks-failed-v1',
  checksPassed: 'automation/pull-request-checks-passed-v1',
  deploymentReview: 'automation/deployment-review-v1',
} as const);

export type GithubAutomationEventKindV1 = keyof typeof GITHUB_AUTOMATION_EVENT_LOCAL_IDS;
export type GithubAutomationEventLocalIdV1 = (typeof GITHUB_AUTOMATION_EVENT_LOCAL_IDS)[GithubAutomationEventKindV1];

export type GithubAutomationEventRefV1 = Readonly<{
  pluginId: typeof GITHUB_PLUGIN_ID;
  localId: GithubAutomationEventLocalIdV1;
}>;

export type GithubAutomationEventRepositoryV1 = Readonly<{
  repositoryId: string;
  nameWithOwner: string;
}>;

const GITHUB_DECIMAL_ID_PATTERN = /^[1-9][0-9]*$/;
const GITHUB_COMMIT_SHA_PATTERN = /^[a-fA-F0-9]{40}$/;

type ScmHostingPullRequestLifecycleV1 = ReturnType<typeof ScmHostingPullRequestLifecycleV1ProtocolSchema.parse>;
export type GithubPullRequestLifecycleV1 = ScmHostingPullRequestLifecycleV1 & Readonly<{
  headSha: string;
  headRef: string;
  baseSha?: string;
}>;

const basePullRequestLifecycleJsonSchema = ScmHostingPullRequestLifecycleV1ProtocolSchema.jsonSchema as Readonly<{
  properties?: Readonly<Record<string, PluginJsonSchema>>;
  required?: readonly string[];
  [key: string]: unknown;
}>;

const GITHUB_PULL_REQUEST_LIFECYCLE_JSON_SCHEMA: PluginJsonSchema = {
  ...basePullRequestLifecycleJsonSchema,
  properties: {
    ...basePullRequestLifecycleJsonSchema.properties,
    id: { type: 'string', pattern: '^[1-9][0-9]*$' },
    headSha: { type: 'string', pattern: '^[a-fA-F0-9]{40}$' },
    headRef: { type: 'string', minLength: 1 },
    baseSha: { type: 'string', pattern: '^[a-fA-F0-9]{40}$' },
  },
  required: Array.from(new Set([...(basePullRequestLifecycleJsonSchema.required ?? []), 'headSha', 'headRef'])),
};

/** Provider facts only: admission and fork policy belong to the consuming Workflow. */
export const GithubPullRequestLifecycleActionV1Schema = ScmHostingPullRequestLifecycleActionV1ProtocolSchema;
export const GithubPullRequestLifecycleV1Schema = Object.freeze({
  jsonSchema: GITHUB_PULL_REQUEST_LIFECYCLE_JSON_SCHEMA,
  parse(value: unknown): GithubPullRequestLifecycleV1 {
    const input = value && typeof value === 'object' && !Array.isArray(value) ? value : {};
    const { baseSha, ...lifecycle } = input as Record<string, unknown>;
    const parsed = ScmHostingPullRequestLifecycleV1ProtocolSchema.parse(lifecycle);
    if (!GITHUB_DECIMAL_ID_PATTERN.test(parsed.id)) {
      throw new TypeError('GitHub pull request lifecycle id must be a positive decimal integer');
    }
    if (typeof parsed.headSha !== 'string' || !GITHUB_COMMIT_SHA_PATTERN.test(parsed.headSha)) {
      throw new TypeError('GitHub pull request lifecycle headSha must be a 40-hex commit SHA');
    }
    if (typeof parsed.headRef !== 'string' || parsed.headRef.length === 0) {
      throw new TypeError('GitHub pull request lifecycle headRef must be a non-empty string');
    }
    if (baseSha !== undefined && (typeof baseSha !== 'string' || !GITHUB_COMMIT_SHA_PATTERN.test(baseSha))) {
      throw new TypeError('GitHub pull request lifecycle baseSha must be a 40-hex commit SHA');
    }
    return { ...parsed, headSha: parsed.headSha, headRef: parsed.headRef,
      ...(baseSha === undefined ? {} : { baseSha: baseSha.toLowerCase() }) };
  },
});

type GithubTitledEventItem = Readonly<{ id: string; number: number; title: string }> & GithubWorkItemEventMetadata;
/**
 * The commit a merged pull request put on its own repository's branch. Only GitHub's merged event carries it:
 * somebody with write access made it, so the pull request's author no longer controls what it holds.
 */
export function readGithubMergedPullRequestCommit(ref: Readonly<{ pluginId: string; localId: string }>, pullRequest: unknown): string | null {
  if (ref.pluginId !== GITHUB_PLUGIN_ID || ref.localId !== GITHUB_AUTOMATION_EVENT_LOCAL_IDS.pullRequestMerged
    || typeof pullRequest !== 'object' || pullRequest === null || !('mergeCommitSha' in pullRequest)) return null;
  const { mergeCommitSha } = pullRequest;
  return typeof mergeCommitSha === 'string' && GITHUB_COMMIT_SHA_PATTERN.test(mergeCommitSha) ? mergeCommitSha : null;
}

type GithubMergedPullRequestEventItem = Readonly<{ id: string; number: number; mergeCommitSha: string }> & GithubWorkItemEventMetadata;

export type GithubAutomationEventPayloadV1 =
  | Readonly<{ repository: GithubAutomationEventRepositoryV1; pullRequest: GithubPullRequestLifecycleV1; reviewTarget: TriagePullRequestReviewTargetV1 }>
  | Readonly<{ repository: GithubAutomationEventRepositoryV1; deploymentReview: ReturnType<typeof GithubDeploymentReviewEventV1Schema.parse> }>
  | Readonly<{ repository: GithubAutomationEventRepositoryV1; checks: GithubChecksConditionSnapshotV1 }>
  | Readonly<{
      repository: GithubAutomationEventRepositoryV1;
      ref: string;
      before: string;
      after: string;
    }>
  | Readonly<{
      repository: GithubAutomationEventRepositoryV1;
      issue: GithubTitledEventItem;
      label?: string;
    }>
  | Readonly<{ repository: GithubAutomationEventRepositoryV1; pullRequest: GithubPullRequestLifecycleV1 }>
  | Readonly<{
      repository: GithubAutomationEventRepositoryV1;
      pullRequest: GithubMergedPullRequestEventItem;
    }>;

export type GithubAutomationEventFactsV1 =
  | Readonly<{ kind: 'pullRequestLifecycle'; repository: GithubAutomationEventRepositoryV1; pullRequest: GithubPullRequestLifecycleV1 }>
  | Readonly<{ kind: 'deploymentReview'; repository: GithubAutomationEventRepositoryV1; deploymentReview: ReturnType<typeof GithubDeploymentReviewEventV1Schema.parse> }>
  | Readonly<{ kind: 'checksCompleted' | 'checksFailed' | 'checksPassed'; repository: GithubAutomationEventRepositoryV1; checks: GithubChecksConditionSnapshotV1 }>
  | Readonly<{
      kind: 'push';
      repository: GithubAutomationEventRepositoryV1;
      ref: string;
      before: string;
      after: string;
    }>
  | Readonly<{
      kind: 'issueOpened';
      repository: GithubAutomationEventRepositoryV1;
      issue: GithubTitledEventItem;
    }>
  | Readonly<{
      kind: 'issueLabeled';
      repository: GithubAutomationEventRepositoryV1;
      issue: GithubTitledEventItem;
      label?: string;
    }>
  | Readonly<{
      kind: 'pullRequestOpened';
      repository: GithubAutomationEventRepositoryV1;
      pullRequest: GithubPullRequestLifecycleV1;
    }>
  | Readonly<{
      kind: 'pullRequestMerged';
      repository: GithubAutomationEventRepositoryV1;
      pullRequest: GithubMergedPullRequestEventItem;
    }>;

const REPOSITORY_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  properties: {
    repositoryId: { type: 'string', minLength: 1, maxLength: 512, pattern: '^[1-9][0-9]*$' },
    nameWithOwner: { type: 'string', minLength: 3, maxLength: 512 },
  },
  required: ['repositoryId', 'nameWithOwner'],
} satisfies PluginJsonSchema;

const WORK_ITEM_METADATA_PROPERTIES = {
  labels: { type: 'array', items: { type: 'string', minLength: 1 } },
  assignees: { type: 'array', items: { type: 'string', minLength: 1 } },
} satisfies Record<keyof GithubWorkItemEventMetadata, PluginJsonSchema>;

const TITLED_ITEM_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  properties: {
    id: { type: 'string', minLength: 1, maxLength: 512, pattern: '^[1-9][0-9]*$' },
    number: { type: 'integer', minimum: 1 },
    title: { type: 'string', maxLength: 1024 },
    ...WORK_ITEM_METADATA_PROPERTIES,
  },
  required: ['id', 'number', 'title'],
} satisfies PluginJsonSchema;

const PULL_REQUEST_MERGED_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  properties: {
    id: { type: 'string', minLength: 1, maxLength: 512, pattern: '^[1-9][0-9]*$' },
    number: { type: 'integer', minimum: 1 },
    mergeCommitSha: { type: 'string', minLength: 1, maxLength: 512 },
    ...WORK_ITEM_METADATA_PROPERTIES,
  },
  required: ['id', 'number', 'mergeCommitSha'],
} satisfies PluginJsonSchema;

function payloadSchema(
  properties: Readonly<Record<string, PluginJsonSchema>>,
  required: readonly string[],
): PluginJsonSchema {
  return {
    type: 'object',
    additionalProperties: false,
    properties: { repository: REPOSITORY_SCHEMA, ...properties },
    required: ['repository', ...required],
  };
}

export const GITHUB_CHECKS_SNAPSHOT_SCHEMA = {
  type: 'object', additionalProperties: false,
  properties: {
    pullRequestNumber: { type: 'integer', minimum: 1 },
    headSha: { type: 'string', pattern: '^[a-fA-F0-9]{40}$' },
    currentHeadSha: { anyOf: [{ type: 'string', pattern: '^[a-fA-F0-9]{40}$' }, { type: 'null' }] },
    selection: { type: 'string', enum: ['all', 'required'] },
    state: { type: 'string', enum: ['passed', 'failed', 'pending', 'neutral', 'none', 'unknown', 'superseded'] },
    complete: { type: 'boolean' }, passed: { type: 'boolean' },
    failure: { type: 'object', additionalProperties: false, properties: {
      class: { type: 'string', enum: ['authentication', 'permission', 'rateLimit', 'transient', 'unsupportedContract', 'unknown'] },
      code: { type: 'string', minLength: 1 }, retryNotBeforeMs: { type: 'number' },
    }, required: ['class', 'code'] },
  }, required: ['pullRequestNumber', 'headSha', 'currentHeadSha', 'selection', 'state', 'complete', 'passed'],
} satisfies PluginJsonSchema;

export const GITHUB_AUTOMATION_EVENT_CATALOG = Object.freeze([
  Object.freeze({ kind: 'pullRequestLifecycle' as const, localId: GITHUB_AUTOMATION_EVENT_LOCAL_IDS.pullRequestLifecycle,
    title: { key: 'plugins.scmGithub.text.githubPullRequestLifecycleChanged', fallback: 'GitHub pull request lifecycle changed' }, description: { key: 'plugins.scmGithub.text.aPullRequestOpenedReopenedSynchronizedClosed', fallback: 'A pull request opened, reopened, synchronized, closed or merged.' },
    payloadSchema: payloadSchema({ pullRequest: GithubPullRequestLifecycleV1Schema.jsonSchema,
      reviewTarget: TriagePullRequestReviewTargetV1Schema.jsonSchema }, ['pullRequest', 'reviewTarget']),
  }),
  Object.freeze({ kind: 'deploymentReview' as const, localId: GITHUB_AUTOMATION_EVENT_LOCAL_IDS.deploymentReview,
    title: { key: 'plugins.scmGithub.text.githubDeploymentReviewChanged', fallback: 'GitHub deployment review changed' }, description: { key: 'plugins.scmGithub.text.aMonitoredDeploymentEnvironmentNeedsReviewOr', fallback: 'A monitored deployment environment needs review or has resolved.' },
    payloadSchema: payloadSchema({ deploymentReview: GithubDeploymentReviewEventV1Schema.jsonSchema }, ['deploymentReview']),
  }),
  ...(['checksCompleted', 'checksFailed', 'checksPassed'] as const).map((kind) => Object.freeze({
    kind, localId: GITHUB_AUTOMATION_EVENT_LOCAL_IDS[kind],
    title: { key: `plugins.github.automation.${kind}.title`, fallback: `GitHub pull request checks ${kind === 'checksCompleted' ? 'completed' : kind === 'checksFailed' ? 'failed' : 'passed'}` },
    description: { key: 'plugins.scmGithub.text.theSelectedPullRequestHeadChecksChanged', fallback: 'The selected pull request head checks changed to the requested condition.' },
    payloadSchema: payloadSchema({ checks: GITHUB_CHECKS_SNAPSHOT_SCHEMA }, ['checks']),
  })),
  Object.freeze({
    kind: 'issueOpened' as const,
    localId: GITHUB_AUTOMATION_EVENT_LOCAL_IDS.issueOpened,
    title: { key: 'plugins.scmGithub.text.githubIssueOpened', fallback: 'GitHub issue opened' },
    description: { key: 'plugins.scmGithub.text.aNewIssueWasOpenedInA', fallback: 'A new issue was opened in a GitHub repository.' },
    payloadSchema: payloadSchema({ issue: TITLED_ITEM_SCHEMA }, ['issue']),
  }),
  Object.freeze({
    kind: 'issueLabeled' as const,
    localId: GITHUB_AUTOMATION_EVENT_LOCAL_IDS.issueLabeled,
    title: { key: 'plugins.scmGithub.text.githubIssueLabeled', fallback: 'GitHub issue labeled' },
    description: { key: 'plugins.scmGithub.text.aLabelWasAddedToAnIssue', fallback: 'A label was added to an issue in a GitHub repository.' },
    payloadSchema: payloadSchema({ issue: TITLED_ITEM_SCHEMA, label: { type: 'string', minLength: 1 } }, ['issue']),
  }),
  Object.freeze({
    kind: 'pullRequestMerged' as const,
    localId: GITHUB_AUTOMATION_EVENT_LOCAL_IDS.pullRequestMerged,
    title: { key: 'plugins.scmGithub.text.githubPullRequestMerged', fallback: 'GitHub pull request merged' },
    description: { key: 'plugins.scmGithub.text.aPullRequestWasMergedInA', fallback: 'A pull request was merged in a GitHub repository.' },
    payloadSchema: payloadSchema({ pullRequest: PULL_REQUEST_MERGED_SCHEMA }, ['pullRequest']),
  }),
  Object.freeze({
    kind: 'pullRequestOpened' as const,
    localId: GITHUB_AUTOMATION_EVENT_LOCAL_IDS.pullRequestOpened,
    title: { key: 'plugins.scmGithub.text.githubPullRequestOpened', fallback: 'GitHub pull request opened' },
    description: { key: 'plugins.scmGithub.text.aNewPullRequestWasOpenedIn', fallback: 'A new pull request was opened in a GitHub repository.' },
    payloadSchema: payloadSchema({ pullRequest: GithubPullRequestLifecycleV1Schema.jsonSchema }, ['pullRequest']),
  }),
  Object.freeze({
    kind: 'push' as const,
    localId: GITHUB_AUTOMATION_EVENT_LOCAL_IDS.push,
    title: { key: 'plugins.scmGithub.text.githubRepositoryPushed', fallback: 'GitHub repository pushed' },
    description: { key: 'plugins.scmGithub.text.commitsWerePushedToAGithubRepository', fallback: 'Commits were pushed to a GitHub repository ref.' },
    payloadSchema: payloadSchema({
      ref: { type: 'string', minLength: 1, maxLength: 512 },
      before: { type: 'string', minLength: 1, maxLength: 512 },
      after: { type: 'string', minLength: 1, maxLength: 512 },
    }, ['ref', 'before', 'after']),
  }),
]);

const GITHUB_AUTOMATION_EVENT_LOCAL_ID_SET = new Set<GithubAutomationEventLocalIdV1>(
  Object.values(GITHUB_AUTOMATION_EVENT_LOCAL_IDS),
);

export function isGithubAutomationEventLocalId(value: string): value is GithubAutomationEventLocalIdV1 {
  return GITHUB_AUTOMATION_EVENT_LOCAL_ID_SET.has(value as GithubAutomationEventLocalIdV1);
}

export function githubAutomationEventRef(kind: GithubAutomationEventKindV1): GithubAutomationEventRefV1 {
  return Object.freeze({
    pluginId: GITHUB_PLUGIN_ID,
    localId: GITHUB_AUTOMATION_EVENT_LOCAL_IDS[kind],
  });
}

export function normalizeGithubAutomationEvent(input: GithubAutomationEventFactsV1): Readonly<{
  eventRef: GithubAutomationEventRefV1;
  payload: GithubAutomationEventPayloadV1;
}> {
  const eventRef = githubAutomationEventRef(input.kind);
  switch (input.kind) {
    case 'deploymentReview':
      return Object.freeze({ eventRef, payload: Object.freeze({ repository: input.repository, deploymentReview: input.deploymentReview }) });
    case 'checksCompleted':
    case 'checksFailed':
    case 'checksPassed':
      return Object.freeze({ eventRef, payload: Object.freeze({ repository: input.repository, checks: input.checks }) });
    case 'push':
      return Object.freeze({
        eventRef,
        payload: Object.freeze({
          repository: input.repository,
          ref: input.ref,
          before: input.before,
          after: input.after,
        }),
      });
    case 'issueOpened':
      return Object.freeze({ eventRef, payload: Object.freeze({ repository: input.repository, issue: input.issue }) });
    case 'issueLabeled':
      return Object.freeze({ eventRef, payload: Object.freeze({ repository: input.repository, issue: input.issue,
        ...(input.label === undefined ? {} : { label: input.label }) }) });
    case 'pullRequestOpened': {
      const { baseSha: _, ...pullRequest } = input.pullRequest;
      return Object.freeze({ eventRef, payload: Object.freeze({ repository: input.repository, pullRequest }) });
    }
    case 'pullRequestLifecycle': {
      const entry = buildGithubEntryLocalRef({ kindId: 'pull-request', repositoryId: input.repository.repositoryId,
        nativeItemId: input.pullRequest.number });
      const repository = parseGithubRoutingToken(input.repository.nameWithOwner);
      const locator = repository === null ? null : buildGithubEntryLocator({ ...repository,
        entryNumber: String(input.pullRequest.number), webUrl: undefined });
      if (entry === null || locator === null) throw new TypeError('GitHub lifecycle occurrence has no representable Review target');
      const { baseSha, ...pullRequest } = input.pullRequest;
      const reviewTarget = TriagePullRequestReviewTargetV1Schema.parse({
        entryRef: { source: { pluginId: GITHUB_PLUGIN_ID, localId: GITHUB_TRIAGE_CONTRIBUTION_LOCAL_ID_V1 }, ...entry },
        lastKnownLocator: toTriageLocator(locator),
        comparisonSource: { kind: 'pullRequest', locator: { providerId: 'github',
          repository: input.repository.nameWithOwner, number: pullRequest.number, headOid: pullRequest.headSha,
          ...(baseSha === undefined ? {} : { baseOid: baseSha }) } },
        ...(baseSha === undefined ? {} : { occurrenceNativeRevision: pullRequest.headSha }),
      });
      return Object.freeze({
        eventRef,
        payload: Object.freeze({ repository: input.repository, pullRequest, reviewTarget }),
      });
    }
    case 'pullRequestMerged':
      return Object.freeze({
        eventRef,
        payload: Object.freeze({ repository: input.repository, pullRequest: input.pullRequest }),
      });
  }
}

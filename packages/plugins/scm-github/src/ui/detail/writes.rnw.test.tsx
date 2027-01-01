// @vitest-environment jsdom
// The package compiles JSX with the classic runtime, so `React` must be in scope.
import React, { act } from 'react';
import { Animated } from 'react-native';
import { PluginError, type JsonValue } from '@happier-dev/plugin-sdk';
import type { ActionApprovalRequestCreatedResult } from '@happier-dev/plugin-sdk/actions';
import { createReviewCommentLinkedIssueIdV1 } from '@happier-dev/plugin-sdk/reviews';
import { createPluginUiActionControlTestHost, createPluginUiTestkit, createSurfaceContextFixture } from '@happier-dev/plugin-sdk/testing';
import type { PluginUiTestkit, PluginUiTestkitExecuteActionInput } from '@happier-dev/plugin-sdk/testing';
import { createPluginUiRnwSemanticSurfaceAdapter } from '@happier-dev/plugin-ui/testing';
import { completeReviewComment, createReviewPublicationPreviewFixture } from '../../../../../plugin-ui/src/testing/reviewPublicationPreview.testSupport.js';
import { HAPPIER_MOTION_V1 } from '@happier-dev/plugin-ui/components';
import { TriageDetailPanelNavigationProvider, TriageEvidenceDisclosureProvider, TriagePostMutationCompletionProvider,
  type TriageDetailPanelNavigationV1,
  type TriageDetailPrimaryWriteHostV1, type TriageDetailPrimaryWriteV1, type TriageDetailStatusOfferV1 } from '@happier-dev/triage-sources/ui';
import { SessionPullRequestNativeStatusV1Schema, TriageDetailSurfaceInputV1Schema,
  type TriageDetailSurfaceInputV1, type TriagePullRequestStatusV1 } from '@happier-dev/triage-protocol/v1';
import { projectNativeJsonValueForTransport } from '@happier-dev/plugin-sdk/protocol';
import { projectTargetActionApprovalOperandRows, resolveTargetActionConfirmationPresentation } from '@happier-dev/protocol/actions/actionApprovalPresentation';
import { projectTargetActionApprovalInput } from '@happier-dev/protocol/actions/targetActionApprovalInputProjection';
import { PluginManifestV2Schema } from '@happier-dev/protocol/plugins/manifest';
import { resolvePluginLocalizedStringV2Text } from '@happier-dev/protocol/plugins/contributions/public-types';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { GITHUB_CONNECTED_ACCOUNT_PURPOSE, GITHUB_PLUGIN_ID } from '../../observations/githubProviderContracts.js';
import {
  GITHUB_TRIAGE_DETAIL_ACTION_IDS_V1,
  GITHUB_TRIAGE_MUTATION_ACTION_IDS_V1,
} from '../../triage/contribution.js';

import { renderSurface } from '../renderSurface.js';
import { buildGithubPullRequestOperationsV1 } from '../../triage/pullRequestOperations.js';
import { GithubCapabilitiesResultV1Schema, GithubOverviewResultV1Schema } from '../../triage/detail/contracts.js';
import { GithubPullRequestMergeResultV1Schema, GithubPullRequestNativeMergeResultV1Schema,
  GithubPullRequestMarkReadyResultV1Schema } from '../../triage/mutations/contracts.js';
import { GITHUB_WRITE_REFUSAL_COPY_V1, withGithubOperationOutcomeV1 } from '../../triage/mutations/outcome.js';
import { projectGithubRepositoryCapabilities } from '../../triage/capabilities.js';
import { PLUGIN_MANIFEST } from '../../manifest.js';
import { readTriageActivityNextV1 } from '../../../../triage/src/ui/detail/activityAgent.js';

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const SOURCE_CONTRIBUTION = Object.freeze({
  pluginId: GITHUB_PLUGIN_ID,
  localId: 'github-forge',
});
const CONFIGURED_INSTANCE = Object.freeze({
  v: 1,
  instance: Object.freeze({
    source: SOURCE_CONTRIBUTION,
    sourceInstanceId: '9d2a6b1e-6c1a-4b7d-9f31-1d4a6c8b2e70',
  }),
  binding: Object.freeze({
    purpose: GITHUB_CONNECTED_ACCOUNT_PURPOSE,
    account: Object.freeze({
      service: Object.freeze({ pluginId: GITHUB_PLUGIN_ID, localId: 'github-account' }),
      accountId: 'account-1',
    }),
  }),
  localInstanceKey: 'github.com',
  configuration: Object.freeze({ v: 1, token: 'github-configuration-token-v1' }),
});

const OBSERVED_HEAD = 'b3f1c0a9d2e4f60718293a4b5c6d7e8f90a1b2c3';

function launchInput(
  state: Readonly<{ presentation: string; nativeLabel: string }>,
  kindId: 'pull-request' | 'issue' = 'pull-request',
  linkedSessions: readonly JsonValue[] = [],
  panel?: 'overview' | 'actions',
): JsonValue {
  return {
    v: 1,
    ...(panel === undefined ? {} : { panel }),
    instance: CONFIGURED_INSTANCE,
    observation: {
      entryRef: {
        source: SOURCE_CONTRIBUTION,
        kindId,
        collisionScope: 'github:1296269',
        entryId: '1284',
      },
      observedAtMs: 1_760_000_700_000,
      locator: {
        v: 1,
        webUrl: kindId === 'issue'
          ? 'https://github.com/octo-org/example-app/issues/1284'
          : 'https://github.com/octo-org/example-app/pull/1284',
        displayPath: 'octo-org/example-app#1284',
        routingToken: 'octo-org/example-app',
      },
      snapshot: {
        v: 1,
        title: 'Consolidate the duplicated normalizer',
        scopeLabel: 'octo-org/example-app',
        state,
        facts: [],
        ...(kindId === 'pull-request' ? {
          reviewRevision: {
            baseSha: '1b0847af63d5c1e299f2c1a7d4b6e08f3a5c9d2e',
            headSha: OBSERVED_HEAD,
            nativeRevision: OBSERVED_HEAD,
          },
        } : {}),
      },
      viewer: { involvement: ['reviewRequested'] },
    },
    linkedSessions,
  } as JsonValue;
}

const APPLIED_OBSERVATION = {
  kind: 'present',
  localRef: { kindId: 'pull-request', collisionScope: 'github:1296269', entryId: '1284' },
  locator: {
    v: 1,
    webUrl: 'https://github.com/octo-org/example-app/pull/1284',
    displayPath: 'octo-org/example-app#1284',
    routingToken: 'octo-org/example-app',
  },
  snapshot: {
    v: 1,
    title: 'Consolidate the duplicated normalizer',
    scopeLabel: 'octo-org/example-app',
    state: { presentation: 'resolved', nativeLabel: 'Merged' },
    facts: [],
  },
  viewer: { involvement: ['reviewRequested'] },
} as const;

/** The production capability projector's own operation set: relationship Actions carry no capability preflight. */
const FIXTURE_OPERATIONS: Readonly<Record<string, JsonValue>> = projectGithubRepositoryCapabilities({
  kind: 'readable', repositoryId: '1296269', repositoryKey: 'octo-org/example-app',
  mergeSettings: { merge: true, squash: true, rebase: true }, archived: false, hasIssues: true,
}).operations;

const recorded: { action: unknown; input: unknown }[] = [];
const mounted: PluginUiTestkit[] = [];
let hostPrimaryWrites = 0;
let rawPrimaryWrites = 0;
let hostCloseWrites = 0;
let rawCloseWrites = 0;
const actionHosts = new WeakMap<PluginUiTestkit, ReturnType<typeof createPluginUiActionControlTestHost>>();
function actionHost(fixture: PluginUiTestkit) {
  const host = actionHosts.get(fixture);
  if (!host) throw new Error('Missing control host');
  return host;
}
async function pressMerge(fixture: PluginUiTestkit) {
  if (actionHost(fixture).presentation('Merge pull request')) return actionHost(fixture).press('Merge pull request');
  return fixture.press(await fixture.getByRole('button', { name: 'Merge pull request' }));
}
async function mergeDisabled(fixture: PluginUiTestkit) {
  return actionHost(fixture).presentation('Merge pull request')?.disabled
    ?? (await fixture.getByRole('button', { name: 'Merge pull request' })).state?.disabled;
}
let nextResult: JsonValue = { kind: 'applied', effect: 'changed', observation: APPLIED_OBSERVATION };
let nextActionGate: Promise<JsonValue> | null = null;
let nextOverviewGate: Promise<JsonValue> | null = null;
let nextActionError: unknown | null = null;
const displayedMergeMessage = 'Keep one owner.\r\n\r\nCo-authored-by: Claude <noreply@anthropic.com>\r\n';
const preparedMergeMessage = { commitTitle: 'Consolidate the duplicated normalizer (#1284)',
  commitMessage: `${displayedMergeMessage}\r\nCo-authored-by: Claude <noreply@anthropic.com>` };
let confirmMerge: ((input: unknown) => Promise<boolean>) | undefined;
let completedMutations = 0;
let nextCapabilities: JsonValue = {
  kind: 'capabilities',
  mergeSettings: { merge: true, squash: true, rebase: true },
  operations: { ...FIXTURE_OPERATIONS },
  mergeMethods: { merge: { kind: 'available' }, squash: { kind: 'available' }, rebase: { kind: 'available' } },
};

/** Host transport fixture uses the production offer owner, never a UI fallback. */
function overviewFixture(launch: TriageDetailSurfaceInputV1): JsonValue {
  const overview = GithubOverviewResultV1Schema.parse(nextOverview);
  if (overview.kind !== 'overview' || overview.kindId !== 'pull-request' || overview.pullRequestStatus !== undefined) return nextOverview;
  const capabilities = GithubCapabilitiesResultV1Schema.parse(nextCapabilities);
  const instance = launch.instance;
  if ('source' in instance.binding && instance.binding.source === 'accountData') {
    throw new Error('The GitHub fixture requires a native or Connected Account binding.');
  }
  const status: TriagePullRequestStatusV1 = { kind: 'status', observedAtMs: overview.observedAtMs,
    checks: null, review: null, facts: [],
    merge: { state: overview.draft ? 'blocked' : 'unknown', blocker: overview.draft ? 'Draft pull request' : null,
      draft: overview.draft, nativeState: overview.draft ? 'DRAFT' : 'UNKNOWN' },
    branch: overview.headBranch === undefined || overview.baseBranch === undefined ? null : {
      head: overview.headBranch, base: overview.baseBranch,
      ...(overview.headRevision === undefined ? {} : { headRevision: overview.headRevision }) },
  };
  const operations = buildGithubPullRequestOperationsV1({
    target: { instance: { ...instance, binding: instance.binding }, localRef: {
      kindId: launch.observation.entryRef.kindId, collisionScope: launch.observation.entryRef.collisionScope,
      entryId: launch.observation.entryRef.entryId,
    }, routingToken: launch.observation.locator.routingToken ?? '' },
    state: launch.observation.snapshot.state, headRevision: launch.observation.snapshot.reviewRevision?.headSha,
    overview, capabilities: capabilities.kind === 'capabilities' ? capabilities : null, status,
  });
  return projectNativeJsonValueForTransport({ ...overview, pullRequestStatus: {
    ...status, ...(operations === undefined ? {} : { operations }),
  } });
}
let nextOverview: JsonValue = {
  kind: 'overview',
  kindId: 'pull-request',
  observedAtMs: 1_760_000_800_000,
  title: 'Consolidate the duplicated normalizer',
  state: 'open',
  draft: false,
  merged: false,
  author: 'octocat',
  body: 'Keeps one normalization owner.',
  webUrl: 'https://github.com/octo-org/example-app/pull/1284',
  labels: [],
  assignees: [],
  milestone: null,
  headBranch: 'normalizer',
  baseBranch: 'main',
  requestedReviewers: [],
  headRevision: OBSERVED_HEAD,
  additions: 8,
  deletions: 3,
  branchUpdateEligibility: 'behind',
};

let nextRoundRevision: { roundOrdinal: number; reviewedHead: string; range?: { kind: 'revisionRange'; baseOid: string; headOid: string } } | undefined;
let nextAdmittedReview: { reviewId: string; roundOrdinal: number } | undefined;

async function mountDetail(
  state: Readonly<{ presentation: string; nativeLabel: string }>,
  kindId: 'pull-request' | 'issue' = 'pull-request',
  linkedSessions: readonly JsonValue[] = [],
  primaryWrite?: TriageDetailPrimaryWriteHostV1,
  panel?: 'overview' | 'actions',
  proposalFixture?: Readonly<{ count: number; publication?: TriageDetailPanelNavigationV1['publication'] }>,
): Promise<PluginUiTestkit> {
  let fixture!: PluginUiTestkit;
  const launch = projectNativeJsonValueForTransport({
    ...TriageDetailSurfaceInputV1Schema.parse(launchInput(state, kindId, linkedSessions, panel ?? (primaryWrite === undefined ? undefined : 'overview'))),
    ...(nextAdmittedReview === undefined ? {} : { admittedReview: nextAdmittedReview }),
  });
  const parsedLaunch = TriageDetailSurfaceInputV1Schema.parse(launch);
  /** The canonical proposed Review comment the Account lists for this entry, parsed by the real schema. */
  const proposalRows = () => Array.from({ length: proposalFixture?.count ?? 1 }, (_item, index) => completeReviewComment({
        id: `review-comment-${index + 1}`,
        reviewId: nextAdmittedReview?.reviewId ?? 'review-publication',
        body: proposalFixture === undefined ? 'The implementation is ready to merge.' : `Finding ${index + 1}`,
        serverRevision: 3,
        anchor: { kind: 'line', filePath: 'src/index.ts', line: 12, side: 'after' },
        snapshot: {
          kind: 'text',
          selectedLines: ['return ready;'],
          beforeContext: [],
          afterContext: [],
          selectedLinesHash: 'selected-hash',
          contextWindowHash: 'context-hash',
          capturedAt: 1_760_000_000_000,
          fileLength: 20,
          source: 'committed',
          commitSha: OBSERVED_HEAD,
          isUncommitted: false,
          isUntracked: false,
          truncated: false,
          hasBidiControls: false,
          likelyMinified: false,
          diffContext: {
            side: 'after',
            baseSha: '1b0847af63d5c1e299f2c1a7d4b6e08f3a5c9d2e',
            headSha: OBSERVED_HEAD,
          },
        },
        linkedRefs: [{
          kind: kindId === 'issue' ? 'issue' : 'pullRequest',
          ...(kindId === 'issue' ? {
            id: createReviewCommentLinkedIssueIdV1({
              source: SOURCE_CONTRIBUTION,
              kindId,
              collisionScope: 'github:1296269',
              entryId: '1284',
            }),
          } : {}),
          url: kindId === 'issue'
            ? 'https://github.com/octo-org/example-app/issues/1284'
            : 'https://github.com/octo-org/example-app/pull/1284',
        }],
      }));
  const executeBoundary = async ({ action, input }: Pick<PluginUiTestkitExecuteActionInput, 'action' | 'input'>): Promise<JsonValue> => {
          if (typeof action === 'object' && action !== null
            && 'localId' in action
            && action.localId === GITHUB_TRIAGE_DETAIL_ACTION_IDS_V1.readCapabilities) {
            return nextCapabilities;
          }
          if (action === 'review.publication.preview' && nextAdmittedReview !== undefined) {
            const round = nextRoundRevision ?? { roundOrdinal: nextAdmittedReview.roundOrdinal, reviewedHead: OBSERVED_HEAD };
            return await createReviewPublicationPreviewFixture({
              reviewId: nextAdmittedReview.reviewId, comments: proposalRows(),
              rounds: [{ ordinal: round.roundOrdinal, reviewedHead: round.reviewedHead,
                ...(round.range ? { range: { baseOid: round.range.baseOid, headOid: round.range.headOid } } : {}) }],
            }).preview(input);
          }
          recorded.push({ action, input });
          if (typeof action === 'object' && action !== null
            && 'localId' in action
            && action.localId === GITHUB_TRIAGE_DETAIL_ACTION_IDS_V1.readOverview) {
            if (input && typeof input === 'object' && 'prepareMergeMessage' in input) {
              return { kind: 'mergeMessage', message: preparedMergeMessage };
            }
            return nextOverviewGate === null ? overviewFixture(parsedLaunch) : await nextOverviewGate;
          }
          if (nextActionError !== null) throw nextActionError;
          if (action === 'reviews.comments.list') {
            return {
              items: proposalRows(),
              cursor: null,
            } as JsonValue;
          }
          const result = nextActionGate === null ? nextResult : await nextActionGate;
          // This genuine host Action boundary returns the same source-produced
          // outcome as the registered Action; malformed native fixtures stay malformed.
          const localId = typeof action === 'object' && action !== null && 'localId' in action ? action.localId : null;
          const schema = localId === GITHUB_TRIAGE_MUTATION_ACTION_IDS_V1.pullRequestMerge ? GithubPullRequestMergeResultV1Schema
            : localId === GITHUB_TRIAGE_MUTATION_ACTION_IDS_V1.pullRequestMarkReady ? GithubPullRequestMarkReadyResultV1Schema
              : localId === GITHUB_TRIAGE_MUTATION_ACTION_IDS_V1.pullRequestEnqueue
                || localId === GITHUB_TRIAGE_MUTATION_ACTION_IDS_V1.pullRequestDequeue
                || localId === GITHUB_TRIAGE_MUTATION_ACTION_IDS_V1.pullRequestAutoMergeSet ? GithubPullRequestNativeMergeResultV1Schema : null;
          const native = schema?.safeParse(result);
          return native?.success ? projectNativeJsonValueForTransport(withGithubOperationOutcomeV1(native.data)) : result;
        };
  const isPrimary = (action: PluginUiTestkitExecuteActionInput['action']) => typeof action === 'object'
    && (action.localId === GITHUB_TRIAGE_MUTATION_ACTION_IDS_V1.pullRequestMerge
      || action.localId === GITHUB_TRIAGE_MUTATION_ACTION_IDS_V1.pullRequestMarkReady);
  const controls = createPluginUiActionControlTestHost(async request => {
    if (typeof request.action === 'object' && request.action.localId === GITHUB_TRIAGE_MUTATION_ACTION_IDS_V1.pullRequestMerge
      && confirmMerge && !await confirmMerge(request.input)) {
      return { ok: false, errorCode: 'plugin_action_current_intent_rejected', error: 'declined' };
    }
    if (isPrimary(request.action)) hostPrimaryWrites += 1;
    if (typeof request.action === 'object' && request.action.localId === GITHUB_TRIAGE_MUTATION_ACTION_IDS_V1.pullRequestClose) hostCloseWrites += 1;
    try { return { ok: true, result: await executeBoundary(request) }; }
    catch (error) {
      if (!(error instanceof PluginError)) throw error;
      return { ok: false, errorCode: error.code, error: error.message,
        ...(error.details === undefined ? {} : { details: error.details }),
        ...(error.data.failureCause === undefined ? {} : { failureCause: error.data.failureCause }),
      };
    }
  });
  await act(async () => {
    fixture = await createPluginUiTestkit({
      identity: { instanceId: 'fixture-instance-202', mountNonce: 'fixture-mount-202' },
      authorPlugin: { id: GITHUB_PLUGIN_ID, version: '0.0.0' },
      surface: (context) => (
        <TriagePostMutationCompletionProvider
          onComplete={async () => { completedMutations += 1; }}
        >
          {/* The SDK surface produces an opaque host element, not a React node. */}
          {proposalFixture?.publication ? (
            <TriageDetailPanelNavigationProvider navigation={{ panels: ['actions'], select() {}, publication: proposalFixture.publication }}>
              {renderSurface(context) as React.ReactNode}
            </TriageDetailPanelNavigationProvider>
          ) : primaryWrite === undefined ? renderSurface(context) as React.ReactNode
            : <TriageEvidenceDisclosureProvider disclosure={{ available: false, disclose: async () => ({ kind: 'inert' }), primaryWrite }}>
              {renderSurface(context) as React.ReactNode}
            </TriageEvidenceDisclosureProvider>}
        </TriagePostMutationCompletionProvider>
      ),
      surfaceContext: createSurfaceContextFixture(),
      adapter: createPluginUiRnwSemanticSurfaceAdapter({ overlays: true }),
      launchInput: launch,
      handlers: {
        executeAction: request => {
          if (isPrimary(request.action)) rawPrimaryWrites += 1;
          if (typeof request.action === 'object' && request.action.localId === GITHUB_TRIAGE_MUTATION_ACTION_IDS_V1.pullRequestClose) rawCloseWrites += 1;
          return executeBoundary(request);
        },
        actionControl: controls.handler,
        // An admitted Review's proposals and bound round arrive as host Resources, not Actions.
        readResource: async ({ resource }) => {
          const hostRead = typeof resource !== 'string' && 'hostRead' in resource ? resource.hostRead : undefined;
          if (typeof resource !== 'string' && 'hostRead' in resource && resource.hostRead === 'reviews.comments.list') {
            recorded.push({ action: resource.hostRead, input: resource.input });
          }
          else if (hostRead !== 'review.get' || nextRoundRevision === undefined) {
            throw new PluginError({ code: 'unsupported_method', message: 'This fixture answers only the admitted Review reads.' });
          }
          return {
            contentType: 'application/json',
            bytes: new TextEncoder().encode(JSON.stringify(hostRead === 'review.get'
              ? { review: { reviewId: nextAdmittedReview?.reviewId, state: 'completed', currentRoundOrdinal: 2 },
                  roundRevision: nextRoundRevision }
              : { status: 'loaded', cursor: null, pending: {},
                // The verdict-scope cases publish no comments; the proposal-read cases list the one proposal.
                comments: nextRoundRevision === undefined || proposalFixture !== undefined ? proposalRows() : [], unavailableFindings: [], rows: [] })),
            digest: `sha256:${'1'.repeat(64)}`,
          };
        },
        presentActionFailure({ failure }) {
          const technicalDetails = [
            { key: 'code', label: 'Code', value: failure.errorCode },
            ...(failure.requestId ? [{ key: 'requestId', label: 'Request ID', value: failure.requestId }] : []),
            ...(failure.failureCause?.errorCode ? [{ key: 'causeCode', label: 'Cause', value: failure.failureCause.errorCode }] : []),
            ...(failure.details && typeof failure.details === 'object' && 'reasonCode' in failure.details
              ? [{ key: 'reasonCode', label: 'Reason code', value: String(failure.details.reasonCode) }] : []),
          ];
          return { reason: failure.message ?? failure.error ?? failure.errorCode, nextStep: null, technicalDetails };
        },
      },
    }) as PluginUiTestkit;
  });
  await vi.waitFor(async () => {
    expect(await fixture.queryByText('Checking repository permissions…')).toBeUndefined();
  });
  mounted.push(fixture);
  actionHosts.set(fixture, controls);
  return fixture;
}

async function mountWritableDetail(...args: Parameters<typeof mountDetail>): Promise<PluginUiTestkit> {
  const detail = await mountDetail(...args);
  await act(async () => { await detail.press(await detail.getByRole('button', { name: 'Re-read this overview from GitHub' })); });
  return detail;
}

function withPropertyChoices(): void {
  const overview = GithubOverviewResultV1Schema.parse(nextOverview);
  if (overview.kind !== 'overview') throw new Error('Expected an overview fixture');
  nextOverview = projectNativeJsonValueForTransport({ ...overview,
    assignees: ['octocat'], labels: ['bug'],
    propertyChoices: {
      assignees: { kind: 'available', choices: [{ login: 'octocat' }, { login: 'hubot' }] },
      labels: { kind: 'available', choices: ['bug', 'enhancement'] },
    },
  });
}

function typePropertySearch(property: 'assignees' | 'labels', query: string): void {
  const search = document.querySelector<HTMLInputElement>(`[data-testid="github-pr-${property}.value.search"]`);
  expect(search, 'the shared property choice search is present').not.toBeNull();
  const setValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
  setValue.call(search, query);
  search!.dispatchEvent(new Event('input', { bubbles: true }));
}

/** Publishing is its own step: the pull request's changes offer it as one row, and its sheet opens from there. */
async function openPublication(detail: PluginUiTestkit): Promise<void> {
  await act(async () => { await detail.press(await detail.findByRole('button', { name: 'Publish review' })); });
}

/** The Publish step's summary, typed the way the Markdown editor takes it. */
async function writePublicationSummary(markdown: string): Promise<void> {
  const box = [...document.querySelectorAll('textarea')].find((area) => area.getAttribute('aria-label') === 'Review summary');
  if (!box) throw new Error('Expected the Publish summary editor');
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(box, markdown);
    box.dispatchEvent(new Event('input', { bubbles: true }));
  });
}

async function waitForPublicationProposalRead(
  detail: PluginUiTestkit,
  role: 'checkbox' | 'radio' = 'checkbox',
): Promise<void> {
  if (role === 'checkbox') await openPublication(detail);
  try {
    await vi.waitFor(async () => {
      expect(await detail.queryByRole(role, {
        name: 'The implementation is ready to merge.',
      })).toBeDefined();
    }, { timeout: 5_000 });
  } catch (error) {
    const status = {
      loading: await detail.queryByText('Reading proposed review comments…') !== undefined,
      failed: await detail.queryByText('Proposed review comments are unavailable') !== undefined,
      empty: await detail.queryByText('No proposed review comment is linked to this entry yet.') !== undefined,
      listCalls: recorded.filter(({ action }) => action === 'reviews.comments.list').length,
    };
    throw new Error(`proposal read did not expose its returned item: ${JSON.stringify(status)}`, {
      cause: error,
    });
  }
}

afterEach(async () => {
  confirmMerge = undefined;
  recorded.splice(0);
  hostPrimaryWrites = 0; rawPrimaryWrites = 0; hostCloseWrites = 0; rawCloseWrites = 0;
  completedMutations = 0;
  nextCapabilities = {
    kind: 'capabilities',
    mergeSettings: { merge: true, squash: true, rebase: true },
    operations: { ...FIXTURE_OPERATIONS },
    mergeMethods: { merge: { kind: 'available' }, squash: { kind: 'available' }, rebase: { kind: 'available' } },
  };
  nextResult = { kind: 'applied', effect: 'changed', observation: APPLIED_OBSERVATION };
  nextOverview = {
    kind: 'overview',
    kindId: 'pull-request',
    observedAtMs: 1_760_000_800_000,
    title: 'Consolidate the duplicated normalizer',
    state: 'open',
    draft: false,
    merged: false,
    author: 'octocat',
    body: 'Keeps one normalization owner.',
    webUrl: 'https://github.com/octo-org/example-app/pull/1284',
    labels: [],
    assignees: [],
    milestone: null,
    headBranch: 'normalizer',
    baseBranch: 'main',
    requestedReviewers: [],
    headRevision: OBSERVED_HEAD,
    additions: 8,
    deletions: 3,
    branchUpdateEligibility: 'behind',
  };
  nextActionGate = null;
  nextOverviewGate = null;
  nextAdmittedReview = undefined;
  nextRoundRevision = undefined;
  nextActionError = null;
  for (const fixture of mounted.splice(0)) await fixture.dispose();
});

/**
 * The mounted write controls.
 *
 * The projections behind them are proved in `mutations.test.ts`; what only a mount
 * can prove is that they are REACHABLE — that a user looking at a pull request is
 * actually offered them, that the merge control cannot fire before a method is
 * chosen, that the payload carries the head the surface displayed, and that the
 * settled answer appears where the reader is looking rather than vanishing.
 *
 * The header-prop cases use its existing Overview demand. Other cases leave
 * detail reads cold until the reader activates or refreshes the relevant panel.
 */
describe('the mounted GitHub write controls', () => {
  it('reads the admitted Review comments once per mount, shared by the summary and Publish', async () => {
    const sessions = [1, 2, 3].map(id => ({ sessionId: `session-${id}` }));
    const review = { reviewId: 'review-publication', roundOrdinal: 1 };
    nextAdmittedReview = review;
    const reads = () => recorded.filter(({ action }) => action === 'reviews.comments.list');
    await mountDetail({ presentation: 'active', nativeLabel: 'Open' }, 'pull-request', sessions,
      undefined, 'overview');
    // The Overview summary reads the shared host Resource once; no per-Session Action scan runs (9c4b59b7d30).
    expect(reads()).toHaveLength(1);
    const afterOverview = reads().length;
    const detail = await mountDetail({ presentation: 'active', nativeLabel: 'Open' }, 'pull-request', sessions,
      undefined, 'actions');
    expect(reads().slice(afterOverview)).toHaveLength(1); // The closed entry shows the proposal count.
    await openPublication(detail);
    expect(reads().slice(afterOverview)).toHaveLength(1); // Opening consumes the same mounted read.
    expect(reads()[afterOverview]?.input).toEqual(expect.objectContaining({ reviewId: review.reviewId }));
    expect(reads()[afterOverview]?.input).not.toHaveProperty('sessionId');
  });

  it('reads a closed PR\'s admitted Review comments only through the Review-scoped Resource', async () => {
    nextAdmittedReview = { reviewId: 'review-publication', roundOrdinal: 1 };
    const detail = await mountDetail({ presentation: 'closed', nativeLabel: 'Closed' });
    const reads = () => recorded.filter(({ action }) => action === 'reviews.comments.list');
    expect(reads()).toHaveLength(1); // The Overview summary's read.

    await act(async () => { await detail.press(await detail.getByRole('tab', { name: 'Feedback' })); });
    expect(reads().length).toBeGreaterThanOrEqual(1);
    for (const { input } of reads()) {
      expect(input).toEqual(expect.objectContaining({ reviewId: 'review-publication' }));
      expect(input).not.toHaveProperty('sessionId');
    }
  });

  it('does not republish the source primary write on equal host context renders', async () => {
    const offered: { current: TriageDetailPrimaryWriteV1 | null } = { current: null };
    const offer = vi.fn((value: TriageDetailPrimaryWriteV1 | null) => { offered.current = value; });
    const detail = await mountDetail({ presentation: 'active', nativeLabel: 'Open' }, 'pull-request', [], { offer });
    await vi.waitFor(() => expect(offered.current).toMatchObject({ id: 'merge', disabledReason: null }));
    const current = offered.current;
    const publications = offer.mock.calls.length;
    await act(async () => {
      for (let index = 0; index < 3; index += 1) await detail.updateSurface(createSurfaceContextFixture());
    });
    expect(offered.current).toBe(current);
    expect(offer).toHaveBeenCalledTimes(publications);
    expect(recorded.filter(({ action }) => typeof action === 'object' && action !== null
      && 'localId' in action && action.localId === GITHUB_TRIAGE_DETAIL_ACTION_IDS_V1.readOverview)).toHaveLength(1);
  });

  it('keeps host approval distinct from an unreadable native answer through the shared primary adapter', async () => {
    const animation = vi.spyOn(Animated, 'timing');
    nextResult = { kind: 'approval_request_created', artifactId: 'merge-approval',
      actionId: GITHUB_TRIAGE_MUTATION_ACTION_IDS_V1.pullRequestMerge } satisfies ActionApprovalRequestCreatedResult;
    const detail = await mountWritableDetail({ presentation: 'active', nativeLabel: 'Open' });
    await act(async () => {
      await detail.press(await detail.getByRole('radio', { name: 'Create a merge commit' }));
      await pressMerge(detail);
    });
    expect(await detail.getByText('Approval requested')).toBeDefined();
    expect(await detail.queryByText('This answer could not be read')).toBeUndefined();
    expect(animation).not.toHaveBeenCalled();
    expect(completedMutations).toBe(0);
  });

  it('shows the stripped GitHub message in the mounted confirmation before sending the reviewed bytes', async () => {
    let confirm!: (accept: boolean) => void;
    let pending!: Promise<unknown>;
    const displayed: unknown[] = [];
    confirmMerge = async input => {
      const declaration = PluginManifestV2Schema.parse(PLUGIN_MANIFEST).contributes.actions
        ?.find(action => action.id === GITHUB_TRIAGE_MUTATION_ACTION_IDS_V1.pullRequestMerge);
      const projection = projectTargetActionApprovalInput(input, declaration?.secretInputPaths ?? []);
      const presentation = resolveTargetActionConfirmationPresentation(declaration?.confirmation, projection);
      if (!projection || !presentation?.inputFields) throw new Error('Expected the merge confirmation fields');
      displayed.push(projectTargetActionApprovalOperandRows(projection, presentation.inputFields, resolvePluginLocalizedStringV2Text));
      return new Promise(resolve => { confirm = resolve; });
    };
    const detail = await mountWritableDetail({ presentation: 'active', nativeLabel: 'Open' });
    const preparations = () => recorded.filter(({ input }) => !!input && typeof input === 'object' && 'prepareMergeMessage' in input);
    await act(async () => { await detail.press(await detail.getByRole('radio', { name: 'Squash and merge' })); });
    expect(preparations()).toHaveLength(0);
    await act(async () => { pending = pressMerge(detail); });
    await vi.waitFor(() => expect(displayed).toHaveLength(1));
    const rows = [expect.objectContaining({ title: 'Commit title', value: preparedMergeMessage.commitTitle }),
      expect.objectContaining({ title: 'Commit message', value: displayedMergeMessage.trim() }),
      expect.objectContaining({ title: 'Remove agent co-author credits', value: 'true' })];
    try {
      expect(displayed[0]).toEqual(expect.arrayContaining(rows));
      expect(preparations()).toEqual([expect.objectContaining({ input: expect.objectContaining({
        prepareMergeMessage: true, headRevision: OBSERVED_HEAD, mergeMethod: 'squash',
      }) })]);
      expect(hostPrimaryWrites).toBe(0);
    } finally { await act(async () => { confirm(true); await pending; }); }
    expect(hostPrimaryWrites).toBe(1);
    expect(recorded).toContainEqual({ action: { pluginId: GITHUB_PLUGIN_ID, localId: GITHUB_TRIAGE_MUTATION_ACTION_IDS_V1.pullRequestMerge },
      input: expect.objectContaining({ headRevision: OBSERVED_HEAD, mergeMethod: 'squash', preparedMessage: preparedMergeMessage,
        commitMessagePreview: displayedMergeMessage }) });
    expect(preparations()).toHaveLength(1);
  });

  it.each([true, false])('forwards the source-owned offer variant unchanged with display head %s rather than reconstructing merge policy or inputs', async (displayHead) => {
    const offered: { current: TriageDetailPrimaryWriteV1 | null } = { current: null };
    const input = { v: 1, instance: CONFIGURED_INSTANCE,
      localRef: { kindId: 'pull-request', collisionScope: 'github:1296269', entryId: '1284' },
      routingToken: 'octo-org/example-app', headRevision: OBSERVED_HEAD, mergeMethod: 'squash',
      commitTitle: 'Source-projected merge title' };
    const actionRef = { pluginId: GITHUB_PLUGIN_ID, localId: GITHUB_TRIAGE_MUTATION_ACTION_IDS_V1.pullRequestMerge };
    if (nextOverview === null || typeof nextOverview !== 'object' || Array.isArray(nextOverview)) throw new Error('Overview fixture');
    nextOverview = { ...nextOverview, pullRequestStatus: {
      kind: 'status', observedAtMs: 100, checks: null, review: null,
      merge: { state: 'unknown', blocker: null, nativeState: 'UNKNOWN', draft: false },
      branch: { head: 'topic', base: 'main', ...(displayHead ? { headRevision: OBSERVED_HEAD } : {}) }, facts: [],
      operations: { readiness: 'unknown', unmetRequirements: [], alternatives: [], primary: {
        id: 'merge', title: 'Merge', disabledReason: null, actionRef,
        variants: [{ id: 'squash', method: { title: 'Squash and merge' }, input }],
      } },
    } };
    await mountDetail({ presentation: 'active', nativeLabel: 'Open' }, 'pull-request', [], {
      offer: value => { offered.current = value; },
    });
    await vi.waitFor(() => expect(offered.current).toMatchObject({ actionRef, disabledReason: null,
      methods: [{ id: 'squash', title: 'Squash and merge' }] }));
    expect(offered.current?.inputFor?.('squash')).toEqual(input);
    expect(offered.current?.inputFor?.('merge')).toBeNull();
    const writes = () => recorded.filter(({ action }) => typeof action === 'object' && action !== null
      && 'localId' in action && action.localId === actionRef.localId);
    await act(async () => { await offered.current?.execute(); });
    expect(writes()).toHaveLength(0);
    await act(async () => { await offered.current?.execute('squash'); });
    expect(writes()).toEqual([{ action: actionRef, input }]);
    const shown = offered.current;
    nextOverview = { kind: 'unavailable', failure: { class: 'transient', code: 'native-read-failed' } };
    await act(async () => { await shown?.readRequirements?.(); });
    expect(offered.current?.nativeStatus?.kind).toBe('stale');
    expect(shown?.inputFor?.('squash')).toBeNull();
    await act(async () => { await shown?.execute('squash'); });
    expect(writes()).toHaveLength(1);
  });

  it('offers the shared native status and successful clock to the header without another status read', async () => {
    const offered: { current: TriageDetailPrimaryWriteV1 | null } = { current: null };
    const offer = (value: TriageDetailPrimaryWriteV1 | null) => { offered.current = value; };
    if (nextOverview === null || typeof nextOverview !== 'object' || Array.isArray(nextOverview)) throw new Error('Overview fixture');
    const native = { kind: 'status', observedAtMs: 100, checks: null, review: null,
      merge: { state: 'unknown', blocker: null, nativeState: 'UNKNOWN', draft: false },
      branch: { head: 'topic', base: 'main', headRevision: OBSERVED_HEAD }, facts: [] };
    nextOverview = { ...nextOverview, pullRequestStatus: native };
    await mountDetail({ presentation: 'active', nativeLabel: 'Open' }, 'pull-request', [], { offer });
    await vi.waitFor(() => expect(offered.current).toMatchObject({
      nativeStatus: { kind: 'current', checkedAtMs: 100, value: native },
    }));
    const first = offered.current?.nativeStatus;
    // Native facts without admitted offers remain readable, never executable.
    expect(offered.current?.actionRef).toBeUndefined();
    expect(offered.current?.inputFor).toBeUndefined();
    expect(SessionPullRequestNativeStatusV1Schema.safeParse(first).success).toBe(true);
    expect(recorded.filter(({ action }) => typeof action === 'object' && action !== null
      && 'localId' in action && action.localId === GITHUB_TRIAGE_DETAIL_ACTION_IDS_V1.readOverview)).toHaveLength(1);
    if (nextOverview === null || typeof nextOverview !== 'object' || Array.isArray(nextOverview)) throw new Error('Overview fixture');
    nextOverview = { ...nextOverview, pullRequestStatus: { ...native, observedAtMs: 200 } };
    await act(async () => { await offered.current?.readRequirements?.(); });
    const refreshed = offered.current?.nativeStatus;
    expect(refreshed).toMatchObject({ kind: 'current', checkedAtMs: 200, value: { observedAtMs: 100 } });
    if (first?.kind !== 'current' || refreshed?.kind !== 'current') throw new Error('Current native status required');
    expect(refreshed.value).toBe(first.value);
    const failure = { class: 'transient', code: 'read-failed' } as const;
    nextOverview = { kind: 'unavailable', failure };
    await act(async () => { await offered.current?.readRequirements?.(); });
    const stale = offered.current?.nativeStatus;
    expect(stale).toMatchObject({ kind: 'stale', checkedAtMs: 200, failure });
    expect(SessionPullRequestNativeStatusV1Schema.safeParse(stale).success).toBe(true);
    if (stale?.kind !== 'stale') throw new Error('Stale native status required');
    expect(stale.value).toBe(first.value);
    expect(recorded.filter(({ action }) => typeof action === 'object' && action !== null
      && 'localId' in action && action.localId === GITHUB_TRIAGE_DETAIL_ACTION_IDS_V1.readOverview)).toHaveLength(3);
    expect(recorded).not.toEqual(expect.arrayContaining([expect.objectContaining({
      action: expect.objectContaining({ localId: 'entries/read-pull-request-status-v1' }),
    })]));
  });

  it('retires an uncertain offer until an explicit successful native refresh without replaying it', async () => {
    const offered: { current: TriageDetailPrimaryWriteV1 | null } = { current: null };
    nextResult = { kind: 'uncertain' };
    await mountDetail({ presentation: 'active', nativeLabel: 'Open' }, 'pull-request', [], {
      offer: value => { offered.current = value; },
    });
    await vi.waitFor(() => expect(offered.current).toMatchObject({ id: 'merge', disabledReason: null,
      methods: expect.arrayContaining([expect.objectContaining({ id: 'squash' })]) }));
    const shown = offered.current;
    const writes = () => recorded.filter(({ action }) => typeof action === 'object' && action !== null
      && 'localId' in action && action.localId === GITHUB_TRIAGE_MUTATION_ACTION_IDS_V1.pullRequestMerge);
    await act(async () => { await shown?.execute('squash'); });
    expect(offered.current?.disabledReason).toEqual(expect.any(String));
    expect(shown?.inputFor?.('squash')).toBeNull();
    await act(async () => { await shown?.execute('squash'); });
    expect(writes()).toHaveLength(1);
    if (nextOverview === null || typeof nextOverview !== 'object' || Array.isArray(nextOverview)) throw new Error('Overview fixture');
    const successfulOverview = nextOverview;
    nextOverview = { kind: 'unavailable', failure: { class: 'transient', code: 'refresh-failed' } };
    await act(async () => { await offered.current?.readRequirements?.(); });
    expect(offered.current?.disabledReason).toEqual(expect.any(String));
    expect(writes()).toHaveLength(1);
    nextOverview = { ...successfulOverview, observedAtMs: 1_760_000_800_001 };
    await act(async () => { await offered.current?.readRequirements?.(); });
    expect(offered.current?.disabledReason).toBeNull();
    expect(writes()).toHaveLength(1);
    expect(shown?.inputFor?.('squash')).toBeNull();
    await act(async () => { await shown?.execute('squash'); });
    expect(writes()).toHaveLength(1);
    expect(recorded.filter(({ action, input }) => typeof action === 'object' && action !== null
      && 'localId' in action && action.localId === GITHUB_TRIAGE_DETAIL_ACTION_IDS_V1.readOverview
      && !(input && typeof input === 'object' && 'prepareMergeMessage' in input))).toHaveLength(3);
  });

  it('does not let an earlier pending refresh clear a later uncertain write', async () => {
    const offered: { current: TriageDetailPrimaryWriteV1 | null } = { current: null };
    await mountDetail({ presentation: 'active', nativeLabel: 'Open' }, 'pull-request', [], {
      offer: value => { offered.current = value; },
    });
    await vi.waitFor(() => expect(offered.current).toMatchObject({ id: 'merge', disabledReason: null }));
    const shown = offered.current;
    const successfulRead = overviewFixture(TriageDetailSurfaceInputV1Schema.parse(
      launchInput({ presentation: 'active', nativeLabel: 'Open' }, 'pull-request', [], 'overview'),
    ));
    let settleWrite!: (value: JsonValue) => void;
    let settleRead!: (value: JsonValue) => void;
    nextActionGate = new Promise(resolve => { settleWrite = resolve; });
    nextOverviewGate = new Promise(resolve => { settleRead = resolve; });
    let writing: Promise<void> | undefined;
    let reading: Promise<void> | undefined;
    await act(async () => { writing = shown?.execute('squash'); });
    expect(offered.current?.pending).toBe(true);
    await act(async () => { reading = offered.current?.readRequirements?.(); });
    await act(async () => { settleWrite({ kind: 'uncertain' }); await writing; });
    expect(offered.current?.disabledReason).toEqual(expect.any(String));
    await act(async () => { settleRead(successfulRead); await reading; });
    expect(offered.current?.disabledReason).toEqual(expect.any(String));
    expect(shown?.inputFor?.('squash')).toBeNull();
    expect(recorded.filter(({ action }) => typeof action === 'object' && action !== null
      && 'localId' in action && action.localId === GITHUB_TRIAGE_MUTATION_ACTION_IDS_V1.pullRequestMerge)).toHaveLength(1);
  });

  it('offers no settled readiness until the initial overview read finishes', async () => {
    const offered: { current: TriageDetailPrimaryWriteV1 | null } = { current: null };
    let settleRead!: (value: JsonValue) => void;
    nextOverviewGate = new Promise(resolve => { settleRead = resolve; });
    await mountDetail({ presentation: 'active', nativeLabel: 'Open' }, 'pull-request', [], {
      offer: value => { offered.current = value; },
    });
    expect(offered.current).not.toBeNull();
    expect(offered.current?.readiness).toBeUndefined();
    expect(readTriageActivityNextV1(offered.current, false)).toBeNull();
    const successfulRead = overviewFixture(TriageDetailSurfaceInputV1Schema.parse(
      launchInput({ presentation: 'active', nativeLabel: 'Open' }, 'pull-request', [], 'overview'),
    ));
    await act(async () => { settleRead(successfulRead); });
    await vi.waitFor(() => expect(offered.current?.readiness).toBeDefined());
    expect(readTriageActivityNextV1(offered.current, false)).toEqual(expect.any(String));
  });

  it('does not keep reporting a read after an overview settles without operation offers', async () => {
    const launched = TriageDetailSurfaceInputV1Schema.parse(
      launchInput({ presentation: 'active', nativeLabel: 'Open' }, 'pull-request', [], 'overview'),
    );
    const overview = GithubOverviewResultV1Schema.parse(overviewFixture(launched));
    if (overview.kind !== 'overview' || overview.kindId !== 'pull-request' || !overview.pullRequestStatus) {
      throw new Error('Expected native status');
    }
    const { operations: _operations, ...status } = overview.pullRequestStatus;
    nextOverview = projectNativeJsonValueForTransport({ ...overview, pullRequestStatus: status });
    const offered: { current: TriageDetailPrimaryWriteV1 | null } = { current: null };
    await mountDetail({ presentation: 'active', nativeLabel: 'Open' }, 'pull-request', [], {
      offer: value => { offered.current = value; },
    });
    expect(offered.current?.nativeStatus?.kind).toBe('current');
    expect(offered.current?.disabledReason).not.toBe('Reading the current pull request…');
    expect(offered.current?.readiness).toBeUndefined();
  });

  it('offers the header "reading" while the first status read is out, then the settled status (N28)', async () => {
    const statuses: Array<TriageDetailStatusOfferV1 | null> = [];
    let settleRead!: (value: JsonValue) => void;
    nextOverviewGate = new Promise(resolve => { settleRead = resolve; });
    await mountDetail({ presentation: 'active', nativeLabel: 'Open' }, 'pull-request', [], {
      offer: () => undefined, offerStatus: (value) => { statuses.push(value); },
    });
    // Still reading is never "not available": the header holds its cells as Reading.
    expect(statuses.at(-1)).toEqual({ kind: 'reading' });
    const successfulRead = overviewFixture(TriageDetailSurfaceInputV1Schema.parse(
      launchInput({ presentation: 'active', nativeLabel: 'Open' }, 'pull-request', [], 'overview'),
    ));
    await act(async () => { settleRead(successfulRead); });
    await vi.waitFor(() => expect(statuses.at(-1)).toMatchObject({ kind: 'current' }));
  });

  it('tells the header there is no status to wait for when the settled read carries none', async () => {
    const statuses: Array<TriageDetailStatusOfferV1 | null> = [];
    const { pullRequestStatus: _status, ...withoutStatus } = overviewFixture(TriageDetailSurfaceInputV1Schema.parse(
      launchInput({ presentation: 'active', nativeLabel: 'Open' }, 'pull-request', [], 'overview'),
    )) as Readonly<Record<string, JsonValue>>;
    nextOverviewGate = Promise.resolve(withoutStatus);
    await mountDetail({ presentation: 'active', nativeLabel: 'Open' }, 'pull-request', [], {
      offer: () => undefined, offerStatus: (value) => { statuses.push(value); },
    });
    await vi.waitFor(() => expect(statuses.at(-1)).toEqual({ kind: 'detail', merge: null, checks: null }));
  });

  it('offers an unavailable native failure without inventing a successful value or clock', async () => {
    const offered: { current: TriageDetailPrimaryWriteV1 | null } = { current: null };
    const failure = { class: 'permission', code: 'credentials-expired' } as const;
    nextOverview = { kind: 'unavailable', failure };
    await mountDetail({ presentation: 'active', nativeLabel: 'Open' }, 'pull-request', [], {
      offer: (value) => { offered.current = value; },
    });
    await vi.waitFor(() => expect(offered.current).toMatchObject({ nativeStatus: { kind: 'unavailable', failure } }));
    expect(offered.current?.nativeStatus).not.toHaveProperty('checkedAtMs');
    expect(offered.current?.nativeStatus).not.toHaveProperty('value');
  });

  it('reads no exact overview on mount and offers Update Branch only after GitHub reports behind', async () => {
    const detail = await mountDetail({ presentation: 'active', nativeLabel: 'Open' });

    expect(recorded.filter(({ action }) => typeof action === 'object' && action !== null
      && 'localId' in action
      && action.localId === GITHUB_TRIAGE_DETAIL_ACTION_IDS_V1.readOverview)).toHaveLength(0);
    expect(await detail.queryByRole('button', { name: 'Update branch' })).toBeUndefined();

    await act(async () => {
      await detail.press(await detail.getByRole('button', {
        name: 'Re-read this overview from GitHub',
      }));
    });

    expect(recorded.filter(({ action }) => typeof action === 'object' && action !== null
      && 'localId' in action
      && action.localId === GITHUB_TRIAGE_DETAIL_ACTION_IDS_V1.readOverview)).toHaveLength(1);
    expect(actionHost(detail).presentation('Update branch')).toBeDefined();
  });

  it('does not offer Update Branch when the exact provider overview reports not-behind', async () => {
    nextOverview = {
      ...(nextOverview as Readonly<Record<string, JsonValue>>),
      branchUpdateEligibility: 'not-behind',
    } as JsonValue;
    const detail = await mountDetail({ presentation: 'active', nativeLabel: 'Open' });

    await act(async () => {
      await detail.press(await detail.getByRole('button', {
        name: 'Re-read this overview from GitHub',
      }));
    });

    expect(await detail.queryByRole('button', { name: 'Update branch' })).toBeUndefined();
  });

  it('disables only operations and merge methods GitHub explicitly rules out', async () => {
    nextCapabilities = {
      kind: 'capabilities',
      mergeSettings: { merge: true, squash: false, rebase: true },
      operations: { ...FIXTURE_OPERATIONS },
      mergeMethods: {
        merge: { kind: 'available' },
        squash: { kind: 'unavailable', code: 'repository_unsupported' },
        rebase: { kind: 'available' },
      },
    };
    const enabled = await mountWritableDetail({ presentation: 'active', nativeLabel: 'Open' });
    await vi.waitFor(async () => {
      expect(await enabled.queryByRole('radio', { name: 'Create a merge commit' })).toBeDefined();
    });
    expect(await enabled.queryByRole('radio', { name: 'Squash and merge' })).toBeUndefined();

    nextCapabilities = {
      kind: 'capabilities',
      mergeSettings: { merge: false, squash: false, rebase: false },
      operations: { ...FIXTURE_OPERATIONS },
      mergeMethods: {
        merge: { kind: 'unavailable', code: 'repository_unsupported' },
        squash: { kind: 'unavailable', code: 'repository_unsupported' },
        rebase: { kind: 'unavailable', code: 'repository_unsupported' },
      },
    };
    const noMergeMethod = await mountWritableDetail({ presentation: 'active', nativeLabel: 'Open' });
    expect(await mergeDisabled(noMergeMethod))
      .toBe(true);
    expect(await noMergeMethod.queryByText('No enabled merge method has been reported by GitHub.'))
      .toBeDefined();

    nextCapabilities = {
      kind: 'capabilities',
      mergeSettings: { merge: true, squash: true, rebase: true },
      operations: Object.fromEntries(Object.keys(FIXTURE_OPERATIONS)
        .map((key) => [key, { kind: 'denied', code: 'repository_archived' }])),
      mergeMethods: {
        merge: { kind: 'denied', code: 'repository_archived' },
        squash: { kind: 'denied', code: 'repository_archived' },
        rebase: { kind: 'denied', code: 'repository_archived' },
      },
    };
    const denied = await mountWritableDetail({ presentation: 'active', nativeLabel: 'Open' });
    expect(await mergeDisabled(denied))
      .toBe(true);
    expect((await denied.getByRole('button', { name: 'Close pull request' })).state?.disabled)
      .toBe(true);
    await openPublication(denied);
    expect((await denied.getByRole('button', { name: 'Publish review' })).state?.disabled)
      .toBe(true);
  });

  it('keeps independently available review controls when closing is denied', async () => {
    nextCapabilities = {
      kind: 'capabilities',
      mergeSettings: { merge: true, squash: true, rebase: true },
      operations: {
        ...{ ...FIXTURE_OPERATIONS },
        pullRequestClose: { kind: 'unavailable', code: 'repository_unsupported' },
      },
      mergeMethods: {
        merge: { kind: 'available' },
        squash: { kind: 'available' },
        rebase: { kind: 'available' },
      },
    };

    const detail = await mountDetail({ presentation: 'active', nativeLabel: 'Open' });

    await openPublication(detail);
    expect(actionHost(detail).presentation('Publish review')).toBeDefined();
    await act(async () => { await detail.press(await detail.getByRole('button', { name: 'Cancel' })); });
    await expect(detail.getByRole('button', { name: 'Close pull request' }))
      .resolves.toMatchObject({ role: 'button', state: { disabled: true } });
    expect(await detail.queryByText('This repository does not support this change.'))
      .toBeDefined();
  });

  it('lets the confirmed Action report the provider permission failure', async () => {
    nextResult = {
      kind: 'failed',
      failure: { class: 'permission', code: 'github_forbidden' },
    };
    const detail = await mountDetail({ presentation: 'active', nativeLabel: 'Open' });

    await act(async () => {
      await actionHost(detail).press('Close pull request');
    });

    await expect(detail.getByText('Not carried out'))
      .resolves.toEqual({ content: 'Not carried out' });
    await expect(detail.getByText('GitHub could not complete this change.'))
      .resolves.toEqual({ content: 'GitHub could not complete this change.' });
    await expect(detail.queryByText('GitHub could not complete this change. (github_forbidden)'))
      .resolves.toBeUndefined();
  });

  it('keeps the lifecycle glyph static while merge is pending or refused', async () => {
    let settle!: (value: JsonValue) => void;
    const animation = vi.spyOn(Animated, 'timing');
    const detail = await mountWritableDetail({ presentation: 'active', nativeLabel: 'Open' });
    nextActionGate = new Promise<JsonValue>((resolve) => { settle = resolve; });

    await act(async () => {
      await detail.press(await detail.getByRole('radio', { name: 'Create a merge commit' }));
    });
    const press = pressMerge(detail);
    await Promise.resolve();
    expect(animation).not.toHaveBeenCalled();
    settle({ kind: 'refused', reason: 'not_mergeable' });
    await act(async () => { await press; });
    expect(animation).not.toHaveBeenCalled();
  });

  it('keeps the lifecycle glyph static for uncertain and definite dispatch failures', async () => {
    const animation = vi.spyOn(Animated, 'timing');
    const uncertain = await mountWritableDetail({ presentation: 'active', nativeLabel: 'Open' });
    nextResult = { kind: 'uncertain' };
    await act(async () => {
      await uncertain.press(await uncertain.getByRole('radio', { name: 'Create a merge commit' }));
      await pressMerge(uncertain);
    });
    expect(animation).not.toHaveBeenCalled();

    const failed = await mountWritableDetail({ presentation: 'active', nativeLabel: 'Open' });
    nextActionError = new PluginError({ code: 'github_unavailable', message: 'GitHub refused the request.' });
    await act(async () => {
      await failed.press(await failed.getByRole('radio', { name: 'Create a merge commit' }));
      await pressMerge(failed);
    });
    expect(animation).not.toHaveBeenCalled();
  });

  it('starts the restrained signature only after an authoritative merged observation arrives', async () => {
    const animation = vi.spyOn(Animated, 'timing');
    const detail = await mountWritableDetail({ presentation: 'active', nativeLabel: 'Open' });

    expect(animation).not.toHaveBeenCalled();
    await act(async () => {
      await detail.press(await detail.getByRole('radio', { name: 'Create a merge commit' }));
      await pressMerge(detail);
    });

    expect(animation).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({
      duration: HAPPIER_MOTION_V1.slowMs,
    }));
    expect(await mergeDisabled(detail))
      .toBe(true);
  });

  it('does not celebrate an already-satisfied merge but still reconciles the exact observation', async () => {
    const animation = vi.spyOn(Animated, 'timing');
    nextResult = { kind: 'applied', effect: 'alreadySatisfied', observation: APPLIED_OBSERVATION };
    const detail = await mountWritableDetail({ presentation: 'active', nativeLabel: 'Open' });

    await act(async () => {
      await detail.press(await detail.getByRole('radio', { name: 'Create a merge commit' }));
      await pressMerge(detail);
    });

    expect(animation).not.toHaveBeenCalled();
    expect(completedMutations).toBe(1);
    expect(await mergeDisabled(detail))
      .toBe(true);
  });

  it('does not let another entry\'s confirmed merge drive this entry\'s signature', async () => {
    const animation = vi.spyOn(Animated, 'timing');
    nextResult = {
      kind: 'applied',
      effect: 'changed',
      observation: {
        ...APPLIED_OBSERVATION,
        localRef: { ...APPLIED_OBSERVATION.localRef, entryId: '9999' },
      },
    } as JsonValue;
    const detail = await mountWritableDetail({ presentation: 'active', nativeLabel: 'Open' });

    await act(async () => {
      await detail.press(await detail.getByRole('radio', { name: 'Create a merge commit' }));
      await pressMerge(detail);
    });

    expect(animation).not.toHaveBeenCalled();
  });

  it('replaces the confirmed merged glyph immediately when reduced motion is enabled', async () => {
    const animation = vi.spyOn(Animated, 'timing');
    const launch = launchInput({ presentation: 'active', nativeLabel: 'Open' });
    let fixture!: PluginUiTestkit;
    const controls = createPluginUiActionControlTestHost(async () => ({ ok: true,
      result: projectNativeJsonValueForTransport(withGithubOperationOutcomeV1(GithubPullRequestMergeResultV1Schema.parse(nextResult))) }));
    await act(async () => {
      fixture = await createPluginUiTestkit({
        identity: { instanceId: 'fixture-instance-203', mountNonce: 'fixture-mount-203' },
        authorPlugin: { id: GITHUB_PLUGIN_ID, version: '0.0.0' },
        surface: (context) => renderSurface(context),
        surfaceContext: createSurfaceContextFixture({ reducedMotion: true }),
        adapter: createPluginUiRnwSemanticSurfaceAdapter(),
        launchInput: launch,
        handlers: { actionControl: controls.handler, executeAction: async ({ action }) => (
          typeof action === 'object' && action !== null && 'localId' in action
            && action.localId === GITHUB_TRIAGE_DETAIL_ACTION_IDS_V1.readCapabilities
            ? nextCapabilities
            : typeof action === 'object' && action !== null && 'localId' in action
              && action.localId === GITHUB_TRIAGE_DETAIL_ACTION_IDS_V1.readOverview
              ? overviewFixture(TriageDetailSurfaceInputV1Schema.parse(launch))
            : nextResult
        ) },
      }) as PluginUiTestkit;
    });
    mounted.push(fixture);
    actionHosts.set(fixture, controls);
    await vi.waitFor(async () => {
      expect(await fixture.queryByText('Checking repository permissions…')).toBeUndefined();
    });
    await act(async () => { await fixture.press(await fixture.getByRole('button', { name: 'Re-read this overview from GitHub' })); });
    await act(async () => {
      await fixture.press(await fixture.getByRole('radio', { name: 'Create a merge commit' }));
      await pressMerge(fixture);
    });

    expect(animation).not.toHaveBeenCalled();
  });

  it('settles nonprimary close through the host control without raw UI execution', async () => {
    const detail = await mountDetail({ presentation: 'active', nativeLabel: 'Open' });
    await act(async () => { await actionHost(detail).press('Close pull request'); });
    expect(recorded).toContainEqual(expect.objectContaining({
      action: { pluginId: GITHUB_PLUGIN_ID, localId: GITHUB_TRIAGE_MUTATION_ACTION_IDS_V1.pullRequestClose },
    }));
    expect(hostCloseWrites).toBe(1);
    expect(rawCloseWrites).toBe(0);
    expect(completedMutations).toBe(1);
  });

  it.each([
    ['Request review', GITHUB_TRIAGE_MUTATION_ACTION_IDS_V1.pullRequestAddReviewers],
    ['Withdraw review requests', GITHUB_TRIAGE_MUTATION_ACTION_IDS_V1.pullRequestRemoveReviewers],
  ] as const)('uses the native host control for %s with the entered reviewer', async (title, localId) => {
    const detail = await mountDetail({ presentation: 'active', nativeLabel: 'Open' });
    await act(async () => { await detail.press(await detail.getByRole('button', { name: 'Re-read this overview from GitHub' })); });
    await act(async () => { await detail.press(await detail.getByRole('button', { name: 'Reviewers, None' })); });
    const input = document.querySelector<HTMLInputElement>('input[aria-label="Reviewer user logins"]');
    expect(input).not.toBeNull();
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, 'hubot');
      input!.dispatchEvent(new Event('input', { bubbles: true }));
    });
    expect(actionHost(detail).presentation(title)?.disabled).toBe(false);
    await act(async () => { await actionHost(detail).press(title); });
    expect(recorded).toContainEqual({
      action: { pluginId: GITHUB_PLUGIN_ID, localId },
      input: expect.objectContaining({ users: ['hubot'] }),
    });
    expect(completedMutations).toBe(1);
  });

  it('mounts every approved Overview mutation including canonical review publication', async () => {
    if (nextOverview === null || typeof nextOverview !== 'object' || Array.isArray(nextOverview)) throw new Error('Overview fixture');
    nextOverview = { ...nextOverview, draft: true };
    const detail = await mountDetail(
      { presentation: 'active', nativeLabel: 'Draft' },
      'pull-request',
      [{ sessionId: 'session-review-1', displayTitle: 'Review this pull request' }],
    );
    await act(async () => {
      await detail.press(await detail.getByRole('button', {
        name: 'Re-read this overview from GitHub',
      }));
    });
    // Reviewers is a property row (github.com's sidebar): its controls open in place.
    await act(async () => { await detail.press(await detail.getByRole('button', { name: 'Reviewers, None' })); });

    for (const name of [
      'Close pull request',
      'Mark ready for review',
      'Update branch',
      'Request review',
      'Withdraw review requests',
    ]) {
      expect(actionHost(detail).presentation(name)).toBeDefined();
    }
    expect(await detail.queryByRole('button', { name: 'Merge pull request' })).toBeUndefined();
    await expect(detail.getByRole('textbox', { label: 'Reviewer user logins' }))
      .resolves.toMatchObject({ value: '' });
    await expect(detail.getByRole('textbox', { label: 'Reviewer team slugs' }))
      .resolves.toMatchObject({ value: '' });

    // Publishing is one task: its step replaces the pull request's other changes, and Cancel gives them back.
    await waitForPublicationProposalRead(detail);
    // One publish action, named for what it posts: no standalone twin beside it.
    expect(actionHost(detail).presentation('Publish 1 comment')).toBeDefined();
    expect(actionHost(detail).presentation('Publish selected comment')).toBeUndefined();
    expect(actionHost(detail).presentation('Close pull request')).toBeUndefined();
    await expect(detail.findByRole('checkbox', { name: 'The implementation is ready to merge.' }))
      .resolves.toMatchObject({ state: { checked: true } });
    await act(async () => { await detail.press(await detail.getByRole('button', { name: 'Cancel' })); });
    expect(actionHost(detail).presentation('Close pull request')).toBeDefined();
    expect(actionHost(detail).presentation('Publish 1 comment')).toBeUndefined();
  });

  it('publishes checked findings without a summary, since the posted review already lists them', async () => {
    const detail = await mountDetail(
      { presentation: 'active', nativeLabel: 'Open' },
      'pull-request',
      [{ sessionId: 'session-review-1', displayTitle: 'Review this pull request' }],
    );
    await waitForPublicationProposalRead(detail);
    await expect(detail.findByRole('checkbox', { name: 'The implementation is ready to merge.' }))
      .resolves.toMatchObject({ state: { checked: true } });
    await expect.poll(() => actionHost(detail).presentation('Publish 1 comment')?.disabled).toBe(false);
    await expect(detail.queryByText('Write a summary to publish.')).resolves.toBeUndefined();
  });

  it.each(['range', 'full'] as const)('offers verdicts supported by the selected %s round', async coverage => {
    nextAdmittedReview = { reviewId: 'review-publication', roundOrdinal: 2 };
    nextRoundRevision = { roundOrdinal: 2, reviewedHead: OBSERVED_HEAD,
      ...(coverage === 'range' ? { range: { kind: 'revisionRange', baseOid: 'a'.repeat(40), headOid: OBSERVED_HEAD } } : {}) };
    const detail = await mountDetail({ presentation: 'active', nativeLabel: 'Open' }, 'pull-request', [], undefined, 'actions');
    await openPublication(detail);
    await writePublicationSummary('Scope-specific review summary.');
    await vi.waitFor(() => expect(actionHost(detail).presentation('Publish review')?.disabled).toBe(false));

    if (coverage === 'range') {
      expect(await detail.queryByRole('radio', { name: 'Approve' })).toBeUndefined();
      expect(await detail.queryByRole('radio', { name: 'Request changes' })).toBeUndefined();
    } else {
      await act(async () => detail.press(await detail.getByRole('radio', { name: 'Approve' })));
    }
    await act(async () => { await actionHost(detail).press('Publish review'); });
    expect(recorded.filter(entry => typeof entry.action === 'object').at(-1)?.input).toMatchObject({
      publicationPlan: { verdict: { kind: coverage === 'range' ? 'comment' : 'approve' } },
    });
  });

  it('keeps a moved range round comment-only while warning that its head moved', async () => {
    const reviewedHead = 'f'.repeat(40);
    nextAdmittedReview = { reviewId: 'review-publication', roundOrdinal: 2 };
    nextRoundRevision = { roundOrdinal: 2, reviewedHead,
      range: { kind: 'revisionRange', baseOid: 'a'.repeat(40), headOid: reviewedHead } };
    const detail = await mountDetail({ presentation: 'active', nativeLabel: 'Open' }, 'pull-request', [], undefined, 'actions');
    await openPublication(detail);
    await writePublicationSummary('Review findings for the previous commit.');
    await vi.waitFor(async () => {
      await expect(detail.getByText('The pull request has new commits. Review the current commit before publishing this verdict.'))
        .resolves.toBeDefined();
    });

    expect(await detail.queryByRole('radio', { name: 'Approve' })).toBeUndefined();
    expect(await detail.queryByRole('radio', { name: 'Request changes' })).toBeUndefined();
    expect(actionHost(detail).presentation('Publish review')?.disabled).toBe(true);
  });

  it.each([false, true])('publishes only the seeded PR findings with a manual uncheck: %s', async uncheck => {
    nextAdmittedReview = { reviewId: 'review-publication', roundOrdinal: 2 };
    nextRoundRevision = { roundOrdinal: 2, reviewedHead: OBSERVED_HEAD };
    const state = { presentation: 'active', nativeLabel: 'Open' };
    const detail = await mountDetail(state, 'pull-request', [], undefined, 'actions', {
      count: 20,
      publication: {
        open: true,
        initialReviewId: nextAdmittedReview.reviewId,
        initialCommentIds: ['review-comment-1', 'review-comment-17', 'unknown-comment'],
        onOpenChange() {},
      },
    });
    const checkbox = (number: number) => detail.findByRole('checkbox', { name: `Finding ${number}` });
    await expect(checkbox(1)).resolves.toMatchObject({ state: { checked: true } });
    await expect(checkbox(17)).resolves.toMatchObject({ state: { checked: true } });
    await expect(checkbox(2)).resolves.toMatchObject({ state: { checked: false } });
    const expected = uncheck ? ['review-comment-17'] : ['review-comment-1', 'review-comment-17'];
    if (uncheck) await act(async () => detail.press(await checkbox(1)));
    const publish = uncheck ? 'Publish 1 comment' : 'Publish 2 comments';
    await expect.poll(() => actionHost(detail).presentation(publish)?.disabled).toBe(false);
    await act(async () => { await actionHost(detail).press(publish); });
    const submitted = recorded.filter(entry => typeof entry.action === 'object').at(-1);
    expect(submitted?.input).toMatchObject({
      localRef: { kindId: 'pull-request', collisionScope: 'github:1296269', entryId: '1284' },
      routingToken: 'octo-org/example-app',
      publicationPlan: {
        target: { subtarget: null, entryRef: { kindId: 'pull-request', collisionScope: 'github:1296269', entryId: '1284' } },
        baseRevision: '1b0847af63d5c1e299f2c1a7d4b6e08f3a5c9d2e',
        headRevision: OBSERVED_HEAD,
        entries: expected.map(happierCommentId => ({ happierCommentId })),
      },
    });
    const reopened = await mountDetail(state, 'pull-request', [], undefined, 'actions', { count: 20 });
    await expect(reopened.findByRole('button', { name: 'Publish review' })).resolves.toBeDefined();
    await expect(reopened.queryByRole('checkbox', { name: 'Finding 1' })).resolves.toBeUndefined();
  });

  it('approves without asking for words', async () => {
    const detail = await mountDetail(
      { presentation: 'active', nativeLabel: 'Open' },
      'pull-request',
      [{ sessionId: 'session-review-1', displayTitle: 'Review this pull request' }],
    );
    await waitForPublicationProposalRead(detail);
    await act(async () => {
      await detail.press(await detail.findByRole('radio', { name: 'Approve' }));
    });
    await expect.poll(() => actionHost(detail).presentation('Publish 1 comment')?.disabled).toBe(false);
    await act(async () => { await actionHost(detail).press('Publish 1 comment'); });
    const submitted = recorded.filter((entry) => typeof entry.action === 'object').at(-1);
    expect(submitted?.input).toMatchObject({ publicationPlan: { verdict: { kind: 'approve', body: expect.stringContaining('**Approve') } } });
  });

  it('takes a multi-line Markdown summary in the shared Publish sheet and posts it as written', async () => {
    const detail = await mountDetail(
      { presentation: 'active', nativeLabel: 'Open' },
      'pull-request',
      [{ sessionId: 'session-review-1', displayTitle: 'Review this pull request' }],
    );
    await waitForPublicationProposalRead(detail);
    // The same Markdown editor GitLab's sheet uses: a multi-line text area, not a one-line field.
    const box = [...document.querySelectorAll('textarea')].find((area) => area.getAttribute('aria-label') === 'Review summary');
    expect(box).toBeDefined();
    const markdown = 'Two notes before merging.\n\n- Keep the retry state\n- Name the owner';
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(box, markdown);
      box!.dispatchEvent(new Event('input', { bubbles: true }));
    });
    // Nothing stands in the way, so no reason stands beside the controls.
    await expect.poll(() => document.querySelector('[data-testid$="-publish-note"]')).toBeNull();
    await act(async () => { await actionHost(detail).press('Publish 1 comment'); });
    const submitted = recorded.filter((entry) => typeof entry.action === 'object').at(-1);
    expect(submitted?.action).toMatchObject({ localId: GITHUB_TRIAGE_MUTATION_ACTION_IDS_V1.pullRequestSubmitReview });
    expect(JSON.stringify(submitted?.input)).toContain(JSON.stringify(markdown).slice(1, -1));
  });

  it('renders exact partial comment counts and the verdict outcome', async () => {
    const detail = await mountDetail(
      { presentation: 'active', nativeLabel: 'Open' },
      'pull-request',
      [{ sessionId: 'session-review-1', displayTitle: 'Review this pull request' }],
    );
    nextResult = {
      kind: 'settled',
      publication: {
        publicationPlanId: 'P'.repeat(43),
        entries: [
          {
            happierCommentId: 'review-comment-1',
            publicationCorrelationId: 'A'.repeat(43),
            outcome: { kind: 'published', externalRef: '991' },
          },
          {
            happierCommentId: 'review-comment-2',
            publicationCorrelationId: 'B'.repeat(43),
            outcome: { kind: 'uncertain' },
          },
        ],
        verdict: {
          publicationCorrelationId: 'V'.repeat(43),
          outcome: { kind: 'published', externalRef: '990' },
        },
      },
    } as JsonValue;
    await waitForPublicationProposalRead(detail);
    await writePublicationSummary('Two notes before merging.');
    await act(async () => {
      await actionHost(detail).press('Publish 1 comment');
    });
    await expect(detail.getByText(
      '1 comment was posted to GitHub. Unconfirmed comments: 1. Reload this entry before deciding whether to try again.',
    )).resolves.toBeDefined();
    await expect(detail.getByText('Publication outcome unknown')).resolves.toBeDefined();
  });

  it.each([
    ['pull-request', 'Publish 1 comment'],
    ['issue', 'Post selected issue comment'],
  ] as const)('reads the %s again and holds its control after an unreadable answer', async (kind, title) => {
    const detail = await mountDetail(
      { presentation: 'active', nativeLabel: 'Open' },
      kind,
      [{ sessionId: 'session-review-1', displayTitle: 'Review this pull request' }],
    );
    nextResult = { kind: 'unexpected-publication-result' };
    await waitForPublicationProposalRead(detail, kind === 'issue' ? 'radio' : 'checkbox');
    if (kind === 'pull-request') await writePublicationSummary('Two notes before merging.');
    await act(async () => { await actionHost(detail).press(title); });
    expect(completedMutations).toBe(1);
    expect(actionHost(detail).presentation(title)?.disabled).toBe(true);
  });

  it('discloses the typed Action refusal after publishing a review', async () => {
    const detail = await mountDetail(
      { presentation: 'active', nativeLabel: 'Open' },
      'pull-request',
      [{ sessionId: 'session-review-1', displayTitle: 'Review this pull request' }],
    );
    nextActionError = new PluginError({
      code: 'review_comment_account_custody_denied',
      message: 'Review publication requires the Account custodian.',
      details: { requestId: 'github-review-request', reasonCode: 'publication_claim' },
      failureCause: { phase: 'reviews.publication_claim', errorClass: 'Error', errorCode: 'custodian_only', httpStatus: null },
    });
    await waitForPublicationProposalRead(detail);
    await writePublicationSummary('Review publication summary.');
    await act(async () => { await actionHost(detail).press('Publish 1 comment'); });
    await expect(detail.getByText('Review publication requires the Account custodian.')).resolves.toBeDefined();
    expect(document.body.textContent).not.toContain('github-review-request');
    await act(async () => { await detail.press(await detail.getByRole('button', { name: 'Details' })); });
    expect(document.body.textContent).toContain('review_comment_account_custody_denied');
    expect(document.body.textContent).toContain('Request ID: github-review-request');
    expect(document.body.textContent).toContain('Cause: custodian_only');
    expect(document.body.textContent).toContain('Reason code: publication_claim');
  });

  it('shows the remedy for a definite own-PR review refusal', async () => {
    const detail = await mountDetail(
      { presentation: 'active', nativeLabel: 'Open' },
      'pull-request',
      [{ sessionId: 'session-review-1', displayTitle: 'Review this pull request' }],
    );
    nextResult = {
      kind: 'settled',
      failure: { class: 'permission', code: 'github_review_own_pull_request', detail: 'Ask another account to review.' },
      publication: {
        publicationPlanId: 'P'.repeat(43),
        entries: [{
          happierCommentId: 'review-comment-1',
          publicationCorrelationId: 'A'.repeat(43),
          outcome: { kind: 'failed', code: 'github_review_own_pull_request' },
        }],
        verdict: { publicationCorrelationId: 'B'.repeat(43), outcome: { kind: 'failed', code: 'github_review_own_pull_request' } },
      },
    } as JsonValue;
    await waitForPublicationProposalRead(detail);
    await writePublicationSummary('Two notes before merging.');
    await act(async () => {
      await actionHost(detail).press('Publish 1 comment');
    });
    await expect(detail.getByText('Review not published')).resolves.toMatchObject({
      content: 'Review not published',
    });
    await expect(detail.getByText(
      'Comments not published: 1. Verdict not published. Ask another account to review.',
    )).resolves.toBeDefined();
    await expect(detail.queryByText('Publication outcome unknown')).resolves.toBeUndefined();
  });

  it('opens an exact linked Session through the incumbent host Action and exposes local failure', async () => {
    const detail = await mountDetail(
      { presentation: 'active', nativeLabel: 'Open' },
      'issue',
      [{ sessionId: 'session-linked-1', displayTitle: 'Fix flaky CI' }],
    );
    await act(async () => {
      await detail.press(await detail.getByRole('tab', { name: 'Work Sessions' }));
    });

    await act(async () => {
      await detail.press(await detail.getByRole('button', { name: 'Open Fix flaky CI' }));
    });

    expect(recorded.at(-1)).toEqual({
      action: 'session.open',
      input: { sessionId: 'session-linked-1' },
    });
  });

  it('never exposes an opaque Session id when its user-facing title is unavailable', async () => {
    const detail = await mountDetail(
      { presentation: 'active', nativeLabel: 'Open' },
      'issue',
      [{ sessionId: 'session-opaque-7f1c' }],
    );
    await act(async () => {
      await detail.press(await detail.getByRole('tab', { name: 'Work Sessions' }));
    });

    await expect(detail.getByRole('button', { name: 'Open Session' }))
      .resolves.toMatchObject({ role: 'button' });
    await expect(detail.queryByText('session-opaque-7f1c')).resolves.toBeUndefined();
  });

  it('omits unread PR member properties and leaves issue properties to their task owner', async () => {
    const overview = GithubOverviewResultV1Schema.parse(nextOverview);
    if (overview.kind !== 'overview') throw new Error('Expected the known PR fixture');
    const { assignees: _assignees, labels: _labels, ...unread } = overview;
    nextOverview = projectNativeJsonValueForTransport(unread);
    const detail = await mountWritableDetail({ presentation: 'active', nativeLabel: 'Open' });
    await expect(detail.queryByRole('button', { name: 'Assignees' })).resolves.toBeUndefined();
    await expect(detail.queryByRole('button', { name: 'Labels' })).resolves.toBeUndefined();
    expect(document.querySelector('[data-testid="github-pr-assignees"]')).toBeNull();
    expect(document.querySelector('[data-testid="github-pr-labels"]')).toBeNull();
    await expect(detail.queryByRole('textbox', { label: 'Assignee usernames' })).resolves.toBeUndefined();
    await expect(detail.queryByRole('textbox', { label: 'Label names' })).resolves.toBeUndefined();
    // An issue is a Triage task: its Assignees and Labels are the task's own editable properties, never a second editor here.
    const issue = await mountDetail({ presentation: 'active', nativeLabel: 'Open' }, 'issue');
    await expect(issue.queryByRole('button', { name: 'Assignees' })).resolves.toBeUndefined();
    await expect(issue.queryByRole('button', { name: 'Labels' })).resolves.toBeUndefined();
  });

  it.each([
    ['assignees', 'Assignees', 'octocat', 'hubot', 'issueAssigneeAdd', { usernames: ['hubot'] }],
    ['assignees', 'Assignees', 'octocat', 'octocat', 'issueAssigneeRemove', { usernames: ['octocat'] }],
    ['labels', 'Labels', 'bug', 'enhancement', 'issueLabelAdd', { labels: ['enhancement'] }],
    ['labels', 'Labels', 'bug', 'bug', 'issueLabelRemove', { label: 'bug' }],
  ] as const)('PR member picker %s sends the exact %s %s → %s delta', async (property, label, current, member, operation, delta) => {
    withPropertyChoices();
    const detail = await mountWritableDetail({ presentation: 'active', nativeLabel: 'Open' });
    const reads = recorded.length;
    await act(async () => { await detail.press(await detail.getByRole('button', { name: `${label}, ${current}` })); });
    await act(async () => { typePropertySearch(property, member.toUpperCase()); });
    expect(recorded).toHaveLength(reads);
    const choices = await detail.getAllByRole('menuitemcheckbox');
    expect(choices).toHaveLength(1);
    expect(choices[0]!.name).toContain(member);
    await act(async () => { await detail.press(choices[0]!); });
    expect(recorded.slice(reads)).toEqual([{
      action: { pluginId: GITHUB_PLUGIN_ID, localId: GITHUB_TRIAGE_MUTATION_ACTION_IDS_V1[operation] },
      input: { v: 1, instance: CONFIGURED_INSTANCE,
        localRef: { kindId: 'pull-request', collisionScope: 'github:1296269', entryId: '1284' },
        routingToken: 'octo-org/example-app', ...delta },
    }]);
    await expect(detail.queryByRole('textbox', { label: 'Assignee usernames' })).resolves.toBeUndefined();
    await expect(detail.queryByRole('textbox', { label: 'Label names' })).resolves.toBeUndefined();
    expect(completedMutations).toBe(1);
  });

  it('PR member picker displays a known empty set as None', async () => {
    withPropertyChoices();
    const overview = GithubOverviewResultV1Schema.parse(nextOverview);
    if (overview.kind !== 'overview') throw new Error('Expected an overview fixture');
    nextOverview = projectNativeJsonValueForTransport({ ...overview, assignees: [], labels: [] });
    const detail = await mountWritableDetail({ presentation: 'active', nativeLabel: 'Open' });
    await expect(detail.getByRole('button', { name: 'Assignees, None' })).resolves.toBeDefined();
    await expect(detail.getByRole('button', { name: 'Labels, None' })).resolves.toBeDefined();
  });

  it('PR member pickers stand as the same title-over-value Details rows as their siblings (N30)', async () => {
    withPropertyChoices();
    const detail = await mountWritableDetail({ presentation: 'active', nativeLabel: 'Open' });
    await expect(detail.getByRole('button', { name: 'Assignees, octocat' })).resolves.toBeDefined();
    // A row title is drawn by the row owner; a picker's own label column draws it in a different face.
    const details = document.querySelector<HTMLElement>('[role="group"][aria-label="Details"]');
    expect(details, 'the Details section is drawn').not.toBeNull();
    const drawnFace = (words: string): string => {
      const node = [...details!.querySelectorAll<HTMLElement>('*')].find((element) => element.textContent === words
        && element.children.length === 0);
      expect(node, `"${words}" is drawn`).toBeDefined();
      return `${node!.className}|${node!.getAttribute('style') ?? ''}`;
    };
    const siblingTitle = drawnFace('Milestone');
    expect(drawnFace('Assignees')).toBe(siblingTitle);
    expect(drawnFace('Labels')).toBe(siblingTitle);
  });

  it.each(['failed', 'uncertain', 'rejected'] as const)('PR member picker preserves the current value after a %s settlement', async (kind) => {
    withPropertyChoices();
    nextResult = kind === 'uncertain' ? { kind }
      : { kind: 'failed', failure: { class: 'transient', code: 'github_write_failed' } };
    if (kind === 'rejected') nextActionError = new PluginError({ code: 'denied', message: 'This change was not approved.' });
    const detail = await mountWritableDetail({ presentation: 'active', nativeLabel: 'Open' });
    await act(async () => { await detail.press(await detail.getByRole('button', { name: 'Assignees, octocat' })); });
    const choice = (await detail.getAllByRole('menuitemcheckbox')).find(item => item.name?.includes('hubot'))!;
    await act(async () => { await detail.press(choice); });
    await expect(detail.getByRole('button', { name: 'Assignees, octocat' })).resolves.toBeDefined();
    await expect(detail.queryByRole('button', { name: 'Assignees, octocat, hubot' })).resolves.toBeUndefined();
    const reason = kind === 'rejected' ? 'This change was not approved.'
      : kind === 'uncertain' ? 'Outcome unknown' : 'Not carried out';
    await expect(detail.getByText(reason)).resolves.toBeDefined();
  });

  it('PR member picker retries a failed directory without hiding the sibling or changing membership', async () => {
    withPropertyChoices();
    const overview = GithubOverviewResultV1Schema.parse(nextOverview);
    if (overview.kind !== 'overview' || overview.propertyChoices === undefined) throw new Error('Expected choices');
    nextOverview = projectNativeJsonValueForTransport({ ...overview, propertyChoices: { ...overview.propertyChoices,
      assignees: { kind: 'unavailable', failure: { class: 'transient', code: 'github_request_failed' } },
    } });
    const detail = await mountWritableDetail({ presentation: 'active', nativeLabel: 'Open' });
    await expect(detail.getByRole('button', { name: 'Labels, bug' })).resolves.toBeDefined();
    await expect(detail.queryByRole('button', { name: 'Assignees, octocat' })).resolves.toBeUndefined();
    withPropertyChoices();
    const reads = recorded.length;
    await act(async () => { await detail.press(await detail.getByRole('button', { name: 'Retry' })); });
    expect(recorded.slice(reads)).toMatchObject([{
      action: { localId: GITHUB_TRIAGE_DETAIL_ACTION_IDS_V1.readOverview }, input: { includePropertyChoices: true },
    }]);
    await expect(detail.getByRole('button', { name: 'Assignees, octocat' })).resolves.toBeDefined();
    expect(completedMutations).toBe(0);
  });

  it('PR member picker leaves directories unread on the active properties surface until a picker opens, and settles once', async () => {
    const story = await mountDetail({ presentation: 'active', nativeLabel: 'Open' }, 'pull-request', [], { offer: () => {} });
    const readInputs = () => recorded.filter(({ action }) => typeof action === 'object' && action !== null
      && 'localId' in action && action.localId === GITHUB_TRIAGE_DETAIL_ACTION_IDS_V1.readOverview).map(({ input }) => input);
    expect(readInputs()).toHaveLength(1);
    expect(readInputs()[0]).not.toHaveProperty('includePropertyChoices');
    await act(async () => { await story.dispose(); });
    mounted.splice(mounted.indexOf(story), 1);
    const actions = await mountDetail({ presentation: 'active', nativeLabel: 'Open' }, 'pull-request', [], undefined, 'actions');
    await vi.waitFor(() => expect(readInputs()).toHaveLength(2));
    // Choices are demanded when a member picker opens (panelMode.rnw.test.tsx); the surface alone reads none.
    expect(readInputs()[1]).not.toHaveProperty('includePropertyChoices');
    await act(async () => {
      for (let update = 0; update < 3; update++) await actions.updateSurface(createSurfaceContextFixture());
    });
    expect(readInputs()).toHaveLength(2);
    expect(completedMutations).toBe(0);
  });

  it('PR member picker keeps an oversized directory unavailable without offering a futile retry', async () => {
    withPropertyChoices();
    const overview = GithubOverviewResultV1Schema.parse(nextOverview);
    if (overview.kind !== 'overview' || overview.propertyChoices === undefined) throw new Error('Expected choices');
    nextOverview = projectNativeJsonValueForTransport({ ...overview, propertyChoices: { ...overview.propertyChoices,
      assignees: { kind: 'unavailable', failure: { class: 'unsupportedContract', code: 'github_property_choices_response_too_large' } },
    } });
    const detail = await mountWritableDetail({ presentation: 'active', nativeLabel: 'Open' });
    await expect(detail.getByRole('button', { name: 'Labels, bug' })).resolves.toBeDefined();
    await expect(detail.queryByRole('button', { name: 'Assignees, octocat' })).resolves.toBeUndefined();
    expect(document.querySelector('[data-testid="github-pr-assignees"]')?.textContent).toContain('octocat');
    await expect(detail.queryByRole('button', { name: 'Retry' })).resolves.toBeUndefined();
  });

  it('mounts issue publication from one existing canonical proposal without inventing identity', async () => {
    const detail = await mountDetail(
      { presentation: 'active', nativeLabel: 'Open' },
      'issue',
      [{ sessionId: 'session-issue-1', displayTitle: 'Investigate this issue' }],
    );
    await waitForPublicationProposalRead(detail, 'radio');
    await expect(detail.findByRole('radio', { name: 'The implementation is ready to merge.' }))
      .resolves.toMatchObject({ state: { checked: true } });
    expect(actionHost(detail).presentation('Post selected issue comment')).toBeDefined();

    nextResult = {
      kind: 'settled',
      publication: {
        publicationPlanId: 'C'.repeat(43),
        entries: [{
          happierCommentId: 'review-comment-1',
          publicationCorrelationId: 'B'.repeat(43),
          outcome: { kind: 'published', externalRef: '701' },
        }],
        verdict: { kind: 'notRequested' },
      },
    } as JsonValue;
    await act(async () => {
      await actionHost(detail).press('Post selected issue comment');
    });
    expect(recorded.at(-1)).toMatchObject({
      action: {
        pluginId: GITHUB_PLUGIN_ID,
        localId: GITHUB_TRIAGE_MUTATION_ACTION_IDS_V1.issueComment,
      },
      input: {
        localRef: { kindId: 'issue', entryId: '1284' },
        publicationPlan: {
          target: { subtarget: null, entryRef: { kindId: 'issue', entryId: '1284' } },
          baseRevision: null,
          headRevision: null,
          entries: [{ happierCommentId: 'review-comment-1' }],
          verdict: null,
        },
      },
    });
  });

  it('offers the open pull request its two writes and no third', async () => {
    const detail = await mountDetail({ presentation: 'active', nativeLabel: 'Open' });

    await expect(detail.getByRole('button', { name: 'Merge pull request' }))
      .resolves.toMatchObject({ role: 'button' });
    expect(actionHost(detail).presentation('Close pull request')).toBeDefined();
    await expect(detail.queryByRole('button', { name: 'Reopen pull request' }))
      .resolves.toBeUndefined();
  });

  it('offers the closed pull request only its reopen', async () => {
    const detail = await mountDetail({ presentation: 'closed', nativeLabel: 'Closed' });

    expect(actionHost(detail).presentation('Reopen pull request')).toBeDefined();
    await expect(detail.queryByRole('button', { name: 'Merge pull request' }))
      .resolves.toBeUndefined();
    await expect(detail.queryByRole('button', { name: 'Close pull request' }))
      .resolves.toBeUndefined();
  });

  it('offers no impossible reopen after the authoritative observation says merged', async () => {
    const detail = await mountDetail({ presentation: 'resolved', nativeLabel: 'Merged' });

    await expect(detail.queryByRole('button', { name: 'Reopen pull request' }))
      .resolves.toBeUndefined();
  });

  it('leads a merged pull request\'s section with its branch and revert writes', async () => {
    nextOverview = { ...(nextOverview as Record<string, JsonValue>), state: 'closed', merged: true };
    const detail = await mountWritableDetail({ presentation: 'resolved', nativeLabel: 'Merged' });

    await expect(detail.getByText('Revert…')).resolves.toBeDefined();
    expect(actionHost(detail).presentation('Delete branch')).toBeDefined();
    const page = document.body.textContent ?? '';
    expect(page.indexOf('Change this on GitHub')).toBeGreaterThan(-1);
    expect(page.indexOf('Change this on GitHub')).toBeLessThan(page.indexOf('Revert…'));
    expect(page.indexOf('Revert…')).toBeLessThan(page.indexOf('Relationships'));
  });

  it('keeps a closed pull request\'s branch write in its section and offers no revert', async () => {
    nextOverview = { ...(nextOverview as Record<string, JsonValue>), state: 'closed', merged: false };
    const detail = await mountWritableDetail({ presentation: 'closed', nativeLabel: 'Closed' });

    expect(actionHost(detail).presentation('Delete branch')).toBeDefined();
    expect(actionHost(detail).presentation('Reopen pull request')).toBeDefined();
    await expect(detail.getByText('Change this on GitHub')).resolves.toBeDefined();
    await expect(detail.queryByText('Revert…')).resolves.toBeUndefined();
  });

  it('opens an open issue without a linked proposal on Notifications, not on a write that cannot run', async () => {
    const detail = await mountDetail({ presentation: 'active', nativeLabel: 'Open' }, 'issue');

    // Nothing to publish: the issue's writes section is not drawn at all.
    await vi.waitFor(() => expect(actionHost(detail).presentation('Post selected issue comment')).toBeUndefined());
    await expect(detail.queryByText('No proposed review comment is linked to this entry yet.')).resolves.toBeUndefined();
    await expect(detail.queryByText('Change this on GitHub')).resolves.toBeUndefined();
    await expect(detail.queryByText('Reading proposed review comments…')).resolves.toBeUndefined();
  });

  it('leaves reopening a closed issue to the task Status menu, which asks its own question', async () => {
    const detail = await mountDetail({ presentation: 'resolved', nativeLabel: 'Closed as completed' }, 'issue');

    await expect(detail.getByText('Notifications')).resolves.toBeDefined();
    expect(actionHost(detail).presentation('Reopen issue')).toBeUndefined();
    await expect(detail.queryByText('Change this on GitHub')).resolves.toBeUndefined();
  });

  it.each([
    { presentation: 'active', nativeLabel: 'Open' },
    { presentation: 'resolved', nativeLabel: 'Closed as completed' },
  ])('draws an issue\'s Notifications as a titled section whose row opens in place ($nativeLabel)', async (state) => {
    const detail = await mountDetail(state, 'issue');

    await expect(detail.getByText('Notifications')).resolves.toBeDefined();
    // Closed, the row still states it is a disclosure, so it draws its caret before the facts are read.
    expect((await detail.getByRole('button', { name: 'Subscription and pin' })).state?.expanded).toBe(false);
  });


  it('will not merge until a method is chosen, and dispatches nothing meanwhile', async () => {
    // A merge that fired on the first press would pick how history is rewritten
    // on the user's behalf, and would do it before the host confirmation is ever
    // reached.
    const detail = await mountDetail({ presentation: 'active', nativeLabel: 'Open' });

    expect(await mergeDisabled(detail)).toBe(true);

    // The control is not merely styled inert: the mounted surface refuses the
    // press outright, and nothing reaches the host.
    await expect(act(async () => { await pressMerge(detail); })).rejects.toThrow();
    expect(recorded).toEqual([]);
  });

  it('keeps the standalone merge placement subject to the same source-owned disabled offer', async () => {
    if (nextOverview === null || typeof nextOverview !== 'object' || Array.isArray(nextOverview)) throw new Error('Overview fixture');
    nextOverview = { ...nextOverview, pullRequestStatus: {
      kind: 'status', observedAtMs: 100, checks: null, review: null,
      merge: { state: 'blocked', blocker: 'Required checks pending', nativeState: 'BLOCKED', draft: false },
      branch: { head: 'topic', base: 'main', headRevision: OBSERVED_HEAD }, facts: [],
      operations: { readiness: 'blocked', unmetRequirements: [], alternatives: [], primary: {
        id: 'merge', title: 'Merge', disabledReason: 'Required checks pending',
        actionRef: { pluginId: GITHUB_PLUGIN_ID, localId: GITHUB_TRIAGE_MUTATION_ACTION_IDS_V1.pullRequestMerge },
        variants: [{ id: 'squash', method: { title: 'Squash and merge' }, input: {
          v: 1, instance: CONFIGURED_INSTANCE,
          localRef: { kindId: 'pull-request', collisionScope: 'github:1296269', entryId: '1284' },
          routingToken: 'octo-org/example-app', headRevision: OBSERVED_HEAD, mergeMethod: 'squash',
        } }],
      } },
    } };
    const detail = await mountDetail({ presentation: 'active', nativeLabel: 'Open' });
    await act(async () => { await detail.press(await detail.getByRole('button', { name: 'Re-read this overview from GitHub' })); });
    const chooser = await detail.queryByRole('radio', { name: 'Squash and merge' });
    if (chooser !== undefined) await act(async () => { await detail.press(chooser); });
    const merge = await detail.getByRole('button', { name: 'Merge pull request' });
    expect(merge.state?.disabled).toBe(true);
    await expect(act(async () => { await detail.press(merge); })).rejects.toThrow();
    expect(recorded.filter(({ action }) => typeof action === 'object' && action !== null
      && 'localId' in action && action.localId === GITHUB_TRIAGE_MUTATION_ACTION_IDS_V1.pullRequestMerge)).toHaveLength(0);
  });

  it('sends the displayed head and selected method through one host press when keeping co-author credits', async () => {
    const detail = await mountWritableDetail({ presentation: 'active', nativeLabel: 'Open' });

    await act(async () => {
      await detail.press(await detail.getByRole('radio', { name: 'Squash and merge' }));
    });
    await act(async () => {
      await detail.press(await detail.getByRole('switch', { name: 'Remove agent co-author credits' }));
    });
    await act(async () => {
      await pressMerge(detail);
    });

    expect(hostPrimaryWrites).toBe(1);
    expect(rawPrimaryWrites).toBe(0);
    expect(recorded.filter(({ input }) => !!input && typeof input === 'object' && 'prepareMergeMessage' in input)).toHaveLength(0);
    expect(recorded.filter(({ action }) => typeof action === 'object' && action !== null
      && 'localId' in action && action.localId === GITHUB_TRIAGE_MUTATION_ACTION_IDS_V1.pullRequestMerge)).toEqual([{
      action: {
        pluginId: GITHUB_PLUGIN_ID,
        localId: GITHUB_TRIAGE_MUTATION_ACTION_IDS_V1.pullRequestMerge,
      },
      input: {
        v: 1,
        instance: CONFIGURED_INSTANCE,
        localRef: {
          kindId: 'pull-request',
          collisionScope: 'github:1296269',
          entryId: '1284',
        },
        routingToken: 'octo-org/example-app',
        headRevision: OBSERVED_HEAD,
        baseBranch: 'main',
        mergeMethod: 'squash',
        stripAgentCoAuthorTrailers: false,
      },
    }]);
  });

  it('shows the refusal rather than returning the control to rest', async () => {
    nextResult = { kind: 'refused', reason: 'head_advanced' };
    const detail = await mountWritableDetail({ presentation: 'active', nativeLabel: 'Open' });

    await act(async () => {
      await detail.press(await detail.getByRole('radio', { name: 'Create a merge commit' }));
    });
    await act(async () => {
      await pressMerge(detail);
    });

    const refusal = GITHUB_WRITE_REFUSAL_COPY_V1.head_advanced.fallback;
    await expect(detail.getByText(refusal)).resolves.toEqual({ content: refusal });
  });

  it('sends reopen, not close, from the control that says reopen', async () => {
    // Two head-independent writes share one control shape, so the only thing
    // separating them is the action each is bound to. Nothing else in this file
    // would notice them swapped.
    const detail = await mountDetail({ presentation: 'closed', nativeLabel: 'Closed' });

    await act(async () => {
      await actionHost(detail).press('Reopen pull request');
    });

    expect(recorded.map((entry) => entry.action)).toEqual([{
      pluginId: GITHUB_PLUGIN_ID,
      localId: GITHUB_TRIAGE_MUTATION_ACTION_IDS_V1.pullRequestReopen,
    }]);
    expect(recorded.map((entry) => entry.input)).toEqual([{
      v: 1,
      instance: CONFIGURED_INSTANCE,
      localRef: {
        kindId: 'pull-request',
        collisionScope: 'github:1296269',
        entryId: '1284',
      },
      routingToken: 'octo-org/example-app',
    }]);
  });

  it('does not report a close that GitHub could not confirm as a close that happened', async () => {
    nextResult = { kind: 'uncertain' };
    const detail = await mountDetail({ presentation: 'active', nativeLabel: 'Open' });

    await act(async () => {
      await actionHost(detail).press('Close pull request');
    });

    expect(recorded.map((entry) => entry.action)).toEqual([{
      pluginId: GITHUB_PLUGIN_ID,
      localId: GITHUB_TRIAGE_MUTATION_ACTION_IDS_V1.pullRequestClose,
    }]);
    await expect(detail.queryByText('Done')).resolves.toBeUndefined();
    await expect(detail.getByText('Outcome unknown')).resolves.toEqual({ content: 'Outcome unknown' });
  });

  it('asks the canonical aggregate owner to reobserve after a settled write', async () => {
    const detail = await mountDetail({ presentation: 'active', nativeLabel: 'Open' });
    await act(async () => {
      await actionHost(detail).press('Close pull request');
    });

    expect(completedMutations).toBe(1);
    expect(recorded).toHaveLength(1);
  });

  it('does not reobserve after GitHub reports a write was refused before dispatch', async () => {
    nextResult = { kind: 'refused', reason: 'state_changed' };
    const detail = await mountDetail({ presentation: 'active', nativeLabel: 'Open' });

    await act(async () => {
      await actionHost(detail).press('Close pull request');
    });

    expect(completedMutations).toBe(0);
    expect(recorded).toHaveLength(1);
  });

  it('reobserves after the host cannot settle a dispatched GitHub write', async () => {
    const detail = await mountDetail({ presentation: 'active', nativeLabel: 'Open' });
    nextActionError = new PluginError({
      code: 'timeout',
      message: 'The Action timed out after dispatch.',
    });

    await act(async () => {
      await actionHost(detail).press('Close pull request');
    });

    expect(completedMutations).toBe(1);
    expect(recorded).toHaveLength(1);
  });

  it('leaves issue closing to the task status menu', async () => {
    const detail = await mountDetail({ presentation: 'active', nativeLabel: 'Open' }, 'issue');

    await expect(detail.queryByRole('button', { name: 'Merge pull request' }))
      .resolves.toBeUndefined();
    // Completed and Not planned are already source-owned task transitions in
    // the detail header. The source section must not offer a second close flow.
    await expect(detail.queryByRole('button', { name: 'Close issue' }))
      .resolves.toBeUndefined();
    await expect(detail.queryByRole('radio', { name: 'Not planned' }))
      .resolves.toBeUndefined();
    expect(recorded).toEqual([]);
  });

  it('keeps rendering the entry it opened when a write answers about another one', async () => {
    nextResult = {
      kind: 'applied',
      effect: 'changed',
      observation: {
        ...APPLIED_OBSERVATION,
        localRef: { ...APPLIED_OBSERVATION.localRef, entryId: '9999' },
      },
    } as JsonValue;
    const detail = await mountDetail({ presentation: 'active', nativeLabel: 'Open' });
    await act(async () => {
      await actionHost(detail).press('Close pull request');
    });

    await expect(detail.getByRole('button', { name: 'Merge pull request' }))
      .resolves.toMatchObject({ role: 'button' });
  });
});

/**
 * Write parity (DETAIL-R3): each registered GitHub Action is reachable where github.com keeps it, a property row
 * that opens in place onto its own control. These prove reachability and the exact payload; the Actions' own
 * contracts are proved at their owners.
 */
describe('the GitHub write-parity controls', () => {
  it('does not guess notification or pin state before GitHub has supplied it', async () => {
    const detail = await mountWritableDetail({ presentation: 'active', nativeLabel: 'Open' });
    expect(await detail.queryByRole('switch', { name: 'Subscribed' })).toBeUndefined();
    expect(await detail.queryByRole('switch', { name: 'Pinned to the repository' })).toBeUndefined();
  });

  it('uses the observed subscription and the confirmed result for successive switches', async () => {
    nextOverview = { ...(nextOverview as Record<string, JsonValue>), viewerSubscription: 'SUBSCRIBED' };
    nextResult = { kind: 'applied', effect: 'changed', entry: { id: 'PR_node', subscription: 'UNSUBSCRIBED' } };
    const detail = await mountWritableDetail({ presentation: 'active', nativeLabel: 'Open' });
    expect((await detail.getByRole('switch', { name: 'Subscribed' })).state?.checked).toBe(true);
    await act(async () => { await detail.press(await detail.getByRole('switch', { name: 'Subscribed' })); });
    expect((await detail.getByRole('switch', { name: 'Subscribed' })).state?.checked).toBe(false);
    nextResult = { kind: 'applied', effect: 'changed', entry: { id: 'PR_node', subscription: 'SUBSCRIBED' } };
    await act(async () => { await detail.press(await detail.getByRole('switch', { name: 'Subscribed' })); });
    expect((await detail.getByRole('switch', { name: 'Subscribed' })).state?.checked).toBe(true);
    expect(recorded.filter(({ action }) => typeof action === 'object' && action !== null && 'localId' in action
      && (action.localId === GITHUB_TRIAGE_MUTATION_ACTION_IDS_V1.entryUnsubscribe
        || action.localId === GITHUB_TRIAGE_MUTATION_ACTION_IDS_V1.entrySubscribe)).map(({ action }) => action)).toEqual([
      { pluginId: GITHUB_PLUGIN_ID, localId: GITHUB_TRIAGE_MUTATION_ACTION_IDS_V1.entryUnsubscribe },
      { pluginId: GITHUB_PLUGIN_ID, localId: GITHUB_TRIAGE_MUTATION_ACTION_IDS_V1.entrySubscribe },
    ]);
  });

  it('retains the observed subscription when GitHub refuses the change', async () => {
    nextOverview = { ...(nextOverview as Record<string, JsonValue>), viewerSubscription: 'SUBSCRIBED' };
    nextResult = { kind: 'failed', failure: { class: 'permission', code: 'github_permission_denied' } };
    const detail = await mountWritableDetail({ presentation: 'active', nativeLabel: 'Open' });
    await act(async () => { await detail.press(await detail.getByRole('switch', { name: 'Subscribed' })); });
    expect((await detail.getByRole('switch', { name: 'Subscribed' })).state?.checked).toBe(true);
    expect(recorded.some(({ action }) => typeof action === 'object' && action !== null && 'localId' in action
      && action.localId === GITHUB_TRIAGE_MUTATION_ACTION_IDS_V1.entryUnsubscribe)).toBe(true);
  });

  // A property row is named by its title and states its current value after it.
  async function openRow(detail: PluginUiTestkit, name: string): Promise<void> {
    const rows = await detail.getAllByRole('button');
    const row = rows.find((candidate) => candidate.name === name || candidate.name?.startsWith(`${name},`)
      || candidate.name?.startsWith(`${name} `));
    if (row === undefined) throw new Error(`no ${name} row in ${JSON.stringify(rows.map((candidate) => candidate.name))}`);
    await act(async () => { await detail.press(row); });
  }

  it('converts an open ready pull request to a draft with only its target', async () => {
    const detail = await mountWritableDetail({ presentation: 'active', nativeLabel: 'Open' });
    await act(async () => { await actionHost(detail).press('Convert to draft'); });

    const write = recorded.find(({ action }) => typeof action === 'object' && action !== null && 'localId' in action
      && action.localId === GITHUB_TRIAGE_MUTATION_ACTION_IDS_V1.pullRequestConvertToDraft);
    expect(write?.input).toEqual({
      v: 1, instance: CONFIGURED_INSTANCE,
      localRef: { kindId: 'pull-request', collisionScope: 'github:1296269', entryId: '1284' },
      routingToken: 'octo-org/example-app',
    });
  });

  it('opens the title and description editor on the current GitHub text, not the rendered Markdown', async () => {
    const detail = await mountWritableDetail({ presentation: 'active', nativeLabel: 'Open' });
    await openRow(detail, 'Title and description');

    await expect(detail.getByRole('textbox', { label: 'Title' }))
      .resolves.toMatchObject({ value: 'Consolidate the duplicated normalizer' });
    await expect(detail.getByRole('textbox', { label: 'Description' }))
      .resolves.toMatchObject({ value: 'Keeps one normalization owner.' });
    // Nothing changed yet, so there is nothing to save.
    expect(actionHost(detail).presentation('Save changes')?.disabled).toBe(true);
  });

  it('saves only edited pull request fields after reading the description', async () => {
    const detail = await mountDetail({ presentation: 'active', nativeLabel: 'Open' });
    await openRow(detail, 'Title and description');
    const unreadDescription = await detail.queryByRole('textbox', { label: 'Description' });

    const refresh = async () => {
      await act(async () => { await detail.press(await detail.getByRole('button', { name: 'Re-read this overview from GitHub' })); });
    };
    const overviewWithBody = nextOverview;
    const { body: _body, ...overviewWithoutBody } = nextOverview as Record<string, JsonValue>;
    nextOverview = overviewWithoutBody;
    await refresh();
    expect(await detail.queryByRole('textbox', { label: 'Description' })).toBeUndefined();
    nextOverview = overviewWithBody;

    await refresh();
    const readDescription = await detail.getByRole('textbox', { label: 'Description' });
    const saveDisabledBeforeEditing = actionHost(detail).presentation('Save changes')?.disabled;

    const title = document.querySelector<HTMLInputElement>('input[aria-label="Title"]');
    expect(title).not.toBeNull();
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(title, 'Update the normalizer');
      title!.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await act(async () => { await actionHost(detail).press('Save changes'); });
    const edits = () => recorded.filter(({ action }) => typeof action === 'object' && action !== null && 'localId' in action
      && action.localId === GITHUB_TRIAGE_MUTATION_ACTION_IDS_V1.pullRequestEdit).map(({ input }) => input);
    expect(edits()).toEqual([expect.objectContaining({ title: 'Update the normalizer' })]);
    expect(edits()[0]).not.toHaveProperty('body');
    expect(unreadDescription).toBeUndefined();
    expect(readDescription.value).toBe('Keeps one normalization owner.');
    expect(saveDisabledBeforeEditing).toBe(true);

    nextOverview = { ...(nextOverview as Record<string, JsonValue>), title: 'Normalize input', body: 'Keep one owner.' };
    await refresh();
    await expect(detail.getByRole('textbox', { label: 'Title' })).resolves.toMatchObject({ value: 'Normalize input' });
    await expect(detail.getByRole('textbox', { label: 'Description' })).resolves.toMatchObject({ value: 'Keep one owner.' });
    const body = document.querySelector<HTMLTextAreaElement>('textarea[aria-label="Description"]');
    expect(body).not.toBeNull();
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(body, '');
      body!.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await act(async () => { await actionHost(detail).press('Save changes'); });
    expect(edits()).toHaveLength(2);
    expect(edits()[1]).toHaveProperty('body', '');
    expect(edits()[1]).not.toHaveProperty('title');
  });

  it('clears an issue milestone through the milestone row', async () => {
    nextOverview = {
      kind: 'overview', kindId: 'issue', observedAtMs: 1_760_000_800_000, title: 'Normalizer drops a field',
      state: 'open', labels: [], assignees: [], milestone: 'v1.2', milestoneNumber: 3, issueType: 'Bug', locked: false,
    };
    const detail = await mountWritableDetail({ presentation: 'active', nativeLabel: 'Open' }, 'issue');
    await openRow(detail, 'Milestone');
    await act(async () => { await actionHost(detail).press('Clear milestone'); });

    const write = recorded.find(({ action }) => typeof action === 'object' && action !== null && 'localId' in action
      && action.localId === GITHUB_TRIAGE_MUTATION_ACTION_IDS_V1.entryMilestoneSet);
    expect(write?.input).toMatchObject({ milestone: null });
  });

  it('locks an unlocked conversation without inventing a reason', async () => {
    nextOverview = {
      kind: 'overview', kindId: 'issue', observedAtMs: 1_760_000_800_000, title: 'Normalizer drops a field',
      state: 'open', labels: [], assignees: [], milestone: null, milestoneNumber: null, locked: false,
    };
    const detail = await mountWritableDetail({ presentation: 'active', nativeLabel: 'Open' }, 'issue');
    await openRow(detail, 'Conversation');
    await act(async () => { await actionHost(detail).press('Lock conversation'); });

    const write = recorded.find(({ action }) => typeof action === 'object' && action !== null && 'localId' in action
      && action.localId === GITHUB_TRIAGE_MUTATION_ACTION_IDS_V1.entryLock);
    expect(write?.input).not.toHaveProperty('reason');
  });

  it('deletes a merged pull request\'s source branch at the head the reader saw', async () => {
    nextOverview = { ...(nextOverview as Record<string, JsonValue>), state: 'closed', merged: true };
    const detail = await mountWritableDetail({ presentation: 'resolved', nativeLabel: 'Merged' });
    await act(async () => { await actionHost(detail).press('Delete branch'); });

    const write = recorded.find(({ action }) => typeof action === 'object' && action !== null && 'localId' in action
      && action.localId === GITHUB_TRIAGE_MUTATION_ACTION_IDS_V1.pullRequestHeadBranchDelete);
    expect(write?.input).toMatchObject({ headRevision: OBSERVED_HEAD });
  });

  it.each([
    ['Remove blocker', 'Add blocker'],
    ['Add blocker', 'Remove blocker'],
  ])('shows the latest relationship refusal after %s then %s', async (first, latest) => {
    const issue = await mountWritableDetail({ presentation: 'active', nativeLabel: 'Open' }, 'issue');
    await openRow(issue, 'Blocked by');
    const input = document.querySelector<HTMLInputElement>('input[aria-label="Issue number"]');
    expect(input).not.toBeNull();
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, '7');
      input!.dispatchEvent(new Event('input', { bubbles: true }));
    });
    nextResult = { kind: 'failed', failure: { class: 'rateLimit', code: 'github_rate_limited' } };
    await act(async () => { await actionHost(issue).press(first); });
    await expect(issue.getByText('GitHub is limiting requests.')).resolves.toBeDefined();

    nextResult = { kind: 'failed', failure: { class: 'transient', code: 'github_write_failed' } };
    await act(async () => { await actionHost(issue).press(latest); });
    await expect(issue.getByText('GitHub could not complete this change.')).resolves.toBeDefined();
    await expect(issue.queryByText('GitHub is limiting requests.')).resolves.toBeUndefined();
  });

  it('says that GitHub did not accept what was entered', async () => {
    const detail = await mountWritableDetail({ presentation: 'active', nativeLabel: 'Open' });
    await openRow(detail, 'Reviewers');
    const input = document.querySelector<HTMLInputElement>('input[aria-label="Reviewer user logins"]');
    expect(input).not.toBeNull();
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, 'octocat');
      input!.dispatchEvent(new Event('input', { bubbles: true }));
    });
    nextResult = { kind: 'failed', failure: { class: 'unsupportedContract', code: 'github_unprocessable' } };
    await act(async () => { await actionHost(detail).press('Request review'); });
    await expect(detail.getByText('GitHub did not accept this change. Check what you entered.')).resolves.toBeDefined();
  });

  it('offers an issue its relationships and a pull request its closing references', async () => {
    nextOverview = {
      kind: 'overview', kindId: 'issue', observedAtMs: 1_760_000_800_000, title: 'Normalizer drops a field',
      state: 'open', labels: [], assignees: [], milestone: null, milestoneNumber: null, locked: false,
    };
    const issue = await mountWritableDetail({ presentation: 'active', nativeLabel: 'Open' }, 'issue');
    for (const name of ['Sub-issues', 'Blocked by', 'Blocking', 'Linked pull requests']) {
      await openRow(issue, name);
    }
    for (const name of ['Add sub-issue', 'Remove sub-issue', 'Add blocker', 'Remove blocker',
      'Add blocked issue', 'Remove blocked issue', 'Link pull request', 'Unlink pull request']) {
      expect(actionHost(issue).presentation(name)).toBeDefined();
    }
  });
});

// @vitest-environment jsdom
import * as React from 'react';
import { act } from 'react';
import { fanoutStarts } from '@happier-dev/protocol/actions/executor/executionRuns';
import { ReviewStartInputSchema, reviewReviewerIdsForStartV1 } from '@happier-dev/plugin-sdk/reviews';
import { isPluginError, PluginError } from '@happier-dev/plugin-sdk';
import type { PluginInvocationContext } from '@happier-dev/plugin-sdk';
import type { PluginUiActionFailureV1, SelectActionInputRequest, SelectActionInputResult } from '@happier-dev/plugin-sdk/ui';
import { TRIAGE_SOURCES_CONTRIBUTION_PROTOCOL_ID_V1 } from '@happier-dev/triage-protocol/v1';
import {
  createPluginUiTestkit,
  createSurfaceContextFixture,
  type PluginUiTestkit,
} from '@happier-dev/plugin-sdk/testing';
import {
  Button,
  defineUiSurface,
  usePluginUiFocusTarget,
} from '@happier-dev/plugin-ui';
import { createPluginUiRnwSemanticSurfaceAdapter } from '@happier-dev/plugin-ui/testing';
import { afterEach, describe, expect, it } from 'vitest';

import { TRIAGE_START_PULL_REQUEST_REVIEW_ACTION_LOCAL_ID_V1, TriagePreparePullRequestReviewResultV1Schema, TriageStartPullRequestReviewInputV1Schema } from '../../actions/entrySessionProtocol.js';
import { createTriageStartPullRequestReviewActionHandler } from '../../actions/entrySession.js';
import type { TriagePendingPullRequestReviewV1, TriageReviewChooserPhaseV1 } from './useEntrySessionStart.js';
import { TriagePullRequestReviewChooser, type TriagePullRequestReviewChooserPropsV1 } from './PullRequestReviewChooser.js';
import githubTranslations from '../../../../scm-github/assets/i18n/en.json';
import triageTranslations from '../../../assets/i18n/en.json';
import { TriageTaskChoicesNotice } from '../TaskChoicesNotice.js';
import { readTriageActionsForSurface } from '../../actions/actionsCatalog.js';
import { mutateTriageAction, TRIAGE_ACTIONS_ACCOUNT_KV_KEY_V1 } from '../../settings/actions.js';
import { createTestkitAccountKv } from '../../settings/testkit/accountKv.test-support.js';
import { createTriagePullRequestReviewActionTestkit, testkitTriageActionId, TESTKIT_OBSERVED_REVISION, TESTKIT_REVIEW_WORKFLOW_RECEIPT } from '../../sessions/testkit/entrySessionTestkit.test-support.js';

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const PENDING = Object.freeze({
  actionId: 'fix',
  sessionId: 'session-review',
  instructions: 'Review the exact selected pull request.',
  comparisonSource: {
    kind: 'pullRequest',
    locator: { providerId: 'example-forge', repository: 'example/repository', number: 17, baseOid: 'a'.repeat(40), headOid: 'b'.repeat(40) },
  },
  review: {
    instance: {
      v: 1,
      instance: {
        source: { pluginId: 'happier.example.source', localId: 'example-forge' },
        sourceInstanceId: '11111111-1111-4111-8111-111111111111',
      },
      binding: {
        purpose: 'triage-source',
        account: {
          service: { pluginId: 'happier.example.source', localId: 'accounts' },
          accountId: 'account-1',
        },
      },
      localInstanceKey: 'example/repository',
      configuration: { v: 1, token: 'routing-token' },
      locator: { v: 1, displayLabel: 'example/repository' },
    },
    entryRef: {
      source: { pluginId: 'happier.example.source', localId: 'example-forge' },
      kindId: 'pull-request',
      collisionScope: 'example/repository',
      entryId: '17',
    },
    lastKnownLocator: { v: 1, webUrl: 'https://example.test/example/repository/pull/17' },
    observed: {
      baseSha: 'a'.repeat(40),
      headSha: 'b'.repeat(40),
      nativeRevision: 'revision-1',
      observedAtMs: 1_760_000_800_000,
    },
    workspace: {
      serverId: 'server-a',
      machineId: 'machine-a',
      rootPath: '/workspaces/repository',
    },
    repositoryPath: '/workspaces/repository-review-17',
    pullRequest: { number: 17 },
  },
}) as unknown as TriagePendingPullRequestReviewV1;

/** The Session just made for the review is offered as its reviewer. */
const REVIEW_DRAFT = { instructions: PENDING.instructions, reviewers: [{ kind: 'session',
  session: { serverId: PENDING.review.workspace.serverId, sessionId: PENDING.sessionId } }] };

const mounted: PluginUiTestkit[] = [];

function createReviewCatalog() {
  return createTestkitAccountKv({ [TRIAGE_ACTIONS_ACCOUNT_KV_KEY_V1]: { v: 1, actions: [{
    actionId: PENDING.actionId, label: 'Review', enabled: true, appliesTo: ['pullRequest'],
    profileId: null, workspaceMode: 'pull_request',
    target: { kind: 'reviewStart', promptInvocationId: null, seededFallbackInstruction: PENDING.instructions },
  }] } });
}

async function settle(): Promise<void> {
  for (let turn = 0; turn < 8; turn += 1) {
    await act(async () => { await Promise.resolve(); });
  }
}

async function mountChooser(executeAction: (
  action: string,
  input: unknown,
  requestId: string,
) => Promise<unknown>, selectActionInput: (
  request: SelectActionInputRequest,
) => Promise<SelectActionInputResult> = async () => ({ kind: 'reviewComposition', input: DEFAULT_REVIEW_INPUT }),
catalog = createReviewCatalog(), notifications: string[] = [],
pending = PENDING, onPresentFailure?: (failure: PluginUiActionFailureV1) => string | void,
openResource: (reference: unknown) => Promise<void> = async () => { throw new Error('Unexpected resource'); },
taskNotice: Pick<TriagePullRequestReviewChooserPropsV1, 'linkedSessionTitle' | 'renderTaskChoices' | 'fixIssue'> = {}): Promise<Readonly<{
  fixture: PluginUiTestkit;
  focusedLabels: readonly string[];
  /** The Review button pressed again, as the action row forwards it. */
  pressReview: () => Promise<void>;
}>> {
  const focusedLabels: string[] = [];
  const surface = defineUiSurface(function ReviewChooserProbe(): React.ReactElement {
    const invokingAction = usePluginUiFocusTarget();
    const [formRequest, setFormRequest] = React.useState(0);
    const taken = React.useRef(0);
    const [phase, setPhase] = React.useState<TriageReviewChooserPhaseV1>({ kind: 'idle' });
    const ask = () => setFormRequest(count => count + 1);
    const [layout, setLayout] = React.useState(0);
    return (
      <>
        <Button
          title="Run code review"
          focusTarget={invokingAction}
          onPress={ask}
        />
        <Button title="Change layout" onPress={() => setLayout(count => count + 1)} />
        {formRequest > 0 ? (
          <TriagePullRequestReviewChooser
            key={layout}
            pending={pending}
            {...taskNotice}
            formRequest={formRequest}
            takeFormRequest={() => {
              if (taken.current === formRequest) return false;
              taken.current = formRequest;
              return true;
            }}
            phase={phase}
            requestForm={ask}
            onPhaseChange={(_pending, next) => setPhase(next)}
            onFinished={() => { taken.current = 0; setPhase({ kind: 'idle' }); setFormRequest(0); }}
          />
        ) : null}
      </>
    );
  });
  const fixture = await createPluginUiTestkit({
    identity: { instanceId: 'fixture-instance-191', mountNonce: 'fixture-mount-191' },
    authorPlugin: { id: 'happier.triage', version: '0.0.0' },
    surface,
    surfaceContext: createSurfaceContextFixture({ translations: { ...githubTranslations, ...triageTranslations } }),
    adapter: createPluginUiRnwSemanticSurfaceAdapter({
      physicalFocus(target) {
        target.focus();
        const label = document.activeElement?.getAttribute('aria-label');
        if (label !== null && label !== undefined) focusedLabels.push(label);
        return true;
      },
    }),
    handlers: {
      ...(onPresentFailure === undefined ? {} : {
        presentActionFailure: async ({ failure }) => {
          const reason = onPresentFailure(failure);
          return { reason: typeof reason === 'string' ? reason : 'Review start needs attention.', nextStep: null, technicalDetails: [] };
        },
      }),
      notify: async ({ message }) => { notifications.push(message); },
      executeAction: async ({ action, input, requestId }) => testkitTriageActionId(action) === 'actions/read-v1'
        ? await readTriageActionsForSurface({ v: 1 }, { catalog: catalog.catalog(TRIAGE_ACTIONS_ACCOUNT_KV_KEY_V1) })
        : await executeAction(String(action), input, requestId),
      selectActionInput: async ({ request }) => await selectActionInput(request),
      openResource: async ({ resource }) => { await openResource(resource); },
    },
  });
  mounted.push(fixture);
  const pressReview = async () => {
    await fixture.press(await fixture.getByRole('button', { name: 'Run code review' }));
    await settle();
  };
  await pressReview();
  return { fixture, focusedLabels, pressReview };
}

afterEach(async () => {
  for (const fixture of mounted.splice(0)) await fixture.dispose();
});

const DEFAULT_REVIEW_INPUT = ReviewStartInputSchema.parse({
  reviewers: [{ kind: 'engine', engineId: 'codex' }], instructions: PENDING.instructions,
});

describe('the mounted selected-PR review chooser', () => {
  it('uses the shared Review composition for a person without listing or requiring an engine', async () => {
    const calls: Array<{ action: string; input: unknown }> = [];
    const input = ReviewStartInputSchema.parse({ reviewers: [{ kind: 'person',
      principal: { kind: 'account', accountId: 'requested-person' }, required: true }], instructions: PENDING.instructions });
    await mountChooser(async (action, request) => {
      calls.push({ action, input: request });
      if (action === 'review.engines.list') return { items: [] };
      if (action === TRIAGE_START_PULL_REQUEST_REVIEW_ACTION_LOCAL_ID_V1) {
        expect(TriageStartPullRequestReviewInputV1Schema.parse(request)).toMatchObject({ reviewInput: input });
        return { v: 1, status: 'accepted', reviewResult: TESTKIT_REVIEW_WORKFLOW_RECEIPT };
      }
      if (action === 'session.open') return null;
      throw new Error('Unexpected Action');
    }, async () => ({ kind: 'reviewComposition', input }));
    expect(calls.map(call => call.action)).toEqual([TRIAGE_START_PULL_REQUEST_REVIEW_ACTION_LOCAL_ID_V1, 'session.open']);
    expect(calls[0]?.input).toMatchObject({ sessionId: PENDING.sessionId, review: PENDING.review, reviewInput: input });
  });

  it.each([
    {
      name: 'Saved Secret',
      input: { secretReferenceOverlay: { v: 1, bindings: { OPENAI_API_KEY: { ref: 'happier:shared-secret:v1:shared-1', revision: 7 } } } },
    },
    {
      name: 'Team credential',
      input: {
        teamCredentialModel: { kind: 'team_credential_provider_model', resourceId: 'resource-1', teamId: 'team-1',
          expectedResourceRevision: 4, agentTargetKey: 'backend:codex', modelId: 'review-model', deliveryMode: 'brokered' },
        teamCredentialSessionBindingConsent: { v: 1, sessionId: 'session-review', teamId: 'team-1', resourceId: 'resource-1', expectedResourceRevision: 4 },
      },
    },
  ])('awaits public host admission before capture and preserves the $name selection through the real PR handler', async ({ input: credentials }) => {
    const events: string[] = [];
    const reviewInputs: unknown[] = [];
    const selections: SelectActionInputRequest[] = [];
    let finishAdmission: (result: SelectActionInputResult) => void = () => { throw new Error('Admission was not requested'); };
    const admission = new Promise<SelectActionInputResult>((resolve) => { finishAdmission = resolve; });
    const handler = createTriageStartPullRequestReviewActionHandler();
    // Host/daemon contribution and Action transports are genuine process boundaries;
    // selection, source routing, canonical admission and the PR handler stay real.
    const context = {
      services: {
        targetedContributions: { observeForSelf: () => ({
          readCurrent: async () => ({ generation: 'generation-1', contributions: [{
            contributor: { pluginId: PENDING.review.entryRef.source.pluginId, contributionId: PENDING.review.entryRef.source.localId, immutableGenerationId: 'generation-1' },
            protocol: { id: TRIAGE_SOURCES_CONTRIBUTION_PROTOCOL_ID_V1, version: 1 },
            descriptor: { v: 1, purpose: 'triage-source', displayName: 'Example forge', kinds: [{ id: 'pull-request', workflowSubject: 'pullRequest', displayName: 'Pull request' }] },
            operations: { listInstances: {}, scan: {}, get: {}, verifyReviewWorkspace: {} },
            surfaces: { detail: {} },
          }] }),
          dispose() {},
        }) },
        actions: {
          executeAdmittedTargetedOperation: async () => { events.push('verify'); return { kind: 'verified', pullRequest: { number: 17 } }; },
          execute: async (actionId: string, input: unknown) => {
            events.push(actionId);
            if (actionId === 'scm.diffSummary.capture') return { success: true, comparison: {
              id: 'c'.repeat(64), source: PENDING.comparisonSource,
              repository: { rootPath: PENDING.review.repositoryPath },
              endpoints: { before: 'd'.repeat(40), after: PENDING.review.observed.headSha },
              pullRequest: { baseOid: PENDING.review.observed.baseSha },
              inventory: { state: 'complete', files: [], reasons: [] }, attributionScope: 'unknown', freshness: 'current',
            }, metadata: { source: PENDING.comparisonSource, sourceKey: 'comparison' } };
            reviewInputs.push(input);
            return TESTKIT_REVIEW_WORKFLOW_RECEIPT;
          },
        },
      },
    } as unknown as PluginInvocationContext;
    await mountChooser(async (action, input) => {
      if (action === TRIAGE_START_PULL_REQUEST_REVIEW_ACTION_LOCAL_ID_V1) return await handler(TriageStartPullRequestReviewInputV1Schema.parse(input), context);
      if (action === 'session.open') return null;
      throw new Error(`Unexpected action ${action}`);
    }, async (request) => {
      selections.push(request);
      return await admission;
    });
    expect(events).toEqual([]);
    expect(selections).toEqual([{
      hostAction: { action: 'review.start', projection: 'composition' },
      sessionId: PENDING.sessionId, serverId: PENDING.review.workspace.serverId,
      capturedSubjectLabel: PENDING.review.entryRef.entryId, draft: REVIEW_DRAFT,
    }]);
    await act(async () => { finishAdmission({ kind: 'reviewComposition', input: ReviewStartInputSchema.parse({
      ...DEFAULT_REVIEW_INPUT, ...credentials, outputs: ['walkthrough'], narrator: { engineId: 'codex' },
    }) }); });
    await settle();
    expect(events).toEqual(['verify', 'scm.diffSummary.capture', 'review.start']);
    expect(reviewInputs).toEqual([expect.objectContaining({
      sessionId: PENDING.sessionId, reviewers: [{ kind: 'engine', engineId: 'codex' }], instructions: PENDING.instructions,
      ...credentials, comparisonId: 'c'.repeat(64),
      base: { kind: 'commit', baseCommit: PENDING.review.observed.baseSha },
      scmPullRequestReviewScope: expect.objectContaining({ pullRequest: { number: 17 } }),
    })]);
  });

  it.each(['cancelled', 'unavailable'])('does not invoke the PR handler when shared composition is %s', async (failure) => {
    const starts: unknown[] = [];
    const selections: SelectActionInputRequest[] = [];
    const { fixture, pressReview } = await mountChooser(async (action, input) => {
      if (action === TRIAGE_START_PULL_REQUEST_REVIEW_ACTION_LOCAL_ID_V1) {
        starts.push(input);
        return { v: 1, status: 'accepted', reviewResult: { intent: 'review', results: [] } };
      }
      if (action === 'session.open') return null;
      throw new Error(`Unexpected action ${action}`);
    }, async request => {
      selections.push(request);
      if (failure === 'unavailable') throw new Error('Host admission unavailable');
      return { kind: 'cancelled' };
    });
    expect(starts).toEqual([]);
    // A closed form leaves nothing behind but the plain Review button, which opens the form again.
    expect(await fixture.queryByRole('button', { name: 'Try again' }) !== undefined).toBe(failure === 'unavailable');
    expect(await fixture.queryByRole('button', { name: 'Open session' }) !== undefined).toBe(failure === 'unavailable');
    await expect(fixture.queryByRole('button', { name: 'Start review' })).resolves.toBeUndefined();
    expect(selections).toHaveLength(1);
    await pressReview();
    expect(selections).toHaveLength(2);
  });

  it.each(['native', 'workflow', 'workflowWithWarning', 'workflowUnopened'])('starts the selected composition once and lands on its Review, else its Session (%s)', async admission => {
    const calls: Array<Readonly<{ action: string; input: unknown }>> = [];
    const notifications: string[] = [];
    const openedResources: unknown[] = [];
    await mountChooser(async (action, input) => {
      calls.push({ action, input });
      if (action === TRIAGE_START_PULL_REQUEST_REVIEW_ACTION_LOCAL_ID_V1) {
        if (admission !== 'native') return { v: 1, status: 'accepted',
          reviewResult: TESTKIT_REVIEW_WORKFLOW_RECEIPT, review: TESTKIT_REVIEW_WORKFLOW_RECEIPT.reviewRound,
          ...(admission === 'workflowWithWarning' ? { failure: { codes: ['unavailable'], requestId: 'relation-write-17' } } : {}) };
        return {
          v: 1,
          status: 'accepted',
          reviewResult: { intent: 'review', results: [{ key: 'step-1-reviewer-1', ok: true,
            result: { runId: 'run-a', callId: 'call-a', sidechainId: 'side-a' } }] },
        };
      }
      if (action === 'session.open') return null;
      throw new Error(`Unexpected action ${action}`);
    }, undefined, undefined, notifications, undefined, undefined, async reference => {
      openedResources.push(reference);
      if (admission === 'workflowUnopened') throw new Error('navigation_failed');
    });


    expect(calls.map((call) => call.action)).toEqual([
      TRIAGE_START_PULL_REQUEST_REVIEW_ACTION_LOCAL_ID_V1,
      ...(admission === 'native' || admission === 'workflowUnopened' ? ['session.open'] : []),
    ]);
    expect(openedResources).toEqual(admission === 'native' ? []
      : [{ kind: 'artifact', artifactId: TESTKIT_REVIEW_WORKFLOW_RECEIPT.reviewRound.reviewId }]);
    expect(calls[0]?.input).toMatchObject({
      v: 1, sessionId: PENDING.sessionId, review: PENDING.review, reviewInput: DEFAULT_REVIEW_INPUT,
      comparisonSource: PENDING.comparisonSource,
    });
    if (admission === 'workflowWithWarning') {
      expect(notifications.join(' ')).toContain('relation-write-17');
      expect(notifications.join(' ')).toContain('Review started. Relation not recorded.');
    }
  });

  it('shows Details and Retry for a definitively refused native Review without opening the Session', async () => {
    const code = 'execution_run_target_unavailable';
    const review = { reviewId: 'review-refused', roundOrdinal: 1 };
    const results = await fanoutStarts({ keys: reviewReviewerIdsForStartV1(DEFAULT_REVIEW_INPUT), startOne: async () => ({
      ok: false, errorCode: code, error: 'execution_run_failed', details: { executionRunStart: { v: 1, runCreation: 'noRunCreated' } },
    }) });
    const kit = await createTriagePullRequestReviewActionTestkit({ executeReview: async () => ({
      intent: 'review', sessionId: PENDING.sessionId, reviewRound: review, results,
    }) });
    const prepared = TriagePreparePullRequestReviewResultV1Schema.parse(await kit.invoke('entries/prepare-pull-request-review-v1',
      { ...kit.savedInput, expectedHeadSha: TESTKIT_OBSERVED_REVISION.headSha }));
    if (prepared.status !== 'prepared') throw new Error('Expected prepared PR');
    const calls: string[] = [];
    const { fixture } = await mountChooser(async (action, input) => {
      calls.push(action);
      if (action === 'session.open') return null;
      return await kit.invoke(action, input as import('@happier-dev/plugin-sdk').JsonValue);
    }, undefined, undefined, undefined, { ...PENDING, review: prepared.review, comparisonSource: prepared.comparisonSource });


    expect(calls).toEqual([TRIAGE_START_PULL_REQUEST_REVIEW_ACTION_LOCAL_ID_V1]);
    await expect(fixture.getByRole('button', { name: 'Try again' })).resolves.toBeDefined();
    await fixture.press(await fixture.getByRole('button', { name: 'Details' }));
    expect(document.body.textContent).toContain(code);
  });

  it.each([false, true])('leaves the page as it was when the person declines the second question of a page they do not own (then %s)', async pressAgain => {
    const calls: string[] = [];
    const { fixture, pressReview } = await mountChooser(async action => {
      calls.push(action);
      if (calls.length === 1) throw new PluginError({ code: 'plugin_action_current_intent_rejected' });
      return { v: 1, status: 'refused', reason: 'reviewRejected' };
    });
    await expect(fixture.queryByRole('button', { name: 'Try again' })).resolves.toBeUndefined();
    if (!pressAgain) return;
    await pressReview();
    expect(calls).toHaveLength(2);
    await expect(fixture.getByRole('button', { name: 'Try again' })).resolves.toBeDefined();
  });

  it.each([false, true])('retries an explicitly refused review through current configured admission (disabled=%s)', async disabled => {
    const starts: unknown[] = [];
    const calls: string[] = [];
    const selections: SelectActionInputRequest[] = [];
    const reviewers = [{ kind: 'person' as const, principal: { kind: 'account' as const, accountId: 'requested-person' }, required: true }];
    const composition = ReviewStartInputSchema.parse({ reviewers,
      steps: [{ kind: 'review', reviewers, instructions: 'Keep this authored step' }],
      instructions: 'Keep this person and these options', then: 'report' });
    const catalog = createReviewCatalog();
    const { fixture } = await mountChooser(async (action, input) => {
      calls.push(action);
      if (action === TRIAGE_START_PULL_REQUEST_REVIEW_ACTION_LOCAL_ID_V1) {
        starts.push(input);
        return starts.length === 1 ? { v: 1, status: 'refused', reason: 'reviewRejected' }
          : { v: 1, status: 'accepted', reviewResult: TESTKIT_REVIEW_WORKFLOW_RECEIPT };
      }
      if (action === 'session.open') return null;
      throw new Error(`Unexpected action ${action}`);
    }, async request => {
      selections.push(request);
      return { kind: 'reviewComposition', input: composition };
    }, catalog);
    expect(calls).not.toContain('session.open');
    await expect(fixture.getByRole('button', { name: 'Try again' })).resolves.toBeDefined();
    if (disabled) {
      expect(await mutateTriageAction({ catalog: catalog.catalog(TRIAGE_ACTIONS_ACCOUNT_KV_KEY_V1), mintActionId: () => 'unused' }, {
        kind: 'delete', actionId: PENDING.actionId, expectedRevision: catalog.revision(TRIAGE_ACTIONS_ACCOUNT_KV_KEY_V1),
      })).toMatchObject({ status: 'applied' });
    }
    await fixture.press(await fixture.getByRole('button', { name: 'Try again' }));
    await settle();
    expect(selections).toEqual([
      { hostAction: { action: 'review.start', projection: 'composition' }, sessionId: PENDING.sessionId,
        serverId: PENDING.review.workspace.serverId, capturedSubjectLabel: PENDING.review.entryRef.entryId, draft: REVIEW_DRAFT },
      { hostAction: { action: 'review.start', projection: 'composition' }, sessionId: PENDING.sessionId,
        serverId: PENDING.review.workspace.serverId, capturedSubjectLabel: PENDING.review.entryRef.entryId, draft: composition },
    ]);
    expect(starts).toHaveLength(disabled ? 1 : 2);
    expect(calls.includes('session.open')).toBe(!disabled);
  });

  it.each([false, true])('uses the original request and selection when the host can recover a lost Review reply (layout changed: %s)', async layoutChanged => {
    const requests: Array<{ requestId: string; input: unknown }> = [];
    const opened: unknown[] = [];
    let forms = 0;
    const { fixture } = await mountChooser(async (action, input, requestId) => {
      expect(action).toBe(TRIAGE_START_PULL_REQUEST_REVIEW_ACTION_LOCAL_ID_V1);
      requests.push({ requestId, input });
      if (requests.length === 1) throw new PluginError({ code: 'action_outcome_unknown', retryable: true, details: { requestId } });
      return { v: 1, status: 'accepted', reviewResult: TESTKIT_REVIEW_WORKFLOW_RECEIPT,
        review: TESTKIT_REVIEW_WORKFLOW_RECEIPT.reviewRound };
    }, async () => {
      forms++;
      return { kind: 'reviewComposition', input: DEFAULT_REVIEW_INPUT };
    }, undefined, undefined, undefined, undefined, async resource => { opened.push(resource); });

    await fixture.getByRole('button', { name: 'Open session' });
    if (layoutChanged) {
      await fixture.press(await fixture.getByRole('button', { name: 'Change layout' }));
      await settle();
    }
    await fixture.press(await fixture.getByRole('button', { name: 'Try again' }));
    await settle();
    expect(forms).toBe(1);
    expect(requests).toEqual([requests[0], requests[0]]);
    expect(opened).toEqual([{ kind: 'artifact', artifactId: TESTKIT_REVIEW_WORKFLOW_RECEIPT.reviewRound.reviewId }]);
  });

  it.each([false, true])('never repeats a canonical unknown review start and offers only Session open (partial=%s)', async partial => {
    const calls: string[] = [];
    const input = ReviewStartInputSchema.parse({
      ...DEFAULT_REVIEW_INPUT, reviewers: ['codex', ...(partial ? ['claude'] : [])].map(engineId => ({ kind: 'engine', engineId })),
    });
    const keys = reviewReviewerIdsForStartV1(input);
    const results = await fanoutStarts({ keys, startOne: async key =>
      partial && key === keys[0] ? { runId: 'run-a', callId: 'call-a', sidechainId: 'sidechain-a' } : { runId: 'possibly-created' } });
    const kit = await createTriagePullRequestReviewActionTestkit({ executeReview: async () => ({
      intent: 'review', sessionId: PENDING.sessionId, results,
    }) });
    const prepared = TriagePreparePullRequestReviewResultV1Schema.parse(await kit.invoke('entries/prepare-pull-request-review-v1',
      { ...kit.savedInput, expectedHeadSha: TESTKIT_OBSERVED_REVISION.headSha }));
    if (prepared.status !== 'prepared') throw new Error('Expected prepared PR');
    const { fixture, focusedLabels, pressReview } = await mountChooser(async (action, actionInput) => {
      calls.push(action);
      if (action === 'session.open') return null;
      return await kit.invoke(action, actionInput as import('@happier-dev/plugin-sdk').JsonValue);
    }, async () => ({ kind: 'reviewComposition', input }), undefined, undefined,
    { ...PENDING, review: prepared.review, comparisonSource: prepared.comparisonSource });
    expect(focusedLabels.at(-1)).toBe('Open session');
    await pressReview();
    expect(calls).toEqual([TRIAGE_START_PULL_REQUEST_REVIEW_ACTION_LOCAL_ID_V1]);
    await expect(fixture.queryByRole('button', { name: 'Try again' })).resolves.toBeUndefined();

    await fixture.press(await fixture.getByRole('button', { name: 'Open session' }));
    await settle();
    expect(calls).toEqual([
      TRIAGE_START_PULL_REQUEST_REVIEW_ACTION_LOCAL_ID_V1,
      'session.open',
    ]);
  });

  it.each([
    { owned: true, canReadTitle: true, target: 'old-worker' },
    { owned: true, canReadTitle: false, target: 'old-worker' },
    { owned: false, canReadTitle: true, target: PENDING.sessionId },
  ])('offers the right Session when Improve finds a holder ($owned, $canReadTitle)', async ({ owned, canReadTitle, target }) => {
    const opens: unknown[] = [];
    const { fixture } = await mountChooser(async (action, input) => {
      if (action === 'session.open') {
        opens.push(input);
        return null;
      }
      const take = {
        status: 'task_claimed', task: { ownerAccountId: 'owner', taskId: 'issue-task' },
        holder: { sessionId: 'old-worker' },
      };
      throw new PluginError({ code: 'task_claimed', effectAttempted: false, details: owned ? { take, openHolder: true } : take });
    }, undefined, undefined, undefined, PENDING, undefined, undefined, {
      linkedSessionTitle: sessionId => canReadTitle && sessionId === 'old-worker' ? 'Fixing the issue' : undefined,
    });

    const page = document.body.textContent;
    expect(page).toContain('Someone else took this task first. Nothing was sent.');
    expect(page?.includes('Fixing the issue')).toBe(canReadTitle);
    expect(page).not.toContain('old-worker');
    await fixture.press(await fixture.getByRole('button', { name: 'Open session' }));
    await settle();
    expect(opens).toEqual([expect.objectContaining({ sessionId: target })]);
  });

  it.each([
    { sourceClass: 'transient', code: 'github_server_error', wrapped: true, reason: 'GitHub could not be read.' },
    { sourceClass: 'authentication', code: 'github_unauthorized', wrapped: true, reason: 'no longer authorized' },
    { sourceClass: 'rateLimit', code: 'github_rate_limited', wrapped: true, reason: 'rate limiting this account' },
    { sourceClass: 'transient', code: 'github_request_failed', wrapped: false, reason: 'could not be reached' },
    { sourceClass: 'unknown', code: 'github_not_found', wrapped: false, reason: 'GitHub could not find this item.' },
  ])('explains a linked issue refusal before Improve starts ($code)', async ({ sourceClass, code, wrapped, reason }) => {
    const source = { class: sourceClass, code };
    const { fixture } = await mountChooser(async (action, input) => {
      expect(action).toBe(TRIAGE_START_PULL_REQUEST_REVIEW_ACTION_LOCAL_ID_V1);
      expect(input).toHaveProperty('fixIssue');
      throw new PluginError({ code: source.code, effectAttempted: false,
        details: wrapped ? { codes: [source.code], source } : source });
    }, undefined, undefined, undefined, PENDING, () => 'Something went wrong', undefined, {
      fixIssue: { entryRef: { ...PENDING.review.entryRef, kindId: 'issue' },
        sourceInstanceId: PENDING.review.instance.instance.sourceInstanceId },
    });

    expect(document.body.textContent).toContain(reason);
    expect(document.body.textContent).toContain('Nothing was started.');
    expect(document.body.textContent).not.toContain(source.code);
    await expect(fixture.getByRole('button', { name: 'Try again' })).resolves.toBeDefined();
    await fixture.press(await fixture.getByRole('button', { name: 'Details' }));
    expect(document.body.textContent).toContain(source.code);
  });

  it.each([
    { reason: 'checkout_has_changes', copy: 'The checkout has uncommitted changes.' },
    { reason: 'checkout_not_at_pull_request_head', copy: 'The checkout isn’t at the pull request’s newest commit.' },
  ])('explains why the chosen PR workspace refuses Improve ($reason)', async ({ reason, copy }) => {
    const { fixture } = await mountChooser(async () => {
      throw new PluginError({ code: 'workspace_unavailable', effectAttempted: false, details: { reason } });
    }, undefined, undefined, undefined, PENDING, () => 'Something went wrong');

    expect(document.body.textContent).toContain(copy);
    expect(document.body.textContent).toContain('Nothing was started.');
    expect(document.body.textContent).not.toContain('workspace_unavailable');
    await expect(fixture.getByRole('button', { name: 'Try again' })).resolves.toBeDefined();
    await fixture.press(await fixture.getByRole('button', { name: 'Details' }));
    expect(document.body.textContent).toContain('workspace_unavailable');
  });

  it('uses the existing Task chooser when Improve finds several Tasks', async () => {
    const opened: string[] = [];
    const { fixture } = await mountChooser(async () => {
      throw new PluginError({ code: 'task_choices', effectAttempted: false, details: {
        status: 'task_choices', choices: [
          { task: { ownerAccountId: 'owner', taskId: 'first-task' }, title: 'First Task' },
          { task: { ownerAccountId: 'owner', taskId: 'second-task' }, title: 'Second Task' },
        ],
      } });
    }, undefined, undefined, undefined, PENDING, undefined, undefined, {
      renderTaskChoices: choices => <TriageTaskChoicesNotice tasks={choices.map(({ task, title }) => ({
        id: task.taskId, title, open: () => { opened.push(task.taskId); },
      }))} />,
    });

    await fixture.press(await fixture.getByRole('button', { name: 'Second Task' }));
    expect(opened).toEqual(['second-task']);
    await expect(fixture.getByRole('button', { name: 'Open session' })).resolves.toBeDefined();
  });

  it.each([false, true])('shows the typed Home refusal on the PR (effect attempted=%s)', async effectAttempted => {
    // The admitted PR Action returned this typed signed Home read refusal on READY271.
    const requestId = 'f2dc8ac0-2e44-4b07-bd8d-854ce1ea3e78';
    const phase = 'home.authorization.verification_purpose';
    const { fixture } = await mountChooser(async action => {
      if (action === 'session.open') throw new Error('A refused Review must leave the Session available on the PR');
      throw new PluginError({ code: 'action_forbidden', message: 'action_forbidden (verification_purpose)',
        details: { requestId }, effectAttempted,
        failureCause: { phase, errorClass: 'HttpStatusError', errorCode: 'action_forbidden', httpStatus: 401 } });
    });

    await fixture.press(await fixture.getByRole('button', { name: 'Details' }));
    expect(document.body.textContent).toContain('action_forbidden');
    expect(document.body.textContent).toContain(requestId);
    expect(document.body.textContent).toContain(phase);
    expect(await fixture.queryByRole('button', { name: 'Try again' }) !== undefined).toBe(!effectAttempted);
    await expect(fixture.getByRole('button', { name: 'Open session' })).resolves.toBeDefined();
  });

  it('passes an authentication refusal and its correlation to the mounted Action presenter', async () => {
    const failures: PluginUiActionFailureV1[] = [];
    const failureCause = { phase: 'session.scm.status', errorClass: 'Error', errorCode: 'not_authenticated', httpStatus: null } as const;
    await mountChooser(async () => { throw new PluginError({ code: 'not_authenticated', details: { requestId: 'review-auth-request' },
      failureCause, effectAttempted: false }); }, undefined, undefined, undefined, PENDING, failure => { failures.push(failure); });

    expect(failures.at(-1)).toMatchObject({ errorCode: 'not_authenticated', requestId: 'review-auth-request', failureCause });
  });

  it('keeps Details on an uncorrelated Start settlement after the shared selector completes', async () => {
    const calls: string[] = [];
    const { fixture } = await mountChooser(async action => {
      calls.push(action);
      throw new PluginError({ code: 'RPC_OUTCOME_UNKNOWN' });
    });


    expect(calls).toEqual([TRIAGE_START_PULL_REQUEST_REVIEW_ACTION_LOCAL_ID_V1]);
    await fixture.press(await fixture.getByRole('button', { name: 'Details' }));
    expect(document.body.textContent).toContain('RPC_OUTCOME_UNKNOWN');
    await expect(fixture.getByRole('button', { name: 'Open session' })).resolves.toBeDefined();
    await expect(fixture.queryByRole('button', { name: 'Try again' })).resolves.toBeUndefined();
  });

  it('keeps Details and Retry for a typed refusal returned in the Start result', async () => {
    const code = 'source_workspace_unavailable';
    const requestId = 'review-source-preflight';
    const calls: string[] = [];
    const { fixture } = await mountChooser(async action => {
      calls.push(action);
      return { v: 1, status: 'refused', reason: 'sourceUnavailable', failure: { codes: [code], requestId } };
    });


    expect(calls).toEqual([TRIAGE_START_PULL_REQUEST_REVIEW_ACTION_LOCAL_ID_V1]);
    await expect(fixture.getByRole('button', { name: 'Try again' })).resolves.toBeDefined();
    await fixture.press(await fixture.getByRole('button', { name: 'Details' }));
    expect(document.body.textContent).toContain(code);
    expect(document.body.textContent).toContain(requestId);
  });

  it('preserves a typed review input-selection failure in the existing notification', async () => {
    const notifications: string[] = [];
    await mountChooser(async () => {
      throw new Error('Review must not start after selection fails');
    }, async () => { throw new PluginError({ code: 'review_selection_refused', details: { requestId: 'review-selection-request' } }); }, undefined, notifications);
    expect(notifications.join(' ')).toContain('review_selection_refused');
    expect(notifications.join(' ')).toContain('review-selection-request');
  });

  it('offers one Session-open control after opening fails', async () => {
    const calls: string[] = [];
    const notifications: string[] = [];
    let opens = 0;
    const { fixture } = await mountChooser(async (action) => {
      calls.push(action);
      if (action === TRIAGE_START_PULL_REQUEST_REVIEW_ACTION_LOCAL_ID_V1) {
        return { v: 1, status: 'accepted', reviewResult: { intent: 'review', results: [] } };
      }
      if (action === 'session.open') {
        opens += 1;
        if (opens === 1) throw new PluginError({ code: 'session_open_refused', details: { requestId: 'review-open-request' } });
        return null;
      }
      throw new Error(`Unexpected action ${action}`);
    }, undefined, undefined, notifications);


    expect(notifications.join(' ')).toContain('session_open_refused');
    expect(notifications.join(' ')).toContain('review-open-request');
    await expect(fixture.getByRole('button', { name: 'Open session' })).resolves.toBeDefined();

    await fixture.press(await fixture.getByRole('button', { name: 'Open session' }));
    await settle();
    expect(calls).toEqual([
      TRIAGE_START_PULL_REQUEST_REVIEW_ACTION_LOCAL_ID_V1,
      'session.open',
      'session.open',
    ]);
  });
});

import * as React from 'react';
import { describe, expect, it, vi } from 'vitest';
import { renderScreen } from '@/dev/testkit';
import { ModalChromeHost } from '@/dev/testkit/harness/modalChromeHost';
import { act } from 'react';
import { ActionInputFields } from '@/components/sessions/actions/ActionInputFields';
import { reviewRosterOf } from '../reviewRoundReviewers';
import { buildReviewStepsWorkflowV1 } from '@happier-dev/protocol/workflows/builtins/reviewAndConverge';
import { materializeWorkflowAcceptedSnapshotV1 } from '@happier-dev/protocol/workflows/materializeWorkflowAcceptedSnapshotV1';
import { ReviewStartInputSchema } from '@happier-dev/protocol/reviews/reviewStart';
import { actionSpecToActionDefinitionV1 } from '@happier-dev/protocol/actions/actionCatalog';
import { getActionSpec } from '@happier-dev/protocol/actions/actionSpecs';
import { ActionIdSchema } from '@happier-dev/protocol/actions/actionIds';
import { StrictJsonValueSchema } from '@happier-dev/protocol/json/strictJsonValue';
import type { CustomModalChromeConfig } from '@/modal/types';
import { projectReviewNewRoundStart, ReviewNewRoundDialog } from './ReviewNewRoundDialog';
import { priceWorkflowReviewers, WorkflowReviewNewRoundDialog } from './ReviewNewRoundDialogs';
import { projectReviewNewRoundWorkflowResult } from './useReviewNewRound';
import { ReviewEngineInventorySchema } from '@happier-dev/protocol/reviews/reviewEngines';
import { ActionExecuteFailureSchema } from '@happier-dev/protocol/actions/actionExecutionResult';
import { WorkflowInvocationDetailV1Schema } from '@happier-dev/protocol/workflows/workflowProgressV1';
import { createWorkflowInvocationIndexFixture } from '@/dev/testkit/fixtures/workflowRunFixtures';
import { preloadTranslations, t } from '@/text';
import { commitPreferredLanguage } from '@/text/preferredLanguage';
import { buildExecutionRunProfileCatalog } from '../../../../../cli/src/agent/executionRuns/profiles/intentRegistry';
import { projectManifestAgentContribution } from '../../../../../cli/src/plugins/projection/registry/projectManifestAgentContribution';
import { buildReviewEngineInventory } from '../../../../../cli/src/session/actions/inventory/buildReviewEngineInventoryItems';
import { createDeepSecReviewExecutionProfile } from '../../../../../../packages/plugins/review-deepsec/src/agent/reviews/profile';
import { PluginAgentContributionV2Schema } from '@happier-dev/protocol';
import { ReviewStartBody } from '@/components/sessions/runs/launcher/ReviewStartBody';
import { readReviewLauncherCostConsents } from '@/components/sessions/runs/launcher/reviewLauncherSelection';
import type { ExecutionRunLauncherBackendChoice } from '@/components/sessions/runs/launcher/resolveExecutionRunLauncherBackendChoices';

vi.mock('react-native', async () =>
  (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());

// The mounted dialog uses the real replay preparation over the Action's accepted snapshot.
const workflowFrontDoor = vi.hoisted(() => vi.fn());
vi.mock('@/sync/ops/actions/frontDoorRuntimeActionExecutor', async importOriginal => ({
  ...await importOriginal<typeof import('@/sync/ops/actions/frontDoorRuntimeActionExecutor')>(),
  createFrontDoorActionExecute: () => workflowFrontDoor,
}));

const onClose = () => {};

it.each([
  { locale: 'de', legacy: false, title: 'DeepSec-Kosten akzeptieren', description: 'Jede DeepSec-Prüfung nutzt kostenpflichtigen Modellzugriff. Deine Zustimmung gilt nur für diesen Start und wird nicht als Einstellung gespeichert.' },
  { locale: 'de', legacy: true, title: 'Accept DeepSec charges', description: 'Every DeepSec review uses paid model access. Accept the charges for this start only; never saved as a preference.' },
] as const)('shows the daemon’s paid review wording with legacy strings $legacy in both forms', async ({ locale, legacy, title, description }) => {
  const identity = { pluginId: 'happier.review.deepsec', localId: 'deepsec' };
  const agent = projectManifestAgentContribution({
    pluginId: identity.pluginId, provenance: 'first_party', source: { kind: 'bundled' },
    definition: PluginAgentContributionV2Schema.parse({ id: identity.localId, title: 'DeepSec',
      primary: 'executionRuns', runtime: { kind: 'custom' },
      capabilities: { executionRuns: { open: ['create'], checkpoint: false, stop: true } } }),
  });
  const profile = createDeepSecReviewExecutionProfile('review');
  if (legacy) {
    Reflect.deleteProperty(profile.metadata, 'reviewCostConsentText');
  }
  const inventory = ReviewEngineInventorySchema.parse(JSON.parse(JSON.stringify(await buildReviewEngineInventory({
    acpCatalogSnapshot: { status: 'ready', revision: 1, record: { v: 1, definitions: [] } },
    registrySnapshot: { agentDefinitionsById: new Map([[agent.id, agent]]), executionRunProfiles: [] },
    profileCatalog: buildExecutionRunProfileCatalog([{
      pluginId: identity.pluginId, definition: profile,
      sourceCustody: { kind: 'managed', immutableGenerationId: 'deepsec', installSource: 'archive' },
    }], { resolveAgentIdentity: () => identity }),
  }))));
  const row = inventory.items[0]!;
  expect(row.costConsent?.title).toBe('Accept DeepSec charges');
  const reviewer = { kind: 'engine', engineId: row.engineId } as const;
  const choice = {
    backendTarget: { kind: 'agent', identity }, targetKey: 'agent:happier.review.deepsec/deepsec',
    backendId: row.engineId, agentId: agent.id, title: row.label, disabled: false, reviewInventoryItem: row,
  } satisfies ExecutionRunLauncherBackendChoice;
  const input = { reviewers: [reviewer] };
  const choices = [choice];
  const [round] = priceWorkflowReviewers(inventory, [{ id: row.engineId, reviewer, continuity: 'fresh' }]);
  await preloadTranslations(locale);
  commitPreferredLanguage(locale);
  try {
    const screen = await renderScreen(<>
      <ReviewStartBody input={input} onChange={onClose}
        source={{ enabled: true, busy: false, where: null, selectedIds: new Set(), sections: [] }}
        choices={choices} costConsents={readReviewLauncherCostConsents(input, choices, inventory)} inventory={inventory}
        transcriptAvailable={false} walkthrough={false} disabled={false} />
      <ReviewNewRoundDialog previousRound={1} reviewers={[{ id: row.engineId, label: row.label, mark: null,
        continuity: 'fresh', costConsent: round!.costConsent }]}
        onStart={async () => ({ ok: true })} onClose={onClose} setChrome={onClose} />
    </>);
    try {
      const text = screen.getTextContent();
      expect(text.split(title)).toHaveLength(3);
      expect(text.split(description)).toHaveLength(3);
    } finally {
      await screen.unmount();
    }
  } finally {
    commitPreferredLanguage(null);
  }
});

it('starts another Workflow round with the edited option and fresh consent', async () => {
  const custody = { kind: 'managed', immutableGenerationId: 'generation', installSource: 'archive' } as const;
  const inventory = ReviewEngineInventorySchema.parse({
    items: [{ engineId: 'claude', value: 'claude', label: 'Reviewer', enabled: true,
      capabilities: { structuredNarration: false }, profileId: 'acme.review/scan', profileSourceCustody: custody,
      costConsent: { optionKey: 'acceptedCharges', title: 'Accept charges', description: 'This round uses paid calls' } }],
    executionRunProfiles: [{ id: 'acme.review/scan', intent: 'review', title: 'Review', promptAsset: 'scan',
      compatibleAgents: ['claude'], sourceCustody: custody, available: true, defaults: { retention: 'ephemeral', runClass: 'bounded', io: 'streaming' },
      optionsInputHints: { fields: [{ path: 'detail', widget: 'text', title: 'Level of detail' }] } }],
  });
  const selected = { kind: 'engine', engineId: 'claude', options: { detail: 'summary', acceptedCharges: true } } as const;
  const request = ReviewStartInputSchema.parse({ scope: 'repository', instructions: 'Review this repository.',
    reviewers: [selected, { ...selected, modelId: 'second-model' }] });
  const built = buildReviewStepsWorkflowV1(request, { reviewId: 'review', roundOrdinal: 1 });
  const accepted = await materializeWorkflowAcceptedSnapshotV1({ definition: built.definition,
    context: { source: { kind: 'inline' }, inputs: built.inputs, machineId: 'machine-a', executionTarget: { kind: 'session' },
      workspaceTarget: { project: { machineId: 'machine-a', directory: '/repo', checkoutRootPath: '/repo' } },
      origin: { kind: 'direct' }, authorization: { principal: { kind: 'host' } } },
    admission: { kind: 'user' }, effects: {
      resolveTargetAvailability: async () => true,
      readActionContract: async actionId => {
        const action = actionSpecToActionDefinitionV1(getActionSpec(ActionIdSchema.parse(actionId)));
        return { inputSchema: StrictJsonValueSchema.parse(action.inputSchema),
          outputSchema: StrictJsonValueSchema.parse(action.outputSchema ?? {}) };
      },
    } });
  if (!accepted.ok) throw new Error(JSON.stringify(accepted.error));
  workflowFrontDoor.mockImplementation(async (id: string) => {
    if (id !== 'workflow.run.get') throw new Error(`Unexpected read: ${id}`);
    return { ok: true, result: { run: { machineId: 'machine-a' }, authoredDefinition: accepted.snapshot.authoredDefinition,
      acceptedContext: accepted.snapshot } };
  });
  const execute = vi.fn(async (id: string) => id === 'review.engines.list'
    ? { ok: true as const, result: inventory } : { ok: true as const, result: null });
  const lifetime = { scope: { serverId: 'home', accountId: 'account' }, isCurrent: () => true,
    onRetire: () => ({ dispose: onClose }) };
  const runId = '11111111-1111-4111-8111-111111111111';
  const screen = await renderScreen(<ModalChromeHost>{setChrome =>
    <WorkflowReviewNewRoundDialog previousRound={1} reviewId="review" runId={runId}
      lifetime={lifetime} roster={reviewRosterOf([])} people={[]} execute={execute} onClose={onClose} setChrome={setChrome} />
  }</ModalChromeHost>);
  try {
    await vi.waitFor(() => expect(screen.findHostByTestId('review-new-round:reviewer:step-1-reviewer-2:header')).not.toBeNull());
    expect(screen.findAllByType(ActionInputFields)).toHaveLength(0);
    const consent = screen.findHostByTestId('review-start-cost-consent');
    expect(consent?.props.accessibilityState?.checked ?? consent?.props['aria-checked']).toBe(false);
    expect(screen.findByTestId('review-new-round:start')?.props.disabled).toBe(true);
    await screen.pressByTestIdAsync('review-new-round:reviewer:step-1-reviewer-1:header');
    const [fields] = screen.findAllByType(ActionInputFields);
    expect(fields?.props.input).toEqual({ detail: 'summary' });
    await act(async () => fields!.props.onPatch({ detail: 'full' }));
    await screen.pressByTestIdAsync('review-start-cost-consent');
    await screen.pressByTestIdAsync('review-start-cost-consent:step-1-reviewer-2');
    await screen.pressByTestIdAsync('review-new-round:start');
    await vi.waitFor(() => expect(execute).toHaveBeenCalledWith('review.new_round', {
      runId, continuedReviewId: 'review', costConsent: true,
      reviewers: { 'step-1-reviewer-1': { kind: 'options', options: { detail: 'full' } } },
    }, { externalActionTarget: { kind: 'machine', machineId: 'machine-a' } }));
  } finally {
    await screen.unmount();
    workflowFrontDoor.mockReset();
  }
});

it('starts a round without the reviewer that is not available, and refuses only when none is', () => {
  const engine = (id: string) => ({ id, continuity: 'fresh' as const, reviewer: { kind: 'engine' as const, engineId: id } });
  const person = { id: 'alice', continuity: 'asked_again' as const,
    reviewer: { kind: 'person' as const, principal: { kind: 'account' as const, accountId: 'alice' }, required: true } };
  const inventory = ReviewEngineInventorySchema.parse({ items: [{ engineId: 'claude', value: 'claude', label: 'Claude',
    enabled: true, capabilities: { structuredNarration: false } }] });
  expect(priceWorkflowReviewers(inventory, [engine('claude'), engine('codex'), person]).map(row => [row.id, row.continuity]))
    .toEqual([['claude', 'fresh'], ['codex', 'unavailable'], ['alice', 'asked_again']]);
  expect(() => priceWorkflowReviewers(inventory, [engine('codex'), person])).toThrow(t('common.unavailable'));
});

it('returns the typed prepare refusal after Workflow admission', () => {
  const index = createWorkflowInvocationIndexFixture({ lifecycle: 'failed' });
  const prepare = WorkflowInvocationDetailV1Schema.parse({ index, parentRevision: 1, progress: {
    kind: 'happier.workflow-progress.v1', blockKind: 'step', logicalInvocationRecordId: index.id, attempt: index.attempt,
    invocationPath: { blockId: 'prepare', scope: [] }, reason: { code: 'baseline_not_ancestor' },
  } });
  expect(projectReviewNewRoundWorkflowResult([prepare])).toEqual({ refusal: 'baseline_not_ancestor' });
  expect(projectReviewNewRoundWorkflowResult([])).toBeNull();
});

it('explains why a new round could not open the saved Review', () => {
  const action = ActionExecuteFailureSchema.parse({
    ok: false, errorCode: 'review_record_unavailable', error: 'review_record_unavailable',
  });
  expect(projectReviewNewRoundStart(action)).toEqual({ ok: false, message: t('files.reviewComments.durable.contentUnavailable') });
});

it("keeps the computer's recovery instruction when its saved Review record is gone", () => {
  const message = 'This computer no longer has its record of this Review. Start a new Review.';
  const action = ActionExecuteFailureSchema.parse({
    ok: false, errorCode: 'review_record_unavailable', error: message,
  });
  expect(projectReviewNewRoundStart(action)).toEqual({ ok: false, message });
});

it('handles a scope refusal from a newer producer in Action replies and Workflow progress', () => {
  const errorCode = 'future_review_scope_refusal';
  const failureCause = { phase: 'review.prepare_round', errorClass: 'RpcError', errorCode, httpStatus: null };
  const action = ActionExecuteFailureSchema.parse({ ok: false, errorCode, error: errorCode, failureCause });
  const onRangeRefusal = vi.fn();
  expect(action.errorCode).toBe(errorCode);
  expect(projectReviewNewRoundStart(action, onRangeRefusal)).toEqual({ ok: false, message: t('common.error') });
  expect(onRangeRefusal).not.toHaveBeenCalled();

  const index = createWorkflowInvocationIndexFixture({ lifecycle: 'failed' });
  const prepare = WorkflowInvocationDetailV1Schema.parse({ index, parentRevision: 1, progress: {
    kind: 'happier.workflow-progress.v1', blockKind: 'step', logicalInvocationRecordId: index.id, attempt: index.attempt,
    invocationPath: { blockId: 'prepare', scope: [] }, reason: { code: errorCode, failureCause },
  } });
  expect(prepare.progress.reason?.failureCause?.errorCode).toBe(errorCode);
  expect(projectReviewNewRoundWorkflowResult([prepare])).toEqual({ refusal: null, failure: t('common.error') });
});

it('keeps the reason a round could not start, and none once it was prepared', () => {
  const index = createWorkflowInvocationIndexFixture({ lifecycle: 'failed' });
  const message = 'The selected Connected Account is no longer available for this Action form';
  const prepare = (lifecycle: 'failed' | 'needs_attention' | 'outcome_uncertain' | 'waiting_for_approval' | 'completed') => WorkflowInvocationDetailV1Schema.parse({
    index: createWorkflowInvocationIndexFixture({ lifecycle }), parentRevision: 1, progress: {
      kind: 'happier.workflow-progress.v1', blockKind: 'step', logicalInvocationRecordId: index.id, attempt: index.attempt,
      invocationPath: { blockId: 'prepare', scope: [] },
      ...(lifecycle !== 'completed' ? { reason: { code: 'plugin_action_form_connected_account_options_unavailable', message } } : {}),
    } });
  // A step whose folder is gone or whose outcome is unknown stops as well: nothing more follows on its own.
  for (const stopped of ['failed', 'needs_attention', 'outcome_uncertain'] as const) {
    expect(projectReviewNewRoundWorkflowResult([prepare(stopped)])).toEqual({ refusal: null, failure: message });
  }
  expect(projectReviewNewRoundWorkflowResult([prepare('waiting_for_approval')])).toBeNull();
  expect(projectReviewNewRoundWorkflowResult([prepare('completed')])).toEqual({ refusal: null });
});

it('names a stopped preparation that carries only its code', () => {
  const index = createWorkflowInvocationIndexFixture({ lifecycle: 'needs_attention' });
  const prepare = WorkflowInvocationDetailV1Schema.parse({ index, parentRevision: 1, progress: {
    kind: 'happier.workflow-progress.v1', blockKind: 'step', logicalInvocationRecordId: index.id, attempt: index.attempt,
    invocationPath: { blockId: 'prepare', scope: [] }, reason: { code: 'workspace_unavailable' },
  } });
  expect(projectReviewNewRoundWorkflowResult([prepare])).toEqual({ refusal: null,
    failure: t('errors.workspaceUnavailableOnMachine') });
});

function Harness(props: Readonly<{ paid?: boolean; onStart: (accepted: boolean) => Promise<{ ok: true } | { ok: false; message: string }> }>) {
  const [chrome, setChrome] = React.useState<CustomModalChromeConfig | null>(null);
  return <><ReviewNewRoundDialog previousRound={1} reviewers={[{ id: 'paid', label: 'Paid reviewer', mark: null,
    continuity: 'fresh', ...(props.paid === false ? {} : { costConsent: { title: 'Accept estimate' } }) }]}
    onStart={props.onStart} onClose={onClose} setChrome={setChrome} />{chrome?.kind === 'card' ? chrome.footer : null}</>;
}

describe('New round paid confirmation', () => {
  it('requires a fresh choice in the existing confirmation and resets it when opened again', async () => {
    const accepted: boolean[] = [];
    const onStart = async (value: boolean) => { accepted.push(value); return { ok: true as const }; };
    const screen = await renderScreen(<Harness onStart={onStart} />);
    expect(screen.findHostByTestId('review-new-round:start')?.props.accessibilityState?.disabled).toBe(true);
    await screen.pressByTestIdAsync('review-start-cost-consent');
    await screen.pressByTestIdAsync('review-new-round:start');
    expect(accepted).toEqual([true]);
    await screen.unmount();
    const reopened = await renderScreen(<Harness onStart={onStart} />);
    const checkbox = reopened.findHostByTestId('review-start-cost-consent');
    expect(checkbox?.props.accessibilityState?.checked ?? checkbox?.props['aria-checked']).toBe(false);
    await reopened.unmount();
  });

  it('asks again after a failed paid start and leaves a free start available', async () => {
    const accepted: boolean[] = [];
    const screen = await renderScreen(<Harness onStart={async value => {
      accepted.push(value);
      return { ok: false, message: 'Unavailable' };
    }} />);
    await screen.pressByTestIdAsync('review-start-cost-consent');
    await screen.pressByTestIdAsync('review-new-round:start');
    expect(accepted).toEqual([true]);
    expect(screen.findHostByTestId('review-new-round:start')?.props.accessibilityState?.disabled).toBe(true);
    expect(screen.findHostByTestId('review-start-cost-consent')?.props.accessibilityState?.checked).toBe(false);
    await screen.unmount();
    const free = await renderScreen(<Harness paid={false} onStart={async value => { accepted.push(value); return { ok: true }; }} />);
    expect(free.findHostByTestId('review-new-round:start')?.props.accessibilityState?.disabled).toBe(false);
    await free.pressByTestIdAsync('review-new-round:start');
    expect(accepted).toEqual([true, false]);
    await free.unmount();
  });
});

it('says that a round of a pull request reads what is pushed to it', async () => {
  const subtitles: unknown[] = [];
  const open = (pullRequest?: { number: number; serverId: string }) => renderScreen(<ReviewNewRoundDialog previousRound={1} reviewers={[]} ready
    pullRequest={pullRequest} onStart={async () => ({ ok: true })} onClose={onClose}
    setChrome={chrome => { if (chrome?.kind === 'card') subtitles.push(chrome.subtitle); }} />);
  for (const [pullRequest, subtitle] of [
    [undefined, 'reviewWalkthrough.detail.newRoundDescription'],
    [{ number: 7, serverId: 'server-1' }, 'reviewWalkthrough.detail.newRoundPullRequestDescription'],
  ] as const) {
    const screen = await open(pullRequest);
    try { expect(subtitles.at(-1)).toBe(t(subtitle)); } finally { await screen.unmount(); }
  }
});

describe('Retrying reviewers that did not finish', () => {
  const titles: string[] = [];
  const subtitles: string[] = [];
  const startNothing = async () => ({ ok: true as const });
  function RetryHarness(props: Readonly<{ retried: readonly string[]; everyone?: boolean; onRetry?: () => void; reason?: string | null }>) {
    const [chrome, setChrome] = React.useState<CustomModalChromeConfig | null>(null);
    if (chrome?.kind === 'card' && typeof chrome.title === 'string') titles.push(chrome.title);
    if (chrome?.kind === 'card' && typeof chrome.subtitle === 'string') subtitles.push(chrome.subtitle);
    return <><ReviewNewRoundDialog previousRound={1} retrying={props.retried} retryingEveryone={props.everyone === true}
      reviewers={props.retried.map(name => ({ id: name, label: name, mark: null, continuity: null }))}
      ready={false} reason={props.reason ?? null} onRetry={props.onRetry}
      onStart={startNothing} onClose={onClose} setChrome={setChrome} />
      {chrome?.kind === 'card' ? chrome.footer : null}</>;
  }

  it('keeps the retried reviewer named while its Machine does not answer, with Retry on the reason line (U8 R4 P5)', async () => {
    const { t } = await import('@/text');
    const onRetry = vi.fn();
    titles.length = 0;
    const screen = await renderScreen(<RetryHarness retried={['Claude · step 1']} reason="It isn’t answering." onRetry={onRetry} />);
    try {
      expect(titles.at(-1)).toBe(t('reviewWalkthrough.detail.retryReviewer', { name: 'Claude · step 1' }));
      expect(screen.findByTestId('review-new-round:reviewer:Claude · step 1')).not.toBeNull();
      // The reason and its Retry are one line in the body; the footer no longer repeats the reason.
      expect(screen.findByTestId('review-new-round:unavailable')).not.toBeNull();
      expect(screen.findByTestId('review-new-round:failure')).toBeNull();
      await screen.pressByTestIdAsync('review-new-round:retry');
      expect(onRetry).toHaveBeenCalledOnce();
    } finally { await screen.unmount(); }
  });

  it('names a retry of several reviewers by their count', async () => {
    const { t } = await import('@/text');
    titles.length = 0;
    const screen = await renderScreen(<RetryHarness retried={['Claude · step 1', 'Claude · step 2']} />);
    try {
      expect(titles.at(-1)).toBe(t('reviewWalkthrough.detail.retryUnfinished', { count: 2 }));
      expect(screen.findByTestId('review-new-round:reviewer:Claude · step 2')).not.toBeNull();
    } finally { await screen.unmount(); }
  });

  it('says no "others" stay when every reviewer of the round is retried (U8 R5 P10)', async () => {
    const { t } = await import('@/text');
    subtitles.length = 0;
    const screen = await renderScreen(<RetryHarness retried={['Claude · step 1', 'Claude · step 2']} everyone />);
    try { expect(subtitles.at(-1)).toBe(t('reviewWalkthrough.detail.retryRoundDescriptionAll')); } finally { await screen.unmount(); }
  });

  it('keeps the retried rows in place while the preview loads, with no panel that collapses when it arrives (U8 R6)', async () => {
    const loading = await renderScreen(<ReviewNewRoundDialog previousRound={2} retrying={['Claude · step 2']}
      reviewers={[{ id: 'step-2-reviewer-1', label: 'Claude · step 2', mark: null, continuity: null }]} loading ready={false}
      onStart={startNothing} onClose={onClose} setChrome={() => {}} />);
    try {
      expect(loading.findByTestId('review-new-round:reviewer:step-2-reviewer-1')).not.toBeNull();
      const { SurfaceStateCard } = await import('@/components/ui/surfaces/SurfaceStateCard');
      expect(loading.findAllByType(SurfaceStateCard).filter(card => card.props.kind === 'loading')).toHaveLength(0);
      // The row says it is being checked where "starts fresh" lands, so Start isn't a dead button (U8 R7 R6c).
      const { t } = await import('@/text');
      expect(loading.findByTestId('review-new-round:reviewer:step-2-reviewer-1:checking')).not.toBeNull();
      expect(loading.getTextContent()).toContain(t('reviewWalkthrough.detail.checkingReviewer'));
    } finally { await loading.unmount(); }
  });

  it('fits its content again once a failed preview is retried: the unavailable notice is its own screen (U8 R8 R6d)', async () => {
    const keys: (string | undefined)[] = [];
    function Keyed(props: Readonly<{ reason: string | null }>) {
      const [chrome, setChrome] = React.useState<CustomModalChromeConfig | null>(null);
      if (chrome?.kind === 'card') keys.push(chrome.screenKey);
      return <ReviewNewRoundDialog previousRound={2} retrying={['Claude · step 2']}
        reviewers={[{ id: 'step-2-reviewer-1', label: 'Claude · step 2', mark: null, continuity: null }]}
        ready={false} reason={props.reason} onRetry={() => {}} onStart={startNothing} onClose={onClose} setChrome={setChrome} />;
    }
    const screen = await renderScreen(<Keyed reason="Happier couldn’t confirm whether this finished." />);
    try {
      const failed = keys.at(-1);
      await screen.update(<Keyed reason={null} />);
      expect(keys.at(-1)).not.toBe(failed);
    } finally { await screen.unmount(); }
  });
});

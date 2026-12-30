import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { readPresentationNotices, retirePresentationNotice } from '@/components/sessions/presentation/presentationNotices';

import { act, renderHook, standardCleanup } from '@/dev/testkit';
import { createWorkflowDefinitionFixture, createWorkflowRunSummaryFixture } from '@/dev/testkit/fixtures/workflowRunFixtures';
import { createPlainAccountEncryptionCurrentnessFixture } from '@/dev/testkit/fixtures/accountEncryptionCurrentness';
import { createHomeGovernanceHarness, installHomeGovernanceBoundaries, waitForHomeGovernance } from '@/dev/testkit/harness/homeGovernanceHarness';
import { installDisconnectedServerSocketBoundary } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';
import { getAppliedActiveServerSnapshot, isAppliedActiveServerRuntimeAvailable, publishAppliedActiveServerSnapshot } from '@/sync/runtime/orchestration/appliedActiveServerRuntime';
import { retireActiveServerAccountScopeLifetime } from '@/sync/domains/scope/activeServerAccountScope';
import { workflowRunRowFromSummary } from '@/sync/store/domains/workflowRuns';

const home = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(home);
installDisconnectedServerSocketBoundary();
beforeAll(loadSyncSingletonForTests);
const { storage } = await import('@/sync/domains/state/storageStore');
const { getActiveServerSnapshot } = await import('@/sync/domains/server/serverRuntime');
const { createWorkflowDefinition } = await import('@/sync/domains/workflows/workflowDefinitionActions');
const { useApprovalAutomaticCheckDetails } = await import('./useApprovalAutomaticCheckDetails');
const workflowId = '00000000-0000-4000-8000-000000000081';
const runId = '00000000-0000-4000-8000-000000000082';
const accountId = 'approval-account';
let serverId: string;
let previous = storage.getState();
let applied = getAppliedActiveServerSnapshot();
let available = isAppliedActiveServerRuntimeAvailable();

beforeEach(async () => {
  previous = storage.getState();
  applied = getAppliedActiveServerSnapshot();
  available = isAppliedActiveServerRuntimeAvailable();
  await home.reset();
  serverId = await home.addHome({ name: 'Approval Home', serverUrl: 'https://approval-details.test', accountId });
  publishAppliedActiveServerSnapshot(getActiveServerSnapshot());
  storage.setState({ profileScope: { serverId, accountId } });
  home.answer(serverId, '/v3/automations', { body: { automations: [], nextCursor: null } });
  home.answer(serverId, '/v1/account/encryption/currentness', { body: createPlainAccountEncryptionCurrentnessFixture() });
});

afterEach(async () => {
  await standardCleanup();
  retireActiveServerAccountScopeLifetime();
  await home.reset();
  storage.setState(previous);
  publishAppliedActiveServerSnapshot(applied, available);
});

it('names a skipped Workflow once when several of its checks share a reason', async () => {
  const { presentActionAutomationSkipNotice } = await import('@/sync/ops/actions/actionAutomationSkipNotice');
  const { captureActiveServerAccountScopeLifetime } = await import('@/sync/domains/scope/activeServerAccountScope');
  const { t } = await import('@/text');
  await createWorkflowDefinition({ definitionId: workflowId,
    definition: createWorkflowDefinitionFixture({ blocks: [{ kind: 'wait', id: 'check-step',
      document: { text: 'Check', references: [], attachments: [] } }] }),
    metadata: { title: 'Review deployment' } });
  const notice = { code: 'action_automation_skipped', reason: 'machineRequired',
    automationId: 'check', workflowId } as const;
  try {
    const result = { automationNotices: ['first', 'second'].map(triggerId => ({ ...notice, triggerId })) };
    const lifetime = captureActiveServerAccountScopeLifetime();
    expect(lifetime?.scope).toEqual({ serverId, accountId });
    const beforeNotice = home.requests.length;
    await presentActionAutomationSkipNotice(result, lifetime);
    const requests = home.requests.slice(beforeNotice);
    expect(requests.filter(request => request.path === '/v1/artifacts/read').map(request => request.input),
      JSON.stringify(requests.map(({ path, method }) => ({ path, method }))))
      .toEqual([{ artifactIds: [workflowId], projection: 'headers' }]);
    expect(readPresentationNotices()).toEqual([expect.objectContaining({
      message: t('workflows.triggers.checks.skippedNeedsMachine', { workflow: 'Review deployment' }),
      severity: 'info',
    })]);
  } finally {
    retirePresentationNotice();
  }
});

describe('approval check detail demand', () => {
  it('opens reviewed steps only on demand and shares the exact Run timestamps through pushed settlement', async () => {
    const definition = createWorkflowDefinitionFixture({ blocks: [{ kind: 'wait', id: 'reviewed-step',
      document: { text: 'Review this step', references: [], attachments: [] } }] });
    await createWorkflowDefinition({ definitionId: workflowId, definition, metadata: { title: 'Reviewed workflow' } });
    const scope = { serverId, accountId };
    const summary = createWorkflowRunSummaryFixture({ id: runId, ownerAccountId: accountId,
      stepProgress: { completed: 1, total: 3 } });
    storage.getState().upsertWorkflowRuns([workflowRunRowFromSummary(summary)], scope);
    const focusedHome = await home.addHome({ name: 'Focused Home', serverUrl: 'https://focused-details.test', accountId: 'focused-account' });
    publishAppliedActiveServerSnapshot(getActiveServerSnapshot());
    storage.setState({ profileScope: { serverId: focusedHome, accountId: 'focused-account' } });
    const readsBefore = home.requests.length;
    const runIds = [runId];
    const hook = await renderHook((props: { reviewWorkflowId: string | null }) => useApprovalAutomaticCheckDetails({
      runIds, serverId, reviewWorkflowId: props.reviewWorkflowId,
    }), { initialProps: { reviewWorkflowId: null as string | null } });
    await waitForHomeGovernance(() => expect(hook.getCurrent().progress).not.toBeNull());
    expect(home.requests.length).toBe(readsBefore);
    expect(hook.getCurrent().summaries.get(runId)).toEqual(summary);
    expect(hook.getCurrent().review.status).toBe('idle');
    await hook.rerender({ reviewWorkflowId: workflowId });
    await waitForHomeGovernance(() => expect(hook.getCurrent().review.definition).toEqual(definition));
    const readsAfterOpen = home.requests.length;
    expect(readsAfterOpen).toBeGreaterThan(readsBefore);
    expect(home.requests.slice(readsBefore).every(request => request.serverId === serverId)).toBe(true);
    await hook.rerender({ reviewWorkflowId: workflowId });
    expect(home.requests.length).toBe(readsAfterOpen);
    await hook.rerender({ reviewWorkflowId: null });
    const finished = { ...summary, state: 'failed' as const, revision: summary.revision + 1,
      finishedAt: '2026-09-08T10:01:04.000Z', updatedAt: '2026-09-08T10:01:04.000Z' };
    await act(async () => storage.getState().upsertWorkflowRuns([workflowRunRowFromSummary(finished)], scope));
    expect(hook.getCurrent().summaries.get(runId)).toEqual(finished);
    expect(hook.getCurrent().progress).toBeNull();
    expect(hook.getCurrent().review.status).toBe('idle');
    expect(home.requests.length).toBe(readsAfterOpen);
  });

  it('retains workflow-run read demand while a live check card watches its check Run on the active Home', async () => {
    const { captureActiveServerAccountScopeLifetime } = await import('@/sync/domains/scope/activeServerAccountScope');
    const { readWorkflowRunReadDemand } = await import('@/sync/domains/workflows/workflowRunReadDemand');
    const scope = { serverId, accountId };
    const queued = createWorkflowRunSummaryFixture({ id: runId, ownerAccountId: accountId, state: 'queued' });
    storage.getState().upsertWorkflowRuns([workflowRunRowFromSummary(queued)], scope);
    const lifetime = captureActiveServerAccountScopeLifetime();
    expect(lifetime?.scope).toEqual(scope);
    expect(readWorkflowRunReadDemand(lifetime)).toBe(false);

    const runIds = [runId];
    const hook = await renderHook(() => useApprovalAutomaticCheckDetails({ runIds, serverId }));
    await waitForHomeGovernance(() => expect(readWorkflowRunReadDemand(lifetime)).toBe(true));
    await hook.unmount();
    expect(readWorkflowRunReadDemand(lifetime)).toBe(false);
  });
});

describe('automatic check child review', () => {
  it('marks a changed child step without marking the root step with the same ID', async () => {
    const { renderScreen } = await import('@/dev/testkit');
    const { ApprovalAutomaticChecksV1Schema } = await import('@happier-dev/protocol/approvals/approvalAutomaticChecks');
    const { ApprovalAutomaticChecks } = await import('./ApprovalAutomaticChecks');
    const childId = '00000000-0000-4000-8000-000000000084';
    const command = (value: string) => ({ kind: 'action' as const, id: 'same', actionId: 'machines.command.run',
      input: { command: { kind: 'literal' as const, value } } });
    await createWorkflowDefinition({ definitionId: childId,
      definition: createWorkflowDefinitionFixture({ blocks: [command('cat child.txt')] }), metadata: { title: 'Child workflow' } });
    await createWorkflowDefinition({ definitionId: workflowId, definition: createWorkflowDefinitionFixture({
      blocks: [command('cat root.txt'), { kind: 'workflow', id: 'child', workflowRef: childId, input: {} }],
    }), metadata: { title: 'Root workflow' } });
    const ref = { automationId: 'automation-check', triggerId: 'trigger-check' };
    const checks = ApprovalAutomaticChecksV1Schema.parse({ phase: 'consent', humanApprovalRequired: false, subjects: [],
      selectionStatus: 'ready', notices: [], runs: [], results: [],
      selected: [{ ...ref, phase: 'before', actionIds: ['machines.command.run'], mode: 'wait', onFailure: 'ask',
        triggerRevision: 1, workflowId, workflowRevision: 1, ownerAccountId: accountId }],
      consents: [{ ...ref, decision: 'pending', review: { reason: 'steps', changedSteps: [{ sourceKey: childId, blockId: 'same' }] } }],
    });
    const screen = await renderScreen(<ApprovalAutomaticChecks checks={checks} actionTitle="Deploy" serverId={serverId} testID="checks" />);
    const rootStep = 'checks:review-steps:step:same';
    await waitForHomeGovernance(() => expect(screen.getTextContent()).toContain('cat root.txt'));
    expect(screen.findByTestId(rootStep)).not.toBeNull();
    expect(screen.findByTestId(`${rootStep}:changed`)).toBeNull();
    const changedChild = `checks:review-steps:child:${childId}:step:same:changed`;
    await waitForHomeGovernance(() => expect(screen.findByTestId(changedChild)).not.toBeNull());
    expect(screen.findByTestId(changedChild)?.findAll(node => node.props.children === 'cat child.txt').length)
      .toBeGreaterThan(0);
  });
});

// R11 M3: a check Run still queued is held, not progressing; only a running Run shows motion.
describe('checking block status truth', () => {
  it('shows a held glyph instead of a spinner while the check Run is queued', async () => {
    const { renderScreen } = await import('@/dev/testkit');
    const { ApprovalAutomaticChecksV1Schema } = await import('@happier-dev/protocol/approvals/approvalAutomaticChecks');
    const { AutomationTriggerIdSchema } = await import('@happier-dev/protocol/automations/automationTriggerIdentity');
    const { ApprovalAutomaticChecks } = await import('./ApprovalAutomaticChecks');
    const scope = { serverId, accountId };
    const queued = createWorkflowRunSummaryFixture({ id: runId, ownerAccountId: accountId, state: 'queued' });
    storage.getState().upsertWorkflowRuns([workflowRunRowFromSummary(queued)], scope);
    const ref = { automationId: 'automation-check', triggerId: AutomationTriggerIdSchema.parse('trigger-check') };
    const checks = ApprovalAutomaticChecksV1Schema.parse({ phase: 'checking', humanApprovalRequired: false, subjects: [],
      selectionStatus: 'ready', notices: [], consents: [], results: [], runs: [{ ...ref, runId }],
      selected: [{ ...ref, phase: 'before', actionIds: ['machines.command.run'], mode: 'wait', onFailure: 'ask',
        triggerRevision: 1, workflowId, workflowRevision: 1, ownerAccountId: accountId }] });
    const screen = await renderScreen(<ApprovalAutomaticChecks checks={checks} actionTitle="Deploy" serverId={serverId}
      testID="checks" />);
    await waitForHomeGovernance(() => expect(screen.findByTestId('checks:queued-glyph')).not.toBeNull());
    const running = { ...queued, state: 'running' as const, revision: queued.revision + 1 };
    await act(async () => storage.getState().upsertWorkflowRuns([workflowRunRowFromSummary(running)], scope));
    expect(screen.findByTestId('checks:queued-glyph')).toBeNull();
    await screen.unmount();
  });
});

// R12 M3 (FIN ruling): a queued check Run names its offline Machine from two owner facts, the Run's assigned
// Machine and that Machine's pushed presence. Online or unknown presence keeps the neutral held state.
describe('checking block waits for an offline Machine', () => {
  async function mountQueued(machine: 'offline' | 'online' | 'unknown', state: 'queued' | 'running' = 'queued', withFirstRun = false) {
    const { renderScreen } = await import('@/dev/testkit');
    const { createMachineFixture, createMachineMetadataFixture } = await import('@/dev/testkit/fixtures/machineFixtures');
    const { ApprovalAutomaticChecksV1Schema } = await import('@happier-dev/protocol/approvals/approvalAutomaticChecks');
    const { AutomationTriggerIdSchema } = await import('@happier-dev/protocol/automations/automationTriggerIdentity');
    const { ApprovalAutomaticChecks } = await import('./ApprovalAutomaticChecks');
    const scope = { serverId, accountId };
    const run = createWorkflowRunSummaryFixture({ id: runId, ownerAccountId: accountId, state, machineId: 'machine-build' });
    const record = createMachineFixture({ id: 'machine-build', active: machine === 'online', activeAt: machine === 'online' ? Date.now() : 1,
      metadata: createMachineMetadataFixture({ host: 'nl-build-3' }) });
    const { getMachineDisplayName } = await import('@/utils/sessions/machineDisplayNames');
    const name = getMachineDisplayName(record);
    const { publishMachineInventoryForTest } = await import('@/dev/testkit/harness/machinePresence');
    // The Machine presence owner's own ingress; an unknown Machine is one this viewer was never sent.
    if (machine !== 'unknown') await publishMachineInventoryForTest({ serverId, accountId }, [record]);
    const firstRun = createWorkflowRunSummaryFixture({ id: '00000000-0000-4000-8000-000000000083', ownerAccountId: accountId,
      state: 'running', stepProgress: { completed: 1, total: 3 } });
    storage.getState().upsertWorkflowRuns((withFirstRun ? [firstRun, run] : [run]).map(summary => workflowRunRowFromSummary(summary)), scope);
    const ref = { automationId: 'automation-check', triggerId: AutomationTriggerIdSchema.parse('trigger-check') };
    const firstRef = { ...ref, automationId: 'automation-first' };
    const selection = { ...ref, phase: 'before', actionIds: ['machines.command.run'], mode: 'wait', onFailure: 'ask',
      triggerRevision: 1, workflowId, workflowRevision: 1, ownerAccountId: accountId };
    const routes: string[] = [];
    const checks = ApprovalAutomaticChecksV1Schema.parse({ phase: 'checking', humanApprovalRequired: false, subjects: [],
      selectionStatus: 'ready', notices: [], consents: [], results: [],
      runs: [...(withFirstRun ? [{ ...firstRef, runId: firstRun.id }] : []), { ...ref, runId }],
      selected: [...(withFirstRun ? [{ ...selection, ...firstRef }] : []), selection] });
    const screen = await renderScreen(<ApprovalAutomaticChecks checks={checks} actionTitle="Deploy" serverId={serverId}
      onOpenRoute={route => routes.push(route)} testID="checks" />);
    return { screen, record, name, firstRun, routes };
  }

  it('follows the next blocking Run after the first settles', async () => {
    const { t } = await import('@/text');
    const { screen, firstRun, name, routes } = await mountQueued('offline', 'queued', true);
    const openRun = async () => {
      const link = screen.findAll(node => typeof node.type === 'string'
        && node.props.accessibilityLabel === t('workflows.triggers.checks.openRun')
        && typeof node.props.onPress === 'function')[0];
      expect(link).toBeDefined();
      await act(async () => { link!.props.onPress(); });
    };
    await openRun();
    expect(routes.at(-1)).toContain(firstRun.id);
    await act(async () => storage.getState().upsertWorkflowRuns([workflowRunRowFromSummary({
      ...firstRun, state: 'succeeded', revision: firstRun.revision + 1,
    })], { serverId, accountId }));
    await waitForHomeGovernance(() => expect(screen.getTextContent())
      .toContain(t('workflows.run.waitsForMachineOnline', { machine: name })));
    expect(screen.findByTestId('checks:queued-glyph')).not.toBeNull();
    await openRun();
    expect(routes.at(-1)).toContain(runId);
  });

  it('says the check waits for its offline Machine, then drops the line when presence comes back without a Run read', async () => {
    const { t } = await import('@/text');
    const { screen, record, name } = await mountQueued('offline');
    const waits = t('workflows.run.waitsForMachineOnline', { machine: name });
    await waitForHomeGovernance(() => expect(screen.getTextContent()).toContain(waits));
    expect(screen.findByTestId('checks:queued-glyph')).not.toBeNull();
    let homeRequests = 0;
    const stopCounting = home.subscribe(() => { homeRequests += 1; });
    const { publishMachineActivityForTest } = await import('@/dev/testkit/harness/machinePresence');
    await act(async () => publishMachineActivityForTest([storage.getState().machines[record.id] ?? record], { active: true, activeAt: Date.now() }));
    await waitForHomeGovernance(() => expect(screen.getTextContent()).not.toContain(waits));
    expect(screen.findByTestId('checks:queued-glyph')).not.toBeNull();
    stopCounting();
    expect(homeRequests).toBe(0);
    await screen.unmount();
  });

  it('leads with the hold instead of presenting it as a check in progress (R12 M3)', async () => {
    const { t } = await import('@/text');
    const { screen, name } = await mountQueued('offline');
    const waits = t('workflows.run.waitsForMachineOnline', { machine: name });
    await waitForHomeGovernance(() => expect(screen.getTextContent()).toContain(waits));
    const text = screen.getTextContent();
    expect(text).not.toContain(t('workflows.triggers.checks.checkingBefore', { action: 'Deploy' }));
    // The hold is stated once: the lead, not again in the facts line.
    expect(text.split(waits)).toHaveLength(2);
    await screen.unmount();
  });

  it.each(['online', 'unknown'] as const)('keeps the neutral held state when the Machine is %s', async (machine) => {
    const { t } = await import('@/text');
    const { screen, name } = await mountQueued(machine);
    await waitForHomeGovernance(() => expect(screen.findByTestId('checks:queued-glyph')).not.toBeNull());
    expect(screen.getTextContent()).not.toContain(t('workflows.run.waitsForMachineOnline', { machine: name }));
    await screen.unmount();
  });

  it('says nothing about the Machine once the check Run is running', async () => {
    const { t } = await import('@/text');
    const { screen, name } = await mountQueued('offline', 'running');
    await waitForHomeGovernance(() => expect(screen.findByTestId('checks:checking')).not.toBeNull());
    expect(screen.getTextContent()).not.toContain(t('workflows.run.waitsForMachineOnline', { machine: name }));
    await screen.unmount();
  });
});

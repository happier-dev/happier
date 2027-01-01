import { setScreenSharingPrivacyActive } from '@/desktop/capture/useNativeRecordingActive';
import * as React from 'react';
import { roleInstructionsFromTextV1 } from '@happier-dev/protocol/prompts/roles/roleInstructionsV1';
import type { SegmentedTab } from '@/components/ui/navigation/SegmentedTabBar';
import type { View } from 'react-native';
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { createSessionFixture, renderScreen } from '@/dev/testkit';
import { reportCollectionLayout } from '@/dev/testkit/harness/collectionLayoutHarness';
import { act } from 'react-test-renderer';
import { previousCalendarMonth } from '@happier-dev/protocol/automations/automationSchedule';
import { HappierInputField } from '@happier-dev/plugin-ui/presentation';
import { FieldItem } from '@/components/ui/forms/FieldItem';
import { standardCleanup } from '@/dev/testkit/cleanup/standardCleanup';
import { createHomeGovernanceHarness, installHomeGovernanceBoundaries, waitForHomeGovernance } from '@/dev/testkit/harness/homeGovernanceHarness';
import { installRealActionExecutorModuleLoader, serveAccountHomes } from '@/dev/testkit/harness/actionHomesHttpHarness';
import { installSessionActionRpcBoundary } from '@/dev/testkit/harness/sessionActionRpcBoundary';
import { PREDECESSOR_ACCOUNT_WRITE_POLICY_FIXTURE, createPlainAccountEncryptionCurrentnessFixture } from '@/dev/testkit/fixtures/accountEncryptionCurrentness';
import { motionTokens } from '@/components/ui/motion/motionTokens';
import { createMachineFixture, createPlainMachineRowFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { publishMachineActivityForTest, publishMachineInventoryForTest } from '@/dev/testkit/harness/machinePresence';
import { PluginProjectionV2Schema } from '@happier-dev/protocol/daemon/contributionRegistryProjection';
import { RPC_METHODS } from '@happier-dev/protocol/rpc';
import type { SocketRpcRequestPayload } from '@happier-dev/protocol/socketRpc';
import { createPlainSessionCurrentProjectionRecordFixture } from '@/dev/testkit/fixtures/sessionFixtures';
import { createSessionReadBatchHttpBoundary } from '@/dev/testkit/harness/sessionReadBatchHttpBoundary';
import { getVitestNodeBuiltin } from '@/dev/vitestNodeBuiltins';
import type { ActionInputForm } from '@/components/plugins/actions/actionInputForm';
import type { TriggerFormValue } from './sessionTriggerForm';

const lastMonth = (at: number) => previousCalendarMonth(at, 'UTC')!;
const monthField = (screen: Awaited<ReturnType<typeof renderScreen>>) => screen.root.findByType(HappierInputField);
const machineRpc = vi.fn<(request: SocketRpcRequestPayload) => unknown>();
// Home and machine transports enter through static imports; hoist the genuine
// Socket.IO SDK boundary before those owners, then configure its replies below.
vi.mock('socket.io-client', async importOriginal =>
    (await import('@/dev/testkit/harness/serverAccountConnectionHarness')).createSocketIoClientBoundary(importOriginal));
// Trigger inputs never stream Markdown; retain only the genuine vendor SDK leaf.
vi.mock('react-native-enriched-markdown/lib/module/web/streamingReveal.js', () => ({
    splitStreamingRevealTextParts: () => { throw new Error('Unexpected vendor Markdown reveal in trigger-input test'); },
}));
vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());
// Radix is the DOM SDK boundary; the modal provider, manager and alert remain real.
vi.mock('@/utils/web/radixCjs', async () => (await import('@/dev/testkit/mocks/radixCjs')).createRadixCjsModuleMock());
const home = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(home);
installSessionActionRpcBoundary(request => machineRpc(request));
await import('@/sync/syncEngine');
const { ModalProvider } = await import('@/modal');
const { WebAlertModal } = await import('@/modal/components/WebAlertModal');
const { DropdownMenu } = await import('@/components/ui/forms/dropdown/DropdownMenu');
const { matchesHappierMenuQuery } = await import('@happier-dev/plugin-ui/presentation');
const { getAppliedActiveServerSnapshot, isAppliedActiveServerRuntimeAvailable, publishAppliedActiveServerSnapshot, publishAppliedActiveServerRuntimeAvailability } = await import('@/sync/runtime/orchestration/appliedActiveServerRuntime');
const { getStorage } = await import('@/sync/domains/state/storageStore');
const { getActiveServerSnapshot } = await import('@/sync/domains/server/serverRuntime');
const { setRuntimeFetch, resetRuntimeFetch } = await import('@/utils/system/runtimeFetch');
let disposeLoader: (() => void) | undefined;
let serverId: string;
let previousState = getStorage().getState();
let previousAppliedSnapshot = getAppliedActiveServerSnapshot();
let previousRuntimeAvailable = isAppliedActiveServerRuntimeAvailable();
beforeEach(async () => {
    previousState = getStorage().getState();
    previousAppliedSnapshot = getAppliedActiveServerSnapshot();
    previousRuntimeAvailable = isAppliedActiveServerRuntimeAvailable();
    await home.reset();
    disposeLoader = await installRealActionExecutorModuleLoader();
    serverId = await home.addHome({ name: 'Trigger inputs', serverUrl: `https://trigger-inputs-${crypto.randomUUID()}.test`, accountId: 'account-a' });
    // The real scoped RPC pool proves reachability through runtimeFetch before
    // connecting Socket.IO; it must use this same Home's HTTP boundary too.
    home.answer(serverId, '/v1/auth/ping', { body: { ok: true } });
    setRuntimeFetch(home.request);
    home.answer(serverId, '/v1/account/encryption/currentness', { body: createPlainAccountEncryptionCurrentnessFixture() });
    const snapshot = getActiveServerSnapshot();
    publishAppliedActiveServerSnapshot(snapshot);
    publishAppliedActiveServerRuntimeAvailability(true);
    getStorage().setState({ profileScope: { serverId, accountId: 'account-a' }, settingsScope: { serverId, accountId: 'account-a' } });
});
afterEach(async () => {
    setScreenSharingPrivacyActive(false);
    await standardCleanup();
    await (await import('@/sync/runtime/orchestration/connectionManager')).disconnectActiveServerConnection();
    (await import('../library/workflowLibraryReads')).resetWorkflowLibraryReadsForTests();
    (await import('@/sync/domains/scope/activeServerAccountScope')).retireActiveServerAccountScopeLifetime();
    (await import('@/agents/backendCatalog/loadDaemonMergedProjectionInputs')).clearDaemonMergedProjectionCacheForTests();
    machineRpc.mockReset();
    resetRuntimeFetch();
    await home.reset();
    disposeLoader?.();
    disposeLoader = undefined;
    getStorage().setState(previousState);
    publishAppliedActiveServerSnapshot(previousAppliedSnapshot);
    publishAppliedActiveServerRuntimeAvailability(previousRuntimeAvailable);
});

vi.mock('@/text', async () => {
    const { createTextModuleMock } = await import('@/dev/testkit/mocks/text');
    const { en: reminders } = await import('@/text/translations/sessionReminderTranslations.shared');
    const text = createTextModuleMock({ hasTranslation: key => key.startsWith('settingsPlugins.eventAutomationComposer.sourceStatusCode.plugin_') });
    return { ...text, t: (key: string, params?: Record<string, unknown>) => key === 'sessionsList.reminders.futureTimeRequired'
        ? reminders.futureTimeRequired : text.t(key, params) };
});
// The portal is a platform boundary; keep the trigger form and its typed fields real.
vi.mock('@/components/ui/popover', async (importOriginal) => {
    const { createInlinePopoverModuleMock } = await import('@/dev/testkit/mocks/popover');
    return createInlinePopoverModuleMock(importOriginal, { maxHeight: 640, maxWidth: 280, placement: 'bottom' });
});

const { TriggerPopover, FieldSelect } = await import('./TriggerPopover');
const { WorkflowTriggerSection } = await import('./WorkflowTriggerSection');
const { WorkflowDefinitionV1Schema} = await import('@happier-dev/protocol/workflows/workflowV1');
type ExistingTriggerSubmit = Extract<React.ComponentProps<typeof TriggerPopover>, { creatingSession?: false }>['onSubmit'];
type RenderedScreen = Awaited<ReturnType<typeof renderScreen>>;
/** The trigger's on/off switch, as a person flips it. */
async function toggleTrigger(screen: RenderedScreen, testID: string) {
    const toggle = screen.findAll(node => node.props.testID === `${testID}-toggle` && typeof node.props.onValueChange === 'function')[0]!;
    await act(async () => { toggle.props.onValueChange(!toggle.props.value); });
}
type MenuItems = readonly { id: string; title: string; testID?: string }[];
/** "…" → Remove, through the block's menu (its rows live in a portal outside the test tree). */
async function removeTrigger(screen: RenderedScreen, testID: string) {
    const menu = screen.findAllByType(DropdownMenu).find(node => (node.props.items as MenuItems)
        .some(item => item.testID === `${testID}-more-remove`))!;
    await act(async () => { menu.props.onSelect('remove'); });
}
const addMenu = (screen: RenderedScreen, prefix: string) =>
    screen.findAllByType(DropdownMenu).find(node => node.props.testID === `${prefix}-triggers-add-menu`)!;
/** Add a trigger → a start from the menu. */
async function addTrigger(screen: RenderedScreen, prefix: string, startId: string) {
    await act(async () => { addMenu(screen, prefix).props.onOpenChange(true); });
    await act(async () => { addMenu(screen, prefix).props.onSelect(startId); });
}
/** Without a place to run yet, a new schedule is set up first and joins the draft on Add. */
async function finishScheduleSetup(screen: RenderedScreen) {
    await waitForHomeGovernance(() => expect(screen.findByTestId('workflows-column-new-trigger-popover-submit')?.props.disabled ?? 'absent').toBe(false));
    await screen.pressByTestIdAsync('workflows-column-new-trigger-popover-submit');
    await waitForHomeGovernance(() => expect(screen.findByTestId('workflows-column-new-trigger-popover-submit')).toBeNull());
}
const DAILY_TRIGGER = { kind: 'schedule' as const, enabled: true,
    schedule: { kind: 'cron' as const, scheduleExpr: '0 9 * * *', everyMs: null, timezone: 'Europe/Zurich' } };

describe('Run a workflow trigger inputs', () => {
    it('discloses the Always-On event charge when saving a hosted Data View result', async () => {
        const { HostedDataViewScheduleFields, initialHostedScheduleDelivery } = await import('./HostedDataViewScheduleFields');
        const screen = await renderScreen(<HostedDataViewScheduleFields
            lifetime={null} artifactId="view-1" draft={initialHostedScheduleDelivery} onChange={() => {}} />);
        expect(screen.getTextContent()).toContain('workflows.bi.scheduledMeter');
        expect(screen.findByTestId('workflows-column-new-trigger-destination')).toBeNull();
    });

    it.each(['alert', 'digest'] as const)('opens the existing Telegram destination picker for hosted %s', async (outcome) => {
        const { HostedDataViewScheduleFields, initialHostedScheduleDelivery } = await import('./HostedDataViewScheduleFields');
        const { t } = await import('@/text');
        const { captureActiveServerAccountScopeLifetime } = await import('@/sync/domains/scope/activeServerAccountScope');
        const { Modal } = await import('@/modal');
        const show = vi.spyOn(Modal, 'show').mockReturnValue('hosted-destination');
        onTestFinished(() => { show.mockRestore(); });
        const machine = createMachineFixture({ id: 'hosted-destination-machine', activeAt: Date.now(), storageMode: 'plain',
            access: createPlainMachineRowFixture({ id: 'hosted-destination-machine', accountId: 'account-a' }).access });
        getStorage().setState({ machines: { [machine.id]: machine }, machineListByServerId: { [serverId]: [machine] } });
        publishMachineActivityForTest([machine]);
        const lifetime = captureActiveServerAccountScopeLifetime();
        expect(lifetime?.isCurrent()).toBe(true);
        const onChange = vi.fn();
        const screen = await renderScreen(<HostedDataViewScheduleFields
            lifetime={lifetime} artifactId="view-1" draft={{ ...initialHostedScheduleDelivery, outcome }} onChange={onChange} />);
        await screen.pressByTestIdAsync('workflows-column-new-trigger-destination');
        const presented = show.mock.calls[0]?.[0];
        expect(presented, 'The destination form opens').toBeDefined();
        try {
            const form = presented?.props?.form as ActionInputForm | undefined;
            if (!form) throw new Error('The destination form is missing');
            const channel = { channelId: 'happier.channel.telegram/alerts' };
            expect(form.getInput()).toEqual({ channel });
            await act(async () => { form.replaceInput({ channel }); });
            expect(screen.getTextContent()).toContain(t('plugins.channels.surface.destinationNeedsConnection'));
            expect(onChange).not.toHaveBeenCalled();
        } finally {
            await act(async () => { presented?.onRequestClose?.(); });
        }
    });

    it.each(['decision', 'approval', 'blocked', 'decision-or-blocked', 'context-band'] as const)('saves and reopens the Session attachment filter (%s)', async (filterCase) => {
        const { AccountTriggerEditorPopover } = await import('./AccountTriggersSection');
        const { listWorkflowTriggerSets } = await import('@/sync/domains/workflows/workflowTriggerActions');
        const { createWorkflowAutomationHttpBoundary, createWorkflowAutomationDetailFixture,
            createWorkflowAutomationTriggerDetailFixture } = await import('@/dev/testkit/harness/workflowAutomationHttpBoundary');
        const { AutomationTriggerIdSchema } = await import('@happier-dev/protocol/automations/automationTriggerIdentity');
        const { captureActiveServerAccountScopeLifetime } = await import('@/sync/domains/scope/activeServerAccountScope');
        const automations = createWorkflowAutomationHttpBoundary();
        const numeric = filterCase === 'context-band';
        const automationId = `session-filter-${filterCase}`;
        const triggerId = AutomationTriggerIdSchema.parse(`filter-${filterCase}`);
        const upperBound = { field: '/contextUsagePercent', op: 'lt', value: 95 } as const;
        const initialFilter = { v: 1, all: [
            { field: '/contextUsagePercent', op: 'gte', value: 60 },
            upperBound,
        ] } as const;
        const subject = { kind: 'session' as const, serverId, sessionId: 'original-source-session' };
        const definition = WorkflowDefinitionV1Schema.parse({ version: 1, defaults: {
            agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.claude', localId: 'claude' } },
        }, blocks: [{
            kind: 'step', id: 'review', document: { text: 'Review the request', references: [], attachments: [] },
            input: [], result: { kind: 'text' },
        }] });
        automations.rows.set(automationId, {
            ...createWorkflowAutomationDetailFixture({ id: automationId, revision: 1, definition }),
            triggers: [createWorkflowAutomationTriggerDetailFixture(automationId, {
                triggerId, trigger: { kind: 'sessionLifecycle', enabled: true, subject,
                    events: [numeric ? 'contextNearLimit' : 'userActionRequired'], policy: { kind: 'everyMatch' },
                    ...(numeric ? { filter: { ...initialFilter, all: [...initialFilter.all] } } : {}) },
            })],
        });
        // Requester custody reads the actual assigned Machine's explicit Full access class.
        const machineId = automations.rows.get(automationId)!.assignments[0]!.machineId;
        const machine = createPlainMachineRowFixture({ id: machineId, accountId: 'account-a',
            machine: createMachineFixture({ id: machineId, accessClass: 'full' }) });
        const { createMachineReadBatchResponseFixture } = await import('@/dev/testkit/fixtures/machineFixtures');
        home.answer(serverId, `/v1/machines/${machineId}`, { body: { machine } });
        home.answer(serverId, 'POST /v1/machines/read-batch', { select: async input => ({
            body: await createMachineReadBatchResponseFixture(input, id => id === machineId ? machine : null).json(),
        }) });
        // Persisted HTTP rows are the boundary; the editor, Action writer and content codecs stay real.
        setRuntimeFetch(async (url, init) => await automations.handle(new URL(String(url)), init) ?? await home.request(url, init));
        const lifetime = captureActiveServerAccountScopeLifetime();
        if (lifetime === null) throw new Error('Expected the Session attachment Account lifetime');
        const readSaved = async () => {
            const sets = await listWorkflowTriggerSets({ automationId }, { accountLifetime: lifetime });
            const saved = sets.find(set => set.automationId === automationId);
            if (!saved) throw new Error('Expected the persisted Session attachment');
            return saved;
        };
        type SavedSet = Awaited<ReturnType<typeof readSaved>>;
        function SavedEditor({ saved }: { saved: SavedSet }) {
            const anchor = React.useRef<View>(null);
            const [open, setOpen] = React.useState<React.ComponentProps<typeof AccountTriggerEditorPopover>['open'] | null>(
                { set: saved, triggerId, anchor });
            return open === null ? null : <AccountTriggerEditorPopover open={open} setOpen={setOpen}
                sets={[saved]} workflowOptions={[]} accountLifetime={lifetime} refresh={() => {}}
                toggle={async () => { throw new Error('Unexpected trigger toggle'); }}
                openTriggerAsWorkflow={() => { throw new Error('Unexpected workflow conversion'); }} />;
        }
        const mount = async () => renderScreen(<ModalProvider><SavedEditor saved={await readSaved()} /></ModalProvider>);
        let screen = await mount();
        if (numeric) {
            const submit = 'workflows-column-trigger-popover-submit';
            const upperValue = () => screen.findByTestId('automation-event-filter-clause-persisted-1-value');
            expect(upperValue()?.props.value).toBe('95');
            await act(async () => upperValue()?.props.onChangeText('9.'));
            expect(screen.findByTestId(submit)?.props.disabled).toBe(true);
            await screen.pressByTestIdAsync('session-lifecycle-threshold-80');
            expect.soft(upperValue()?.props.value).toBe('9.');
            expect.soft(screen.findByTestId(submit)?.props.disabled).toBe(true);
            expect(screen.getTextContent()).toContain('automations.form.trigger.eventFilterInvalid');
            expect(automations.reconciles).toHaveLength(0);

            await act(async () => upperValue()?.props.onChangeText('92'));
            expect(screen.findByTestId(submit)?.props.disabled).toBe(false);
            await screen.pressByTestIdAsync(submit);
            await waitForHomeGovernance(() => expect(automations.reconciles, screen.getTextContent()).toHaveLength(1));
            expect((await readSaved()).triggers[0]).toMatchObject({ filter: { v: 1, all: [
                { field: '/contextUsagePercent', op: 'gte', value: 80 },
                { ...upperBound, value: 92 },
            ] } });
            await screen.unmount();
            screen = await mount();
            expect(screen.findHostByTestId('session-lifecycle-threshold-80')?.props['aria-pressed']).toBe(true);
            expect(upperValue()?.props.value).toBe('92');
            await screen.unmount();
            return;
        }

        const kinds = filterCase === 'decision-or-blocked' ? ['decision', 'blocked'] : [filterCase];
        const expectedClause = filterCase === 'decision-or-blocked'
            ? { field: '/attentionKind', op: 'in', values: kinds }
            : { field: '/attentionKind', op: 'eq', value: filterCase };
        for (const kind of kinds) {
            await screen.pressByTestIdAsync('session-lifecycle-attention-kind-' + kind);
        }
        await screen.pressByTestIdAsync('workflows-column-trigger-popover-submit');
        await waitForHomeGovernance(() => expect(automations.reconciles, screen.getTextContent()).toHaveLength(1));
        const authored = await readSaved();
        expect(authored.triggers[0]).toMatchObject({ kind: 'sessionLifecycle', subject, events: ['userActionRequired'],
            filter: { v: 1, all: [expectedClause] } });
        await screen.unmount();
        screen = await mount();
        // The saved kind is selected by the same When control as the two available alternatives.
        for (const [kind, checked] of [['needsYou', true], ['schedule', false], ['pluginEvent', false]] as const) {
            expect(screen.findHostByTestId('workflows-column-trigger-popover-when:' + kind)?.props['aria-checked']).toBe(checked);
        }
        for (const kind of kinds) {
            expect(screen.findHostByTestId('session-lifecycle-attention-kind-' + kind)?.props['aria-pressed']).toBe(true);
        }
        expect(screen.findByTestId('automation-event-filter-add-clause')).not.toBeNull();
        expect(screen.findByTestId('automation-event-filter-clause-persisted-0-value')).toBeNull();
        if (filterCase === 'decision') {
            await screen.pressByTestIdAsync('workflows-column-trigger-popover-when:schedule');
            expect(screen.findHostByTestId('workflows-column-trigger-popover-when:schedule')?.props['aria-checked']).toBe(true);
            await screen.pressByTestIdAsync('workflows-column-trigger-popover-when:needsYou');
            expect(screen.findHostByTestId('session-lifecycle-attention-kind-decision')?.props['aria-pressed']).toBe(true);
        }
        await screen.pressByTestIdAsync('session-lifecycle-attention-kind-any');
        await screen.pressByTestIdAsync('workflows-column-trigger-popover-submit');
        await waitForHomeGovernance(() => expect(automations.reconciles).toHaveLength(2));
        const saved = await readSaved();
        expect(saved.triggers[0]).toMatchObject({ kind: 'sessionLifecycle', subject, events: ['userActionRequired'] });
        expect(saved.triggers[0] && 'filter' in saved.triggers[0] ? saved.triggers[0].filter : undefined).toBeUndefined();
        await screen.unmount();
        screen = await mount();
        expect(screen.findHostByTestId('session-lifecycle-attention-kind-any')?.props['aria-pressed']).toBe(true);
        await screen.unmount();
    });

    it.each([
        { kind: 'needsYou', detail: 'thisTurn', event: 'userActionRequired', keepsTurn: true },
        { kind: 'turnStarts', detail: 'nextTime', event: 'parentTurnStarted', keepsTurn: false },
        { kind: 'sessionArchived', detail: 'nextTime', event: 'sessionArchived', keepsTurn: false },
    ] as const)('shows and saves the frequency after changing This turn to $kind', async ({ kind, detail, event, keepsTurn }) => {
        const { readTriggerWhen } = await import('./sessionTriggerForm');
        const { WorkflowTriggerSetV1Schema } = await import('@happier-dev/protocol/workflows/triggers/workflowTriggerActionsV1');
        const subject = { kind: 'session', serverId: 'portable-home', sessionId: 'session-one' } as const;
        const policy = { kind: 'currentTurn', sourceTurnId: 'exact-turn' } as const;
        const set = WorkflowTriggerSetV1Schema.parse({
            automationId: 'automation-one', revision: 1, enabled: true, health: 'available',
            scopeSessionId: subject.sessionId,
            triggers: [{
                id: '663792e4-3cc3-475a-aa2d-16202d129854', revision: 1, createdAt: 1, updatedAt: 1,
                kind: 'sessionLifecycle', enabled: true, events: ['parentTurnCompleted'], subject, policy,
                remainingOccurrences: 1, status: { state: 'waiting', runId: null }, triggerDefinitionEnvelope: 'stored-definition',
            }],
        });
        const when = readTriggerWhen(set.triggers[0]!);
        if (!when) throw new Error('Exact-turn definition did not reopen');
        const submit = vi.fn<ExistingTriggerSubmit>(async () => {});
        const screen = await renderScreen(<TriggerPopover testID="saved-turn" anchorRef={React.createRef()}
            onRequestClose={vi.fn()} whenKinds={['turnEnds', 'turnStarts', 'needsYou', 'sessionArchived']} sessionId={subject.sessionId} showThen={false}
            initial={{ when, enabled: true, then: { kind: 'runWorkflow', ref: 'workflow-one', inputs: {} } }}
            workflowOptions={[]} onSubmit={submit} />);
        expect(screen.getTextContent()).toContain('workflows.triggers.card.howOftenKind.thisTurn');
        await screen.pressByTestIdAsync(`saved-turn-when:${kind}`);
        expect(screen.getTextContent()).toContain(`workflows.triggers.card.howOftenKind.${detail}`);
        await screen.pressByTestIdAsync('saved-turn-submit');
        const saved = submit.mock.calls[0]?.[1].trigger;
        expect(saved).toMatchObject({
            kind: 'sessionLifecycle', subject, events: [event], policy: keepsTurn ? policy : { kind: 'firstMatch' },
        });
        const updated = WorkflowTriggerSetV1Schema.parse({ ...set, revision: 2,
            triggers: [{ ...set.triggers[0], ...saved, revision: 2 }] });
        const reopened = readTriggerWhen(updated.triggers[0]!);
        expect(reopened).toMatchObject({ kind, subject, ...(keepsTurn ? { sourceTurnId: policy.sourceTurnId } : { nextTimeOnly: true }) });
        await screen.unmount();
    });

    it('saves one local date/time or a relative delay as one absolute occurrence and reopens it unchanged', async () => {
        const { LocalDateTimeEditor } = await import('@/components/ui/dateTime/LocalDateTimeEditor');
        const { FieldValueItem } = await import('@/components/ui/forms/FieldValueItem');
        const { readScheduleWhen } = await import('./sessionTriggerForm');
        const submit = vi.fn<ExistingTriggerSubmit>(async () => {});
        const screen = await renderScreen(<TriggerPopover testID="once-trigger" anchorRef={React.createRef()}
            onRequestClose={vi.fn()} whenKinds={['schedule']} sessionId={null} showThen={false}
            initial={{ when: { kind: 'schedule', schedule: { repeat: 'daily', hour: 9, minute: 0, day: 1 },
                expression: '0 9 * * *', timezone: 'Pacific/Honolulu' }, enabled: true,
                then: { kind: 'runWorkflow', ref: null, inputs: {} } }} workflowOptions={[]} onSubmit={submit} />);
        await screen.pressByTestIdAsync('once-trigger-repeat:once');
        const picked = new Date(2030, 10, 11, 9, 15);
        await act(async () => { screen.findByType(LocalDateTimeEditor).props.onChange({ date: '2030-11-11', time: '09:15' }); });
        await screen.pressByTestIdAsync('once-trigger-submit');
        expect(submit.mock.calls[0]?.[1].trigger).toEqual({ kind: 'schedule', enabled: true,
            schedule: { kind: 'once', scheduledAt: picked.getTime() } });
        expect(submit.mock.calls[0]?.[0].when).toMatchObject({ timezone: Intl.DateTimeFormat().resolvedOptions().timeZone });
        await act(async () => {
            const relative = screen.findAllByType(FieldValueItem).find(row => row.props.testID === 'once-trigger-relative')!;
            relative.props.onCommit('in 20 min');
        });
        submit.mockRejectedValueOnce(new Error('Save unavailable'));
        const beforeSave = Date.now();
        await screen.pressByTestIdAsync('once-trigger-submit');
        const definition = submit.mock.calls[1]?.[1].trigger;
        expect(definition?.kind).toBe('schedule');
        if (definition?.kind !== 'schedule' || definition.schedule.kind !== 'once') throw new Error('Expected one-time schedule');
        expect(definition.schedule.scheduledAt).toBeGreaterThanOrEqual(beforeSave + 20 * 60_000);
        expect(definition.schedule.scheduledAt).toBeLessThanOrEqual(Date.now() + 20 * 60_000);
        const clock = vi.spyOn(Date, 'now').mockReturnValue(beforeSave + 60_000);
        await screen.pressByTestIdAsync('once-trigger-submit');
        expect(submit.mock.calls[2]?.[1].trigger).toEqual(definition);
        clock.mockRestore();
        await screen.unmount();
        const reopened = await renderScreen(<TriggerPopover testID="saved-once" anchorRef={React.createRef()}
            onRequestClose={vi.fn()} whenKinds={['schedule']} sessionId={null} showThen={false}
            initial={{ when: readScheduleWhen(definition.schedule), enabled: true,
                then: { kind: 'runWorkflow', ref: null, inputs: {} } }} workflowOptions={[]} onSubmit={submit} />);
        await reopened.pressByTestIdAsync('saved-once-submit');
        expect(submit.mock.calls[3]?.[1].trigger).toEqual(definition);
    });
    it('requires an explicit period on a one-time trigger without a Workflow fallback zone', async () => {
        const { readScheduleWhen } = await import('./sessionTriggerForm');
        const submit = vi.fn<ExistingTriggerSubmit>(async () => {});
        const schedule = { kind: 'once', scheduledAt: Date.UTC(2032, 0, 1, 0, 30) } as const;
        const definition = WorkflowDefinitionV1Schema.parse({
            version: 1,
            defaults: {},
            inputs: [{ name: 'period', valueType: 'json', required: true,
                defaultFrom: { kind: 'previous_calendar_month' } }],
            blocks: [{
                kind: 'step', id: 'report', document: { text: 'Write the report', references: [], attachments: [] },
                input: [], result: { kind: 'text' },
            }],
        });
        const screen = await renderScreen(<TriggerPopover testID="once-period" anchorRef={React.createRef()}
            onRequestClose={vi.fn()} whenKinds={['schedule']} sessionId={null} workflowOptions={[]} onSubmit={submit}
            initial={{ when: readScheduleWhen(schedule), enabled: true,
                then: { kind: 'kept', target: { kind: 'inline', definition }, inputs: {} } }} />);
        expect(screen.findByTestId('once-period-submit')?.props.disabled).toBe(true);
        const period = lastMonth(Date.now());
        await act(async () => { monthField(screen).props.onChange(JSON.stringify(period)); });
        await screen.pressByTestIdAsync('once-period-submit');
        expect(submit.mock.calls[0]?.[1]).toMatchObject({ trigger: { kind: 'schedule', schedule }, inputs: { period } });
    });
    it('names steps it cannot write, says their condition, and saves them as they are', async () => {
        const { readTriggerThen, readScheduleWhen } = await import('./sessionTriggerForm');
        const { workflowBlockReferenceLabel } = await import('@/sync/domains/workflows/workflowBlockLabel');
        const literal = (value: string) => ({ kind: 'literal' as const, value });
        const target = { kind: 'inline' as const, definition: WorkflowDefinitionV1Schema.parse({ version: 1, defaults: {}, inputs: [], blocks: [{
            kind: 'action', id: 'send', actionId: 'session.message.send', input: { sessionId: literal('s1'), message: literal('Ship it') },
            onlyWhen: { kind: 'compare', left: literal('a'), operator: 'eq', right: literal('b') },
        }] }) };
        const submit = vi.fn<ExistingTriggerSubmit>(async () => {});
        const openSteps = vi.fn();
        const screen = await renderScreen(<TriggerPopover testID="kept" anchorRef={React.createRef()} onRequestClose={vi.fn()}
            whenKinds={['schedule']} sessionId={null} workflowOptions={[]} onSubmit={submit} onSaveAsWorkflow={openSteps}
            initial={{ when: readScheduleWhen({ kind: 'cron', scheduleExpr: '0 9 * * *', everyMs: null, timezone: 'UTC' }), enabled: true, then: readTriggerThen(target) }} />);
        const then = screen.findByTestId('kept-then')?.props.accessibilityLabel;
        expect(then).toContain(workflowBlockReferenceLabel(target.definition.blocks[0]!));
        expect(then).toContain('workflows.page.inspector.onlyWhenSentence');
        expect(then).not.toContain('common.choose');
        await screen.pressByTestIdAsync('kept-submit');
        expect(submit.mock.calls[0]?.[1].target).toEqual(target);
        await screen.pressByTestIdAsync('kept-save-as-workflow');
        expect(openSteps).toHaveBeenCalledWith(target);
        await screen.unmount();
    });
    it('names the month the next date uses, and lets a person fix one', async () => {
        const { t } = await import('@/text');
        const { readScheduleWhen } = await import('./sessionTriggerForm');
        const next = [Date.UTC(2027, 0, 1, 0, 30), Date.UTC(2027, 2, 1, 8)];
        home.answer(serverId, 'POST /v3/automations/query', { body: { status: 'ready', nextRunAt: next[1] } });
        const definition = WorkflowDefinitionV1Schema.parse({ version: 1, defaults: {},
            inputs: [{ name: 'period', valueType: 'json', required: true, defaultFrom: { kind: 'previous_calendar_month', timeZone: 'America/Los_Angeles' } }],
            blocks: [{ kind: 'step', id: 'report', document: { text: 'Write the report', references: [], attachments: [] }, input: [], result: { kind: 'text' } }] });
        const submit = vi.fn<ExistingTriggerSubmit>(async () => {});
        const screen = await renderScreen(<TriggerPopover testID="monthly-period" anchorRef={React.createRef()} onRequestClose={vi.fn()}
            whenKinds={['schedule']} sessionId={null} workflowOptions={[]} onSubmit={submit} savedNextRunAt={next[0]}
            initial={{ when: readScheduleWhen({ kind: 'cron', scheduleExpr: '30 1 * * 5', everyMs: null, timezone: 'Europe/Amsterdam' }), enabled: true,
                then: { kind: 'kept', target: { kind: 'inline', definition }, inputs: {} } }} />);
        await vi.waitFor(() => expect(monthField(screen).props.value).toBe('previous-month'));
        const said = () => screen.findAllByType(FieldItem).find(item => item.props.label === 'Period')?.props.supportingText;
        // It is already the new year in the schedule's zone, not yet in the Workflow's own.
        expect(said()).toBe(t('workflows.inputs.usesMonth', { month: 'December 2026' }));
        await screen.pressByTestIdAsync('monthly-period-repeat:daily');
        await vi.waitFor(() => expect(said()).toBe(t('workflows.inputs.usesMonth', { month: 'February 2027' })));
        await screen.pressByTestIdAsync('monthly-period-submit');
        expect(submit.mock.calls[0]?.[1].inputs ?? {}).toEqual({});
        const fixed = lastMonth(Date.now());
        await act(async () => { monthField(screen).props.onChange(JSON.stringify(fixed)); });
        expect(said()).toBeUndefined();
        await screen.pressByTestIdAsync('monthly-period-submit');
        expect(submit.mock.calls[1]?.[1]).toMatchObject({ inputs: { period: fixed } });
        await screen.unmount();
    });
    it.each(['found', 'refused'] as const)('names the preset another member’s computer manages when the schedule is refused (%s)', async answer => {
        const { createPlainManagedMachinePresetFixture } = await import('@/dev/testkit/fixtures/machineProvisionerFixtures');
        const homeId = 'srv_team_cloud';
        serverId = await home.addHome({ name: 'Team Home', serverUrl: `https://team-cloud-${crypto.randomUUID()}.test`, accountId: 'account-a', serverIdentityId: homeId, currentAccount: true });
        home.answer(serverId, '/v1/auth/ping', { body: { ok: true } });
        home.answer(serverId, '/v1/account/encryption/currentness', { body: createPlainAccountEncryptionCurrentnessFixture() });
        const preset = createPlainManagedMachinePresetFixture({ id: 'cloud', homeId, revision: 1, name: 'Team cloud', owner: { kind: 'account', accountId: 'account-a' },
            launch: { provider: { pluginId: 'custom.compute', localId: 'vm' }, schemaVersion: 1, name: 'Team cloud', choices: {} } });
        home.answer(serverId, 'POST /v1/machines/presets/get', { body: answer === 'found' ? { kind: 'found', preset } : { kind: 'refused', code: 'permission_denied' } });
        const { WorkflowActionError } = await import('@/sync/domains/workflows/workflowActionError');
        const rawCode = 'placement_preset_managed_by_other_member';
        const submit = vi.fn<ExistingTriggerSubmit>(async () => { throw new WorkflowActionError({ message: rawCode, rawCode }); });
        const screen = await renderScreen(<TriggerPopover testID="team-cloud" anchorRef={React.createRef()} serverId={serverId}
            onRequestClose={vi.fn()} whenKinds={['schedule']} sessionId={null} showThen={false}
            sessionPlacement={{ kind: 'preset', homeId, presetId: 'cloud' }}
            initial={{ when: { kind: 'schedule', schedule: { repeat: 'daily', hour: 9, minute: 0, day: 1 },
                expression: '0 9 * * *', timezone: 'Pacific/Honolulu' }, enabled: true,
                then: { kind: 'runWorkflow', ref: null, inputs: {} } }} workflowOptions={[]} onSubmit={submit} />);
        expect(home.requestsFor('/v1/machines/presets/get')).toHaveLength(0);
        await screen.pressByTestIdAsync('team-cloud-submit');
        await waitForHomeGovernance(() => expect(home.requestsFor('/v1/machines/presets/get')).toHaveLength(1));
        const { t } = await import('@/text');
        await waitForHomeGovernance(() => expect(screen.findByTestId('team-cloud-failure')?.props.children).toContain(answer === 'found'
            ? t('workflows.triggers.custody.refusals.presetManagedByOtherMemberNamed', { preset: 'Team cloud' })
            : t('workflows.triggers.custody.refusals.presetManagedByOtherMember')));
    });
    it('reports no past At once "Or after" decides a spent one-time trigger’s new time (R13 M12)', async () => {
        const { FieldValueItem } = await import('@/components/ui/forms/FieldValueItem');
        const { readScheduleWhen } = await import('./sessionTriggerForm');
        const spentAt = Date.now() - 86_400_000;
        const screen = await renderScreen(<TriggerPopover testID="spent-once" anchorRef={React.createRef()}
            onRequestClose={vi.fn()} whenKinds={['schedule']} sessionId={null} showThen={false}
            initial={{ when: readScheduleWhen({ kind: 'once', scheduledAt: spentAt }), enabled: true,
                then: { kind: 'runWorkflow', ref: null, inputs: {} } }} workflowOptions={[]} onSubmit={vi.fn()} />);
        // The saved occurrence is past and untouched: no error at rest.
        expect(screen.findByTestId('spent-once-once-past-instant')).toBeNull();
        await act(async () => {
            screen.findAllByType(FieldValueItem).find(row => row.props.testID === 'spent-once-relative')!.props.onCommit('in 2 h');
        });
        // "Or after" now decides the time; the At the person left alone is moot, not wrong.
        expect(screen.findByTestId('spent-once-once-past-instant')).toBeNull();
        await screen.unmount();
    });
    it('edits and submits the same schedule through mounted agent commands and UI, retaining it after a failed save', async () => {
        const { renderMountedCurrentUiContext } = await import('@/dev/testkit/harness/mountedCurrentUiContext');
        const { readCurrentUiContextActionReader } = await import('@/components/appShell/currentUiContext/currentUiContextActionRuntime');
        const { createDefaultActionExecutor } = await import('@/sync/ops/actions/defaultActionExecutor');
        const { ACTION_ID_FAMILIES_V1 } = await import('@happier-dev/protocol/actions/actionIds');
        const { FieldValueItem } = await import('@/components/ui/forms/FieldValueItem');
        const { SegmentedChoiceItem } = await import('@/components/ui/lists/SegmentedChoiceItem');
        const submit = vi.fn<ExistingTriggerSubmit>().mockRejectedValueOnce(new Error('Save unavailable')).mockResolvedValue(undefined);
        const close = vi.fn();
        const screen = await renderMountedCurrentUiContext(<TriggerPopover testID="coach-trigger" currentUiContextCommandScope="coach-trigger" anchorRef={React.createRef()}
            onRequestClose={close} whenKinds={['schedule']} sessionId={null} showThen={false} initial={null}
            workflowOptions={[]} onSubmit={submit} />);
        const executor = createDefaultActionExecutor();
        const commands = () => readCurrentUiContextActionReader({ surface: 'agent' })!.readCurrentUiContext()!.commands;
        const invoke = async (suffix: string, input?: import('@happier-dev/protocol/plugins/ui').PluginUiJsonValueV1) => {
            const command = commands().find(row => row.description?.includes(`coach-trigger.${suffix}`));
            expect(command).toBeDefined();
            await act(async () => {
                expect(await executor.execute(ACTION_ID_FAMILIES_V1.current_ui_context[1], { commandId: command!.id,
                    ...(input === undefined ? {} : { input }) }, { surface: 'agent' })).toMatchObject({ ok: true });
            });
        };
        await invoke('schedule.repeat', { value: 'weekly' });
        const day = commands().find(row => row.description?.includes('coach-trigger-day.select'));
        expect(day).toBeDefined();
        await act(async () => {
            expect(await executor.execute(ACTION_ID_FAMILIES_V1.current_ui_context[1],
                { commandId: day!.id, input: { id: '5' } }, { surface: 'agent' })).toMatchObject({ ok: true });
        });
        await invoke('schedule.at', { value: '18:35' });
        const clock = commands().find(row => row.description?.includes('coach-trigger.schedule.at'))!;
        await act(async () => {
            expect(await executor.execute(ACTION_ID_FAMILIES_V1.current_ui_context[1],
                { commandId: clock.id, input: { value: '25:99' } }, { surface: 'agent' })).toMatchObject({ ok: false });
        });
        expect(screen.findAllByType(FieldValueItem).find(row => row.props.testID === 'coach-trigger-at')?.props.value).toBe('18:35');
        await act(async () => screen.findAllByType(SegmentedChoiceItem).find(row => row.props.testIDPrefix === 'coach-trigger-repeat')!
            .props.onChange('weekdays'));
        await invoke('submit');
        expect(submit.mock.calls[0]?.[1].trigger).toMatchObject({ kind: 'schedule', schedule: { scheduleExpr: '35 18 * * 1-5' } });
        expect(submit.mock.calls[0]?.[2]).toMatchObject({ surface: 'agent' });
        expect(close).not.toHaveBeenCalled();
        await screen.pressByTestIdAsync('coach-trigger-submit');
        expect(submit.mock.calls[1]?.[1].trigger).toEqual(submit.mock.calls[0]?.[1].trigger);
        expect(submit.mock.calls[1]?.[2]).toMatchObject({ surface: 'ui' });
        expect(close).toHaveBeenCalledOnce();
    });
    it.each(['account', 'attached'] as const)('authors a new Cron schedule in the %s trigger form', async surface => {
        const { FieldValueItem } = await import('@/components/ui/forms/FieldValueItem');
        const { WorkflowTriggerBlock } = await import('./WorkflowTriggerBlock');
        const { buildTriggerDefinition, createDefaultWhen } = await import('./sessionTriggerForm');
        const initial = createDefaultWhen('schedule');
        if (initial.kind !== 'schedule') throw new Error('Expected the schedule draft');
        const submit = vi.fn<ExistingTriggerSubmit>(async () => {});
        const expression = '15 8 1 * *';
        const baseline = { ...initial, timezone: 'Europe/Zurich' };
        let attached = buildTriggerDefinition({ when: baseline, enabled: true, sessionId: null });
        function AttachedTrigger() {
            const [when, setWhen] = React.useState<Parameters<typeof buildTriggerDefinition>[0]['when']>(baseline);
            return <WorkflowTriggerBlock testID="new-cron" title="Schedule" when={when} enabled incomplete={false}
                startOptions={[]} onSelectStart={() => {}} onRemove={() => {}} machineId={null} serverId={null}
                onChangeWhen={(next) => {
                    setWhen(next);
                    attached = buildTriggerDefinition({ when: next, enabled: true, sessionId: null });
                }} />;
        }
        const screen = await renderScreen(surface === 'attached' ? <AttachedTrigger />
            : <TriggerPopover testID="new-cron" anchorRef={React.createRef()} onRequestClose={() => {}}
                whenKinds={['schedule']} sessionId={null} showThen={false}
                initial={{ enabled: true, when: baseline, then: { kind: 'runWorkflow', ref: null, inputs: {} } }}
                workflowOptions={[]} onSubmit={submit} />);
        expect(screen.findHostByTestId('new-cron-repeat:custom')).not.toBeNull();
        await screen.pressByTestIdAsync('new-cron-repeat:custom');
        if (surface === 'attached') {
            const field = () => screen.findByProps({ accessibilityLabel: 'workflows.triggers.popover.expression' });
            await act(async () => field().props.onChangeText(expression));
            await act(async () => field().props.onBlur());
        } else {
            const field = screen.findAllByType(FieldValueItem).find(row => row.props.testID === 'new-cron-expression');
            expect(field).toBeDefined();
            await act(async () => field!.props.onCommit(expression));
            await screen.pressByTestIdAsync('new-cron-submit');
        }
        expect(surface === 'attached' ? attached : submit.mock.calls[0]?.[1].trigger).toMatchObject({
            kind: 'schedule', schedule: { kind: 'cron', scheduleExpr: expression, timezone: 'Europe/Zurich' },
        });
    });
    it.each(['account', 'attached'] as const)('keeps the edited weekday and time when the %s trigger switches to Cron and back', async surface => {
        const { WorkflowTriggerBlock } = await import('./WorkflowTriggerBlock');
        const { buildTriggerDefinition, readScheduleWhen } = await import('./sessionTriggerForm');
        const initial = readScheduleWhen({ kind: 'cron', scheduleExpr: '15 14 * * 1', everyMs: null, timezone: 'Europe/Zurich' });
        const submit = vi.fn<ExistingTriggerSubmit>(async () => {});
        let attached = buildTriggerDefinition({ when: initial, enabled: true, sessionId: null });
        function AttachedSchedule() {
            const [when, setWhen] = React.useState<Parameters<typeof buildTriggerDefinition>[0]['when']>(initial);
            return <WorkflowTriggerBlock testID="weekly-cron" title="Schedule" when={when} enabled incomplete={false}
                startOptions={[]} onSelectStart={() => {}} onRemove={() => {}} machineId={null} serverId={null}
                onChangeWhen={(next) => {
                    setWhen(next);
                    attached = buildTriggerDefinition({ when: next, enabled: true, sessionId: null });
                }} />;
        }
        const screen = await renderScreen(surface === 'attached' ? <AttachedSchedule />
            : <TriggerPopover testID="weekly-cron" anchorRef={React.createRef()} onRequestClose={() => {}}
                whenKinds={['schedule']} sessionId={null} showThen={false}
                initial={{ enabled: true, when: initial, then: { kind: 'runWorkflow', ref: null, inputs: {} } }}
                workflowOptions={[]} onSubmit={submit} />);
        const dayMenu = () => screen.findAllByType(DropdownMenu).find(node => node.props.testID === 'weekly-cron-day');
        expect(dayMenu()?.props.selectedId).toBe('1');
        await act(async () => { dayMenu()!.props.onOpenChange(true); });
        expect(dayMenu()?.props.items.some((item: { id: string }) => item.id === '4')).toBe(true);
        await act(async () => { dayMenu()!.props.onSelect('4'); });
        expect(dayMenu()?.props.selectedId).toBe('4');

        await screen.pressByTestIdAsync('weekly-cron-repeat:custom');
        await screen.pressByTestIdAsync('weekly-cron-repeat:weekly');
        expect(dayMenu()?.props.selectedId).toBe('4');
        if (surface === 'account') await screen.pressByTestIdAsync('weekly-cron-submit');
        expect(surface === 'attached' ? attached : submit.mock.calls[0]?.[1].trigger).toMatchObject({
            kind: 'schedule', schedule: { kind: 'cron', scheduleExpr: '15 14 * * 4', timezone: 'Europe/Zurich' },
        });
    });
    it.each(['account', 'attached'] as const)('makes a weekly schedule monthly in the %s editor, names its next dates and keeps time and weekday on the way back', async surface => {
        const { WorkflowTriggerBlock } = await import('./WorkflowTriggerBlock');
        const { buildTriggerDefinition, readScheduleWhen } = await import('./sessionTriggerForm');
        const { AutomationSchedulePreviewRequestSchema } = await import('@happier-dev/protocol/automations/automationSchedule');
        const dates = [Date.UTC(2027, 0, 29, 22, 45), Date.UTC(2027, 1, 26, 22, 45), Date.UTC(2027, 2, 26, 22, 45)];
        let olderHome = false;
        home.answer(serverId, 'POST /v3/automations/query', { select: raw => {
            const { proposedSchedule } = AutomationSchedulePreviewRequestSchema.parse(raw);
            if (proposedSchedule.kind === 'cron' && proposedSchedule.scheduleExpr === '45 7 * * 5L') olderHome = true;
            return { body: { status: 'ready', nextRunAt: dates[0], ...(olderHome ? {} : { nextRunAts: dates }) } };
        } });
        const initial = readScheduleWhen({ kind: 'cron', scheduleExpr: '45 7 * * 5', everyMs: null, timezone: 'Asia/Tokyo' });
        const submit = vi.fn<ExistingTriggerSubmit>(async () => {});
        let attached = buildTriggerDefinition({ when: initial, enabled: true, sessionId: null });
        function AttachedSchedule() {
            const [when, setWhen] = React.useState<Parameters<typeof buildTriggerDefinition>[0]['when']>(initial);
            return <WorkflowTriggerBlock testID="monthly" title="Schedule" when={when} enabled incomplete={false}
                startOptions={[]} onSelectStart={() => {}} onRemove={() => {}} machineId={null} serverId={null}
                onChangeWhen={(next) => {
                    setWhen(next);
                    attached = buildTriggerDefinition({ when: next, enabled: true, sessionId: null });
                }} />;
        }
        const screen = await renderScreen(surface === 'attached' ? <AttachedSchedule />
            : <TriggerPopover testID="monthly" anchorRef={React.createRef()} onRequestClose={() => {}}
                whenKinds={['schedule']} sessionId={null} showThen={false}
                initial={{ enabled: true, when: initial, then: { kind: 'runWorkflow', ref: null, inputs: {} } }}
                workflowOptions={[]} onSubmit={submit} />);
        const dayMenu = () => screen.findAllByType(DropdownMenu).find(node => node.props.testID === 'monthly-day');
        expect(screen.getTextContent()).not.toContain('workflows.triggers.popover.nextDates');

        await screen.pressByTestIdAsync('monthly-repeat:monthlyWeekday');
        expect(dayMenu()?.props.selectedId).toBe('first:5');
        // The days are the schedule's own: 22:45 UTC is already the next morning in Tokyo.
        await vi.waitFor(() => expect(screen.getTextContent()).toMatch(/Jan\s30.*Feb\s27.*Mar\s27/u));
        await act(async () => { dayMenu()!.props.onSelect('last:5'); });
        // A Home that only knows the first occurrence gives one date.
        await vi.waitFor(() => {
            expect(screen.getTextContent()).toMatch(/Jan\s30/u);
            expect(screen.getTextContent()).not.toMatch(/Feb\s27/u);
        });

        await screen.pressByTestIdAsync('monthly-repeat:weekly');
        expect(dayMenu()?.props.selectedId).toBe('5');
        expect(screen.getTextContent()).not.toContain('workflows.triggers.popover.nextDates');
        expect(attached).not.toHaveProperty('overlapPolicy');
        await screen.pressByTestIdAsync('monthly-repeat:monthlyWeekday');
        if (surface === 'account') await screen.pressByTestIdAsync('monthly-submit');
        expect(surface === 'attached' ? attached : submit.mock.calls[0]?.[1].trigger).toMatchObject({
            kind: 'schedule', overlapPolicy: 'queue_all', schedule: { kind: 'cron', scheduleExpr: '45 7 * * 5#1', timezone: 'Asia/Tokyo' },
        });
    });

    it.each(['account', 'attached'] as const)('hides the irrelevant interval time zone in the %s editor', async surface => {
        const { WorkflowTriggerBlock } = await import('./WorkflowTriggerBlock');
        const when = { kind: 'schedule' as const, schedule: null, expression: '', timezone: 'Europe/Paris', everyMs: 3600000 };
        const screen = await renderScreen(surface === 'attached'
            ? <WorkflowTriggerBlock testID="interval-zone" title="Schedule" when={when} enabled incomplete={false}
                startOptions={[]} onSelectStart={() => {}} onRemove={() => {}} machineId={null} serverId={null} onChangeWhen={() => {}} />
            : <TriggerPopover testID="interval-zone" anchorRef={React.createRef()} onRequestClose={() => {}}
                whenKinds={['schedule']} sessionId={null} showThen={false}
                initial={{ enabled: true, when, then: { kind: 'runWorkflow', ref: null, inputs: {} } }}
                workflowOptions={[]} onSubmit={vi.fn<ExistingTriggerSubmit>(async () => {})} />);
        expect(screen.findAllByType(DropdownMenu).find(node => node.props.testID === 'interval-zone-timezone')).toBeUndefined();
        expect(screen.getTextContent()).not.toContain('workflows.triggers.popover.timezone');
    });

    it('sets an interval in minutes, hours or days and rejects a value above the stored schedule limit', async () => {
        const { FieldValueItem } = await import('@/components/ui/forms/FieldValueItem');
        const { createDefaultWhen } = await import('./sessionTriggerForm');
        const submit = vi.fn<ExistingTriggerSubmit>(async () => {});
        const screen = await renderScreen(<TriggerPopover testID="new-interval" anchorRef={React.createRef()}
            onRequestClose={() => {}} whenKinds={['schedule']} sessionId={null} showThen={false}
            initial={{ enabled: true, when: createDefaultWhen('schedule'), then: { kind: 'runWorkflow', ref: null, inputs: {} } }}
            workflowOptions={[]} onSubmit={submit} />);

        expect(screen.findHostByTestId('new-interval-repeat:interval')).not.toBeNull();
        await screen.pressByTestIdAsync('new-interval-repeat:interval');
        const period = () => screen.findAllByType(FieldValueItem).find(row => row.props.testID === 'new-interval-period');
        const unit = () => screen.findAllByType(FieldSelect).find(row => row.props.testID === 'new-interval-unit');
        expect(period()?.props.value).toBe('1');
        expect(unit()?.props.selectedId).toBe('hours');
        expect(unit()?.props.items.map((row: { id: string }) => row.id)).toEqual(['minutes', 'hours', 'days']);
        await act(async () => { unit()!.props.onSelect('days'); });
        await act(async () => { period()!.props.onCommit('24'); });
        expect(period()?.props.value).toBe('24');
        await act(async () => { expect(period()!.props.onCommit('25')).toBe('24'); });
        await screen.pressByTestIdAsync('new-interval-submit');
        expect(submit.mock.calls[0]?.[1].trigger).toMatchObject({
            kind: 'schedule', schedule: { kind: 'interval', everyMs: 2_073_600_000, scheduleExpr: null },
        });
    });

    it.each(['expression', 'interval'] as const)('edits a retained %s schedule through its mounted control', async kind => {
        const { renderMountedCurrentUiContext } = await import('@/dev/testkit/harness/mountedCurrentUiContext');
        const { readCurrentUiContextActionReader } = await import('@/components/appShell/currentUiContext/currentUiContextActionRuntime');
        const { createDefaultActionExecutor } = await import('@/sync/ops/actions/defaultActionExecutor');
        const { ACTION_ID_FAMILIES_V1 } = await import('@happier-dev/protocol/actions/actionIds');
        const submit = vi.fn<ExistingTriggerSubmit>(async () => {});
        const screen = await renderMountedCurrentUiContext(<TriggerPopover testID="retained-schedule" currentUiContextCommandScope="retained-schedule" anchorRef={React.createRef()}
            onRequestClose={vi.fn()} whenKinds={['schedule']} sessionId={null} showThen={false}
            initial={{ enabled: true, then: { kind: 'sendPrompt', prompt: '' }, when: { kind: 'schedule', schedule: null,
                expression: kind === 'expression' ? '0 8 1 * *' : '', timezone: 'UTC', ...(kind === 'interval' ? { everyMs: 3600000 } : {}) } }}
            workflowOptions={[]} onSubmit={submit} />);
        const command = readCurrentUiContextActionReader({ surface: 'agent' })!.readCurrentUiContext()!.commands
            .find(row => row.description?.includes(`retained-schedule.schedule.${kind === 'expression' ? 'expression' : 'repeat'}`));
        expect(command).toBeDefined();
        await act(async () => {
            expect(await createDefaultActionExecutor().execute(ACTION_ID_FAMILIES_V1.current_ui_context[1], {
                commandId: command!.id, input: { value: kind === 'expression' ? '15 8 1 * *' : 'weekdays' },
            }, { surface: 'agent' })).toMatchObject({ ok: true });
        });
        await screen.pressByTestIdAsync('retained-schedule-submit');
        expect(submit.mock.calls[0]?.[1].trigger).toMatchObject({ kind: 'schedule', schedule: {
            scheduleExpr: kind === 'expression' ? '15 8 1 * *' : '0 9 * * 1-5', everyMs: null,
        } });
    });
    it.each(['add', 'edit'] as const)('discloses retained requester sign-in before shared trigger %s', async (operation) => {
        const { createDefaultWhen } = await import('./sessionTriggerForm');
        const access = { custodian: { accountId: 'machine-owner', displayName: 'Machine owner' },
            role: 'use' as const, resourceMode: 'plain' as const, accessState: 'ready' as const };
        const machine = createMachineFixture({ access });
        getStorage().setState({ machines: { [machine.id]: machine } });
        const submit = vi.fn<ExistingTriggerSubmit>(async () => {});
        const screen = await renderScreen(<TriggerPopover testID="shared-trigger" anchorRef={React.createRef()}
            onRequestClose={vi.fn()} whenKinds={['schedule']} sessionId={null} machineId={machine.id} serverId={serverId}
            showThen={false} initial={operation === 'add' ? null : {
                when: createDefaultWhen('schedule'), enabled: true, then: { kind: 'runWorkflow', ref: 'workflow-1', inputs: {} },
            }} workflowOptions={[]} onSubmit={submit} />);
        expect(screen.getTextContent()).toContain('machineRequester.fullSignIn(machine=tester.local,retention=trigger)');
        expect(screen.getTextContent()).toContain('machineRequester.osVisibility(owner=Machine owner,machine=tester.local)');
        expect(submit).not.toHaveBeenCalled();
    });
    it.each(['account', 'session', 'workflow'] as const)('keeps observation-only source setup scoped to %s enrollment', async (host) => {
        const { AutomationTriggerDefinitionInputSchema } = await import('@happier-dev/protocol/automations/automationTriggerDefinition');
        const value = AutomationTriggerDefinitionInputSchema.parse({ kind: 'pluginEvent', enabled: true,
            eventRef: { pluginId: 'acme.monitor', localId: 'issue-transition' }, sourceInstanceId: 'project:42',
            sourceContractVersion: 1, sourceConfig: {}, displayLabel: 'Production issues', filter: null,
            maximumObservationAgeMs: null, observationTransport: { kind: 'checkpointedPull', watcherMaterializationRef: {
                machineId: 'observer-machine', pluginId: 'acme.monitor', materializationId: 'monitor-1',
            } } });
        if (value.kind !== 'pluginEvent' || !('sourceInstanceId' in value)) throw new Error('Expected configured source');
        const submit = vi.fn<ExistingTriggerSubmit>(async () => {});
        const screen = await renderScreen(<TriggerPopover testID="observe-source" anchorRef={React.createRef()}
            onRequestClose={vi.fn()} whenKinds={['pluginEvent']} sessionId={host === 'session' ? 'session-1' : null}
            showThen={host !== 'workflow'} hostComplete={false}
            initialWhen={{ kind: 'pluginEvent', value, observationOnly: { kind: 'observationOnly' } }} initial={null}
            workflowOptions={[]} onSubmit={submit} />);
        expect(screen.findByTestId('observe-source-then') === null).toBe(host !== 'session');
        expect(screen.findByTestId('observe-source-submit')?.props.disabled).toBe(host !== 'account');
        if (host !== 'account') return;
        await screen.pressByTestIdAsync('observe-source-submit');
        expect(submit.mock.calls[0]?.[1]).toEqual({ trigger: value, target: null, inputs: {},
            observationOnly: { kind: 'observationOnly' } });
    });

    it('submits a new Account prompt with its selected Agent through the shared form', async () => {
        const { validateWorkflowDefinition } = await import('@happier-dev/protocol/workflows/workflowValidationV1');
        const { createDefaultWhen } = await import('./sessionTriggerForm');
        const { resolveWorkflowStepSelectionV1 } = await import('@happier-dev/protocol/workflows/workflowStepSelectionV1');
        const agentTarget = { kind: 'agent' as const, identity: { pluginId: 'acme.agents', localId: 'reviewer' } };
        const connectedServices = { v: 2 as const, bindingsByServiceId: {
            'acme.accounts/reviewer': { source: 'connected' as const, selection: 'profile' as const, profileId: 'reviewer-account' },
        } };
        const submit = vi.fn<ExistingTriggerSubmit>(async () => {});
        const screen = await renderScreen(<TriggerPopover testID="account-prompt" anchorRef={React.createRef()}
            onRequestClose={vi.fn()} whenKinds={['schedule']} sessionId={null}
            initial={{ when: createDefaultWhen('schedule'), enabled: true,
                then: { kind: 'sendPrompt', prompt: 'Review overnight changes', selection: { agentTarget, connectedServices } } }}
            workflowOptions={[]} onSubmit={submit} />);
        // The shared form explains the unresolved Agent once (owner 2026-11-06),
        // while retaining the draft's Agent and Connected Account selections.
        expect(screen.findByTestId('account-prompt-agent-requires-agent')).toBeTruthy();
        expect(screen.findByTestId('account-prompt-submit')?.props.disabled).toBe(false);
        await screen.pressByTestIdAsync('account-prompt-submit');
        const target = submit.mock.calls[0]?.[1].target;
        if (target?.kind !== 'inline') throw new Error('expected an inline target');
        expect(validateWorkflowDefinition(target.definition).valid).toBe(true);
        expect(resolveWorkflowStepSelectionV1({ defaults: target.definition.defaults, purpose: 'authoring' }).selection.agentTarget)
            .toEqual(agentTarget);
        expect(resolveWorkflowStepSelectionV1({ defaults: target.definition.defaults, purpose: 'authoring' }).selection.connectedServices)
            .toEqual(connectedServices);
    });
    it('keeps a saved prompt Role when the contextual Agent becomes ready', async () => {
        const { PromptAgentRows } = await import('./TriggerPopover');
        const { createMachineReadBatchResponseFixture, createReadyMachineAgentInventoryFixture } = await import('@/dev/testkit/fixtures/machineFixtures');
        const { captureActiveServerAccountScopeLifetime } = await import('@/sync/domains/scope/activeServerAccountScope');
        const { refreshMachineAgents } = await import('@/agents/machineAgents/useMachineAgents');
        const machine = createMachineFixture({ id: 'role-trigger-machine', activeAt: Date.now(), storageMode: 'plain',
            access: createPlainMachineRowFixture({ id: 'role-trigger-machine', accountId: 'account-a' }).access });
        getStorage().setState({ machines: { [machine.id]: machine }, machineListByServerId: { [serverId]: [machine] } });
        publishMachineActivityForTest([machine]);
        const machineRow = createPlainMachineRowFixture({ id: machine.id, accountId: 'account-a' });
        home.answer(serverId, `/v1/machines/${machine.id}`, { body: { machine: machineRow } });
        home.answer(serverId, 'POST /v1/machines/read-batch', { select: async input => ({
            body: await createMachineReadBatchResponseFixture(input, id => id === machine.id ? machineRow : null).json(),
        }) });
        home.answer(serverId, '/v1/account/entity-rows/acp', { body: { status: 'absent' } });
        const inventory = createReadyMachineAgentInventoryFixture([{ agentId: 'claude', title: 'Claude Code' }]);
        machineRpc.mockImplementation(async (request) => {
            if (request.method === `${machine.id}:${RPC_METHODS.DAEMON_MERGED_CONTRIBUTION_REGISTRY_PROJECTION_DESCRIBE}`) {
                return { protocolVersion: 1, projection: inventory.projection };
            }
            if (request.method === `${machine.id}:${RPC_METHODS.CAPABILITIES_DETECT}`) return inventory.capabilities;
            if (request.method === `${machine.id}:${RPC_METHODS.DAEMON_AGENTS_INSTALL_LIST}`) return { jobs: [] };
            return { error: 'method_not_found' };
        });
        const definition = WorkflowDefinitionV1Schema.parse({ version: 1, defaults: { roleId: 'saved-reviewer' },
            blocks: [{ kind: 'step', id: 'review', document: { text: 'Review', references: [], attachments: [] },
                input: [], result: { kind: 'text' } }] });
        const pending = vi.fn();
        const retained = vi.fn();
        const shared = { machineId: machine.id, serverId, directory: '/repo' };
        await renderScreen(<>
            <PromptAgentRows {...shared} testID="new-prompt" then={{ kind: 'sendPrompt', prompt: 'Review' }} onChange={pending} />
            <PromptAgentRows {...shared} testID="saved-prompt"
                then={{ kind: 'sendPrompt', prompt: 'Review', sourceDefinition: definition }} onChange={retained} />
        </>);
        const accountLifetime = captureActiveServerAccountScopeLifetime();
        if (!accountLifetime) throw new Error('Expected the trigger Account scope');
        // The prompt observes readiness acquired by the normal Machine inventory owner.
        await act(async () => refreshMachineAgents({ serverId, machineId: machine.id, accountLifetime, agentId: 'claude' }));
        await waitForHomeGovernance(() => expect(pending).toHaveBeenCalledWith(expect.objectContaining({
            selection: expect.objectContaining({ agentTarget: expect.any(Object) }),
        })));
        expect(retained).not.toHaveBeenCalled();
    });

    it('shows two When choices side by side and switches with one press', async () => {
        const screen = await renderScreen(<TriggerPopover testID="when-choice" anchorRef={React.createRef()}
            onRequestClose={vi.fn()} whenKinds={['schedule', 'pluginEvent']} sessionId={null}
            initial={null} workflowOptions={[]} onSubmit={vi.fn<ExistingTriggerSubmit>(async () => {})} />);
        // Both choices are on screen before anything is opened (no two-option dropdown).
        expect(screen.findByTestId('when-choice-when:schedule')).not.toBeNull();
        await screen.pressByTestIdAsync('when-choice-when:pluginEvent');
        expect(screen.findByTestId('when-choice-configure-event')).not.toBeNull();
    });

    it('names the selected notification sender and clears the names for an unreadable connection', async () => {
        const { renderHook } = await import('@/dev/testkit');
        const { useNotifyMeChannelOptions } = await import('./useTriggerThenOptions');
        const { answerExternalActionAccountForHome } = await import('@/dev/testkit/harness/externalActionAccountHttpBoundary');
        const { createHydratedPlainMachineFixture } = await import('@/dev/testkit/fixtures/machineFixtures');
        const { resolveServerProfileScopeIdForIdentifier } = await import('@/sync/domains/server/serverProfiles');
        const { NotificationDestinationSelectionV1Schema } = await import('@happier-dev/channels-protocol/v1');
        const profile = await home.addHome({ name: 'Named channels', serverUrl: 'https://named-channels.test',
            accountId: 'account-a', currentAccount: true, serverIdentityId: 'srv_named-channels' });
        serverId = resolveServerProfileScopeIdForIdentifier(profile);
        publishAppliedActiveServerSnapshot(getActiveServerSnapshot());
        publishAppliedActiveServerRuntimeAvailability(true);
        const scope = { serverId, accountId: 'account-a' };
        getStorage().setState({ profileScope: scope, settingsScope: scope });
        home.answer(serverId, '/v1/auth/ping', { body: { ok: true } });
        const channel = { value: 'test.channel.read/alerts', label: 'Mail' };
        const boundary = await answerExternalActionAccountForHome(home, serverId, {
            machineId: 'notification-machine', actionId: 'action.options.resolve', tokenEpoch: 0,
            execute: () => ({ actionId: null, fieldPath: null,
                optionsSourceId: 'notifications.channels.available', options: [channel] }),
        });
        await publishMachineInventoryForTest(scope, [createHydratedPlainMachineFixture({
            id: boundary.machine.id, accountId: scope.accountId, machine: { activeAt: Date.now() },
        })]);
        home.answer(serverId, '/v1/machines', { body: [boundary.machine] });
        const { CHANNELS_PLUGIN_ID, CONVERSATION_MANAGEMENT_ACTION_DECLARATIONS_V1,
            CONVERSATION_MANAGEMENT_ACTION_IDS_V1 } = await import('@happier-dev/channels-protocol/v1');
        const { ACTION_INVOKE_ACTION_ID_V1 } = await import('@happier-dev/protocol/actions/actionIds');
        const { ActionInvokeInputSchema } = await import('@happier-dev/protocol/actions/actionInvokeInput');
        const { buildQualifiedPluginContributionKey } = await import('@happier-dev/protocol/plugins/contribution-identity');
        const { createPluginTestkit } = await import('@happier-dev/plugin-sdk/testing');
        const { CHANNELS_PLUGIN, PLUGIN_MANIFEST } = await import('../../../../../../packages/plugins/channels/src/manifest');
        const { CHANNEL_STATE_COLLECTION, CHANNEL_DELIVERIES_COLLECTION } =
            await import('../../../../../../packages/plugins/channels/src/collections');
        const { MemoryCollection } = await import('../../../../../../packages/plugins/channels/src/testkit/memoryCollection');
        const { createCurrentConversationConnectionFixture } =
            await import('../../../../../../packages/plugins/channels/src/testkit/currentConnectionFixture');
        type JsonValue = import('@happier-dev/plugin-sdk').JsonValue;
        const state = new MemoryCollection<Record<string, JsonValue>>();
        const deliveries = new MemoryCollection<Record<string, JsonValue>>();
        for (const [connectionId, label] of [['connection-1', 'Side Mail'], ['connection-2', 'Studio Mail']] as const) {
            await state.put(createCurrentConversationConnectionFixture({ connectionId, authority: {
                providerPluginId: 'test.channel.read', providerContributionSelection: { contributionId: 'fixture' },
                providerSetupInput: {}, credentialRef: null, providerConnectionKey: 'mailbox', providerConfig: {},
                routingIdentityKey: 'r'.repeat(43), integrationPrincipal: { id: 'principal-' + connectionId, label }, authorityEpoch: 1,
                transportOrigin: { serverIdentityId: 'srv_named-channels', materializationRef: {
                    pluginId: 'test.channel.read', machineId: boundary.machine.id, materializationId: 'test-provider',
                } },
            } }), { expectedRevision: 'absent' });
        }
        const storage = { account: { collection: ({ id }: { id: string }) => {
            if (id === CHANNEL_STATE_COLLECTION.id) return state;
            if (id === CHANNEL_DELIVERIES_COLLECTION.id) return deliveries;
            throw new Error('Unexpected Channels collection');
        } } } as unknown as import('@happier-dev/plugin-sdk').PluginServices['storage'];
        const kit = await createPluginTestkit({ manifest: PLUGIN_MANIFEST, module: CHANNELS_PLUGIN, services: { storage } });
        onTestFinished(() => kit.dispose());
        const identity = { pluginId: CHANNELS_PLUGIN_ID, localId: CONVERSATION_MANAGEMENT_ACTION_IDS_V1.connectionList };
        const machineId = boundary.machine.id;
        const sourceCustody = { kind: 'bundled_first_party' as const,
            packagedRuntime: { kind: 'cli_version_root' as const, versionRootId: 'channels-build' } };
        const executionOrigin = { serverIdentityId: 'srv_named-channels',
            sourceRef: { machineId, pluginId: CHANNELS_PLUGIN_ID, sourceCustody } };
        const installedPackagesById = { [CHANNELS_PLUGIN_ID]: {
            id: CHANNELS_PLUGIN_ID, displayName: 'Channels', version: '1.0.0', enabled: true,
            source: { kind: 'bundled' as const, locator: CHANNELS_PLUGIN_ID }, occurrenceId: 'channels-install',
            executionOrigin, sourceCustody, declaresContributionPoints: false,
        } };
        const projection = PluginProjectionV2Schema.parse({ v: 2, generation: 1, installedPackagesById,
            actionsById: { [buildQualifiedPluginContributionKey(identity)]: {
                id: identity.localId, pluginId: identity.pluginId, title: 'List connections',
                scopes: ['global'], surfaces: ['ui'], execution: { target: 'daemon' },
                dangerLevel: 'safe', readOnly: true, available: true, occurrenceId: 'channels-install', executionOrigin,
                authorization: { generation: { targetGeneration: 'channels-install', desiredGeneration: 'channels-install',
                    appliedGeneration: 'channels-install' }, resourceSelections: [], scopedGrants: [], serviceAvailability: [], operatingSystemAuthorization: [] },
            } } });
        const { publishCommittedAppShellPluginUiProjection } = await import('@/components/appShell/plugins/committedPluginUiProjection');
        const { unionPluginUiProjections } = await import('@/sync/domains/plugins/ui/projectionUnion');
        const { EMPTY_PLUGIN_UI_PROJECTION } = await import('@/sync/domains/plugins/ui/projection');
        const union = unionPluginUiProjections([{ machineId, serverId, serverIdentityId: 'srv_named-channels',
            selectableExecutionOrigins: [executionOrigin], phase: 'current', interactionEnabled: true,
            projection: { ...EMPTY_PLUGIN_UI_PROJECTION, generation: 1, actionsById: projection.actionsById, installedPackagesById } }],
        new Map([[CHANNELS_PLUGIN_ID, executionOrigin]]));
        onTestFinished(publishCommittedAppShellPluginUiProjection(() => union.pluginUiProjection));
        machineRpc.mockImplementation(request => {
            if (request.method === `${machineId}:${RPC_METHODS.DAEMON_PLUGIN_ACTION_SCHEMAS_READ}`) {
                const { inputSchema, resultSchema } = CONVERSATION_MANAGEMENT_ACTION_DECLARATIONS_V1.connectionList;
                return { ok: true, inputSchema, outputSchema: resultSchema };
            }
            if (request.method === `${machineId}:${RPC_METHODS.DAEMON_MERGED_CONTRIBUTION_REGISTRY_PROJECTION_DESCRIBE}`) {
                return { protocolVersion: 1, projection };
            }
            throw new Error('Unexpected Channels fixture RPC ' + request.method);
        });
        // Only the daemon transport is substituted. The reply is produced by the registered Channels Action.
        const connectionsRead = vi.fn(async (raw: unknown) => {
            const { action, input } = ActionInvokeInputSchema.parse(raw);
            expect(action).toEqual(identity);
            return kit.invokeAction(identity.localId, input as JsonValue, {
                surface: 'ui', requesterAccount: { accountId: scope.accountId, displayName: 'Morgan' },
            });
        });
        await answerExternalActionAccountForHome(home, serverId, {
            machineId, actionId: ACTION_INVOKE_ACTION_ID_V1, tokenEpoch: 0, requesterInvocation: 'optional',
            execute: (input, context) => connectionsRead(context.invocation?.selectedActionInput?.input ?? input),
        });
        const select = (connectionId: string) => NotificationDestinationSelectionV1Schema.parse({
            channelId: channel.value,
            destination: { connectionId, endpoint: { kind: 'direct', audience: 'direct', id: 'recipient' } },
        });
        const hook = await renderHook(selected => useNotifyMeChannelOptions(true, undefined, selected), {
            initialProps: select('connection-2'),
        });
        await waitForHomeGovernance(() => expect(hook.getCurrent().result).toMatchObject({
            kind: 'ready', options: [{ ...channel, accountName: 'Studio Mail', ownerName: 'Morgan' }],
        }));
        await hook.rerender(select('connection-3'));
        await waitForHomeGovernance(() => expect(connectionsRead).toHaveBeenLastCalledWith({
            action: identity, input: { connectionId: 'connection-3' }, expectedContributorOccurrenceId: 'channels-install',
        }));
        expect(hook.getCurrent().result).toStrictEqual({ kind: 'ready', options: [channel] });
    });

    it('shows a refused Send to read and retries without losing the Notify me draft', async () => {
        const { answerExternalActionAccountForHome } = await import('@/dev/testkit/harness/externalActionAccountHttpBoundary');
        const { publishMachineInventoryForTest } = await import('@/dev/testkit/harness/machinePresence');
        const { createHydratedPlainMachineFixture } = await import('@/dev/testkit/fixtures/machineFixtures');
        const { resolveServerProfileScopeIdForIdentifier } = await import('@/sync/domains/server/serverProfiles');
        const profileId = await home.addHome({ name: 'Notification channels', serverUrl: 'https://trigger-channels.test',
            accountId: 'account-a', currentAccount: true, serverIdentityId: 'srv_trigger-channels' });
        serverId = resolveServerProfileScopeIdForIdentifier(profileId);
        publishAppliedActiveServerSnapshot(getActiveServerSnapshot());
        publishAppliedActiveServerRuntimeAvailability(true);
        getStorage().setState({ profileScope: { serverId, accountId: 'account-a' }, settingsScope: { serverId, accountId: 'account-a' } });
        const availableChannel = { value: 'plugin/channel', label: 'Plugin channel' };
        let refused = true;
        const boundary = await answerExternalActionAccountForHome(home, serverId, {
            machineId: 'notification-machine', actionId: 'action.options.resolve', tokenEpoch: 0,
            execute: () => refused ? null : { actionId: null, fieldPath: null,
                optionsSourceId: 'notifications.channels.available', options: [availableChannel] },
            failure: result => result === null ? { errorCode: 'target_unavailable', error: 'target_unavailable',
                details: { code: 'target_unavailable', reason: 'action_unavailable' } } : null,
        });
        await publishMachineInventoryForTest({ serverId, accountId: 'account-a' }, [createHydratedPlainMachineFixture({
            id: boundary.machine.id, accountId: 'account-a', machine: { activeAt: Date.now() },
        })]);
        home.answer(serverId, '/v1/machines', { body: [boundary.machine] });

        const screen = await renderScreen(<TriggerPopover testID="notify-options" anchorRef={React.createRef()}
            onRequestClose={vi.fn()} whenKinds={['schedule']} sessionId={null}
            initial={{ when: { kind: 'schedule', expression: '54 * * * *', timezone: null,
                schedule: { repeat: 'hourly', hour: 9, minute: 54, day: 1 } }, enabled: true,
                then: { kind: 'notifyMe', title: '', message: 'Retain this reminder', channels: [] } }}
            workflowOptions={[]} onSubmit={vi.fn<ExistingTriggerSubmit>(async () => {})} />);
        await waitForHomeGovernance(() => expect(home.requestsFor('/v1/actions/action.options.resolve')).toHaveLength(1));
        await waitForHomeGovernance(() => expect(screen.getTextContent()).toContain('workflows.problem.preExecution.actionUnavailable'));
        // The failure names what failed (where to send it), and Send to stays in place with Retry under it (R13).
        expect(screen.findByTestId('notify-options-send-to')).not.toBeNull();
        expect(screen.getTextContent()).toContain('workflows.triggers.then.sendToFailed');
        expect(screen.getTextContent()).not.toContain('workflows.loadFailedTitle');
        expect(screen.getTextContent()).toContain('common.retry');
        refused = false;
        await screen.pressByTestIdAsync('notify-options-send-to-retry');
        await waitForHomeGovernance(() => expect(screen.findAllByType(DropdownMenu)
            .find(node => node.props.testID === 'notify-options-send-to')?.props.items)
            .toMatchObject([{ id: availableChannel.value, title: availableChannel.label }]));
        expect(screen.getTextContent()).not.toContain('workflows.problem.preExecution.actionUnavailable');
        expect(screen.findByProps({ accessibilityLabel: 'workflows.triggers.then.message', value: 'Retain this reminder' })).not.toBeNull();
    });

    it('offers Email and chat again by itself once one of your own computers is back', async () => {
        const { answerExternalActionAccountForHome } = await import('@/dev/testkit/harness/externalActionAccountHttpBoundary');
        const { publishMachineInventoryForTest } = await import('@/dev/testkit/harness/machinePresence');
        const { createHydratedPlainMachineFixture } = await import('@/dev/testkit/fixtures/machineFixtures');
        const { resolveServerProfileScopeIdForIdentifier } = await import('@/sync/domains/server/serverProfiles');
        const { applyAcknowledgedNotificationChannelCatalog } = await import('@/sync/store/settings/notificationChannelCatalogSnapshot');
        const profileId = await home.addHome({ name: 'Computer comes back', serverUrl: 'https://trigger-return.test',
            accountId: 'account-a', currentAccount: true, serverIdentityId: 'srv_trigger-return' });
        serverId = resolveServerProfileScopeIdForIdentifier(profileId);
        publishAppliedActiveServerSnapshot(getActiveServerSnapshot());
        publishAppliedActiveServerRuntimeAvailability(true);
        const scope = { serverId, accountId: 'account-a' };
        getStorage().setState({ profileScope: scope, settingsScope: scope });
        applyAcknowledgedNotificationChannelCatalog(scope, [], 1, true);
        const email = { value: 'example.mail/email', label: 'Email' };
        let answered = false;
        let release = () => {};
        const held = new Promise<void>(resolve => { release = resolve; });
        const boundary = await answerExternalActionAccountForHome(home, serverId, {
            machineId: 'own-machine', actionId: 'action.options.resolve', tokenEpoch: 0,
            execute: async () => {
                await held;
                answered = true;
                return { actionId: null, fieldPath: null, optionsSourceId: 'notifications.channels.available', options: [email] };
            },
        });
        const publish = async (own: boolean, shared: boolean) => await publishMachineInventoryForTest(scope, [
            createHydratedPlainMachineFixture({ id: 'own-machine', accountId: 'account-a',
                machine: { active: own, activeAt: own ? Date.now() : 1 } }),
            createHydratedPlainMachineFixture({ id: 'shared-machine', accountId: 'account-b',
                machine: { active: shared, activeAt: shared ? Date.now() : 1 } }),
        ]);
        await publish(false, false);
        home.answer(serverId, '/v1/machines', { body: [boundary.machine] });
        const screen = await renderScreen(<TriggerPopover testID="returning" anchorRef={React.createRef()}
            onRequestClose={vi.fn()} whenKinds={['schedule']} sessionId={null}
            initial={{ when: { kind: 'schedule', expression: '54 * * * *', timezone: null,
                schedule: { repeat: 'hourly', hour: 9, minute: 54, day: 1 } }, enabled: true,
                then: { kind: 'notifyMe', title: '', message: 'Reminder', channels: [] } }}
            workflowOptions={[]} onSubmit={vi.fn<ExistingTriggerSubmit>(async () => {})} />);
        const choices = () => (screen.findAllByType(DropdownMenu)
            .find(node => node.props.testID === 'returning-send-to')?.props.items ?? []).map((item: { id: string }) => item.id);
        const reads = () => home.requestsFor('/v1/actions/action.options.resolve').length;
        await waitForHomeGovernance(() => expect(choices()).toContain('needs-computer'));
        // Another person's shared computer cannot send for this Account, so nothing is read again.
        await act(async () => await publish(false, true));
        expect(reads()).toBe(0);
        await act(async () => await publish(true, true));
        await waitForHomeGovernance(() => expect(reads()).toBe(1));
        // The list never empties while the computer that came back is still answering.
        expect(choices()).toContain('needs-computer');
        release();
        await waitForHomeGovernance(() => expect(choices()).toEqual([email.value]));
        expect([answered, reads()]).toEqual([true, 1]);
    });

    it('hangs as a designed panel that stays inside the window, so its title and Done stay reachable (R13)', async () => {
        const { Popover } = await import('@/components/ui/popover');
        const screen = await renderScreen(<TriggerPopover testID="in-window" anchorRef={React.createRef()}
            onRequestClose={vi.fn()} whenKinds={['schedule']} sessionId={null} showThen={false}
            initial={{ when: { kind: 'schedule', expression: '0 9 * * *', timezone: null,
                schedule: { repeat: 'daily', hour: 9, minute: 0, day: 1 } }, enabled: true,
                then: { kind: 'runWorkflow', ref: null, inputs: {} } }} workflowOptions={[]} onSubmit={vi.fn<ExistingTriggerSubmit>(async () => {})} />);
        // The shared `shift` fit keeps a panel hung above its row from starting above the window even while its
        // size is out of date (Popover.shiftFit.test.tsx); the trigger popover is that kind of panel, wherever it opens.
        expect(screen.findAllByType(Popover).map(node => node.props.fit)).toEqual(['shift']);
        await screen.unmount();
    });
    it('edits an hourly schedule as Every hour at a minute, never as its cron, and writes the minute back', async () => {
        const onSubmit = vi.fn<ExistingTriggerSubmit>(async () => {});
        const screen = await renderScreen(<TriggerPopover testID="hourly" anchorRef={React.createRef()}
            onRequestClose={vi.fn()} whenKinds={['schedule', 'pluginEvent']} sessionId={null}
            initial={{ when: { kind: 'schedule', expression: '54 * * * *', timezone: null,
                schedule: { repeat: 'hourly', hour: 9, minute: 54, day: 1 } }, enabled: true,
                then: { kind: 'notifyMe', title: '', message: 'Hourly check', channels: [] } }}
            workflowOptions={[]} onSubmit={onSubmit} />);
        expect(screen.findAllByType(FieldSelect).find(row => row.props.testID === 'hourly-repeat')?.props.selectedId).toBe('hourly');
        expect(screen.findByTestId('hourly-expression')).toBeNull();
        await act(async () => screen.findByProps({ accessibilityLabel: 'workflows.triggers.popover.at', value: ':54' }).props.onChangeText(':15'));
        await act(async () => screen.findByProps({ accessibilityLabel: 'workflows.triggers.popover.at', value: ':15' }).props.onBlur());
        await screen.pressByTestIdAsync('hourly-submit');
        expect(onSubmit.mock.calls[0]?.[1].trigger).toMatchObject({ schedule: { kind: 'cron', scheduleExpr: '15 * * * *' } });
    });
    it.each(['account', 'attached', 'hosted'] as const)('handles the time zone of a recurring schedule in the %s editor', async surface => {
        const { WorkflowTriggerBlock } = await import('./WorkflowTriggerBlock');
        const { buildTriggerDefinition, readScheduleWhen } = await import('./sessionTriggerForm');
        const initial = readScheduleWhen({ kind: 'cron', scheduleExpr: '0 9 * * *', everyMs: null, timezone: 'America/Toronto' });
        const submit = vi.fn<ExistingTriggerSubmit>(async () => {});
        let attached = buildTriggerDefinition({ when: initial, enabled: true, sessionId: null });
        function AttachedSchedule() {
            const [when, setWhen] = React.useState<Parameters<typeof buildTriggerDefinition>[0]['when']>(initial);
            return <WorkflowTriggerBlock testID="schedule-zone" title="Schedule" when={when} enabled incomplete={false}
                startOptions={[]} onSelectStart={() => {}} onRemove={() => {}} machineId={null} serverId={null}
                onChangeWhen={(next) => {
                    setWhen(next);
                    attached = buildTriggerDefinition({ when: next, enabled: true, sessionId: null });
                }} />;
        }
        const screen = await renderScreen(surface === 'attached' ? <AttachedSchedule />
            : <TriggerPopover testID="schedule-zone" anchorRef={React.createRef()} onRequestClose={() => {}}
                whenKinds={['schedule']} sessionId={null} showThen={false}
                recurringScheduleTimezone={surface === 'hosted' ? 'UTC' : undefined}
                initial={{ enabled: true, when: initial, then: { kind: 'runWorkflow', ref: null, inputs: {} } }}
                workflowOptions={[]} onSubmit={submit} />);
        const zoneMenu = () => screen.findAllByType(DropdownMenu).find(node => node.props.testID === 'schedule-zone-timezone');
        if (surface === 'hosted') {
            expect(zoneMenu()).toBeUndefined();
        } else {
            expect(zoneMenu()?.props.selectedId).toBe('America/Toronto');
            await act(async () => { zoneMenu()!.props.onOpenChange(true); });
            expect(zoneMenu()?.props.items.some((item: { id: string }) => item.id === 'Europe/Paris')).toBe(true);
            await act(async () => { zoneMenu()!.props.onSelect('Europe/Paris'); });
        }
        if (surface !== 'attached') await screen.pressByTestIdAsync('schedule-zone-submit');
        expect(surface === 'attached' ? attached : submit.mock.calls[0]?.[1].trigger).toMatchObject({
            kind: 'schedule', schedule: { kind: 'cron', scheduleExpr: '0 9 * * *', timezone: surface === 'hosted' ? 'UTC' : 'Europe/Paris' },
        });
    });

    it.each(['after blur', 'without blur', 'with a refused draft'] as const)(
        'saves and reopens edited cron and zone (%s)', async interaction => {
            const { readScheduleWhen } = await import('./sessionTriggerForm');
            const zone = 'Pacific/Auckland';
            const expression = '*/2 * * * *';
            const initial = readScheduleWhen({ kind: 'cron', scheduleExpr: '0 9 * * *', everyMs: null, timezone: 'Europe/Amsterdam' });
            const submit = vi.fn<ExistingTriggerSubmit>(async () => {});
            const renderEditor = (when: typeof initial, key: string) => <TriggerPopover key={key} testID="cron-zone"
                anchorRef={React.createRef()} onRequestClose={() => {}} whenKinds={['schedule']} sessionId={null} showThen={false}
                initial={{ enabled: true, when, then: { kind: 'sendPrompt', prompt: '' } }}
                workflowOptions={[]} onSubmit={submit} />;
            const screen = await renderScreen(renderEditor(initial, 'first-open'));
            const cronField = () => screen.findAll(node => node.props.accessibilityLabel === 'workflows.triggers.popover.expression'
                && typeof node.props.onChangeText === 'function')[0]!;
            const zoneMenu = () => screen.findAllByType(DropdownMenu).find(node => node.props.testID === 'cron-zone-timezone')!;
            await screen.pressByTestIdAsync('cron-zone-repeat:custom');
            const text = interaction === 'with a refused draft' ? '' : expression;
            await act(async () => cronField().props.onChangeText(text));
            expect(cronField().props.value).toBe(text);
            if (interaction === 'after blur') await act(async () => cronField().props.onBlur());
            await act(async () => { zoneMenu().props.onOpenChange(true); });
            expect(zoneMenu().props.items).toContainEqual(expect.objectContaining({ id: zone }));
            await act(async () => { zoneMenu().props.onSelect(zone); });

            if (interaction === 'with a refused draft') {
                expect(cronField().props.value).toBe('');
                expect(screen.findByTestId('cron-zone-submit')?.props.disabled).toBe(true);
                await act(async () => cronField().props.onChangeText(expression));
                await act(async () => cronField().props.onBlur());
            }

            await screen.pressByTestIdAsync('cron-zone-submit');
            const saved = submit.mock.calls[0]?.[1].trigger;
            expect(saved).toMatchObject({ kind: 'schedule', schedule: { kind: 'cron', scheduleExpr: expression, timezone: zone } });
            if (saved?.kind !== 'schedule') throw new Error('Expected the saved schedule');
            await screen.update(renderEditor(readScheduleWhen(saved.schedule), 'reopened'));
            expect(cronField().props.value).toBe(expression);
            expect(zoneMenu().props.selectedId).toBe(zone);
        },
    );

    it.each(['attached', 'popover'] as const)('shows the cron field error and valid next occurrence on blur in the %s editor', async surface => {
        const { WorkflowTriggerBlock } = await import('./WorkflowTriggerBlock');
        const { AutomationSchedulePreviewRequestSchema, AutomationSchedulePreviewResultSchema } =
            await import('@happier-dev/protocol/automations/automationSchedule');
        const initial = { kind: 'schedule', schedule: null, expression: '0 9 * * 1-5', timezone: 'UTC' } as const;
        const checked: string[] = [];
        home.answer(serverId, 'POST /v3/automations/query', { select: raw => {
            const { proposedSchedule } = AutomationSchedulePreviewRequestSchema.parse(raw);
            if (proposedSchedule.kind !== 'cron') throw new Error('Expected a cron preview');
            checked.push(proposedSchedule.scheduleExpr);
            return { body: AutomationSchedulePreviewResultSchema.parse(proposedSchedule.scheduleExpr === 'broken-cron'
                ? { status: 'invalid_schedule' } : { status: 'ready', nextRunAt: Date.now() + 3_600_000 }) };
        } });
        function AttachedSchedule() {
            const [when, setWhen] = React.useState<React.ComponentProps<typeof WorkflowTriggerBlock>['when']>(initial);
            return <WorkflowTriggerBlock testID="cron-preview" title="Schedule" when={when} enabled incomplete={false}
                startOptions={[]} onSelectStart={() => {}} onRemove={() => {}} machineId={null} serverId={null}
                onChangeWhen={setWhen} />;
        }
        const screen = await renderScreen(surface === 'attached' ? <AttachedSchedule /> :
            <TriggerPopover testID="cron-preview" anchorRef={React.createRef()} onRequestClose={() => {}}
                whenKinds={['schedule']} sessionId={null} showThen={false}
                initial={{ enabled: true, when: initial, then: { kind: 'runWorkflow', ref: null, inputs: {} } }}
                workflowOptions={[]} onSubmit={vi.fn<ExistingTriggerSubmit>(async () => {})} />);
        const input = (value: string) => screen.findByProps({ accessibilityLabel: 'workflows.triggers.popover.expression', value });
        const isInvalid = (value: string) => screen.findAll(node => node.props.value === value
            && node.props.accessibilityLabel === 'workflows.triggers.popover.expression'
            && node.props['aria-invalid'] === true).length > 0;
        const invalid = 'workflows.triggers.popover.invalidSchedule';
        await act(async () => input(initial.expression).props.onChangeText('broken-cron'));
        expect(checked).not.toContain('broken-cron');
        expect(isInvalid('broken-cron')).toBe(false);
        await act(async () => input('broken-cron').props.onBlur());
        await waitForHomeGovernance(() => expect(checked).toContain('broken-cron'));
        await vi.waitFor(() => {
            expect(isInvalid('broken-cron')).toBe(true);
            expect(screen.getTextContent()).toContain(invalid);
        });
        await act(async () => input('broken-cron').props.onChangeText('0 10 * * 1-5'));
        await act(async () => input('0 10 * * 1-5').props.onBlur());
        await waitForHomeGovernance(() => expect(checked).toContain('0 10 * * 1-5'));
        expect(isInvalid('0 10 * * 1-5')).toBe(false);
        expect(screen.getTextContent()).not.toContain(invalid);
        await vi.waitFor(() => expect(screen.getTextContent()).toContain('workflows.triggers.popover.nextOccurrence'));
    });

    it.each([
        ['https://api.happier.dev', undefined, 'workflows.triggers.custody.refusals.scheduleNeedsEncryption'],
        ['https://api.happier.dev', { kind: 'preset', homeId: 'home', presetId: 'preset' }, 'workflows.problem.generic'],
        ['https://own-home.test', undefined, 'workflows.problem.generic'],
    ] as const)('says that a refused schedule needs encryption only on Happier Cloud and for a computer (%s, %o)', async (serverUrl, sessionPlacement, reason) => {
        const { WorkflowActionError } = await import('@/sync/domains/workflows/workflowActionError');
        const homeId = await home.addHome({ name: 'Schedule Home', serverUrl, accountId: 'account-a' });
        publishAppliedActiveServerSnapshot(getActiveServerSnapshot());
        home.answer(homeId, '/v1/account/encryption/currentness', { body: createPlainAccountEncryptionCurrentnessFixture() });
        getStorage().setState({ profileScope: { serverId: homeId, accountId: 'account-a' }, settingsScope: { serverId: homeId, accountId: 'account-a' } });
        const { captureActiveServerAccountScopeLifetime } = await import('@/sync/domains/scope/activeServerAccountScope');
        const screen = await renderScreen(<TriggerPopover testID="refused-schedule" anchorRef={React.createRef()}
            accountLifetime={captureActiveServerAccountScopeLifetime()}
            onRequestClose={vi.fn()} whenKinds={['schedule']} sessionId={null} serverId={homeId} sessionPlacement={sessionPlacement}
            initial={{ when: { kind: 'schedule', expression: '0 9 * * *', timezone: null,
                schedule: { repeat: 'daily', hour: 9, minute: 0, day: 1 } }, enabled: true,
                then: { kind: 'notifyMe', title: '', message: 'Release reminder', channels: [] } }}
            workflowOptions={[]} onSubmit={vi.fn<ExistingTriggerSubmit>().mockRejectedValue(
                new WorkflowActionError({ message: 'refused', rawCode: 'broker_operation_unavailable' }))} />);
        await screen.pressByTestIdAsync('refused-schedule-submit');
        await waitForHomeGovernance(() => expect(screen.getTextContent()).toContain(reason));
    });

    it('says to choose a future time when the Home refuses a saved Workflow trigger', async () => {
        const { normalizeWorkflowActionThrownError } = await import('@happier-dev/protocol/actions/executor/workflowAccountActions');
        const { AutomationApiError } = await import('@/sync/api/automations/automationApiError');
        const { WorkflowActionError } = await import('@/sync/domains/workflows/workflowActionError');
        const { readScheduleWhen } = await import('./sessionTriggerForm');
        const onRequestClose = vi.fn();
        const screen = await renderScreen(<TriggerPopover testID="saved-once" anchorRef={React.createRef()}
            onRequestClose={onRequestClose} whenKinds={['schedule']} sessionId={null} showThen={false}
            initial={{ when: readScheduleWhen({ kind: 'once', scheduledAt: Date.now() + 60_000 }), enabled: true,
                then: { kind: 'runWorkflow', ref: null, inputs: {} } }}
            workflowOptions={[]} onDelete={vi.fn(async () => {})} onSubmit={async () => {
                // The selected time passes at the Home after the App sends Save.
                const failure = normalizeWorkflowActionThrownError(new AutomationApiError({
                    status: 400, code: 'automation_once_time_in_past',
                }));
                throw new WorkflowActionError({ message: failure.error, rawCode: failure.errorCode, failure });
            }} />);
        await screen.pressByTestIdAsync('saved-once-submit');
        await waitForHomeGovernance(() => {
            expect(screen.getTextContent()).toContain('Choose a time in the future.');
            expect(screen.getTextContent()).not.toContain('workflows.readState.storageBody');
        });
        expect(onRequestClose).not.toHaveBeenCalled();
    });

    it('stops promising the saved occurrence when the schedule draft changes', async () => {
        const screen = await renderScreen(<TriggerPopover testID="schedule-preview" anchorRef={React.createRef()}
            onRequestClose={vi.fn()} whenKinds={['schedule', 'pluginEvent']} sessionId={null}
            initial={{ when: { kind: 'schedule', expression: '0 9 * * *', timezone: null,
                schedule: { repeat: 'daily', hour: 9, minute: 0, day: 1 } }, enabled: true,
                then: { kind: 'notifyMe', title: '', message: 'Release reminder', channels: [] } }}
            {...{ savedNextRunAt: Date.now() + 3_600_000 }}
            workflowOptions={[]} onSubmit={vi.fn<ExistingTriggerSubmit>(async () => {})} />);
        expect(screen.getTextContent()).toContain('workflows.triggers.popover.nextOccurrence');
        await act(async () => screen.findByProps({ accessibilityLabel: 'workflows.triggers.popover.at', value: '09:00' }).props.onChangeText('10:00'));
        await act(async () => screen.findByProps({ accessibilityLabel: 'workflows.triggers.popover.at', value: '10:00' }).props.onBlur());
        expect(screen.getTextContent()).not.toContain('workflows.triggers.popover.nextOccurrence');
    });

    it('checks a saved CI trigger once on the Machine that watches it and says what came of it', async () => {
        const { answerExternalActionAccountForHome } = await import('@/dev/testkit/harness/externalActionAccountHttpBoundary');
        const { publishMachineInventoryForTest } = await import('@/dev/testkit/harness/machinePresence');
        const { createHydratedPlainMachineFixture } = await import('@/dev/testkit/fixtures/machineFixtures');
        const { resolveServerProfileScopeIdForIdentifier } = await import('@/sync/domains/server/serverProfiles');
        const { captureActiveServerAccountScopeLifetime } = await import('@/sync/domains/scope/activeServerAccountScope');
        const { AutomationDefinitionDetailSchema } = await import('@happier-dev/protocol/automations/automationApiV3');
        const { AutomationSourceSelectorIdV1Schema } = await import('@happier-dev/protocol/automations/automationEventJsonBoundsV1');
        const { AutomationTriggerIdSchema } = await import('@happier-dev/protocol/automations/automationTriggerIdentity');
        const { sealAutomationTriggerDefinitionStoredEnvelopeV1 } = await import('@happier-dev/protocol/automations/automationTriggerDefinitionStoredContent');
        const { createEmptyAccountBootstrapHttpResponse } = await import('@/dev/testkit/fixtures/accountBootstrapHttpBoundary');
        const { restoreServerAccountForTest } = await import('@/dev/testkit/harness/serverAccountConnectionHarness');
        const { createAccountTokenForTests } = await import('@/dev/testkit/harness/homeGovernanceHarness');
        const profileId = await home.addHome({ name: 'CI trigger', serverUrl: 'https://trigger-ci.test',
            accountId: 'account-a', currentAccount: true, serverIdentityId: 'srv_trigger-ci' });
        serverId = resolveServerProfileScopeIdForIdentifier(profileId);
        publishAppliedActiveServerSnapshot(getActiveServerSnapshot());
        publishAppliedActiveServerRuntimeAvailability(true);
        getStorage().setState({ profileScope: { serverId, accountId: 'account-a' }, settingsScope: { serverId, accountId: 'account-a' } });
        home.answer(serverId, '/v1/account/encryption/currentness', { body: createPlainAccountEncryptionCurrentnessFixture() });

        const connection = await restoreServerAccountForTest({ serverUrl: 'https://trigger-ci.test', accountId: 'account-a', serverIdentityId: 'srv_trigger-ci',
            request: async (url, init) => {
                const path = new URL(String(url)).pathname;
                // No other plugin is installed on this Home.
                return (path.includes('/plugins/availability/') ? createEmptyAccountBootstrapHttpResponse(path, init) : null) ?? await home.request(url, init);
            },
            credentials: { token: createAccountTokenForTests('account-a', { currentAccount: true }) } });
        onTestFinished(() => connection.dispose());

        const eventRef = { pluginId: 'happier.scm.forge.github', localId: 'automation/pull-request-checks-failed-v1' };
        const credentialRef = { service: { pluginId: eventRef.pluginId, localId: 'github-account' }, accountId: 'acct-1' };
        const triggerId = AutomationTriggerIdSchema.parse('trigger-ci');
        const sourceSelectorId = AutomationSourceSelectorIdV1Schema.parse('11111111-1111-4111-8111-111111111111');
        home.answer(serverId, '/v3/automations/automation-ci', { body: AutomationDefinitionDetailSchema.parse({
            id: 'automation-ci', name: 'CI', description: null, enabled: true, targetType: 'newSession', existingSessionId: null,
            templateVersion: 1, lastRunAt: null, createdAt: 1, updatedAt: 2,
            assignments: [{ machineId: 'watching-machine', enabled: true, priority: 100, updatedAt: null }],
            triggers: [{ id: triggerId, revision: 3, enabled: true, createdAt: 1, updatedAt: 2, kind: 'pluginEvent',
                eventRef, sourceSelectorId, sourceContractVersion: 1,
                observation: { kind: 'checkpointedPull', watcher: { machineId: 'watching-machine', machineInstallationId: 'installation-1',
                    pluginId: eventRef.pluginId, materializationId: 'github-1' } },
                sourceStatus: null, sourceCatalogStatus: null,
                triggerDefinitionEnvelope: JSON.stringify(sealAutomationTriggerDefinitionStoredEnvelopeV1({ mode: 'plain',
                    binding: { v: 1, automationId: 'automation-ci', triggerId, triggerRevision: 3, triggerKind: 'pluginEvent', eventRef, sourceSelectorId },
                    definition: { v: 1, sourceInstanceId: 'github:repository:77', sourceConfig: { v: 1, credentialRef },
                        displayLabel: 'acme/widgets#7', filter: null, maximumObservationAgeMs: null } })) }],
            executionRecipe: { v: 1, templateVersion: 1, template: { t: 'plain', v: { v: 1, prompt: 'Look at CI.' } }, triggerEvidence: null,
                target: { kind: 'newSession', spawn: { executionTarget: { serverId: 'srv_trigger-ci', machineId: 'watching-machine' },
                    directory: { kind: 'path', path: '/workspace' },
                    agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.codex', localId: 'codex' } } } } },
        }) });
        const requests: unknown[] = [];
        let result: unknown = { kind: 'notMatched', state: 'passed' };
        const boundary = await answerExternalActionAccountForHome(home, serverId, {
            machineId: 'watching-machine', actionId: 'action.invoke', tokenEpoch: 0,
            execute: (input) => { requests.push(input); return result; },
            failure: answer => answer === null ? { errorCode: 'plugin_action_form_connected_account_options_unavailable',
                error: 'plugin_action_form_connected_account_options_unavailable' } : null,
        });
        await publishMachineInventoryForTest({ serverId, accountId: 'account-a' }, [createHydratedPlainMachineFixture({
            id: boundary.machine.id, accountId: 'account-a', machine: { activeAt: Date.now() },
        })]);
        home.answer(serverId, '/v1/machines', { body: [boundary.machine] });
        // The watching Machine reports the GitHub plugin's own declaration of this Action.
        const { PLUGIN_MANIFEST: github } = await import('../../../../../../packages/plugins/scm-github/src/manifest');
        const { PluginProjectedActionV2Schema } = await import('@happier-dev/protocol/daemon/contributionRegistryProjection');
        const declared = github.contributes.actions!.find(action => action.id === 'automation/check-pull-request-checks-now-v1')!;
        machineRpc.mockImplementation(request => {
            if (request.method === `watching-machine:${RPC_METHODS.DAEMON_PLUGIN_ACTION_SCHEMAS_READ}`) {
                return { ok: true, inputSchema: declared.inputSchema, outputSchema: declared.resultSchema };
            }
            if (request.method !== `watching-machine:${RPC_METHODS.DAEMON_MERGED_CONTRIBUTION_REGISTRY_PROJECTION_DESCRIBE}`) return { error: 'method_not_found' };
            return { protocolVersion: 1, projection: PluginProjectionV2Schema.parse({ v: 2, generation: 1, installedPackagesById: {}, familiesById: {},
                actionsById: { [`${eventRef.pluginId}/${declared.id}`]: PluginProjectedActionV2Schema.parse({
                    id: declared.id, pluginId: eventRef.pluginId, title: 'Run check now', scopes: declared.scopes, surfaces: declared.surfaces,
                    execution: { target: 'daemon' }, dangerLevel: declared.dangerLevel,
                    confirmation: { title: 'Run check now' }, confirmationWhen: declared.confirmationWhen,
                    occurrenceId: 'github-1', available: true,
                    executionOrigin: { serverIdentityId: 'srv_trigger-ci', materializationRef: {
                        pluginId: eventRef.pluginId, machineId: 'watching-machine', materializationId: 'github-1' } },
                }) } }) };
        });

        const popover = (event: typeof eventRef) => <TriggerPopover testID="ci" anchorRef={React.createRef()}
            accountLifetime={captureActiveServerAccountScopeLifetime()} serverId={serverId} eventEdit={{ automationId: 'automation-ci', triggerId }}
            onRequestClose={vi.fn()} whenKinds={['pluginEvent']} sessionId={null} showThen={false}
            initial={{ when: { kind: 'pluginEvent', value: null, eventRef: event }, enabled: true,
                then: { kind: 'notifyMe', title: '', message: 'CI', channels: [] } }}
            workflowOptions={[]} onSubmit={vi.fn<ExistingTriggerSubmit>(async () => {})} />;
        const screen = await renderScreen(popover(eventRef));
        await screen.pressByTestIdAsync('ci-check-now');
        await waitForHomeGovernance(() => expect(screen.findByTestId('ci-check-now-result')).not.toBeNull());
        expect(screen.getTextContent()).toContain('workflows.triggers.activity.checkNow.passed');
        expect(requests).toEqual([{ action: { pluginId: eventRef.pluginId, localId: 'automation/check-pull-request-checks-now-v1' },
            expectedContributorOccurrenceId: 'github-1',
            input: { automationId: 'automation-ci', triggerId, triggerRevision: 3, sourceSelectorId, credentialRef } }]);
        result = { kind: 'started', runId: 'run-1' };
        await screen.pressByTestIdAsync('ci-check-now');
        await waitForHomeGovernance(() => expect(screen.getTextContent()).toContain('workflows.triggers.activity.checkNow.started'));
        result = { kind: 'notStarted', reason: 'overlap_coalesced' };
        await screen.pressByTestIdAsync('ci-check-now');
        await waitForHomeGovernance(() => expect(screen.getTextContent()).toContain('workflows.triggers.row.skippedForOpenRun'));
        result = { kind: 'notStarted', reason: 'capacity' };
        await screen.pressByTestIdAsync('ci-check-now');
        await waitForHomeGovernance(() => expect(screen.getTextContent()).toContain('workflows.triggers.activity.history.runLimit'));
        result = { kind: 'notStarted', reason: 'observed' };
        await screen.pressByTestIdAsync('ci-check-now');
        await waitForHomeGovernance(() => expect(screen.getTextContent()).toContain('workflows.triggers.activity.history.observed'));

        // The GitHub account this trigger uses was removed.
        result = null;
        await screen.pressByTestIdAsync('ci-check-now');
        await waitForHomeGovernance(() => expect(screen.getTextContent()).toContain(
            'settingsPlugins.eventAutomationComposer.sourceStatusCode.plugin_action_form_connected_account_options_unavailable'));

        const push = await renderScreen(popover({ ...eventRef, localId: 'automation/repository-pushed-v1' }));
        expect(push.findByTestId('ci-check-now')).toBeNull();
    });

    it('pushes the event step in the same surface and returns without losing the parent draft', async () => {
        const screen = await renderScreen(<TriggerPopover testID="event-step" anchorRef={React.createRef()}
            onRequestClose={vi.fn()} whenKinds={['pluginEvent']} sessionId={null}
            initial={{ when: { kind: 'pluginEvent', value: null }, enabled: true,
                then: { kind: 'notifyMe', title: '', message: 'Keep my draft', channels: [] } }}
            workflowOptions={[]} onSubmit={vi.fn<ExistingTriggerSubmit>(async () => {})} />);
        await act(async () => { screen.findByProps({ accessibilityLabel: 'workflows.triggers.then.message', value: 'Keep my draft' })
            .props.onChangeText('Edited draft'); });
        await act(async () => { screen.findByProps({ accessibilityLabel: 'workflows.triggers.then.message', value: 'Edited draft' })
            .props.onBlur(); });
        await screen.pressByTestIdAsync('event-step-configure-event');
        expect(screen.findByTestId('event-step-then')).toBeNull();
        expect(screen.findByTestId('event-step-submit')).toBeNull();
        expect(screen.findByTestId('automation-plugin-event-done')?.props.disabled).toBe(true);
        await screen.pressByTestIdAsync('automation-plugin-event-cancel');
        expect(screen.findByTestId('event-step-then')).not.toBeNull();
        expect(screen.findByProps({ accessibilityLabel: 'workflows.triggers.then.message', value: 'Edited draft' })).toBeTruthy();
    });
    it('requires a new Event to be configured before Done', async () => {
        const submit = vi.fn<ExistingTriggerSubmit>(async () => {});
        const screen = await renderScreen(<TriggerPopover testID="new-event-validity" anchorRef={React.createRef()}
            onRequestClose={vi.fn()} whenKinds={['pluginEvent']} sessionId={null} showThen={false}
            initial={null} workflowOptions={[]} onSubmit={submit} />);
        expect(screen.findByTestId('new-event-validity-submit')?.props.disabled).toBe(true);
        await screen.pressByTestIdAsync('new-event-validity-submit');
        expect(submit).not.toHaveBeenCalled();
    });
    it('edits an exact saved Event row in place in the When it runs card and turns it off there', async () => {
        const { WorkflowTriggerSetV1Schema} = await import('@happier-dev/protocol/workflows/triggers/workflowTriggerActionsV1');
        const set = WorkflowTriggerSetV1Schema.parse({ automationId: 'event-set', revision: 7, enabled: true,
            health: 'available', triggers: [{ id: 'event-row', revision: 3, enabled: true,
                createdAt: 1, updatedAt: 1, kind: 'pluginEvent', eventRef: { pluginId: 'acme.github', localId: 'issue-opened' },
                sourceSelectorId: '11111111-1111-4111-8111-111111111111', sourceContractVersion: 3,
                observation: { kind: 'socket', watcher: null }, sourceStatus: null, sourceCatalogStatus: null,
                triggerDefinitionEnvelope: 'sealed-private' }] });
        const change = vi.fn();
        const screen = await renderScreen(<WorkflowTriggerSection testIDPrefix="event-workflow" set={set}
            draft={{ adds: [], updates: {}, removes: [] }} onChangeDraft={change} status="ready" onRetry={vi.fn()}
            stepsUnsaved={false} whereTarget={null} whereSummary={null} inputs={[]} />);
        // No popover: the Event's own rows sit in the card, with its edit entry.
        expect(screen.findByTestId('event-workflow-trigger-popover')).toBeNull();
        expect(screen.findByTestId('event-workflow-trigger:saved:event-row-configure-event')).toBeTruthy();
        // The sealed source is configured even before its exact label is read.
        expect(screen.findByTestId('event-workflow-trigger:saved:event-row-configure-event')?.props.accessibilityLabel)
            .toBe('workflows.triggers.card.source: automations.form.trigger.sourceConfigured');
        expect(screen.findByTestId('event-workflow-trigger:saved:event-row-starts.trigger')?.props.accessibilityLabel)
            .toBe('workflows.triggers.card.when: Issue opened');
        await toggleTrigger(screen, 'event-workflow-trigger:saved:event-row');
        expect(change).toHaveBeenCalledWith({ adds: [], updates: { 'event-row': { enabled: false } }, removes: [] });
        await removeTrigger(screen, 'event-workflow-trigger:saved:event-row');
        expect(change).toHaveBeenLastCalledWith({ adds: [], updates: {}, removes: ['event-row'] });
    });
    it('adds Any Session starts immediately, a schedule once it is set up, and keeps an unselected Action incomplete', async () => {
        const change = vi.fn();
        const screen = await renderScreen(<WorkflowTriggerSection testIDPrefix="starts-workflow" set={null}
            draft={{ adds: [], updates: {}, removes: [] }} onChangeDraft={change} status="ready" onRetry={vi.fn()}
            stepsUnsaved={false} whereTarget={null} whereSummary={null} inputs={[]} />);
        expect(screen.getTextContent()).toContain('workflows.triggers.card.empty');
        await addTrigger(screen, 'starts-workflow', 'session:turnEnds');
        expect(change).toHaveBeenCalledTimes(1);
        expect(change.mock.calls[0]?.[0].adds).toMatchObject([{ trigger: { kind: 'sessionLifecycle', enabled: true,
            events: ['parentTurnCompleted', 'parentTurnFailed', 'parentTurnCancelled'], policy: { kind: 'everyMatch' } } }]);
        expect(change.mock.calls[0]?.[0].adds[0].trigger).not.toHaveProperty('subject');
        change.mockClear();
        await addTrigger(screen, 'starts-workflow', 'action:before');
        expect(change).not.toHaveBeenCalled();
        expect(screen.getTextContent()).toContain('workflows.triggers.card.incomplete');
        expect(screen.getTextContent()).not.toContain('workflows.triggers.card.empty');
        await addTrigger(screen, 'starts-workflow', 'schedule');
        expect(change).not.toHaveBeenCalled();
        await finishScheduleSetup(screen);
        expect(change).toHaveBeenCalledTimes(1);
        expect(change.mock.calls[0]?.[0].adds).toMatchObject([{ trigger: { kind: 'schedule', enabled: true,
            schedule: { kind: 'cron', scheduleExpr: '0 9 * * *' } } }]);
    });
    it.each([true, false])('keeps an invalid new Once out of the save draft and restores the same trigger when completed (enabled=%s)', async (enabled) => {
        const { EMPTY_WORKFLOW_TRIGGER_INCOMPLETE } = await import('./workflowTriggerStarts');
        let current: React.ComponentProps<typeof WorkflowTriggerSection>['draft'] = { adds: [], updates: {}, removes: [] };
        function Editor() {
            const [draft, setDraft] = React.useState(current);
            const [incomplete, setIncomplete] = React.useState(EMPTY_WORKFLOW_TRIGGER_INCOMPLETE);
            current = draft;
            return <WorkflowTriggerSection testIDPrefix="once-workflow" set={null} draft={draft} onChangeDraft={setDraft}
                incomplete={{ state: incomplete, onChange: setIncomplete }} status="ready" onRetry={() => {}}
                stepsUnsaved={false} whereTarget={null} whereSummary={null} inputs={[]} />;
        }
        const screen = await renderScreen(<Editor />);
        await addTrigger(screen, 'once-workflow', 'schedule');
        await finishScheduleSetup(screen);
        expect(current.adds).toMatchObject([{ trigger: { kind: 'schedule', enabled: true,
            schedule: { kind: 'cron', scheduleExpr: '0 9 * * *' } } }]);
        const clientId = current.adds[0]!.clientId;
        const prefix = `once-workflow-trigger:new:${clientId}`;
        if (!enabled) await toggleTrigger(screen, prefix);
        await screen.pressByTestIdAsync(`${prefix}-repeat:once`);
        const relative = () => screen.findAll(node => node.props.testID === `${prefix}-relative`
            && typeof node.props.onChangeText === 'function')[0]!;
        await act(async () => { relative().props.onChangeText('2m'); });
        await act(async () => { relative().props.onBlur(); });
        expect(screen.findByTestId(`${prefix}-incomplete`)).not.toBeNull();
        expect(current.adds).toEqual([]);
        expect(relative().props.value).toBe('2m');
        await act(async () => { relative().props.onChangeText('in 2 min'); });
        const before = Date.now();
        await act(async () => { relative().props.onBlur(); });
        expect(current.adds).toHaveLength(1);
        expect(current.adds[0]).toMatchObject({ clientId, trigger: { kind: 'schedule', enabled,
            schedule: { kind: 'once', scheduledAt: expect.any(Number) } } });
        const schedule = current.adds[0]!.trigger;
        if (schedule.kind !== 'schedule' || schedule.schedule.kind !== 'once') throw new Error('Expected Once');
        expect(schedule.schedule.scheduledAt).toBeGreaterThanOrEqual(before + 120_000);
        expect(screen.findByTestId(`${prefix}-incomplete`)).toBeNull();
        await screen.unmount();
    });
    it('does not save a prior complete schedule edit while the saved trigger has an incomplete Once', async () => {
        const { WorkflowTriggerSetV1Schema } = await import('@happier-dev/protocol/workflows/triggers/workflowTriggerActionsV1');
        const set = WorkflowTriggerSetV1Schema.parse({ automationId: 'once-set', revision: 1, enabled: true, health: 'available',
            triggers: [{ ...DAILY_TRIGGER, id: 'daily-row', revision: 1, createdAt: 1, updatedAt: 1,
                nextRunAt: null, triggerDefinitionEnvelope: null }] });
        let current: React.ComponentProps<typeof WorkflowTriggerSection>['draft'] = { adds: [], updates: {}, removes: [] };
        function Editor() {
            const [draft, setDraft] = React.useState(current);
            current = draft;
            return <WorkflowTriggerSection testIDPrefix="saved-once" set={set} draft={draft} onChangeDraft={setDraft}
                status="ready" onRetry={() => {}} stepsUnsaved={false} whereTarget={null} whereSummary={null} inputs={[]} />;
        }
        const screen = await renderScreen(<Editor />);
        const prefix = 'saved-once-trigger:saved:daily-row';
        const time = () => screen.findAll(node => node.props.testID === `${prefix}-at`
            && typeof node.props.onChangeText === 'function')[0]!;
        await act(async () => { time().props.onChangeText('10:00'); });
        await act(async () => { time().props.onBlur(); });
        expect(current.updates['daily-row']?.trigger).toMatchObject({ kind: 'schedule', schedule: { scheduleExpr: '0 10 * * *' } });
        await screen.pressByTestIdAsync(`${prefix}-repeat:once`);
        expect(screen.findByTestId(`${prefix}-incomplete`)).not.toBeNull();
        expect(current.updates['daily-row']?.trigger).toBeUndefined();
        expect(current.removes).toEqual([]);
        expect(set.triggers[0]).toMatchObject(DAILY_TRIGGER);
        await screen.unmount();
    });
    it('the Sentence view\'s "or…" writes exactly what the card\'s Add a trigger writes, and both show the same incomplete trigger', async () => {
        const { EMPTY_WORKFLOW_TRIGGER_INCOMPLETE } = await import('./workflowTriggerStarts');
        const card = vi.fn();
        const sentence = vi.fn();
        function BothPresentations() {
            const [incomplete, setIncomplete] = React.useState(EMPTY_WORKFLOW_TRIGGER_INCOMPLETE);
            const shared = { set: null, draft: { adds: [], updates: {}, removes: [] }, status: 'ready' as const, onRetry: vi.fn(),
                stepsUnsaved: false, whereTarget: null, whereSummary: null, inputs: [],
                incomplete: { state: incomplete, onChange: (update: (current: typeof incomplete) => typeof incomplete) => setIncomplete(update) } };
            return <>
                <WorkflowTriggerSection testIDPrefix="card-workflow" onChangeDraft={card} {...shared} />
                <WorkflowTriggerSection testIDPrefix="sentence-workflow" onChangeDraft={sentence} presentation="sentence" {...shared} />
            </>;
        }
        const screen = await renderScreen(<BothPresentations />);
        const sentenceAdd = () => screen.findAllByType(DropdownMenu).find(node => node.props.testID === 'sentence-workflow-sentence-add-trigger-menu')!;
        await act(async () => { sentenceAdd().props.onOpenChange(true); });
        await act(async () => { sentenceAdd().props.onSelect('schedule'); });
        await finishScheduleSetup(screen);
        await addTrigger(screen, 'card-workflow', 'schedule');
        await finishScheduleSetup(screen);
        const { clientId: _sentenceClient, ...fromSentence } = sentence.mock.calls[0]![0].adds[0];
        const { clientId: _cardClient, ...fromCard } = card.mock.calls[0]![0].adds[0];
        expect(fromSentence).toEqual(fromCard);
        // An incomplete trigger (no Action yet) added in the sentence shows in the card too.
        await act(async () => { sentenceAdd().props.onOpenChange(true); });
        await act(async () => { sentenceAdd().props.onSelect('action:before'); });
        expect(screen.findAll(node => typeof node.props.testID === 'string' && /^card-workflow-trigger:new:.+-incomplete$/.test(node.props.testID)).length)
            .toBeGreaterThan(0);
        expect(screen.findAll(node => typeof node.props.testID === 'string' && /^sentence-workflow-sentence-trigger:new:/.test(node.props.testID)).length)
            .toBeGreaterThan(0);
    });
    // NF-29: a session event's summary only restates its start ("A session finishes a turn" / "When a turn ends"),
    // so the Sentence's detail chip says where it listens, from the trigger's stored subject ("in this session").
    it('the Sentence view states a session trigger once', async () => {
        const subject = { kind: 'session' as const, serverId, sessionId: 'session-a' };
        const trigger = { kind: 'sessionLifecycle' as const, enabled: true, subject,
            events: ['parentTurnCompleted' as const, 'parentTurnFailed' as const, 'parentTurnCancelled' as const], policy: { kind: 'firstMatch' as const } };
        const screen = await renderScreen(<WorkflowTriggerSection testIDPrefix="once" set={null} presentation="sentence"
            draft={{ adds: [{ clientId: 'c1', trigger }], updates: {}, removes: [] }} onChangeDraft={vi.fn()}
            status="ready" onRetry={vi.fn()} stepsUnsaved={false} whereTarget={null} whereSummary={null} inputs={[]} />);
        const detail = screen.findAll(node => node.props.testID === 'once-sentence-trigger:new:c1-detail'
            && typeof node.props.label === 'string')[0];
        expect(detail?.props.label).toBe('workflows.triggers.card.subjectKinds.session.this');
        expect(screen.getTextContent()).toContain('workflows.sentence.in');
        await screen.unmount();
    });
    it('the When select switches a session trigger to another session event and keeps its Session and How often', async () => {
        const change = vi.fn();
        const subject = { kind: 'session' as const, serverId, sessionId: 'session-a' };
        const trigger = { kind: 'sessionLifecycle' as const, enabled: true, subject,
            events: ['parentTurnCompleted' as const, 'parentTurnFailed' as const, 'parentTurnCancelled' as const], policy: { kind: 'firstMatch' as const } };
        const screen = await renderScreen(<WorkflowTriggerSection testIDPrefix="when-workflow" set={null}
            draft={{ adds: [{ clientId: 'c1', trigger }], updates: {}, removes: [] }} onChangeDraft={change}
            status="ready" onRetry={vi.fn()} stepsUnsaved={false} whereTarget={null} whereSummary={null} inputs={[]} />);
        const when = screen.findAll(node => node.props.testID === 'when-workflow-trigger:new:c1-starts'
            && typeof node.props.onSelect === 'function')[0]!;
        expect(when.props.selectedId).toBe('session:turnEnds');
        await act(async () => { when.props.onSelect('session:needsYou'); });
        expect(change).toHaveBeenLastCalledWith({ adds: [{ clientId: 'c1', trigger: { kind: 'sessionLifecycle', enabled: true,
            subject, events: ['userActionRequired'], policy: { kind: 'firstMatch' } } }], updates: {}, removes: [] });
        await screen.pressByTestIdAsync('when-workflow-trigger:new:c1-how-often:everyTime');
        expect(change.mock.lastCall?.[0].adds[0].trigger.policy).toEqual({ kind: 'everyMatch' });
    });
    it('names the Project from the Workflow’s Home when another Home is active', async () => {
        const { WorkflowTriggerBlock } = await import('./WorkflowTriggerBlock');
        const { createPlainProjectAccountRowListFixture } = await import('@/dev/testkit/fixtures/projectAccountRows');
        const { PROJECT_ACCOUNT_ROWS_ROUTE_V1 } = await import('@happier-dev/protocol/projects/projectAccountRowsV1');
        const otherIdentity = 'srv_other_project_trigger';
        const otherServerId = await home.addHome({ name: 'Other Project Home', serverUrl: 'https://other-trigger-project.test',
            serverIdentityId: otherIdentity, accountId: 'account-b', active: false });
        const checkout = { id: 'same-project', machineId: 'machine', createdAtMs: 1 };
        const scope = { serverId, accountId: 'account-a' };
        getStorage().getState().activateProjectAccountRowsScope(scope);
        getStorage().getState().applyProjectAccountRowsForScope(scope, {
            scope, status: 'ready', coverage: 'complete',
            workspaceRefs: [{ ...checkout, serverId, rootPath: '/work/Current checkout' }],
            relationships: [], organizations: [], revisionsByPhysicalKey: {},
        });
        home.answer(otherServerId, `POST ${PROJECT_ACCOUNT_ROWS_ROUTE_V1}/list`, {
            body: createPlainProjectAccountRowListFixture({
                workspaceRefs: [{ ...checkout, serverId: otherServerId, rootPath: '/work/Addressed checkout' }],
            }),
        });
        const screen = await renderScreen(<WorkflowTriggerBlock testID="addressed-project" title="Turn completion"
            when={{ kind: 'turnEnds', subject: { kind: 'project', serverId: otherIdentity, projectKey: checkout.id } }}
            enabled incomplete={false} startOptions={[]} onSelectStart={vi.fn()} onChangeWhen={vi.fn()} onRemove={vi.fn()}
            machineId={null} serverId={otherServerId} />);
        await waitForHomeGovernance(() => expect(screen.getTextContent()).toContain('Addressed checkout'));
        expect(screen.getTextContent()).not.toContain('Current checkout');
        expect(getStorage().getState().profileScope?.serverId).toBe(serverId);
    });

    it.each([true, false])('rebinds This turn only with a portable Home and retains an unchanged Session turn (portable identity=%s)', async (hasPortableIdentity) => {
        const { WorkflowTriggerBlock } = await import('./WorkflowTriggerBlock');
        const { buildTriggerDefinition } = await import('./sessionTriggerForm');
        const { SegmentedTabBar } = await import('@/components/ui/navigation/SegmentedTabBar');
        const sessions = ['turn-source', 'turn-destination'].map(id => createPlainSessionCurrentProjectionRecordFixture({ id, active: true,
            metadata: { machineId: 'machine-1', path: '/repo', host: 'host', name: id } }));
        const batch = createSessionReadBatchHttpBoundary(request => {
            const session = sessions.find(candidate => request.path === `/v2/sessions/${candidate.id}`);
            return session ? Response.json({ session }) : undefined;
        });
        const portableHome = 'srv_trigger_turn_home';
        const served = await serveAccountHomes({ homes: [{ key: 'turns', serverUrl: 'https://trigger-turns.test', accountId: 'turn-account',
            currentAccount: true,
            ...(hasPortableIdentity ? { serverIdentityId: portableHome } : {}) }],
            route: request => {
                if (request.path === '/v2/sessions') return Response.json({ sessions, nextCursor: null, hasNext: false });
                if (request.path === '/v2/sessions/archived' || request.path === '/v2/sessions/active') {
                    return Response.json({ sessions: [], nextCursor: null, hasNext: false });
                }
                return batch.handle(request);
            } });
        onTestFinished(() => served.dispose());
        const { resolveServerCredentialAccountScope } = await import('@/sync/domains/scope/serverCredentialAccountScope');
        expect(await resolveServerCredentialAccountScope(served.homes.turns!.profileId)).toMatchObject({ kind: 'bound' });
        getStorage().setState({ isDataReady: true, sessions: {}, sessionListRowsByServerId: {} });
        const change = vi.fn<React.ComponentProps<typeof WorkflowTriggerBlock>['onChangeWhen']>();
        expect(served.homes.turns!.profileId).not.toBe(portableHome);
        const subject = { kind: 'session' as const, serverId: portableHome, sessionId: 'turn-source' };
        const screen = await renderScreen(<WorkflowTriggerBlock testID="turn-workflow" title="Turn completion"
            when={{ kind: 'turnEnds', subject, sourceTurnId: 'turn-a' }} enabled incomplete={false}
            startOptions={[]} onSelectStart={vi.fn()} onChangeWhen={change} onRemove={vi.fn()}
            machineId={null} serverId={served.homes.turns!.profileId} />);
        const menu = () => screen.findAllByType(DropdownMenu).find(node => node.props.testID === 'turn-workflow-session')!;
        const activePolicy = () => screen.findAllByType(SegmentedTabBar)
            .find(node => node.props.tabs.some((tab: SegmentedTab) => tab.id === 'thisTurn'))?.props.activeTabId;
        const originalWhen = { kind: 'turnEnds', subject, sourceTurnId: 'turn-a' } as const;
        const effectiveWhen = () => change.mock.lastCall?.[0] ?? originalWhen;
        const browseSessions = async () => {
            await act(async () => { menu().props.onOpenChange(true); });
            // The subject chooser can open directly on Sessions or first ask for the subject kind.
            if (menu().props.items.some((item: { id: string }) => item.id === 'scope-session')) {
                await act(async () => { menu().props.onSelect('scope-session'); });
            }
            await waitForHomeGovernance(() => expect(menu().props.items).toContainEqual(expect.objectContaining({ id: 'turn-destination' })));
        };
        await browseSessions();
        await act(async () => { menu().props.onSelect('turn-source'); });
        expect(effectiveWhen()).toEqual(originalWhen);
        expect(activePolicy()).toBe('thisTurn');
        await browseSessions();
        await act(async () => { menu().props.onSelect('turn-destination'); });
        if (!hasPortableIdentity) {
            expect(effectiveWhen()).toEqual(originalWhen);
            expect(activePolicy()).toBe('thisTurn');
            await screen.unmount();
            return;
        }
        const rebound = effectiveWhen();
        const reboundSubject = { ...subject, sessionId: 'turn-destination' };
        expect(rebound).toMatchObject({ subject: reboundSubject });
        expect(buildTriggerDefinition({ when: rebound, enabled: true, sessionId: null })).toEqual({
            kind: 'sessionLifecycle', enabled: true, subject: reboundSubject,
            events: ['parentTurnCompleted', 'parentTurnFailed', 'parentTurnCancelled'], policy: { kind: 'firstMatch' },
        });
        await screen.unmount();
    });
    it('draws no Loading line while a saved workflow\'s Team grants load, so the card keeps its size (07 §7)', async () => {
        const { createWorkflowDefinitionFixture } = await import('@/dev/testkit/fixtures/workflowRunFixtures');
        const { restoreServerAccountForTest } = await import('@/dev/testkit/harness/serverAccountConnectionHarness');
        const { createAccountTokenForTests } = await import('@/dev/testkit/harness/homeGovernanceHarness');
        let grantsRequested = false;
        // The grants read stays in flight: the state that used to draw a trailing "Loading…" row.
        home.answer(serverId, '/v1/artifacts/saved-workflow/access/grants', { select: () => {
            grantsRequested = true;
            return new Promise(() => {});
        } });
        const connection = await restoreServerAccountForTest({ serverUrl: getActiveServerSnapshot().serverUrl,
            accountId: 'account-a', request: home.request,
            credentials: { token: createAccountTokenForTests('account-a', { currentAccount: true }) } });
        onTestFinished(() => connection.dispose());
        const definition = createWorkflowDefinitionFixture({});
        const screen = await renderScreen(<WorkflowTriggerSection testIDPrefix="grants-workflow" set={null}
            workflowDefinitionId="saved-workflow"
            draft={{ adds: [{ clientId: 'daily', trigger: DAILY_TRIGGER }], updates: {}, removes: [] }} onChangeDraft={vi.fn()}
            status="ready" onRetry={vi.fn()}
            stepsUnsaved={false} whereTarget={null} whereSummary={null} inputs={definition.inputs} {...{ definition }} />);
        await vi.waitFor(() => expect(grantsRequested).toBe(true));
        expect(screen.getTextContent()).not.toContain('common.loading');
    });
    it.each([false, true])('only offers Roles for used roles and keeps the trigger rows while they are open: used=%s', async (used) => {
        const { createWorkflowDefinitionFixture } = await import('@/dev/testkit/fixtures/workflowRunFixtures');
        const { PromptLibraryRowReadResponseV1Schema, sealPromptLibraryContentV1 } = await import('@happier-dev/protocol/prompts/library/promptLibraryRowsV1');
        const { restoreServerAccountForTest } = await import('@/dev/testkit/harness/serverAccountConnectionHarness');
        const { createAccountTokenForTests } = await import('@/dev/testkit/harness/homeGovernanceHarness');
        home.answer(serverId, '/v1/account/entity-rows/prompt-library/role-overrides', { body: PromptLibraryRowReadResponseV1Schema.parse({
            status: 'present', revision: 1, content: sealPromptLibraryContentV1({
                writePolicy: PREDECESSOR_ACCOUNT_WRITE_POLICY_FIXTURE,
                record: { key: 'role-overrides', value: { v: 1, overrides: {} } }, mode: 'plain', material: null,
            }),
        }) });
        const connection = await restoreServerAccountForTest({ serverUrl: getActiveServerSnapshot().serverUrl,
            accountId: 'account-a', request: home.request,
            credentials: { token: createAccountTokenForTests('account-a', { currentAccount: true }) } });
        onTestFinished(() => connection.dispose());
        const definition = createWorkflowDefinitionFixture({
            defaults: used ? { roleId: 'portable_builder' } : {},
            roles: [{ roleId: 'portable_builder', name: 'Builder', instructions: roleInstructionsFromTextV1('Build carefully'), runsAs: { kind: 'session' } }],
            inputs: [{ name: 'release', valueType: 'string', required: false }],
        });
        const { createWorkflowEditorReadable } = await import('../editor/workflowEditorDraftStore');
        const definitionSource = createWorkflowEditorReadable(definition);
        const screen = await renderScreen(<WorkflowTriggerSection testIDPrefix="roles-workflow" set={null}
            draft={{ adds: [{ clientId: 'daily', trigger: DAILY_TRIGGER }], updates: {}, removes: [] }} onChangeDraft={vi.fn()}
            status="ready" onRetry={vi.fn()}
            stepsUnsaved={false} whereTarget={null} whereSummary={null} inputs={definition.inputs}
            {...(used ? { definitionSource } : { definition })} />);
        const roles = screen.findByTestId('roles-workflow-trigger-roles');
        if (!used) {
            expect(roles).toBeNull();
            return;
        }
        expect(roles).not.toBeNull();
        const mainText = screen.getTextContent();
        expect(mainText.indexOf('workflows.triggers.editor.roles')).toBeLessThan(mainText.indexOf('workflows.triggers.card.add'));
        await screen.pressByTestIdAsync('roles-workflow-trigger-roles');
        await vi.waitFor(() => expect(screen.findByTestId('roles-workflow-trigger-roles-role-portable_builder-target:background_run')).not.toBeNull());
        expect(screen.findByProps({ accessibilityLabel: 'workflows.triggers.popover.at', value: '09:00' })).toBeTruthy();
        expect(screen.findByTestId('roles-workflow-trigger-input-release')).not.toBeNull();
        await act(async () => { definitionSource.set({ ...definition, defaults: {} }); });
        expect(screen.findByTestId('roles-workflow-trigger-roles')).toBeNull();
        expect(screen.findByTestId('roles-workflow-trigger-input-release')).not.toBeNull();
        await act(async () => { definitionSource.set(definition); });
        expect(screen.findByTestId('roles-workflow-trigger-roles')).not.toBeNull();
    });
    it.each(['card', 'sentence'] as const)('fills a trigger set\'s structured input from its own choices in the %s, and offers the next step where there is none', async (presentation) => {
        const { restoreServerAccountForTest } = await import('@/dev/testkit/harness/serverAccountConnectionHarness');
        const { createAccountTokenForTests } = await import('@/dev/testkit/harness/homeGovernanceHarness');
        const { WorkflowInputDefinitionSchema } = await import('@happier-dev/protocol/workflows/workflowV1');
        const connection = await restoreServerAccountForTest({ serverUrl: getActiveServerSnapshot().serverUrl,
            accountId: 'account-a', request: home.request,
            credentials: { token: createAccountTokenForTests('account-a', { currentAccount: true }) } });
        onTestFinished(() => connection.dispose());
        home.answer(serverId, '/v1/deployments/environments', { body: { ok: true, items: [], nextCursor: null } });
        const inputs = [
            WorkflowInputDefinitionSchema.parse({ name: 'environment', valueType: 'json', required: true, multiple: false,
                optionsSourceId: 'deployments.environments.telemetry', presentation: { title: 'Environment' } }),
            WorkflowInputDefinitionSchema.parse({ name: 'release', valueType: 'string', required: false, enum: ['stable', 'canary'],
                presentation: { title: 'Release', description: 'Compared without one.' } }),
            WorkflowInputDefinitionSchema.parse({ name: 'folder', valueType: 'json', required: true, inputType: { hostType: 'workspace' } }),
        ];
        const change = vi.fn();
        const screen = await renderScreen(<WorkflowTriggerSection testIDPrefix="chosen-workflow" set={null} presentation={presentation === 'sentence' ? 'sentence' : undefined}
            draft={{ adds: [{ clientId: 'daily', trigger: DAILY_TRIGGER }], updates: {}, removes: [] }} onChangeDraft={change}
            status="ready" onRetry={vi.fn()} stepsUnsaved={false} whereTarget={null} whereSummary={null} inputs={inputs} />);
        // No Environment sends telemetry yet: the field offers where one is made, never a box for stored values.
        await waitForHomeGovernance(() => expect(screen.findByTestId('chosen-workflow-trigger-input-environment-empty'), screen.getTextContent()).not.toBeNull());
        expect(screen.findAll(node => typeof node.type === 'string' && String(node.type) === 'TextInput' && node.props.accessibilityLabel === 'environment')).toHaveLength(0);
        // A person without a Project folder can add the first one.
        await waitForHomeGovernance(() => expect(screen.findByTestId('chosen-workflow-trigger-input-folder-empty'), screen.getTextContent()).not.toBeNull());
        // An optional choice says what happens without one.
        expect(screen.getTextContent()).toContain('Compared without one.');
        const canary = screen.findAll(node => node.props.accessibilityLabel === 'canary' && typeof node.props.onPress === 'function')[0];
        await act(async () => { canary!.props.onPress(); });
        expect(change.mock.calls.at(-1)?.[0]).toMatchObject({ context: { inputs: { release: 'canary' } } });
    });
    it('Add a trigger searches built-in starts and the Machine\'s plugin Events; a picked Event shows its own rows', async () => {
        const { DaemonContributionRegistryProjectionAutomationEligibleEventV1Schema } = await import('@happier-dev/protocol/daemon/contributionRegistryProjection');
        const machine = createMachineFixture({ id: 'trigger-events-machine', activeAt: Date.now(), storageMode: 'plain',
            access: createPlainMachineRowFixture({ id: 'trigger-events-machine', accountId: 'account-a' }).access });
        getStorage().setState({ machines: { [machine.id]: machine }, machineListByServerId: { [serverId]: [machine] } });
        publishMachineActivityForTest([machine]);
        home.answer(serverId, `/v1/machines/${machine.id}`, { body: { machine: createPlainMachineRowFixture({ id: machine.id, accountId: 'account-a' }) } });
        const eligible = (pluginId: string, localId: string, title: string) => DaemonContributionRegistryProjectionAutomationEligibleEventV1Schema.parse({ event: {
            id: `${pluginId}/${localId}`, identity: { pluginId, localId }, occurrenceId: `capture-${pluginId}`,
            sourceCustody: { kind: 'development', registeredRootId: 'capture-root' }, title, description: null,
            payloadSchema: { type: 'object', properties: { action: { type: 'string' } }, additionalProperties: false },
            automation: { v: 1, eligible: true, source: { sourceContractVersion: 1, supportedObservationTransports: ['checkpointedPull'],
                sourceConfigSchema: { type: 'object', additionalProperties: false }, setupActionRef: { pluginId, localId: 'setup-source' } } },
        }, setupAction: { id: `${pluginId}/setup-source`, identity: { pluginId, localId: 'setup-source' }, occurrenceId: `capture-${pluginId}`,
            title: 'Set up source', description: null, inputSchema: { type: 'object', additionalProperties: false }, inputHints: null } });
        machineRpc.mockImplementation(async (request) => request.method === `${machine.id}:${RPC_METHODS.DAEMON_MERGED_CONTRIBUTION_REGISTRY_PROJECTION_DESCRIBE}`
            ? { protocolVersion: 1, projection: PluginProjectionV2Schema.parse({ v: 2, generation: 1,
                installedPackagesById: { 'happier.scm.forge.github': { id: 'happier.scm.forge.github', displayName: 'GitHub', version: '1.0.0', enabled: true,
                    source: { kind: 'path', locator: '/plugins/github' } } }, familiesById: {} }),
                automationEligibleEvents: [eligible('happier.scm.forge.github', 'automation/issue-opened-v1', 'An issue opens'),
                    eligible('happier.scm.forge.github', 'automation/pull-request-opened-v1', 'A pull request opens'),
                    eligible('happier.sentry', 'issue-transition', 'A new issue appears')] } : { error: 'method_not_found' });
        const change = vi.fn();
        const screen = await renderScreen(<WorkflowTriggerSection testIDPrefix="add-workflow" set={null}
            accountLifetime={undefined} draft={{ adds: [], updates: {}, removes: [] }} onChangeDraft={change}
            status="ready" onRetry={vi.fn()} stepsUnsaved={false} whereTarget={{ machineId: machine.id, directory: '/repo' }}
            whereSummary={null} inputs={[]} />);
        await act(async () => { addMenu(screen, 'add-workflow').props.onOpenChange(true); });
        const ids = () => (addMenu(screen, 'add-workflow').props.items as MenuItems).map(item => item.id);
        await waitForHomeGovernance(async () => {
            await act(async () => {});
            expect(ids()).toContain('event:happier.sentry/issue-transition');
        });
        // The menu's own search (the selectable menu owner's matcher) runs across built-in and plugin starts.
        const matching = (query: string) => (addMenu(screen, 'add-workflow').props.items as MenuItems)
            .filter(item => matchesHappierMenuQuery({ label: item.title, query })).map(item => item.id);
        expect(matching('issue')).toEqual(['event:happier.scm.forge.github/automation/issue-opened-v1', 'event:happier.sentry/issue-transition']);
        expect(matching('schedule')).toEqual(['schedule']);
        expect(addMenu(screen, 'add-workflow').props.footer).toBeTruthy();
        await addTrigger(screen, 'add-workflow', 'event:happier.sentry/issue-transition');
        // Not set up yet: nothing is written, and the block names the Event and asks for its source.
        expect(change).not.toHaveBeenCalled();
        const block = screen.findAll(node => typeof node.props.testID === 'string' && /^add-workflow-trigger:new:.*-starts$/.test(node.props.testID)
            && typeof node.props.onSelect === 'function')[0]!;
        expect(block.props.selectedId).toBe('event:happier.sentry/issue-transition');
        const blockId = String(block.props.testID).replace(/-starts$/, '');
        expect(screen.findByTestId(`${blockId}-title`)?.props.children).toBe('A new issue appears');
        expect(screen.findByTestId(`${blockId}-configure-event`)?.props.accessibilityLabel)
            .toBe('workflows.triggers.card.source: workflows.triggers.card.setUp');
        expect(screen.getTextContent()).toContain('workflows.triggers.card.incomplete');
    });
    it('turns off a newly authored Event row without discarding its configured source', async () => {
        const { AutomationTriggerDefinitionInputSchema } = await import('@happier-dev/protocol/automations/automationTriggerDefinition');
        const trigger = AutomationTriggerDefinitionInputSchema.parse({ kind: 'pluginEvent', enabled: true,
            eventRef: { pluginId: 'acme.github', localId: 'issue-opened' }, sourceInstanceId: 'repository:42',
            sourceContractVersion: 3, sourceConfig: { repository: 'acme/widgets' }, displayLabel: 'acme/widgets',
            filter: null, maximumObservationAgeMs: null, observationTransport: { kind: 'checkpointedPull',
                watcherMaterializationRef: { machineId: 'machine-1', pluginId: 'acme.github', materializationId: 'github-1' } } });
        const change = vi.fn();
        const screen = await renderScreen(<WorkflowTriggerSection testIDPrefix="event-workflow" set={null}
            draft={{ adds: [{ clientId: 'event-draft', trigger }], updates: {}, removes: [] }} onChangeDraft={change}
            status="ready" onRetry={vi.fn()} stepsUnsaved={false} whereTarget={null} whereSummary={null} inputs={[]} />);
        await toggleTrigger(screen, 'event-workflow-trigger:new:event-draft');
        expect(change).toHaveBeenCalledWith({ adds: [{ clientId: 'event-draft', trigger: { ...trigger, enabled: false } }],
            updates: {}, removes: [] });
    });
    it.each([
        ['matched', { action: 'opened' }, 'repository:42', 100, null],
        ['noMatch', { action: 'closed' }, 'repository:42', 100, null],
        ['sourceMismatch', { action: 'opened' }, 'repository:99', 100, null],
        ['sourceMismatch', { action: 'opened' }, 'repository:42', 100, null, 'other-event', 3],
        ['sourceMismatch', { action: 'opened' }, 'repository:42', 100, null, 'issue-opened', 4],
        ['tooOld', { action: 'opened' }, 'repository:42', 200, 50],
    ] as const)('tests a configured trigger against real retained event evidence: %s', async (result, payload, sourceInstanceId, observationReceivedAt, maximumObservationAgeMs, eventLocalId = 'issue-opened', sourceContractVersion = 3) => {
        const { AutomationTriggerDefinitionInputSchema } = await import('@happier-dev/protocol/automations/automationTriggerDefinition');
        const { AutomationRunPluginEventTriggerEvidenceV1Schema } = await import('@happier-dev/protocol/automations/automationRunExecutionRecipeV1');
        const value = AutomationTriggerDefinitionInputSchema.parse({
            kind: 'pluginEvent', enabled: true, eventRef: { pluginId: 'acme.github', localId: 'issue-opened' },
            sourceInstanceId: 'repository:42', sourceContractVersion: 3, sourceConfig: { repository: 'acme/widgets' },
            displayLabel: 'acme/widgets', filter: { v: 1, all: [{ field: '/action', op: 'eq', value: 'opened' }] },
            maximumObservationAgeMs,
            observationTransport: { kind: 'checkpointedPull', watcherMaterializationRef: {
                machineId: 'machine-1', pluginId: 'acme.github', materializationId: 'github-1',
            } },
        });
        if (value.kind !== 'pluginEvent' || !('sourceInstanceId' in value)) throw new Error('expected a configured event');
        const activityEvent = AutomationRunPluginEventTriggerEvidenceV1Schema.parse({
            v: 1, kind: 'pluginEvent', eventRef: { ...value.eventRef, localId: eventLocalId }, sourceSelectorId: '11111111-1111-4111-8111-111111111111',
            occurrenceId: 'github-delivery-1', occurredAt: 100, sourceInstanceId, sourceContractVersion,
            observationReceivedAt, payload, filter: { version: 1, result: 'matched' },
        });
        const submit = vi.fn<ExistingTriggerSubmit>(async () => {});
        const screen = await renderScreen(<TriggerPopover testID="event-trigger" anchorRef={React.createRef()}
            onRequestClose={vi.fn()} whenKinds={['pluginEvent']} sessionId={null} activityEvent={activityEvent}
            initial={{ when: { kind: 'pluginEvent', value }, enabled: true, then: { kind: 'notifyMe', title: '', message: 'Issue opened', channels: [] } }}
            workflowOptions={[]} onSubmit={submit} />);
        await screen.pressByTestIdAsync('event-trigger-test');
        expect(screen.findByTestId('event-trigger-test-result')?.props.children)
            .toBe(`workflows.triggers.activity.${result}`);
        expect(submit).not.toHaveBeenCalled();
        if (result === 'matched') {
            await screen.pressByTestIdAsync('event-trigger-submit');
            expect(submit.mock.calls[0]?.[1]).toMatchObject({ trigger: value, target: { kind: 'inline' } });
            expect(submit.mock.calls[0]?.[1]).not.toHaveProperty('observationOnly');
        }
    });
    it('describes the edited draft after matching a chosen event without starting any work', async () => {
        const { AutomationTriggerDefinitionInputSchema } = await import('@happier-dev/protocol/automations/automationTriggerDefinition');
        const { deriveAutomationOccurrenceKeyV1, buildAutomationPluginEventOccurrenceEvidenceV1 } = await import('@happier-dev/protocol/automations/automationOccurrenceV1');
        const { AutomationTriggerIdSchema } = await import('@happier-dev/protocol/automations/automationTriggerIdentity');
        const { AUTOMATION_V3_RUN_DETAIL_MANAGED_RENTAL_WAKE_HOLD_QUERY, AutomationRunCauseSchema, AutomationV3RunDetailSchema } = await import('@happier-dev/protocol/automations/automationApiV3');
        const { createWorkflowDefinitionFixture, createAutomationRunFixture } = await import('@/dev/testkit/fixtures/workflowRunFixtures');
        const { createWorkflowEditorReadable } = await import('../editor/workflowEditorDraftStore');
        const { restoreServerAccountForTest } = await import('@/dev/testkit/harness/serverAccountConnectionHarness');
        const { createAccountTokenForTests } = await import('@/dev/testkit/harness/homeGovernanceHarness');
        const { captureActiveServerAccountScopeLifetime } = await import('@/sync/domains/scope/activeServerAccountScope');
        const connection = await restoreServerAccountForTest({ serverUrl: getActiveServerSnapshot().serverUrl,
            accountId: 'account-a', request: home.request,
            credentials: { token: createAccountTokenForTests('account-a', { currentAccount: true }) } });
        onTestFinished(() => connection.dispose());
        const automationId = 'issue-workflow';
        const runId = 'retained-issue';
        const triggerId = AutomationTriggerIdSchema.parse('issue-opened');
        const eventRef = { pluginId: 'acme.github', localId: 'issue-opened' };
        const selection = { eventRef, sourceInstanceId: 'repository:42', sourceContractVersion: 3 };
        const evidence = buildAutomationPluginEventOccurrenceEvidenceV1({ eventRef, occurrenceId: 'issue-7',
            occurredAt: 100, sourceSelectorId: '11111111-1111-4111-8111-111111111111', payload: { action: 'opened' } });
        const occurrenceKey = deriveAutomationOccurrenceKeyV1({ triggerId, evidence });
        const cause = AutomationRunCauseSchema.parse({ kind: 'trigger', triggerKind: 'pluginEvent', triggerRevision: 1,
            triggerId, occurredAt: 100, occurrenceKey, evidence: { eventRef, sourceSelectorId: evidence.sourceSelectorId } });
        const route = `/v3/automations/${automationId}/runs/${runId}`;
        home.answer(serverId, route, { body: AutomationV3RunDetailSchema.parse({
            ...createAutomationRunFixture({ id: runId, automationId, cause, triggerId, state: 'succeeded' }),
            triggerEvidenceEnvelope: JSON.stringify({ t: 'plain', v: evidence }), executionInputEnvelope: null,
            resultEnvelope: null, errorDetailEnvelope: null, legacySummaryCiphertext: null,
            executionNativeRunId: null, executionNativeCallId: null, executionNativeSidechainId: null, events: [],
        }) });
        const trigger = AutomationTriggerDefinitionInputSchema.parse({ kind: 'pluginEvent', enabled: true, ...selection,
            sourceConfig: { repository: 'acme/widgets' }, displayLabel: 'acme/widgets',
            filter: { v: 1, all: [{ field: '/action', op: 'eq', value: 'opened' }] }, maximumObservationAgeMs: null,
            observationTransport: { kind: 'checkpointedPull', watcherMaterializationRef: {
                machineId: 'machine-1', pluginId: 'acme.github', materializationId: 'github-1',
            } },
        });
        const definition = (stepName: string) => createWorkflowDefinitionFixture({ blocks: [{
            kind: 'if', id: 'has-issue', when: { kind: 'exists', value: { kind: 'literal', value: 'Issue label' } },
            then: [{ kind: 'wait', id: 'triage', name: stepName, document: { text: 'Review issue', references: [], attachments: [] } }],
            otherwise: [],
        }] });
        const definitionSource = createWorkflowEditorReadable(definition('Old triage'));
        const screen = await renderScreen(<WorkflowTriggerSection testIDPrefix="chosen-event" set={null}
            draft={{ adds: [{ clientId: 'issue', trigger }], updates: {}, removes: [] }}
            retainedEvent={{ ...selection, automationId, runId, occurrenceKey }}
            accountLifetime={captureActiveServerAccountScopeLifetime()}
            definitionSource={definitionSource} onChangeDraft={vi.fn()} status="ready" onRetry={vi.fn()}
            whereTarget={null} whereSummary={null} inputs={[]} />);
        const testId = 'chosen-event-trigger:new:issue-test';
        expect(home.requestsFor(route)).toHaveLength(0);
        await act(async () => definitionSource.set(definition('Review security labels')));
        await screen.pressByTestIdAsync(testId);
        await waitForHomeGovernance(() => expect(screen.getTextContent()).toContain('workflows.triggers.activity.matched'));
        expect(screen.findByTestId(`${testId}-preview`)).not.toBeNull();
        expect(screen.getTextContent()).toContain('workflows.triggers.activity.previewDecide');
        expect(screen.getTextContent()).toContain('Issue label');
        expect(screen.getTextContent()).toContain('workflows.triggers.activity.previewThen');
        expect(screen.getTextContent()).toContain('review security labels');
        expect(screen.getTextContent()).not.toContain('old triage');
        expect(home.requestsFor(`${route}?${AUTOMATION_V3_RUN_DETAIL_MANAGED_RENTAL_WAKE_HOLD_QUERY}=1`)).toHaveLength(1);
        expect(home.requestsFor('/v3/automations/runs/workflow-storage')).toHaveLength(0);
    });

    it.each(['actionRefused', 'changedDraft', 'changedAccount'] as const)(
        'does not publish a diagnostic for %s', async (change) => {
            const { AutomationTriggerDefinitionInputSchema } = await import('@happier-dev/protocol/automations/automationTriggerDefinition');
            const { AutomationRunPluginEventTriggerEvidenceV1Schema } = await import('@happier-dev/protocol/automations/automationRunExecutionRecipeV1');
            const { TriggerPluginEventRows } = await import('./TriggerPluginEventRows');
            const value = AutomationTriggerDefinitionInputSchema.parse({ kind: 'pluginEvent', enabled: true,
                eventRef: { pluginId: 'acme.github', localId: 'issue-opened' }, sourceInstanceId: 'repository:42',
                sourceContractVersion: 3, sourceConfig: {}, displayLabel: 'acme/widgets', filter: null,
                maximumObservationAgeMs: null, observationTransport: { kind: 'checkpointedPull', watcherMaterializationRef: {
                    machineId: 'machine-1', pluginId: 'acme.github', materializationId: 'github-1',
                } } });
            if (value.kind !== 'pluginEvent' || !('sourceInstanceId' in value)) throw new Error('expected a configured event');
            const activityEvent = AutomationRunPluginEventTriggerEvidenceV1Schema.parse({
                v: 1, kind: 'pluginEvent', eventRef: value.eventRef, sourceSelectorId: '11111111-1111-4111-8111-111111111111',
                occurrenceId: 'github-delivery-1', occurredAt: 100, sourceInstanceId: value.sourceInstanceId,
                sourceContractVersion: 3, observationReceivedAt: 100, payload: {}, filter: { version: null, result: 'matched' },
            });
            if (change === 'actionRefused') {
                const { ActionsSettingsV1Schema } = await import('@happier-dev/protocol/actions/actionSettings');
                const { settingsParse } = await import('@/sync/domains/settings/settings');
                const state = getStorage().getState();
                state.applySettingsForScope({ serverId, accountId: 'account-a' }, settingsParse({ ...state.settings,
                    actionsSettingsV1: ActionsSettingsV1Schema.parse({ v: 1, actions: { 'workflow.trigger.test': { enabled: false } } }),
                }), 1);
            }
            const when = { kind: 'pluginEvent', value } as const;
            let changeWhen!: React.Dispatch<React.SetStateAction<typeof when>>;
            function Rows() {
                const [currentWhen, setWhen] = React.useState(when);
                changeWhen = setWhen;
                return <TriggerPluginEventRows testID="pending-event" when={currentWhen}
                    activityEvent={activityEvent} onChange={vi.fn()} machineId={null} serverId={null} />;
            }
            const screen = await renderScreen(<ModalProvider><Rows /></ModalProvider>);
            // The diagnostic owner is pure. Its promise is still pending in this
            // synchronous turn, so retire the draft/Account before flushing it.
            act(() => { screen.pressByTestId('pending-event-test'); });
            expect(screen.findByTestId('pending-event-test-result')).toBeNull();
            expect(screen.findByTestId('pending-event-test')?.props.disabled).toBe(true);
            act(() => {
                if (change === 'changedDraft') changeWhen({ ...when, value: { ...value, maximumObservationAgeMs: 1 } });
                if (change === 'changedAccount') {
                    const scope = getStorage().getState().profileScope;
                    if (!scope) throw new Error('expected an Account scope');
                    getStorage().setState({ profileScope: { ...scope, accountId: 'account-b' } });
                }
            });
            await act(async () => {});
            expect(screen.findByTestId('pending-event-test-result')).toBeNull();
            if (change === 'actionRefused') {
                expect(screen.findByType(WebAlertModal).props.config).toMatchObject({ title: 'common.error', message: expect.any(String) });
                // The real modal host retains its hidden entry through exit.
                // Assert the primitive count so a failure cannot traverse Fibers.
                vi.useFakeTimers();
                try {
                    await screen.pressByTestIdAsync('web-modal-button-0');
                    await act(async () => { await vi.advanceTimersByTimeAsync(motionTokens.overlay.modal.exitMs); });
                } finally { vi.useRealTimers(); }
                expect(screen.findAllByType(WebAlertModal).length).toBe(0);
            } else expect(screen.findAllByType(WebAlertModal).length).toBe(0);
        });
    it('says that steps run without asking only where the trigger runs steps', async () => {
        const { createDefaultWhen } = await import('./sessionTriggerForm');
        const render = (then: NonNullable<TriggerFormValue['then']>) => renderScreen(<TriggerPopover testID="asks" anchorRef={React.createRef()}
            onRequestClose={vi.fn()} whenKinds={['schedule']} sessionId={null} initial={{ when: createDefaultWhen('schedule'), enabled: true, then }}
            workflowOptions={[]} onSubmit={vi.fn<ExistingTriggerSubmit>(async () => {})} />);
        const workflow = await render({ kind: 'runWorkflow', ref: null, inputs: {} });
        expect(workflow.findByTestId('asks-steps-dont-ask')).not.toBeNull();
        await workflow.unmount();
        const reminder = await render({ kind: 'notifyMe', title: 'Report', message: 'Ready to read', channels: [] });
        expect(reminder.findByTestId('asks-send-to')).not.toBeNull();
        expect(reminder.findByTestId('asks-steps-dont-ask')).toBeNull();
    });
    it('points the trigger form back to its resolved anchor', async () => {
        const screen = await renderScreen(<TriggerPopover testID="anchored-trigger" anchorRef={React.createRef()}
            onRequestClose={vi.fn()} whenKinds={['turnEnds']} sessionId="session-1" initial={null}
            workflowOptions={[]} onSubmit={vi.fn<ExistingTriggerSubmit>(async () => {})} />);
        expect(screen.findByTestId('floating-overlay-arrow')).toBeTruthy();
    });
    it('seeds a new contextual Session subject with its portable Home independently of lifetime', async () => {
        const contextHome = await home.addHome({ name: 'Contextual trigger Home',
            serverUrl: 'https://context-trigger-home.test', serverIdentityId: 'srv_context_trigger_home',
            accountId: 'account-a', active: false });
        const { resolvePortableServerIdentityForRoutingId } = await import('@/sync/domains/server/resolvePortableServerIdentityForRoutingId');
        const portableHome = resolvePortableServerIdentityForRoutingId(contextHome);
        expect(portableHome).toBeTruthy();
        const submit = vi.fn<ExistingTriggerSubmit>(async () => {});
        const screen = await renderScreen(<TriggerPopover testID="context-trigger" anchorRef={React.createRef()}
            onRequestClose={vi.fn()} whenKinds={['turnEnds']} sessionId="watched-session" serverId={contextHome}
            initial={null} initialWhen={{ kind: 'turnEnds', sourceTurnId: 'turn-one' }} showThen={false}
            workflowOptions={[]} onSubmit={submit} />);
        await screen.pressByTestIdAsync('context-trigger-submit');
        expect(submit.mock.calls[0]?.[1].trigger).toEqual({ kind: 'sessionLifecycle', enabled: true,
            subject: { kind: 'session', serverId: portableHome, sessionId: 'watched-session' },
            events: ['parentTurnCompleted', 'parentTurnFailed', 'parentTurnCancelled'],
            policy: { kind: 'currentTurn', sourceTurnId: 'turn-one' } });
    });
    it('keeps a new contextual lifecycle draft unsaved for an unresolved contextual Home identity', async () => {
        const unresolvedHome = await home.addHome({ name: 'Unadopted Home', serverUrl: 'https://unadopted-trigger-home.test', accountId: 'account-a' });
        const { resolveServerCredentialAccountScope } = await import('@/sync/domains/scope/serverCredentialAccountScope');
        expect(await resolveServerCredentialAccountScope(unresolvedHome)).toMatchObject({ kind: 'bound' });
        const submit = vi.fn<ExistingTriggerSubmit>(async () => {});
        const screen = await renderScreen(<TriggerPopover testID="unresolved-context-trigger" anchorRef={React.createRef()}
            onRequestClose={vi.fn()} whenKinds={['turnEnds']} sessionId="watched-session" serverId={unresolvedHome}
            initial={null} showThen={false} workflowOptions={[]} onSubmit={submit} />);
        expect(screen.findByTestId('unresolved-context-trigger-submit')?.props.disabled).toBe(true);
        await screen.pressByTestIdAsync('unresolved-context-trigger-submit');
        expect(submit).not.toHaveBeenCalled();
        await home.addHome({ name: 'Resolved Home', serverUrl: 'https://unadopted-trigger-home.test',
            serverIdentityId: 'srv_resolved_trigger_home', accountId: 'account-a' });
        await screen.update(<TriggerPopover testID="unresolved-context-trigger" anchorRef={React.createRef()}
            onRequestClose={vi.fn()} whenKinds={['turnEnds']} sessionId="watched-session" serverId={unresolvedHome}
            initial={null} showThen={false} workflowOptions={[]} onSubmit={submit} />);
        await screen.pressByTestIdAsync('unresolved-context-trigger-submit');
        expect(submit.mock.calls[0]?.[1].trigger).toMatchObject({ kind: 'sessionLifecycle',
            subject: { kind: 'session', serverId: 'srv_resolved_trigger_home', sessionId: 'watched-session' } });
    });
    it.each(['schedule', 'turnEnds'] as const)('retains a saved %s choice for an unresolved contextual Home identity', async (kind) => {
        const { createDefaultWhen } = await import('./sessionTriggerForm');
        const unresolvedHome = await home.addHome({ name: 'Unadopted saved Home',
            serverUrl: 'https://unadopted-saved-trigger-home.test', accountId: 'account-a' });
        const submit = vi.fn<ExistingTriggerSubmit>(async () => {});
        const screen = await renderScreen(<TriggerPopover testID="unresolved-saved-trigger" anchorRef={React.createRef()}
            onRequestClose={vi.fn()} whenKinds={['schedule', 'turnEnds', 'needsYou']} sessionId="watched-session" serverId={unresolvedHome}
            initial={{ when: createDefaultWhen(kind), enabled: true, then: { kind: 'runWorkflow', ref: null, inputs: {} } }}
            showThen={false} workflowOptions={[]} onSubmit={submit} />);
        await screen.pressByTestIdAsync(`unresolved-saved-trigger-when:${kind === 'schedule' ? 'turnEnds' : 'needsYou'}`);
        await screen.pressByTestIdAsync('unresolved-saved-trigger-submit');
        expect(submit.mock.calls[0]?.[1].trigger?.kind).toBe(kind === 'schedule' ? 'schedule' : 'sessionLifecycle');
        if (kind === 'turnEnds') expect(submit.mock.calls[0]?.[1].trigger).toMatchObject({ events: ['userActionRequired'] });
        expect(submit.mock.calls[0]?.[1].trigger).not.toHaveProperty('subject');
    });
    it('authors a session-start trigger before session birth with a session-scoped prompt', async () => {
        const submit = vi.fn<Extract<React.ComponentProps<typeof TriggerPopover>, { creatingSession: true }>['onSubmit']>(async () => {});
        const screen = await renderScreen(<TriggerPopover testID="birth-trigger" anchorRef={React.createRef()}
            onRequestClose={vi.fn()} whenKinds={['sessionStarts', 'turnEnds']} sessionId={null} creatingSession
            initial={{ when: { kind: 'sessionStarts' }, enabled: true, then: { kind: 'sendPrompt', prompt: 'Prepare workspace' } }}
            workflowOptions={[]} onSubmit={submit} />);
        expect(screen.findByTestId('birth-trigger-submit')?.props.disabled).toBe(false);
        await screen.pressByTestIdAsync('birth-trigger-submit');
        expect(submit.mock.calls[0]?.[1]).toMatchObject({
            trigger: { kind: 'sessionLifecycle', enabled: true, events: ['sessionStarted'], policy: { kind: 'everyMatch' } },
            target: { kind: 'inline', definition: { defaults: { conversation: { kind: 'origin_session' } } } },
        });
        expect(submit.mock.calls[0]?.[1].trigger).not.toHaveProperty('sourceSessionId');
    });
    it('keeps an example inline and validates its declared inputs before attaching the trigger', async () => {
        const { WORKFLOW_STARTER_EXAMPLES_V1} = await import('@happier-dev/protocol/workflows/builtins/examples');
        const contextHome = await home.addHome({ name: 'Example trigger Home', serverUrl: 'https://example-trigger-home.test',
            serverIdentityId: 'srv_example_trigger_home', accountId: 'account-a', active: false });
        const submit = vi.fn<ExistingTriggerSubmit>(async () => {});
        const screen = await renderScreen(<TriggerPopover testID="example-trigger" anchorRef={React.createRef()}
            onRequestClose={vi.fn()} whenKinds={['turnEnds']} sessionId="session-1" serverId={contextHome} initial={null}
            workflowOptions={[]} onSubmit={submit} />);
        await act(async () => { screen.findAllByType(DropdownMenu).find((menu) => menu.props.testID === 'example-trigger-then')!.props.onSelect('example'); });
        await reportCollectionLayout(screen, 'workflow-examples:cards');
        await screen.pressByTestIdAsync('workflow-examples:ask-once:use');
        expect(screen.findByTestId('example-trigger-submit')?.props.disabled).toBe(true);
        await act(async () => { screen.changeTextByTestId('example-trigger-input-request', 'Review the changes'); });
        expect(screen.findByTestId('example-trigger-submit')?.props.disabled).toBe(false);
        await screen.pressByTestIdAsync('example-trigger-submit');
        expect(submit.mock.calls[0]?.[1]).toMatchObject({ target: { kind: 'inline',
            definition: WORKFLOW_STARTER_EXAMPLES_V1.find((entry) => entry.key === 'ask-once')!.definition },
            inputs: { request: 'Review the changes' } });
    });
    it.each(['workingTree', 'comparisonId'] as const)('saves comparison capture using %s', async mode => {
        const { getActionSpec } = await import('@happier-dev/protocol/actions/actionSpecs');
        const actionId = 'scm.diffSummary.capture';
        const comparisonId = 'a'.repeat(64);
        const submit = vi.fn<ExistingTriggerSubmit>(async () => {});
        const screen = await renderScreen(<TriggerPopover testID="capture-trigger" anchorRef={React.createRef()}
            onRequestClose={vi.fn()} whenKinds={['turnEnds']} sessionId="session-1" serverId={serverId}
            initial={{ when: { kind: 'turnEnds' }, enabled: true, then: {
                kind: 'doAction', actionId, input: mode === 'comparisonId' ? { comparisonId } : {},
            } }} workflowOptions={[]} onSubmit={submit} />);
        const edit = async (path: string, value: string) => {
            await act(async () => screen.changeTextByTestId(`capture-trigger-action-field-${path}`, value));
        };
        await edit('cwd', '/repo');
        if (mode === 'workingTree') await edit('source.kind', 'workingTree');
        await screen.pressByTestIdAsync('capture-trigger-submit');

        const target = submit.mock.lastCall?.[1].target;
        const action = target?.kind === 'inline' ? target.definition.blocks[0] : undefined;
        if (action?.kind !== 'action') throw new Error('Expected the comparison capture Action');
        expect(action.actionId).toBe(actionId);
        const input = Object.fromEntries(Object.entries(action.input).flatMap(([name, value]) =>
            value.kind === 'literal' ? [[name, value.value]] : []));
        expect(getActionSpec(actionId).inputSchema.parse(input)).toMatchObject(mode === 'workingTree'
            ? { cwd: '/repo', source: { kind: 'workingTree' } } : { cwd: '/repo', comparisonId });
    });

    it('shows defaults, refuses missing or invalid inputs, and submits typed edits', async () => {
        const { WORKFLOW_STARTER_EXAMPLES_V1 } = await import('@happier-dev/protocol/workflows/builtins/examples');
        const askOnce = WORKFLOW_STARTER_EXAMPLES_V1.find(example => example.key === 'ask-once')!.definition;
        const definition = WorkflowDefinitionV1Schema.parse({ ...askOnce, inputs: [...askOnce.inputs,
            { name: 'maxRounds', valueType: 'number', required: false, default: 3 },
            { name: 'useJudge', valueType: 'boolean', required: false, default: false },
        ] });
        const submit = vi.fn<ExistingTriggerSubmit>(async () => {});
        const screen = await renderScreen(<TriggerPopover testID="typed-trigger" anchorRef={React.createRef()}
            onRequestClose={vi.fn()} whenKinds={['turnEnds']} sessionId="session-1" serverId={serverId}
            initial={{ when: { kind: 'turnEnds' }, enabled: true,
                then: { kind: 'kept', target: { kind: 'inline', definition }, inputs: {} } }}
            workflowOptions={[]} onSubmit={submit} />);
        const field = (name: string) => screen.findByTestId(`typed-trigger-input-${name}`);
        expect(field('maxRounds')?.props.value).toBe('3');
        expect(screen.findByTestId('typed-trigger-submit')?.props.disabled).toBe(true);
        await act(async () => { screen.changeTextByTestId('typed-trigger-input-request', 'Review the changes'); });
        await act(async () => { screen.changeTextByTestId('typed-trigger-input-maxRounds', '3e'); });
        expect(field('maxRounds')?.props.value).toBe('3e');
        expect(screen.findByTestId('typed-trigger-submit')?.props.disabled).toBe(true);
        await screen.pressByTestIdAsync('typed-trigger-submit');
        expect(submit).not.toHaveBeenCalled();
        await act(async () => { screen.changeTextByTestId('typed-trigger-input-maxRounds', '5'); });
        expect(screen.findByTestId('typed-trigger-submit')?.props.disabled).toBe(false);
        await act(async () => { screen.pressByTestId('typed-trigger-submit'); });
        expect(submit.mock.calls[0]?.[1]).toMatchObject({ target: { kind: 'inline', definition },
            inputs: { request: 'Review the changes', maxRounds: 5, useJudge: false } });
    });

    it.each([null, 'launcher-session'])('saves lifecycle Review parameters without fixing the initial Session (%s)', async sessionId => {
        const { buildReviewStartWorkflowDraftSeed } = await import('@/components/sessions/runs/launcher/reviewStartWorkflowDraft');
        const { validateWorkflowEditorDraft } = await import('@/sync/domains/workflows/workflowAuthoring');
        const seed = buildReviewStartWorkflowDraftSeed({ input: { sessionId: 'launcher-session', scope: 'repository',
            reviewers: [{ kind: 'engine', engineId: 'codex', includeSessionTranscript: true }] },
            instructions: 'Review the current changes.', sourceSession: { serverId, sessionId: 'launcher-session' }, name: 'Review habit',
            project: { machineId: 'machine-1', directory: '/repo' }, executionTarget: 'session' });
        if (!seed.draft) throw new Error('Expected Review draft');
        const definition = validateWorkflowEditorDraft(seed.draft).normalizedDefinition;
        if (!definition) throw new Error('Expected saved Review definition');
        const submit = vi.fn<ExistingTriggerSubmit>(async () => {});
        const screen = await renderScreen(<TriggerPopover testID="lifecycle-review-trigger" anchorRef={React.createRef()}
            onRequestClose={vi.fn()} whenKinds={['turnEnds']} sessionId={sessionId} serverId={serverId}
            initial={{ when: { kind: 'turnEnds' }, enabled: true,
                then: { kind: 'kept', target: { kind: 'inline', definition }, inputs: {} } }}
            workflowOptions={[]} onSubmit={submit} />);
        expect(screen.findByTestId('lifecycle-review-trigger-submit')?.props.disabled).toBe(false);
        await screen.pressByTestIdAsync('lifecycle-review-trigger-submit');
        expect(submit).toHaveBeenCalled();
        expect(submit.mock.calls[0]?.[1].inputs).not.toHaveProperty('sourceSession');
    });

    it('leaves an origin Session default for the new-session trigger claim to bind', async () => {
        const submit = vi.fn<Extract<React.ComponentProps<typeof TriggerPopover>, { creatingSession: true }>['onSubmit']>(async () => {});
        const screen = await renderScreen(<TriggerPopover testID="new-review-trigger" anchorRef={React.createRef()}
            onRequestClose={vi.fn()} whenKinds={['sessionStarts']} creatingSession sessionId={null} serverId={serverId}
            initial={{ when: { kind: 'sessionStarts' }, enabled: true,
                then: { kind: 'runWorkflow', ref: 'builtin:review-and-converge',
                    inputs: { reviewers: [{ kind: 'engine', engineId: 'codex', includeSessionTranscript: true }] } } }}
            workflowOptions={[{ ref: 'builtin:review-and-converge', title: 'Review & converge' }]} onSubmit={submit} />);
        expect(screen.findByTestId('new-review-trigger-submit')?.props.disabled).toBe(false);
        await screen.pressByTestIdAsync('new-review-trigger-submit');
        expect(submit).toHaveBeenCalled();
        expect(submit.mock.calls[0]?.[1].inputs).not.toHaveProperty('reviewSession');
    });

    it('keeps JSON drafts distinct from string values and preserves an explicit false input on reopen', async ({ onTestFinished }) => {
        // Plugin definition content is Account-scoped; this fixture must establish its disclosure scope.
        const previousScope = getStorage().getState().profileScope;
        const previousApplied = getAppliedActiveServerSnapshot();
        const previousAvailable = isAppliedActiveServerRuntimeAvailable();
        publishAppliedActiveServerSnapshot(getActiveServerSnapshot());
        getStorage().setState({ profileScope: { serverId, accountId: 'account-a' } });
        onTestFinished(async () => { await act(async () => {
            getStorage().setState({ profileScope: previousScope });
            publishAppliedActiveServerSnapshot(previousApplied, previousAvailable);
        }); });
        const definition = WorkflowDefinitionV1Schema.parse({ version: 1, defaults: {}, inputs: [
            { name: 'payload', valueType: 'json', required: true },
            { name: 'announce', valueType: 'boolean', required: false, default: true },
        ], blocks: [{ kind: 'step', id: 'first', document: { text: 'Review', references: [], attachments: [] },
            input: [], result: { kind: 'text' } }] });
        const submit = vi.fn<ExistingTriggerSubmit>(async () => {});
        const ref = 'plugin:example.workflows/review';
        const machine = createMachineFixture({ id: 'trigger-inputs-machine', activeAt: Date.now(), storageMode: 'plain',
            access: createPlainMachineRowFixture({ id: 'trigger-inputs-machine', accountId: 'account-a' }).access });
        await publishMachineInventoryForTest({ serverId, accountId: 'account-a' }, [machine]);
        home.answer(serverId, `/v1/machines/${machine.id}`, { body: {
            machine: createPlainMachineRowFixture({ id: machine.id, accountId: 'account-a' }),
        } });
        machineRpc.mockImplementation(async (request) => request.method === `${machine.id}:${RPC_METHODS.DAEMON_MERGED_CONTRIBUTION_REGISTRY_PROJECTION_DESCRIBE}`
            ? { protocolVersion: 1, projection: PluginProjectionV2Schema.parse({ v: 2, generation: 1,
                installedPackagesById: { 'example.workflows': { id: 'example.workflows', displayName: 'Example workflows', version: '1.0.0', enabled: true,
                    source: { kind: 'path', locator: '/plugins/example.workflows' } } }, familiesById: { workflows: { family: 'workflows', entriesById: {
                    'example.workflows/review': { id: 'example.workflows/review', pluginId: 'example.workflows', pluginVersion: '1.0.0',
                        definition: { id: 'review', title: 'Review', definition } },
                } } } }) } : { error: 'method_not_found' });
        const screen = await renderScreen(<TriggerPopover testID="json-trigger" anchorRef={React.createRef()}
            onRequestClose={vi.fn()} whenKinds={['turnEnds']} sessionId="session-1"
            initial={{ when: { kind: 'turnEnds' }, enabled: true,
                then: { kind: 'runWorkflow', ref, inputs: { payload: 'Saved JSON string', announce: false } } }}
            workflowOptions={[{ ref, title: 'Review' }]} onSubmit={submit} />);
        await waitForHomeGovernance(async () => {
            await act(async () => {});
            expect(screen.findByTestId('json-trigger-input-payload')?.props.value, JSON.stringify({
                methods: machineRpc.mock.calls.map(([request]) => request.method),
                paths: home.requests.map(request => request.path),
            })).toBe('"Saved JSON string"');
        });
        await act(async () => { screen.changeTextByTestId('json-trigger-input-payload', '{"unfinished":'); });
        expect(screen.findByTestId('json-trigger-input-payload')?.props.value).toBe('{"unfinished":');
        await screen.pressByTestIdAsync('json-trigger-submit');
        expect(submit).not.toHaveBeenCalled();
        await act(async () => { screen.changeTextByTestId('json-trigger-input-payload', '{"valid":true}'); });
        await screen.pressByTestIdAsync('json-trigger-submit');
        expect(submit.mock.calls[0]?.[1].inputs).toEqual({ payload: { valid: true }, announce: false });
    });
});

describe('a workflow trigger in its popover (07 S4)', () => {
    it.each(['runs-in', 'runs-in-session'] as const)('waits for %s intent before reading unopened prompt destinations', async (field) => {
        const { createDefaultWhen } = await import('./sessionTriggerForm');
        const { AsyncLocalStorage } = getVitestNodeBuiltin<typeof import('node:async_hooks')>('node:async_hooks');
        // Keep the real chooser and Sync running: async context attributes HTTP
        // reads to this user intent without replacing any internal reader.
        const intent = new AsyncLocalStorage<'chooser' | 'bootstrap'>();
        onTestFinished(() => intent.disable());
        const chooserSnapshots: unknown[] = [];
        const bootstrapSnapshots: unknown[] = [];
        const unattributedSnapshots: unknown[] = [];
        const session = createPlainSessionCurrentProjectionRecordFixture({ id: 'unopened-prompt', active: true, metadata: {
            flavor: 'claude', claudeSessionId: 'resume', claudeTranscriptPath: '/tmp/prompt.jsonl',
            machineId: 'machine-1', path: '/repo', host: 'host', name: 'Unopened prompt destination',
        } });
        const batch = createSessionReadBatchHttpBoundary(request => request.path === `/v2/sessions/${session.id}`
            ? Response.json({ session }) : undefined);
        const served = await intent.run('bootstrap', () => serveAccountHomes({ homes: [{ key: 'prompt', serverUrl: 'https://trigger-demand.test', accountId: 'prompt-account', currentAccount: true }],
            route: request => {
                if (request.path === '/v2/sessions/read-batch') {
                    const initiator = intent.getStore();
                    (initiator === 'chooser' ? chooserSnapshots
                        : initiator === 'bootstrap' ? bootstrapSnapshots : unattributedSnapshots).push(request.body);
                }
                if (request.path === '/v2/sessions') return Response.json({ sessions: [session], nextCursor: null, hasNext: false });
                if (request.path === '/v2/sessions/archived' || request.path === '/v2/sessions/active') {
                    return Response.json({ sessions: [], nextCursor: null, hasNext: false });
                }
                return batch.handle(request);
            } }));
        onTestFinished(() => served.dispose());
        const promptServerId = served.homes.prompt!.id;
        getStorage().setState({ isDataReady: true, sessions: {}, sessionListRowsByServerId: {} });
        const beforeMount = served.requests.length;
        const screen = await renderScreen(<TriggerPopover testID="demand-prompt" anchorRef={React.createRef()}
            onRequestClose={vi.fn()} whenKinds={['schedule']} sessionId={null} serverId={promptServerId} machineId="machine-1"
            initial={{ when: createDefaultWhen('schedule'), enabled: true, then: { kind: 'sendPrompt',
                prompt: 'Summarize the night', selection: {}, ...(field === 'runs-in-session'
                    ? { runsIn: { kind: 'session', sessionId: 'retained', machineId: 'machine-1' } as const } : {}) } }}
            workflowOptions={[]} onSubmit={vi.fn<ExistingTriggerSubmit>(async () => {})} />);
        const { resolveServerCredentialAccountScope } = await import('@/sync/domains/scope/serverCredentialAccountScope');
        await act(async () => { expect((await resolveServerCredentialAccountScope(promptServerId)).kind).toBe('bound'); });
        expect(served.requests.slice(beforeMount).filter(request => request.path === '/v2/sessions/read-batch'
            || request.path === '/v2/sessions/archived')).toHaveLength(0);
        const menu = () => screen.findAllByType(DropdownMenu).find(node => node.props.testID === `demand-prompt-${field}`)!;
        await intent.run('chooser', async () => {
            await act(async () => { menu().props.onOpenChange(true); });
            await waitForHomeGovernance(() => {
                const items = menu().props.items as readonly { id: string; disabled?: boolean }[];
                expect(field === 'runs-in' ? items.find(item => item.id === 'session')?.disabled
                    : items.some(item => item.id === session.id)).toBe(field === 'runs-in' ? undefined : true);
            });
        });
        expect(served.requests.some(request => request.path === '/v2/sessions/archived')).toBe(true);
        // Current list rows omit documents. The demanded inventory admits its
        // owner projection in one snapshot cohort; the chooser must reuse it,
        // without a second detail read, turns/messages or opening a Session.
        expect(getStorage().getState().sessions[session.id]).toBeUndefined();
        const snapshot = expect.objectContaining({ sessionIds: [session.id],
            includeSnapshot: true, includeTurns: false, includeMessages: false });
        expect(unattributedSnapshots).toEqual([]);
        expect(chooserSnapshots).toEqual([snapshot]);
        // Bootstrap is independent of opening this chooser. It may race the
        // inventory, but has at most one snapshot-only cohort for this Home.
        expect(bootstrapSnapshots.length).toBeLessThanOrEqual(1);
        for (const request of bootstrapSnapshots) expect(request).toEqual(snapshot);
        await screen.unmount();
    });
    it('says a failed Session read on "A session…" and retries it in place until the Session is offered', async () => {
        const { createDefaultWhen } = await import('./sessionTriggerForm');
        const session = createPlainSessionCurrentProjectionRecordFixture({ id: 'retry-destination', active: true, metadata: {
            flavor: 'claude', claudeSessionId: 'resume', claudeTranscriptPath: '/tmp/retry.jsonl',
            machineId: 'machine-1', path: '/repo', host: 'host', name: 'Nightly summary',
        } });
        let failing = true;
        const batch = createSessionReadBatchHttpBoundary(request => request.path === `/v2/sessions/${session.id}`
            ? Response.json({ session }) : undefined);
        const served = await serveAccountHomes({ homes: [{ key: 'retry', serverUrl: 'https://trigger-retry.test', accountId: 'retry-account', currentAccount: true }],
            route: request => {
                if (request.path === '/v2/sessions') return Response.json({ sessions: [session], nextCursor: null, hasNext: false });
                // The detailed inventory's own page fails; the Home itself stays reachable.
                if (request.path === '/v2/sessions/archived') return failing ? new Response('unavailable', { status: 503 })
                    : Response.json({ sessions: [], nextCursor: null, hasNext: false });
                if (request.path === '/v2/sessions/active') return Response.json({ sessions: [], nextCursor: null, hasNext: false });
                return batch.handle(request);
            } });
        onTestFinished(() => served.dispose());
        const retryServerId = served.homes.retry!.id;
        getStorage().setState({ isDataReady: true, sessions: {}, sessionListRowsByServerId: {} });
        const screen = await renderScreen(<TriggerPopover testID="retry-prompt" anchorRef={React.createRef()}
            onRequestClose={vi.fn()} whenKinds={['schedule']} sessionId={null} serverId={retryServerId} machineId="machine-1"
            initial={{ when: createDefaultWhen('schedule'), enabled: true, then: { kind: 'sendPrompt', prompt: 'Summarize the night', selection: {} } }}
            workflowOptions={[]} onSubmit={vi.fn<ExistingTriggerSubmit>(async () => {})} />);
        const { resolveServerCredentialAccountScope } = await import('@/sync/domains/scope/serverCredentialAccountScope');
        await act(async () => { expect((await resolveServerCredentialAccountScope(retryServerId)).kind).toBe('bound'); });
        const menu = () => screen.findAllByType(DropdownMenu).find(node => node.props.testID === 'retry-prompt-runs-in')!;
        const sessionChoice = () => (menu().props.items as readonly { id: string; disabled?: boolean; subtitle?: string }[])
            .find(item => item.id === 'session');
        await act(async () => { menu().props.onOpenChange(true); });
        await waitForHomeGovernance(() => expect(sessionChoice()?.subtitle).toBe('workflows.conversation.sessionsFailedRetry'));
        expect(sessionChoice()?.disabled).not.toBe(true);
        failing = false;
        // The person's own press on the open menu's row, not a call into the select's handler.
        await screen.pressByTestIdAsync('retry-prompt-runs-in:session');
        expect(menu().props.open).toBe(true);
        await waitForHomeGovernance(() => expect(sessionChoice()?.subtitle).toBeUndefined());
        expect(sessionChoice()?.disabled).not.toBe(true);
        await screen.unmount();
    });
    it('keeps the saved Session on mode reselection and honors an explicit Session change', async () => {
        const { createDefaultWhen } = await import('./sessionTriggerForm');
        const { TriggerTargetV1Schema } = await import('@happier-dev/protocol/workflows/triggers/triggerTargetV1');
        const { resolveWorkflowStepSelectionV1 } = await import('@happier-dev/protocol/workflows/workflowStepSelectionV1');
        const records = ['first-destination', 'saved-destination'].map(id =>
            createPlainSessionCurrentProjectionRecordFixture({ id, active: true, metadata: {
                flavor: 'claude', claudeSessionId: id, claudeTranscriptPath: '/tmp/destination.jsonl',
                machineId: 'machine-1', path: '/repo', host: 'host', name: id,
            } }));
        const batch = createSessionReadBatchHttpBoundary(request => {
            const session = records.find(record => request.path === `/v2/sessions/${record.id}`);
            return session === undefined ? undefined : Response.json({ session });
        });
        const served = await serveAccountHomes({ homes: [{ key: 'destinations', serverUrl: 'https://trigger-destinations.test',
            accountId: 'destination-account', currentAccount: true }],
            route: request => {
                if (request.path === '/v2/sessions') return Response.json({ sessions: records, nextCursor: null, hasNext: false });
                if (request.path === '/v2/sessions/archived' || request.path === '/v2/sessions/active') {
                    return Response.json({ sessions: [], nextCursor: null, hasNext: false });
                }
                return batch.handle(request);
            } });
        onTestFinished(() => served.dispose());
        const destinationServerId = served.homes.destinations!.id;
        getStorage().setState({ isDataReady: true, sessions: {}, sessionListRowsByServerId: {} });
        const submit = vi.fn<ExistingTriggerSubmit>(async () => {});
        const screen = await renderScreen(<TriggerPopover testID="keep-destination" anchorRef={React.createRef()}
            onRequestClose={vi.fn()} whenKinds={['schedule']} sessionId={null} serverId={destinationServerId} machineId="machine-1"
            initial={{ when: createDefaultWhen('schedule'), enabled: true, then: { kind: 'sendPrompt', prompt: 'Summarize the night',
                runsIn: { kind: 'session', sessionId: 'saved-destination', machineId: 'machine-1' } } }}
            workflowOptions={[]} onSubmit={submit} />);
        const menu = (suffix: string) => screen.findAllByType(DropdownMenu)
            .find(node => node.props.testID === `keep-destination-runs-in${suffix}`)!;
        await act(async () => { menu('').props.onOpenChange(true); });
        await waitForHomeGovernance(() => expect((menu('-session').props.items as MenuItems).slice(0, 2).map(item => item.id))
            .toEqual(['first-destination', 'saved-destination']));
        await screen.pressByTestIdAsync('keep-destination-runs-in:session');
        await screen.pressByTestIdAsync('keep-destination-submit');

        const submittedConversation = () => {
            const target = TriggerTargetV1Schema.parse(submit.mock.lastCall?.[1].target);
            if (target.kind !== 'inline') throw new Error('Expected an inline prompt');
            const step = target.definition.blocks[0];
            return resolveWorkflowStepSelectionV1({ defaults: target.definition.defaults,
                step: step?.kind === 'step' ? step.execution : undefined, purpose: 'authoring' }).selection.conversation;
        };
        expect(submittedConversation()).toEqual({ kind: 'existing_session', sessionId: 'saved-destination', machineId: 'machine-1' });

        await act(async () => { menu('-session').props.onOpenChange(true); });
        await waitForHomeGovernance(() => expect(menu('-session').props.items)
            .toContainEqual(expect.objectContaining({ id: 'first-destination' })));
        await act(async () => { menu('-session').props.onSelect('first-destination'); });
        await screen.pressByTestIdAsync('keep-destination-submit');
        expect(submittedConversation()).toEqual({ kind: 'existing_session', sessionId: 'first-destination', machineId: 'machine-1' });
    });

    it('calls a stored Session unavailable only once a settled read no longer offers it', async () => {
        const { createDefaultWhen } = await import('./sessionTriggerForm');
        const session = createPlainSessionCurrentProjectionRecordFixture({ id: 'offered-destination', active: true, metadata: {
            flavor: 'claude', claudeSessionId: 'resume', claudeTranscriptPath: '/tmp/offered.jsonl',
            machineId: 'machine-1', path: '/repo', host: 'host', name: 'Nightly summary',
        } });
        const batch = createSessionReadBatchHttpBoundary(request => request.path === `/v2/sessions/${session.id}`
            ? Response.json({ session }) : undefined);
        const served = await serveAccountHomes({ homes: [{ key: 'stored', serverUrl: 'https://trigger-stored.test', accountId: 'stored-account', currentAccount: true }],
            route: request => {
                if (request.path === '/v2/sessions') return Response.json({ sessions: [session], nextCursor: null, hasNext: false });
                if (request.path === '/v2/sessions/archived' || request.path === '/v2/sessions/active') {
                    return Response.json({ sessions: [], nextCursor: null, hasNext: false });
                }
                return batch.handle(request);
            } });
        onTestFinished(() => served.dispose());
        const storedServerId = served.homes.stored!.id;
        getStorage().setState({ isDataReady: true, sessions: {}, sessionListRowsByServerId: {}, deletedSessionIds: {} });
        const screen = await renderScreen(<TriggerPopover testID="stored-prompt" anchorRef={React.createRef()}
            onRequestClose={vi.fn()} whenKinds={['schedule']} sessionId={null} serverId={storedServerId} machineId="machine-1"
            initial={{ when: createDefaultWhen('schedule'), enabled: true, then: { kind: 'sendPrompt', prompt: 'Summarize the night', selection: {},
                runsIn: { kind: 'session', sessionId: 'not-offered-destination', machineId: 'machine-1' } } }}
            workflowOptions={[]} onSubmit={vi.fn<ExistingTriggerSubmit>(async () => {})} />);
        const { resolveServerCredentialAccountScope } = await import('@/sync/domains/scope/serverCredentialAccountScope');
        await act(async () => { expect((await resolveServerCredentialAccountScope(storedServerId)).kind).toBe('bound'); });
        const menu = () => screen.findAllByType(DropdownMenu).find(node => node.props.testID === 'stored-prompt-runs-in-session')!;
        const stored = () => (menu().props.items as readonly { id: string; title: string; disabled?: boolean; subtitle?: string }[])
            .find(item => item.id === 'not-offered-destination');
        // Closed, nothing has read the Sessions: an unloaded Session is not a missing one.
        expect(stored()).toMatchObject({ title: 'workflows.conversation.savedSession' });
        expect(stored()?.disabled).not.toBe(true);
        await act(async () => getStorage().setState({ sessions: { 'not-offered-destination': createSessionFixture({
            id: 'not-offered-destination', serverId: storedServerId, metadata: {
                ...createSessionFixture().metadata!, name: 'Private schedule', path: '/secret',
            },
        }) } }));
        expect(stored()?.title).toBe('Private schedule');
        await act(async () => {
            getStorage().getState().applySettingsLocal({ sessionListHiddenTagIdsWhileRecording: { [storedServerId]: ['private'] } });
            getStorage().getState().setSessionTagAssignmentsOptimistic(storedServerId, 'not-offered-destination', ['private']);
            setScreenSharingPrivacyActive(true);
        });
        expect(stored()).toMatchObject({ title: 'workflows.conversation.savedSession' });
        expect(stored()?.disabled).not.toBe(true);
        await act(async () => { setScreenSharingPrivacyActive(false); getStorage().setState({ sessions: {} }); });
        await act(async () => { menu().props.onOpenChange(true); });
        await waitForHomeGovernance(() => expect(stored()).toMatchObject({ disabled: true,
            title: 'workflows.conversation.unavailableSession', subtitle: 'workflows.conversation.sessionNotHere' }));
        await screen.unmount();
    });
    it.each(['account', 'session'] as const)('does not submit a retired prompt destination from the %s editor, but keeps an unloaded destination', async (scope) => {
        const { buildTriggerTarget, createDefaultWhen, readTriggerThen } = await import('./sessionTriggerForm');
        const { TriggerTargetV1Schema } = await import('@happier-dev/protocol/workflows/triggers/triggerTargetV1');
        const { resolveWorkflowStepSelectionV1 } = await import('@happier-dev/protocol/workflows/workflowStepSelectionV1');
        const original = TriggerTargetV1Schema.parse(buildTriggerTarget({ kind: 'sendPrompt', prompt: 'Summarize the night',
            runsIn: { kind: 'session', sessionId: 'destination', machineId: 'machine-1' } }, 'account'));
        const submit = vi.fn<ExistingTriggerSubmit>(async () => {});
        getStorage().setState({ isDataReady: true, sessions: {}, deletedSessionIds: {} });
        const screen = await renderScreen(<TriggerPopover testID="retired-target" anchorRef={React.createRef()}
            onRequestClose={vi.fn()} whenKinds={['schedule']} sessionId={scope === 'account' ? null : 'scope-session'}
            serverId={serverId} machineId="machine-1"
            initial={{ when: createDefaultWhen('schedule'), enabled: true, then: readTriggerThen(original) }}
            workflowOptions={[]} onSubmit={submit} />);
        // Absence from the hydrated list does not mean deletion: archived and unloaded targets stay valid.
        expect(screen.findByTestId('retired-target-submit')?.props.disabled).toBe(false);
        const session = createSessionFixture({ id: 'destination', serverId, metadata: {
            ...createSessionFixture().metadata!, machineId: 'machine-1', path: '/repo',
            flavor: 'claude', claudeSessionId: 'resume-destination', claudeTranscriptPath: '/tmp/destination.jsonl',
        } });
        const replacement = createSessionFixture({ id: 'replacement', serverId, metadata: {
            ...session.metadata!, claudeSessionId: 'resume-replacement', claudeTranscriptPath: '/tmp/replacement.jsonl',
        } });
        await act(async () => { getStorage().setState({ sessions: { [session.id]: session, [replacement.id]: replacement } }); });
        await act(async () => { getStorage().getState().deleteSession(session.id, 'other-home'); });
        expect(screen.findByTestId('retired-target-submit')?.props.disabled).toBe(false);
        await act(async () => { getStorage().getState().deleteSession(session.id, serverId); });
        expect(screen.findByTestId('retired-target-submit')?.props.disabled).toBe(true);
        if (scope === 'account') {
            // The stored Session stays named with why it cannot be chosen, never an empty "Choose…".
            const storedMenu = screen.findAllByType(DropdownMenu).find(menu => menu.props.testID === 'retired-target-runs-in-session');
            const stored = storedMenu?.props.items.find((item: { id: string }) => item.id === session.id);
            // The value is short enough to survive a narrow panel; the explanation is the field's helper text.
            expect(stored).toMatchObject({ disabled: true, title: 'workflows.conversation.unavailableSession',
                subtitle: 'workflows.conversation.sessionGone' });
            expect(storedMenu?.props.itemTrigger.field).toMatchObject({ invalid: true });
        }
        await screen.pressByTestIdAsync('retired-target-submit');
        expect(submit).not.toHaveBeenCalled();
        if (scope === 'account') {
            const sessions = () => screen.findAllByType(DropdownMenu).find(menu => menu.props.testID === 'retired-target-runs-in-session')!;
            // 9c718cad7e/fe9de9f1f7 defer candidate projection until the chooser is opened.
            await act(async () => { sessions().props.onOpenChange(true); });
            await waitForHomeGovernance(() => expect(sessions().props.items).toContainEqual(expect.objectContaining({ id: replacement.id })));
            await act(async () => { sessions().props.onSelect(replacement.id); });
            expect(screen.findByTestId('retired-target-submit')?.props.disabled).toBe(false);
            await screen.pressByTestIdAsync('retired-target-submit');
            const target = TriggerTargetV1Schema.parse(submit.mock.calls[0]?.[1].target);
            if (target.kind !== 'inline') throw new Error('Expected an inline prompt');
            const step = target.definition.blocks[0];
            expect(resolveWorkflowStepSelectionV1({ defaults: target.definition.defaults,
                step: step?.kind === 'step' ? step.execution : undefined, purpose: 'authoring' }).selection.conversation)
                .toEqual({ kind: 'existing_session', sessionId: replacement.id, machineId: 'machine-1' });
        }
    });
    it('chooses where an Account prompt runs from one select whose unavailable choice keeps its reason', async () => {
        const { createDefaultWhen } = await import('./sessionTriggerForm');
        const submit = vi.fn<ExistingTriggerSubmit>(async () => {});
        const screen = await renderScreen(<TriggerPopover testID="runs-in" anchorRef={React.createRef()}
            onRequestClose={vi.fn()} whenKinds={['schedule']} sessionId={null}
            initial={{ when: createDefaultWhen('schedule'), enabled: true,
                then: { kind: 'sendPrompt', prompt: 'Summarize the night', selection: {} } }}
            workflowOptions={[]} onSubmit={submit} />);
        // Three long choices do not fit a segmented bar in a popover or on a phone (DESIGN-18 T1).
        const runsIn = () => screen.findAllByType(DropdownMenu).find((menu) => menu.props.testID === 'runs-in-runs-in');
        const select = runsIn();
        if (select === undefined) throw new Error('expected Runs in to be a select');
        expect(select.props.selectedId).toBe('newSession');
        expect(select.props.items.find((item: { id: string }) => item.id === 'session'))
            .toMatchObject({ disabled: true, subtitle: 'workflows.triggers.then.noSessionOnMachine' });
        await act(async () => { select.props.onSelect('backgroundRun'); });
        expect(runsIn()?.props.selectedId).toBe('backgroundRun');
    });
    it('edits a saved interval as itself: no session copy, its repeat shown, Done writes the same interval', async () => {
        const { FieldValueItem } = await import('@/components/ui/forms/FieldValueItem');
        const submit = vi.fn<ExistingTriggerSubmit>(async () => {});
        const screen = await renderScreen(<TriggerPopover testID="wf-trigger" anchorRef={React.createRef()}
            onRequestClose={vi.fn()} whenKinds={['schedule']} sessionId={null} showThen={false}
            initial={{ when: { kind: 'schedule', schedule: null, expression: '', everyMs: 3_720_001, timezone: 'Europe/Zurich' },
                then: { kind: 'runWorkflow', ref: null, inputs: {} }, enabled: true }}
            workflowOptions={[]} onSubmit={submit} onDelete={vi.fn(async () => {})} />);
        // "Continues this session on a schedule" is a session trigger's description, not a workflow's.
        expect(screen.getTextContent()).not.toContain('workflows.triggers.kindDescription.schedule');
        // The interval reads as its own repeat, not as an empty schedule field.
        expect(screen.findHostByTestId('wf-trigger-repeat:interval')).not.toBeNull();
        expect(screen.findAllByType(FieldValueItem).find(row => row.props.testID === 'wf-trigger-period')?.props.value).toBe(String(3_720_001 / 60_000));
        expect(screen.findByTestId('wf-trigger-expression')).toBeNull();
        await screen.pressByTestIdAsync('wf-trigger-submit');
        expect(submit.mock.calls[0]?.[1].trigger).toEqual({
            kind: 'schedule', enabled: true,
            schedule: { kind: 'interval', scheduleExpr: null, everyMs: 3_720_001, timezone: 'Europe/Zurich' },
        });
    });
});

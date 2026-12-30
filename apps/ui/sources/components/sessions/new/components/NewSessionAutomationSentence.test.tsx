import * as React from 'react';
import { act } from 'react-test-renderer';

import { describe, expect, it, vi } from 'vitest';
import type { SessionInitialTriggerV1 } from '@happier-dev/protocol/workflows/triggers/workflowTriggerActionsV1';

import { renderScreen, waitForTestEvent } from '@/dev/testkit';
import { weekdayName } from '@/components/workflows/triggers/formatTriggerSummary';
import { formatOnceScheduleInstant } from '@/components/workflows/triggers/triggerSchedule';
import type { NewSessionAutomationTriggerDraft } from '@/sync/domains/automations/automationDraft';

import type { NewSessionAutomationControls } from '../hooks/screenModel/useNewSessionAutomationCreation';
import { installNewSessionScreenModelCommonModuleMocks } from '../hooks/newSessionScreenModelTestHelpers';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
// `@/text` is the testkit's key-returning boundary: assertions read translation keys.

installNewSessionScreenModelCommonModuleMocks();

// Overlay portals are a platform boundary; the chip, the sentence and its menus stay real.
vi.mock('@/components/ui/popover', async (importOriginal) => {
    const { createInlinePopoverModuleMock } = await import('@/dev/testkit/mocks/popover');
    return createInlinePopoverModuleMock(importOriginal, { maxHeight: 640, maxWidth: 432, placement: 'bottom' });
});

const { createNewSessionTriggersActionChip, SessionAutomationDraftPopover } = await import('./NewSessionTriggersActionChip');

type Availability = NewSessionAutomationControls['availability'];

/** The composer's Create automation state, as the screen model hands it to the chip. */
function useComposerAutomation(availability: Availability, prompt: string, initial: readonly NewSessionAutomationTriggerDraft[], canSave: boolean) {
    const [triggers, setTriggers] = React.useState(initial);
    const openEditor = React.useRef(vi.fn<NewSessionAutomationControls['openEditor']>(() => null)).current;
    const controls: NewSessionAutomationControls = { availability, triggers, ...(canSave ? { replaceTriggers: setTriggers } : {}),
        readPrompt: () => prompt, openEditor };
    return controls;
}

async function renderChip(params: Readonly<{ availability?: Availability; prompt?: string; scheduled?: readonly NewSessionAutomationTriggerDraft[]; canSave?: boolean; thisSessionUnavailable?: boolean;
    initialTriggerRunsOn?: Parameters<typeof createNewSessionTriggersActionChip>[0]['initialTriggerRunsOn'] }>) {
    const state: { initial: SessionInitialTriggerV1[]; scheduled: readonly NewSessionAutomationTriggerDraft[]; closed: number;
        controls: NewSessionAutomationControls | null } = { initial: [], scheduled: [], closed: 0, controls: null };
    function Probe() {
        const [initialTriggers, setInitialTriggers] = React.useState<SessionInitialTriggerV1[]>([]);
        const controls = useComposerAutomation(params.availability ?? 'available', params.prompt ?? '', params.scheduled ?? [], params.canSave !== false);
        state.initial = initialTriggers;
        state.scheduled = controls.triggers;
        state.controls = controls;
        const chip = createNewSessionTriggersActionChip({ initialTriggers, onInitialTriggersChange: setInitialTriggers,
            ...(params.availability === undefined ? {} : { newSessionAutomation: controls }), machineId: 'machine-a', serverId: null,
            initialTriggerRunsOn: params.initialTriggerRunsOn,
            ...(params.thisSessionUnavailable ? { thisSessionUnavailable: true } : {}) });
        return chip.renderCollapsedPopover?.({ anchorRef: React.createRef(), onRequestClose: () => { state.closed += 1; } }) ?? null;
    }
    const screen = await renderScreen(<Probe />);
    const disabled = (testID: string) => {
        const host = screen.findHostByTestId(testID);
        return host?.props.accessibilityState?.disabled === true || host?.props.disabled === true || host?.props['aria-disabled'] === true;
    };
    return { screen, state, disabled };
}

/** A sentence menu opens on the frame after its press (`DropdownMenu` schedules it); let that frame run. */
async function openMenu(screen: Awaited<ReturnType<typeof renderChip>>['screen'], testID: string) {
    await screen.pressByTestIdAsync(testID);
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
}

describe('NewSessionAutomationSentence', () => {
    it.each([
        { hour: 8, minute: 55, dueDay: 17 },
        { hour: 9, minute: 5, dueDay: 18 },
    ])('previews the next Once date at $hour:$minute for both targets', async ({ hour, minute, dueDay }) => {
        vi.useFakeTimers({ toFake: ['Date'] });
        vi.setSystemTime(new Date(2026, 11, 17, hour, minute));
        try {
            const { screen } = await renderChip({ availability: 'available', prompt: 'Check the inbox' });
            const scheduledAt = new Date(2026, 11, dueDay, 9).getTime();
            const onceLabel = formatOnceScheduleInstant(scheduledAt);
            await openMenu(screen, 'new-session-automation-when');
            await screen.pressByTestIdAsync('new-session-automation-when:once');
            await vi.waitFor(() => expect(screen.findHostByTestId('new-session-automation-when')?.props.accessibilityLabel)
                .toContain('composerSentence.once'));
            expect.soft(screen.findHostByTestId('new-session-automation-summary')?.props.children).toContain(onceLabel);

            await openMenu(screen, 'new-session-automation-in');
            await screen.pressByTestIdAsync('new-session-automation-in:here');
            await vi.waitFor(() => expect(screen.findHostByTestId('new-session-automation-then')).not.toBeNull());
            await openMenu(screen, 'new-session-automation-when');
            await screen.pressByTestIdAsync('new-session-automation-when:once');
            await vi.waitFor(() => expect(screen.findHostByTestId('new-session-automation-when')?.props.accessibilityLabel)
                .toContain('composerSentence.once'));
            expect(screen.findHostByTestId('new-session-automation-summary')?.props.children).toContain(onceLabel);
        } finally {
            vi.useRealTimers();
        }
    });

    it('adds a new-session automation that the composer creates on Send, and nothing starts now', async () => {
        const { screen, state } = await renderChip({ availability: 'available', prompt: 'Check the inbox' });
        expect(screen.getTextContent()).toContain('composerSentence.runThisPrompt');
        expect(screen.findHostByTestId('new-session-automation-time')).not.toBeNull();
        // The composer's own button creates it; this one only puts the schedule in the draft.
        expect(screen.getTextContent()).toContain('composerSentence.addSchedule');
        await screen.pressByTestIdAsync('new-session-automation-add');
        expect(state.scheduled).toHaveLength(1);
        expect(state.scheduled[0]?.definition).toMatchObject({ kind: 'schedule', enabled: true, schedule: { kind: 'cron', scheduleExpr: '0 9 * * 1-5' } });
        expect(state.initial).toEqual([]);
        expect(state.closed).toBe(1);
    });

    it.each(['add', 'editor', 'add here'] as const)('asks for a fresh Once choice at %s after the shown time passes', async (action) => {
        vi.useFakeTimers({ toFake: ['Date'] });
        const shownAt = new Date(2026, 11, 17, 9);
        vi.setSystemTime(new Date(shownAt.getTime() - 60_000));
        try {
            const { screen, state } = await renderChip({
                availability: action === 'add here' ? 'cloud_unavailable' : 'available',
                prompt: 'Check the inbox',
            });
            if (action === 'add here') {
                await act(async () => screen.changeTextByTestId('new-session-automation-then', 'Check again'));
            }
            await openMenu(screen, 'new-session-automation-when');
            await screen.pressByTestIdAsync('new-session-automation-when:once');
            await vi.waitFor(() => expect(screen.getTextContent()).toContain(formatOnceScheduleInstant(shownAt.getTime())));

            vi.setSystemTime(new Date(shownAt.getTime() + 1));
            await screen.pressByTestIdAsync(`new-session-automation-${action === 'editor' ? 'editor' : 'add'}`);
            expect(state.scheduled).toEqual([]);
            expect(state.initial).toEqual([]);
            expect(state.controls?.openEditor).not.toHaveBeenCalled();
            expect(state.closed).toBe(0);
            expect(screen.getTextContent()).toContain('sessionsList.reminders.futureTimeRequired');
            await screen.pressByTestIdAsync(`new-session-automation-${action === 'editor' ? 'editor' : 'add'}`);
            expect(state.closed).toBe(0);
            expect(state.controls?.openEditor).not.toHaveBeenCalled();

            await act(async () => screen.changeTextByTestId('new-session-automation-time', '09:15'));
            await screen.pressByTestIdAsync(`new-session-automation-${action === 'editor' ? 'editor' : 'add'}`);
            const future = { kind: 'schedule', schedule: { kind: 'once', scheduledAt: new Date(2026, 11, 17, 9, 15).getTime() } };
            if (action === 'editor') expect(state.controls?.openEditor).toHaveBeenCalledWith([expect.objectContaining({ definition: expect.objectContaining(future) })]);
            else if (action === 'add here') expect(state.initial[0]?.trigger).toMatchObject(future);
            else expect(state.scheduled[0]?.definition).toMatchObject(future);
            expect(state.closed).toBe(1);
        } finally {
            vi.useRealTimers();
        }
    });

    it('hands off and adds the selected weekly day and exact minute', async () => {
        const { screen, state } = await renderChip({ availability: 'available', prompt: 'Check the inbox' });
        await openMenu(screen, 'new-session-automation-when');
        await screen.pressByTestIdAsync('new-session-automation-when:weekly');
        await vi.waitFor(() => expect(screen.findHostByTestId('new-session-automation-weekday')).not.toBeNull());
        await openMenu(screen, 'new-session-automation-weekday');
        await screen.pressByTestIdAsync('new-session-automation-weekday:4');
        await vi.waitFor(() => expect(screen.findHostByTestId('new-session-automation-weekday')?.props.accessibilityLabel)
            .toContain(weekdayName(4)));
        await act(async () => screen.changeTextByTestId('new-session-automation-time', '14:17'));
        expect(screen.findHostByTestId('new-session-automation-time')?.props.value).toBe('14:17');
        const thursday = [{ definition: { kind: 'schedule', schedule: { kind: 'cron', scheduleExpr: '17 14 * * 4' } } }];
        vi.mocked(state.controls!.openEditor).mockReturnValueOnce({ kind: 'incomplete', reason: 'placement_required' });
        await screen.pressByTestIdAsync('new-session-automation-editor');
        expect(vi.mocked(state.controls!.openEditor).mock.calls[0]?.[0]).toMatchObject(thursday);
        await screen.pressByTestIdAsync('new-session-automation-add');
        expect(state.scheduled).toMatchObject(thursday);
        expect(state.initial).toEqual([]);
    });

    it('keeps the hourly schedule on the hour after editing the daily time', async () => {
        const { screen, state } = await renderChip({ availability: 'available', prompt: 'Check the inbox' });
        await act(async () => screen.changeTextByTestId('new-session-automation-time', '14:17'));
        await openMenu(screen, 'new-session-automation-when');
        await screen.pressByTestIdAsync('new-session-automation-when:hourly');
        await vi.waitFor(() => expect(screen.findHostByTestId('new-session-automation-time')).toBeNull());
        await screen.pressByTestIdAsync('new-session-automation-add');
        expect(state.scheduled).toMatchObject([{ definition: { kind: 'schedule', schedule: { kind: 'cron', scheduleExpr: '0 * * * *' } } }]);
    });

    it('hands off the selected When when choosing a saved Workflow for a reusable Automation', async () => {
        const onInitialTriggersChange = vi.fn();
        const screen = await renderScreen(<SessionAutomationDraftPopover allowWorkflowTarget
            anchorRef={React.createRef()} initialTriggers={[]} machineId="machine-a" serverId={null}
            onInitialTriggersChange={onInitialTriggersChange} onRequestClose={vi.fn()} />);
        await openMenu(screen, 'new-session-automation-when');
        await screen.pressByTestIdAsync('new-session-automation-when:turnStarts');
        await waitForTestEvent(screen.tree.subscribe, () => {
            const when = screen.findHostByTestId('new-session-automation-when');
            expect(when?.props.accessibilityLabel).toContain('workflows.triggers.kind.turnStarts');
        });
        await screen.pressByTestIdAsync('new-session-automation-workflow');
        expect(screen.findByTestId('new-session-trigger-popover')).not.toBeNull();
        expect(screen.findByProps({ testID: 'new-session-trigger-popover-when', selectedId: 'turnStarts' })).not.toBeNull();
        expect(screen.findByProps({ testID: 'new-session-trigger-popover-then', selectedId: 'runWorkflow' })).not.toBeNull();
        expect(onInitialTriggersChange).not.toHaveBeenCalled();
    });

    it('offers the workflow editor when the composer cannot save a schedule', async () => {
        const { screen, state } = await renderChip({ availability: 'available', prompt: 'Check the inbox', canSave: false });
        expect(screen.findHostByTestId('new-session-automation-add')).toBeNull();
        await screen.pressByTestIdAsync('new-session-automation-editor');
        expect(state.controls?.openEditor).toHaveBeenCalledWith([expect.objectContaining({ definition: expect.objectContaining({ kind: 'schedule' }) })]);
        expect(state.scheduled).toEqual([]);
    });

    it('waits for the prompt a new session starts with', async () => {
        const { screen, state, disabled } = await renderChip({ availability: 'available', prompt: '  ' });
        expect(screen.getTextContent()).toContain('composerSentence.writePromptFirst');
        expect(disabled('new-session-automation-add')).toBe(true);
        await screen.pressByTestIdAsync('new-session-automation-add');
        expect(state.scheduled).toEqual([]);
    });

    it('saves the separate follow-up message for an event in this session and omits the time choice', async () => {
        const { screen, state, disabled } = await renderChip({ availability: 'cloud_unavailable', prompt: 'Compose the first reply' });
        expect(screen.getTextContent()).toContain('composerSentence.followUp');
        expect(screen.getTextContent()).not.toContain('composerSentence.addSchedule');
        expect(screen.findHostByTestId('new-session-automation-time')).toBeNull();
        expect(disabled('new-session-automation-add')).toBe(true);
        await act(async () => screen.changeTextByTestId('new-session-automation-then', 'Summarize what changed'));
        await screen.pressByTestIdAsync('new-session-automation-add');
        expect(state.initial).toMatchObject([{ trigger: { kind: 'sessionLifecycle', events: expect.arrayContaining(['parentTurnCompleted']) },
            target: { kind: 'inline', definition: { blocks: [{ document: { text: 'Summarize what changed' } }] } } }]);
        expect(state.closed).toBe(1);
    });

    it('keeps the Cloud follow-up message while waiting for a Runs on target', async () => {
        const { screen, state, disabled } = await renderChip({
            availability: 'cloud_unavailable',
            prompt: 'Compose the first reply',
            initialTriggerRunsOn: null,
        });
        await act(async () => screen.changeTextByTestId('new-session-automation-then', 'Summarize what changed'));
        expect(screen.getTextContent()).toContain('workflows.triggers.editor.runsOn');
        expect(screen.getTextContent()).toContain('pluginSurfaces.state.sourceRequired.title');
        expect(disabled('new-session-automation-add')).toBe(true);
        expect(screen.findHostByTestId('new-session-automation-then')?.props.value).toBe('Summarize what changed');
        expect(state.initial).toEqual([]);
    });

    it('offers only "a new session" on a computer that refuses automations of the Session it starts', async () => {
        const { screen } = await renderChip({ availability: 'available', prompt: 'Check the inbox', thisSessionUnavailable: true });
        await openMenu(screen, 'new-session-automation-in');
        await vi.waitFor(() => expect(screen.findHostByTestId('new-session-automation-in:new')).not.toBeNull());
        expect(screen.findHostByTestId('new-session-automation-in:here')).toBeNull();
    });

    it('keeps "a new session" visible but unavailable on a Cloud agent', async () => {
        const { screen, state } = await renderChip({ availability: 'cloud_unavailable', prompt: 'Check the inbox' });
        expect(screen.getTextContent()).toContain('composerSentence.followUp');
        await openMenu(screen, 'new-session-automation-in');
        expect(screen.getTextContent()).toContain('composerSentence.notForCloud');
        await screen.pressByTestIdAsync('new-session-automation-in:new');
        expect(screen.getTextContent()).toContain('composerSentence.followUp');
        expect(state.scheduled).toEqual([]);
    });

    it('offers the workflow editor for a new session started by an event', async () => {
        const { screen, state } = await renderChip({ availability: 'available', prompt: 'Check the inbox' });
        await openMenu(screen, 'new-session-automation-when');
        expect(screen.findHostByTestId('new-session-automation-when:turnEnds')).toBeNull();
        await screen.pressByTestIdAsync('new-session-automation-when:event');
        await vi.waitFor(() => expect(state.controls?.openEditor).toHaveBeenCalledWith([]));
        expect(state.scheduled).toEqual([]);
    });

    it('hands the time it shows to the workflow editor and says why when the editor cannot open', async () => {
        const { screen, state } = await renderChip({ availability: 'available', prompt: 'Check the inbox' });
        vi.mocked(state.controls!.openEditor).mockReturnValueOnce({ kind: 'incomplete', reason: 'placement_required' });
        await screen.pressByTestIdAsync('new-session-automation-editor');
        expect(vi.mocked(state.controls!.openEditor).mock.calls[0]?.[0]).toMatchObject([{ definition: { kind: 'schedule', schedule: { kind: 'cron', scheduleExpr: '0 9 * * 1-5' } } }]);
        expect(screen.getTextContent()).toContain('composerSentence.needsMachine');
        expect(state.closed).toBe(0);
    });

    it('lists what the composer will create, each removable, with Add another', async () => {
        const weekdays = { clientId: 'weekdays-9', definition: { kind: 'schedule', enabled: true,
            schedule: { kind: 'cron', scheduleExpr: '0 9 * * 1-5', everyMs: null, timezone: 'UTC' } } } as const;
        const { screen, state } = await renderChip({ availability: 'available', prompt: 'Check the inbox', scheduled: [weekdays] });
        expect(screen.findHostByTestId('new-session-automation')).toBeNull();
        expect(screen.getTextContent()).toContain('composerSentence.listNewSession');
        await screen.pressByTestIdAsync('new-session-automation-row:weekdays-9-remove');
        expect(state.scheduled).toEqual([]);
        await screen.pressByTestIdAsync('new-session-triggers-add');
        expect(screen.findHostByTestId('new-session-automation')).not.toBeNull();
    });
});

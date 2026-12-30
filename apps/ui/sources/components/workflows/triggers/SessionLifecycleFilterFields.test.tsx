import * as React from 'react';
import { act } from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import { renderScreen } from '@/dev/testkit/render/renderScreen';
import { standardCleanup } from '@/dev/testkit/cleanup/standardCleanup';
import type { SessionLifecycleWhen } from './sessionTriggerForm';

vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
vi.mock('@/text', async () => (await import('@/dev/testkit/mocks/text')).createTextModuleMock());

const { SessionLifecycleFilterFields } = await import('./SessionLifecycleFilterFields');
afterEach(standardCleanup);

it('restores an empty Sentence snapshot after an invalid operand without leaving stale controls', async () => {
    let restore = () => {};
    let current: SessionLifecycleWhen = { kind: 'turnEnds' };
    function Habit() {
        const [when, setWhen] = React.useState<SessionLifecycleWhen>(current);
        current = when;
        restore = () => setWhen({ kind: 'turnEnds' });
        return <SessionLifecycleFilterFields when={when} onChange={setWhen} />;
    }
    const screen = await renderScreen(<Habit />);
    await screen.pressByTestIdAsync('automation-event-filter-add-clause');
    await act(async () => screen.findByTestId('automation-event-filter-clause-draft-0-value')?.props.onChangeText(''));
    expect(current).toMatchObject({ filterInvalid: true });
    await act(async () => restore());
    expect(current).not.toHaveProperty('filterInvalid');
    expect(screen.findByTestId('automation-event-filter-clause-draft-0-value')).toBeNull();
});

it('keeps an unfinished condition editable when the inspector reopens', async () => {
    const { buildTriggerDefinition } = await import('./sessionTriggerForm');
    const { matchesAutomationSessionLifecycleFilter } = await import('@happier-dev/protocol/automations/automationSessionLifecycle');
    let current: SessionLifecycleWhen = { kind: 'turnEnds' };
    let restore: (when: SessionLifecycleWhen) => void = () => {};
    function Habit({ open }: { open: boolean }) {
        const [when, setWhen] = React.useState(current);
        current = when;
        restore = setWhen;
        return open ? <SessionLifecycleFilterFields when={when} onChange={setWhen} /> : null;
    }
    const screen = await renderScreen(<Habit open />);
    const build = () => buildTriggerDefinition({ when: current, enabled: true, sessionId: null });
    const value = () => screen.findByTestId('automation-event-filter-clause-draft-0-value');
    expect(build()).toMatchObject({ kind: 'sessionLifecycle' });
    await screen.pressByTestIdAsync('automation-event-filter-add-clause');
    expect(value()?.props.value).toBe('');
    const unfinished = current;
    expect(build()).toBeNull();

    await screen.update(<Habit open={false} />);
    expect(build()).toBeNull();
    await screen.update(<Habit open />);
    expect(value()?.props.value).toBe('');
    await act(async () => value()?.props.onChangeText('review-profile'));
    const definition = build();
    if (definition?.kind !== 'sessionLifecycle') throw new Error('Expected a complete lifecycle trigger');
    expect(matchesAutomationSessionLifecycleFilter(definition.filter, { launchProfileId: 'review-profile' })).toBe(true);
    expect(matchesAutomationSessionLifecycleFilter(definition.filter, { launchProfileId: 'other-profile' })).toBe(false);

    await act(async () => restore(unfinished));
    expect(value()?.props.value).toBe('');
    expect(build()).toBeNull();
    await screen.pressByTestIdAsync('automation-event-filter-add-clause');
    expect(screen.findByTestId('automation-event-filter-clause-draft-1-value')?.props.value).toBe('');
    await screen.pressByTestIdAsync('automation-event-filter-clause-draft-0-remove');
    expect(build()).toBeNull();
    await screen.pressByTestIdAsync('automation-event-filter-clause-draft-1-remove');
    expect(build()).toMatchObject({ kind: 'sessionLifecycle' });
    expect(current.filter).toBeUndefined();
});

it('asks for the value of a new condition before calling it wrong, and takes plain words', async () => {
    let current: SessionLifecycleWhen = { kind: 'turnEnds' };
    function Habit() {
        const [when, setWhen] = React.useState<SessionLifecycleWhen>(current);
        current = when;
        return <SessionLifecycleFilterFields when={when} onChange={setWhen} />;
    }
    const screen = await renderScreen(<Habit />);
    const value = () => screen.findByTestId('automation-event-filter-clause-draft-0-value');
    await screen.pressByTestIdAsync('automation-event-filter-add-clause');
    expect(value()?.props.value).toBe('');
    expect(screen.getTextContent()).not.toContain('automations.form.trigger.eventFilterInvalid');
    await act(async () => value()?.props.onChangeText('review-profile'));
    expect(current.filter).toEqual({ v: 1, all: [{ field: '/launchProfileId', op: 'eq', value: 'review-profile' }] });
    expect(value()?.props.value).toBe('review-profile');
});

it('combines selected Attention choices in one clause and lets each be removed', async () => {
    let current: SessionLifecycleWhen = { kind: 'needsYou' };
    function Habit() {
        const [when, setWhen] = React.useState<SessionLifecycleWhen>(current);
        current = when;
        return <SessionLifecycleFilterFields when={when} onChange={setWhen} />;
    }
    const screen = await renderScreen(<Habit />);
    expect(screen.findByTestId('session-lifecycle-attention-kind-any')).not.toBeNull();
    expect(screen.findByTestId('session-lifecycle-attention-kind-decision')).not.toBeNull();
    expect(screen.findByTestId('session-lifecycle-attention-kind-approval')).not.toBeNull();
    expect(screen.findByTestId('session-lifecycle-attention-kind-blocked')).not.toBeNull();

    await screen.pressByTestIdAsync('session-lifecycle-attention-kind-blocked');
    expect(current.filter).toEqual({
        v: 1,
        all: [{ field: '/attentionKind', op: 'eq', value: 'blocked' }],
    });

    await screen.pressByTestIdAsync('session-lifecycle-attention-kind-decision');
    expect(current.filter).toEqual({
        v: 1,
        all: [{ field: '/attentionKind', op: 'in', values: ['blocked', 'decision'] }],
    });

    await screen.pressByTestIdAsync('session-lifecycle-attention-kind-blocked');
    expect(current.filter).toEqual({
        v: 1,
        all: [{ field: '/attentionKind', op: 'eq', value: 'decision' }],
    });
    await screen.pressByTestIdAsync('session-lifecycle-attention-kind-decision');
    expect(current.filter).toBeUndefined();
    expect(screen.findHostByTestId('session-lifecycle-attention-kind-any')?.props['aria-pressed']).toBe(true);
});

it('renders numeric threshold quick-select chips for contextNearLimit and costThresholdReached triggers', async () => {
    let ctxWhen: SessionLifecycleWhen = { kind: 'contextNearLimit' };
    function ContextHabit() {
        const [when, setWhen] = React.useState<SessionLifecycleWhen>(ctxWhen);
        ctxWhen = when;
        return <SessionLifecycleFilterFields when={when} onChange={setWhen} />;
    }
    const ctxScreen = await renderScreen(<ContextHabit />);
    expect(ctxScreen.findByTestId('session-lifecycle-threshold-80')).not.toBeNull();
    await ctxScreen.pressByTestIdAsync('session-lifecycle-threshold-80');
    expect(ctxWhen.filter).toEqual({
        v: 1,
        all: [{ field: '/contextUsagePercent', op: 'gte', value: 80 }],
    });
    // Without a level the trigger would start at the first reading, so none is not a choice.
    expect(ctxScreen.findByTestId('session-lifecycle-threshold-any')).toBeNull();

    let costWhen: SessionLifecycleWhen = { kind: 'costThresholdReached' };
    function CostHabit() {
        const [when, setWhen] = React.useState<SessionLifecycleWhen>(costWhen);
        costWhen = when;
        return <SessionLifecycleFilterFields when={when} onChange={setWhen} />;
    }
    const costScreen = await renderScreen(<CostHabit />);
    expect(costScreen.findByTestId('session-lifecycle-threshold-5')).not.toBeNull();
    expect(costScreen.getTextContent()).toContain('automations.form.trigger.eventFilterInvalid');
    await costScreen.pressByTestIdAsync('session-lifecycle-threshold-5');
    expect(costScreen.getTextContent()).not.toContain('automations.form.trigger.eventFilterInvalid');
    expect(costWhen.filter).toEqual({
        v: 1,
        all: [{ field: '/costUsd', op: 'gte', value: 5 }],
    });
});

it('retains a restored multi-kind operand and clears only attention when Any is explicitly pressed', async () => {
    const when: SessionLifecycleWhen = { kind: 'needsYou', filter: { v: 1, all: [
        { field: '/attentionKind', op: 'in', values: ['decision', 'blocked'] },
        { field: '/contextUsagePercent', op: 'gte', value: 80 },
    ] } };
    const onChange = vi.fn<(next: SessionLifecycleWhen) => void>();
    const screen = await renderScreen(<SessionLifecycleFilterFields when={when} onChange={onChange} />);
    expect(screen.findHostByTestId('session-lifecycle-attention-kind-any')?.props['aria-pressed']).toBe(false);
    expect(screen.findHostByTestId('session-lifecycle-attention-kind-decision')?.props['aria-pressed']).toBe(true);
    expect(screen.findHostByTestId('session-lifecycle-attention-kind-blocked')?.props['aria-pressed']).toBe(true);
    expect(screen.findHostByTestId('session-lifecycle-attention-kind-approval')?.props['aria-pressed']).toBe(false);
    expect(screen.findByTestId('automation-event-filter-clause-persisted-0-value')).toBeNull();
    expect(screen.findByTestId('automation-event-filter-clause-persisted-1-value')?.props.value).toBe('80');
    expect(onChange).not.toHaveBeenCalled();
    await screen.pressByTestIdAsync('session-lifecycle-attention-kind-any');
    expect(onChange.mock.lastCall?.[0]).toEqual({ kind: 'needsYou', filter: { v: 1, all: [
        { field: '/contextUsagePercent', op: 'gte', value: 80 },
    ] } });
});

it('preserves the chip-owned clause when a different filter is changed, and reserves Attention kind for the chips', async () => {
    const attention = { field: '/attentionKind', op: 'eq', value: 'decision' } as const;
    let current: SessionLifecycleWhen = { kind: 'needsYou', filter: { v: 1, all: [
        attention, { field: '/launchProfileId', op: 'eq', value: 'primary-profile' },
    ] } };
    function Habit() {
        const [when, setWhen] = React.useState<SessionLifecycleWhen>(current);
        current = when;
        return <SessionLifecycleFilterFields when={when} onChange={setWhen} />;
    }
    const screen = await renderScreen(<Habit />);
    await screen.pressByTestIdAsync('automation-event-filter-clause-persisted-1-field-picker');
    expect(screen.findByTestId('automation-event-filter-clause-persisted-1-field-option-/attentionKind')).toBeNull();
    expect(screen.findByTestId('automation-event-filter-clause-persisted-1-field-option-/contextUsagePercent')).toBeNull();
    await act(async () => screen.findByTestId('automation-event-filter-clause-persisted-1-value')?.props.onChangeText('secondary-profile'));
    expect(current.filter).toEqual({ v: 1, all: [attention, { field: '/launchProfileId', op: 'eq', value: 'secondary-profile' }] });
    await act(async () => screen.findByTestId('automation-event-filter-clause-persisted-1-value')?.props.onChangeText(''));
    expect(current).toMatchObject({ filterInvalid: true });
    expect(screen.findHostByTestId('session-lifecycle-attention-kind-decision')?.props['aria-pressed']).toBe(true);
    expect(screen.findByTestId('automation-event-filter-clause-persisted-0-value')).toBeNull();
    await screen.pressByTestIdAsync('session-lifecycle-attention-kind-blocked');
    expect.soft(screen.findByTestId('automation-event-filter-clause-persisted-1-value')?.props.value).toBe('');
    expect(current).toMatchObject({ filterInvalid: true });
    expect(screen.findHostByTestId('session-lifecycle-attention-kind-blocked')?.props['aria-pressed']).toBe(true);
    await screen.pressByTestIdAsync('session-lifecycle-attention-kind-blocked');
    await screen.pressByTestIdAsync('automation-event-filter-clause-persisted-1-remove');
    expect(current.filter).toEqual({ v: 1, all: [attention] });
    await screen.pressByTestIdAsync('automation-event-filter-add-clause');
    await screen.pressByTestIdAsync('automation-event-filter-clause-draft-0-field-picker');
    expect(screen.findByTestId('automation-event-filter-clause-draft-0-field-option-/attentionKind')).toBeNull();
    expect(screen.findByTestId('automation-event-filter-clause-draft-0-field-option-/launchProfileId')).not.toBeNull();
    await act(async () => screen.findByTestId('automation-event-filter-clause-draft-0-value')?.props.onChangeText('secondary-profile'));
    expect(current.filter).toEqual({ v: 1, all: [attention, { field: '/launchProfileId', op: 'eq', value: 'secondary-profile' }] });
});

it('does not present a custom attention constraint as Any or a single-kind shortcut', async () => {
    const onChange = vi.fn<(next: SessionLifecycleWhen) => void>();
    const screen = await renderScreen(<SessionLifecycleFilterFields when={{ kind: 'needsYou', filter: { v: 1, all: [
        { field: '/attentionKind', op: 'eq', value: 'decision' },
        { field: '/attentionKind', op: 'eq', value: 'blocked' },
    ] } }} onChange={onChange} />);
    for (const option of ['any', 'decision', 'approval', 'blocked']) {
        expect(screen.findHostByTestId(`session-lifecycle-attention-kind-${option}`)?.props['aria-pressed']).toBe(false);
    }
    expect(screen.findByTestId('automation-event-filter-clause-persisted-0-value')?.props.value).toBe('decision');
    expect(onChange).not.toHaveBeenCalled();
});

it('does not offer a waiting time for a stopped Session, whose event fires once at a fixed moment', async () => {
    const screen = await renderScreen(<SessionLifecycleFilterFields when={{ kind: 'sessionIdle' }} onChange={() => {}} />);
    await screen.pressByTestIdAsync('automation-event-filter-add-clause');
    await screen.pressByTestIdAsync('automation-event-filter-clause-draft-0-field-picker');
    const option = (field: string) => screen.findByTestId(`automation-event-filter-clause-draft-0-field-option-${field}`);
    expect(option('/launchProfileId')).not.toBeNull();
    expect(option('/changedFiles')).toBeNull();
    expect(option('/idleMinutes')).toBeNull();
});

it('answers a yes/no fact with a choice, and reopens a saved No as No', async () => {
    let current: SessionLifecycleWhen = { kind: 'turnEnds' };
    function Habit() {
        const [when, setWhen] = React.useState<SessionLifecycleWhen>(current);
        current = when;
        return <SessionLifecycleFilterFields when={when} onChange={setWhen} />;
    }
    const clause = 'automation-event-filter-clause-draft-0';
    const chosen = (screen: Awaited<ReturnType<typeof renderScreen>>, id: string) =>
        ['true', 'false'].filter(value => screen.findByTestId(`${id}-value:${value}`)?.props.accessibilityState?.checked);
    const screen = await renderScreen(<Habit />);
    await screen.pressByTestIdAsync('automation-event-filter-add-clause');
    await act(async () => screen.findByTestId(`${clause}-value`)?.props.onChangeText('review-profile'));
    await screen.pressByTestIdAsync(`${clause}-field-picker`);
    await screen.pressByTestIdAsync(`${clause}-field-option-/changedFiles`);
    // The words typed for the other field are gone, and there is nothing to type.
    expect(screen.findByTestId(`${clause}-value`)).toBeNull();
    expect(chosen(screen, clause)).toEqual(['true']);
    await screen.pressByTestIdAsync(`${clause}-value:false`);
    expect(current.filter).toEqual({ v: 1, all: [{ field: '/changedFiles', op: 'eq', value: false }] });
    await screen.unmount();

    const reopened = await renderScreen(<Habit />);
    expect(chosen(reopened, 'automation-event-filter-clause-persisted-0')).toEqual(['false']);
    await reopened.pressByTestIdAsync('automation-event-filter-clause-persisted-0-field-picker');
    await reopened.pressByTestIdAsync('automation-event-filter-clause-persisted-0-field-option-/launchProfileId');
    expect(reopened.findByTestId('automation-event-filter-clause-persisted-0-value')?.props.value).toBe('');
});

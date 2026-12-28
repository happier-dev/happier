import * as React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act } from 'react-test-renderer';
import { renderScreen, standardCleanup } from '@/dev/testkit';
import { installSettingsViewCommonModuleMocks } from '../../settingsViewTestHelpers';
import { t } from '@/text';
import { ManagedMachinePolicySection } from './ManagedMachineDetailSections';
import { ManagedMachineKeepControl } from './ManagedMachineKeepControl';
import { buildRetentionChoices, describeRetention, describeRetentionConsequence } from './managedRetentionPresentation';

installSettingsViewCommonModuleMocks({ text: async () => vi.importActual<typeof import('@/text')>('@/text') });
afterEach(() => standardCleanup());

describe('retained wake choices', () => {
    it('shows the starting cost beside both compact wake switches only when known', async () => {
        const price = t('managedRetention.startingBills', { price: '$0.12/h' });
        const keep = {
            policy: { retention: { kind: 'unused', afterMs: 3_600_000, effect: 'stop' } as const, wakeOnAcceptedMessage: false },
            inherited: false, canWake: true, consequence: () => 'Kept', onChange: vi.fn(), onReset: vi.fn(),
        };
        const render = (starting?: string) => {
            const props = { ...keep, costs: starting ? { starting } : undefined };
            return <>
                <ManagedMachineKeepControl {...props} presentation="field" testID="keep" />
                <ManagedMachinePolicySection description="Keep" keep={props}
                    compactSummary={{ summary: 'Stop after 1 h unused', onPress: vi.fn() }} testID="policy" />
            </>;
        };
        const screen = await renderScreen(render(price));
        expect(screen.findByTestId('keep:wake:switch')).not.toBeNull();
        expect(screen.findByTestId('policy.wake')).not.toBeNull();
        expect(screen.getTextContent().split(price)).toHaveLength(3);
        await screen.update(render());
        expect(screen.getTextContent()).not.toContain(price);
        await screen.unmount();
    });
    it.each([{ kind: 'unused', afterMs: 3_600_000, effect: 'delete' }, { kind: 'deadline', at: 4_070_908_800_000, effect: 'delete' }] as const)(
        'keeps a saved Delete nobody carries out in view with what really happens, and lets it be changed ($kind)', async retention => {
        const onChange = vi.fn();
        const truth = 'Nobody deletes it';
        const keep = { policy: { retention, wakeOnAcceptedMessage: false }, inherited: false, effects: ['stop'] as const, leftToItsPerson: true,
            canWake: true, deadline: true, consequence: () => truth, onChange, onReset: vi.fn() };
        const screen = await renderScreen(<ManagedMachineKeepControl {...keep} presentation="choices" testID="keep" />);
        const id = retention.kind === 'deadline' ? 'deadline' : 'unused:delete:3600000';
        expect(screen.findByTestId(`keep:choice:${id}`)?.props.accessibilityState).toMatchObject({ checked: true });
        expect(screen.getTextContent()).toContain(describeRetention(retention));
        expect(screen.findByTestId('keep:consequence')?.props.children).toBe(truth);
        await screen.pressByTestIdAsync('keep:choice:unused:stop:3600000');
        expect(onChange).toHaveBeenCalledWith({ retention: { kind: 'unused', afterMs: 3_600_000, effect: 'stop' }, wakeOnAcceptedMessage: true });
        // Phone and read-only pages show the rule as a line, so what really happens stands in that line.
        for (const view of [{ compactSummary: { summary: describeRetention(retention), onPress: vi.fn() } }, { readOnly: true }]) {
            await screen.update(<ManagedMachinePolicySection description="Keep" keep={keep} {...view} testID="policy" />);
            expect(screen.getTextContent()).toContain(truth);
        }
        await screen.unmount();
    });
    it('offers the input wake beside a Stop rule on the compact detail, never beside Always on or a destruction rule', async () => {
        const onChange = vi.fn();
        const stop = { kind: 'unused', afterMs: 3_600_000, effect: 'stop' } as const;
        const keep = { policy: { retention: stop, wakeOnAcceptedMessage: false },
            inherited: false, canWake: true, consequence: () => 'Kept', onChange, onReset: vi.fn() };
        const screen = await renderScreen(<ManagedMachinePolicySection description="Keep"
            keep={keep} compactSummary={{ summary: 'Stop after 1 h unused', onPress: vi.fn() }} testID="policy" />);
        const wake = screen.tree.findAll(node => typeof node.props.onValueChange === 'function')[0];
        expect(wake?.props.value).toBe(false);
        await act(async () => wake?.props.onValueChange(true));
        expect(onChange).toHaveBeenCalledWith({ ...keep.policy, wakeOnAcceptedMessage: true });
        for (const retention of [{ kind: 'until-delete' } as const, { kind: 'unused', afterMs: 3_600_000, effect: 'delete' } as const]) {
            await screen.update(<ManagedMachinePolicySection description="Keep"
                keep={{ ...keep, policy: { retention, wakeOnAcceptedMessage: true } }}
                compactSummary={{ summary: 'Kept', onPress: vi.fn() }} testID="policy" />);
            expect(screen.tree.findAll(node => typeof node.props.onValueChange === 'function')).toHaveLength(0);
        }
        await screen.unmount();
    });

    it('prices Always on in its row and says what starting it bills, or that input waits when it is off (lab af-config K)', async () => {
        const props = { inherited: true, presentation: 'choices' as const, effects: ['stop', 'delete'] as const, canWake: true,
            consequence: () => 'Kept', onChange: vi.fn(), onReset: vi.fn(), testID: 'keep',
            costs: { alwaysOn: '$0.12 an hour', starting: 'Starting it bills at $0.12 an hour.' } };
        const stop = { kind: 'unused', afterMs: 3_600_000, effect: 'stop' } as const;
        const screen = await renderScreen(<ManagedMachineKeepControl {...props} policy={{ retention: stop, wakeOnAcceptedMessage: true }}
            defaultPolicy={{ retention: stop, wakeOnAcceptedMessage: true }} />);
        expect(screen.findByTestId('keep:choice:until-delete:cost')?.props.children).toBe('$0.12 an hour');
        // The default choice says so beside its name, not in the heading.
        expect(screen.findByTestId('keep:choice:unused:stop:3600000:default')).not.toBeNull();
        expect(screen.findByTestId('keep:choice:until-delete:default')).toBeNull();
        expect(screen.getTextContent()).toContain(t('managedRetention.wake'));
        expect(screen.findByTestId('keep:wake:help')?.props.children).toBe('Starting it bills at $0.12 an hour.');
        await screen.update(<ManagedMachineKeepControl {...props} policy={{ retention: stop, wakeOnAcceptedMessage: false }} />);
        // One rule (R6): the cost line when there is a price, else only that opening never starts it, on or off.
        expect(screen.findByTestId('keep:wake:help')?.props.children).toBe('Starting it bills at $0.12 an hour.');
        await screen.update(<ManagedMachineKeepControl {...props} costs={{}} policy={{ retention: stop, wakeOnAcceptedMessage: true }} />);
        expect(screen.findByTestId('keep:wake:help')?.props.children).toBe(t('managedRetention.wakeHelp'));
        await screen.update(<ManagedMachineKeepControl {...props} policy={{ retention: { kind: 'until-delete' }, wakeOnAcceptedMessage: true }} />);
        expect(screen.findByTestId('keep:wake:switch')).toBeNull();
        await screen.unmount();
    });
});

describe('a rule that cannot be edited yet', () => {
    it('keeps the choices in place, read-only, with the reason where the consequence goes', async () => {
        const onChange = vi.fn();
        const policy = { retention: { kind: 'unused', afterMs: 3_600_000, effect: 'stop' } as const, wakeOnAcceptedMessage: true };
        const props = { policy, inherited: false, presentation: 'choices' as const, effects: ['stop', 'delete'] as const,
            canWake: true, deadline: true, consequence: () => 'Kept', onChange, onReset: vi.fn(), testID: 'keep' };
        const screen = await renderScreen(<ManagedMachineKeepControl {...props} capabilitiesAvailable={false} disabled
            unavailableReason="NLDW3 manages this machine and needs to be online." />);
        const text = screen.getTextContent();
        expect(text).toContain('NLDW3 manages this machine and needs to be online.');
        expect(text).not.toContain('Kept');
        // The same rows the editable rule draws, so its arrival changes no height: the choices, then wake.
        const readOnlyChoices = screen.tree.findAll(node => node.props.accessibilityRole === 'radio' && typeof node.props.onPress === 'function')
            .map(node => [node.props.testID, node.props.disabled]);
        expect(readOnlyChoices.length).toBeGreaterThan(2);
        expect(readOnlyChoices.every(([, disabled]) => disabled === true)).toBe(true);
        expect(screen.findByTestId('keep:wake:switch')).not.toBeNull();
        await screen.update(<ManagedMachineKeepControl {...props} />);
        expect(screen.tree.findAll(node => node.props.accessibilityRole === 'radio' && typeof node.props.onPress === 'function')
            .map(node => node.props.testID)).toEqual(readOnlyChoices.map(([testID]) => testID));
        expect(onChange).not.toHaveBeenCalled();
        await screen.unmount();
    });

    it('reveals the unavailable Keep diagnostic inline only while Technical details is open', async () => {
        const code = 'credential_scope_denied';
        const details = 'policy.keep.technical-details';
        const screen = await renderScreen(<ManagedMachinePolicySection testID="policy" description="Keep this machine"
            keep={{
                policy: { retention: { kind: 'until-delete' }, wakeOnAcceptedMessage: false },
                inherited: false,
                capabilitiesAvailable: false,
                disabled: true,
                unavailableReason: 'The selected Account cannot manage this provider resource.',
                unavailableDetails: [{ key: 'code', label: 'Error code', value: code }],
                consequence: () => 'Kept',
                onChange: vi.fn(),
                onReset: vi.fn(),
            }} />);
        expect(screen.getTextContent()).toContain('The selected Account cannot manage this provider resource.');
        expect(screen.findAllByTestId(`${details}.header`)).toHaveLength(0);
        expect(screen.getTextContent()).not.toContain(code);
        await screen.pressByTestIdAsync(details);
        expect(screen.getTextContent()).toContain(code);
        await screen.pressByTestIdAsync(details);
        expect(screen.getTextContent()).not.toContain(code);
        await screen.unmount();
    });
});

describe('explicit interrupting deadline', () => {
    const at = new Date(2099, 0, 2, 18, 30).getTime();
    const render = async (onChange: (policy: unknown) => void, deadline: boolean) => {
        return renderScreen(<ManagedMachineKeepControl
            policy={{ retention: { kind: 'unused', afterMs: 3_600_000, effect: 'stop' }, wakeOnAcceptedMessage: true }}
            inherited presentation="choices" effects={['stop', 'delete']} canWake deadline={deadline}
            consequence={(retention) => describeRetentionConsequence(retention, { location: 'local', stoppedBilling: 'unknown', provider: '' })}
            onChange={onChange} onReset={vi.fn()} testID="keep" />);
    };
    const type = async (screen: Awaited<ReturnType<typeof render>>, testID: string, text: string) => {
        const input = screen.tree.findAll(node => node.props.testID === testID && typeof node.props.onChangeText === 'function')[0];
        await act(async () => input?.props.onChangeText(text));
    };

    it('authors a deadline only through its reviewed consequence, and cancel writes nothing', async () => {
        const onChange = vi.fn();
        const screen = await render(onChange, true);
        await screen.pressByTestIdAsync('keep:choice:deadline');
        await type(screen, 'keep:deadline-date-input', '2099-01-02');
        await type(screen, 'keep:deadline-time-input', '18:30');
        expect(screen.findByTestId('keep:deadline:interrupts')).not.toBeNull();
        expect(onChange).not.toHaveBeenCalled();
        await screen.pressByTestIdAsync('keep:deadline:cancel');
        expect(screen.findByTestId('keep:deadline:confirm')).toBeNull();
        expect(onChange).not.toHaveBeenCalled();

        await screen.pressByTestIdAsync('keep:choice:deadline');
        await type(screen, 'keep:deadline-date-input', '2099-01-02');
        await type(screen, 'keep:deadline-time-input', '18:30');
        await screen.pressByTestIdAsync('keep:deadline:effect:delete');
        expect(screen.findByTestId('keep:deadline:review')?.props.children).toBe(
            describeRetentionConsequence({ kind: 'deadline', at, effect: 'delete' }, { location: 'local', stoppedBilling: 'unknown', provider: '' }),
        );
        await screen.pressByTestIdAsync('keep:deadline:confirm');
        expect(onChange).toHaveBeenCalledTimes(1);
        expect(onChange).toHaveBeenCalledWith({
            retention: { kind: 'deadline', at, effect: 'delete' }, wakeOnAcceptedMessage: false,
        });
        expect(screen.findByTestId('keep:deadline:confirm')).toBeNull();
        await screen.unmount();
    });

    it('refuses a deadline that passes while Keep is open and lets the user correct it', async () => {
        const clock = vi.spyOn(Date, 'now').mockReturnValue(at - 60_000);
        try {
            const onChange = vi.fn();
            const screen = await render(onChange, true);
            await screen.pressByTestIdAsync('keep:choice:deadline');
            await type(screen, 'keep:deadline-date-input', '2099-01-02');
            await type(screen, 'keep:deadline-time-input', '18:30');
            await screen.pressByTestIdAsync('keep:deadline:effect:delete');
            expect(screen.findByTestId('keep:deadline:review')).not.toBeNull();

            clock.mockReturnValue(at + 1);
            expect(screen.findByTestId('keep:deadline-past-instant')).toBeNull();
            await screen.pressByTestIdAsync('keep:deadline:confirm');
            expect(onChange).not.toHaveBeenCalled();
            expect(screen.findByTestId('keep:deadline-past-instant')).not.toBeNull();

            await type(screen, 'keep:deadline-time-input', '19:30');
            await screen.pressByTestIdAsync('keep:deadline:confirm');
            expect(onChange).toHaveBeenCalledExactlyOnceWith({
                retention: { kind: 'deadline', at: new Date(2099, 0, 2, 19, 30).getTime(), effect: 'delete' },
                wakeOnAcceptedMessage: false,
            });
            expect(screen.findByTestId('keep:deadline:confirm')).toBeNull();
            await screen.unmount();
        } finally {
            clock.mockRestore();
        }
    });

    it('names a set deadline once and keeps its interruption in view', async () => {
        const screen = await renderScreen(<ManagedMachineKeepControl
            policy={{ retention: { kind: 'deadline', at, effect: 'stop' }, wakeOnAcceptedMessage: true }}
            inherited presentation="choices" effects={['stop', 'delete']} canWake deadline
            consequence={() => 'Stop at the deadline'} onChange={vi.fn()} onReset={vi.fn()} testID="keep" />);
        const consequence = screen.tree.findAll(node => node.props.testID === 'keep:consequence' && node.props.children !== undefined)[0];
        expect(consequence?.props.children).toBe(t('managedRetention.interrupts'));
        expect(screen.findByTestId('keep:choice:deadline')).not.toBeNull();
        await screen.unmount();
    });

    it('refuses a past time and offers no deadline where the caller did not ask for one', async () => {
        const onChange = vi.fn();
        const screen = await render(onChange, true);
        await screen.pressByTestIdAsync('keep:choice:deadline');
        await type(screen, 'keep:deadline-date-input', '2001-01-02');
        await type(screen, 'keep:deadline-time-input', '18:30');
        expect(screen.findByTestId('keep:deadline-past-instant')).not.toBeNull();
        expect(screen.findByTestId('keep:deadline:interrupts')).toBeNull();
        const confirm = screen.tree.findAll(node => node.props.testID === 'keep:deadline:confirm' && node.props.title !== undefined)[0];
        expect(confirm?.props.disabled).toBe(true);
        expect(onChange).not.toHaveBeenCalled();
        await screen.unmount();
        const plain = await render(onChange, false);
        expect(plain.findByTestId('keep:choice:deadline')).toBeNull();
        await plain.unmount();
    });

    it('retains the authored date and effect after a conflict for re-review, then clears them after saving', async () => {
        const onChange = vi.fn().mockResolvedValueOnce(false).mockResolvedValueOnce(true);
        const screen = await render(onChange, true);
        await screen.pressByTestIdAsync('keep:choice:deadline');
        await type(screen, 'keep:deadline-date-input', '2099-01-02');
        await type(screen, 'keep:deadline-time-input', '18:30');
        await screen.pressByTestIdAsync('keep:deadline:effect:delete');
        await screen.pressByTestIdAsync('keep:deadline:confirm');
        const date = screen.tree.findAll(node => node.props.testID === 'keep:deadline-date-input'
            && typeof node.props.onChangeText === 'function')[0];
        const time = screen.tree.findAll(node => node.props.testID === 'keep:deadline-time-input'
            && typeof node.props.onChangeText === 'function')[0];
        expect(date?.props.value).toBe('2099-01-02');
        expect(time?.props.value).toBe('18:30');
        expect(screen.findByTestId('keep:deadline:interrupts')).not.toBeNull();
        await screen.pressByTestIdAsync('keep:deadline:confirm');
        const expected = { retention: { kind: 'deadline', at, effect: 'delete' }, wakeOnAcceptedMessage: false };
        expect(onChange.mock.calls.map(([policy]) => policy)).toEqual([expected, expected]);
        expect(screen.findByTestId('keep:deadline:confirm')).toBeNull();
        await screen.unmount();
    });

    it('retains the deadline review when Reset is pending, then clears it only after a successful Reset', async () => {
        const onReset = vi.fn().mockResolvedValueOnce(false).mockResolvedValueOnce(true);
        const onChange = vi.fn().mockResolvedValue(false);
        const screen = await renderScreen(<ManagedMachineKeepControl
            policy={{ retention: { kind: 'until-delete' }, wakeOnAcceptedMessage: false }}
            defaultPolicy={{ retention: { kind: 'unused', afterMs: 3_600_000, effect: 'stop' }, wakeOnAcceptedMessage: true }}
            inherited={false} presentation="choices" effects={['stop', 'delete']} canWake deadline
            consequence={() => 'Kept'} onChange={onChange} onReset={onReset} testID="keep" />);
        await screen.pressByTestIdAsync('keep:choice:deadline');
        await type(screen, 'keep:deadline-date-input', '2099-01-02');
        await type(screen, 'keep:deadline-time-input', '18:30');
        await screen.pressByTestIdAsync('keep:deadline:effect:delete');
        await screen.pressByTestIdAsync('keep:reset');
        expect(screen.tree.findAll(node => node.props.testID === 'keep:deadline-date-input'
            && typeof node.props.onChangeText === 'function')[0]?.props.value).toBe('2099-01-02');
        await screen.pressByTestIdAsync('keep:deadline:confirm');
        // A failed Reset does not turn the authored Delete into a Stop or discard its time.
        expect(onChange).toHaveBeenCalledWith({ retention: { kind: 'deadline', at, effect: 'delete' },
            wakeOnAcceptedMessage: false });
        expect(screen.findByTestId('keep:deadline:confirm')).not.toBeNull();
        await screen.pressByTestIdAsync('keep:reset');
        expect(onReset).toHaveBeenCalledTimes(2);
        expect(screen.findByTestId('keep:deadline-date-input') === null).toBe(true);
        expect(screen.findByTestId('keep:deadline:confirm') === null).toBe(true);
        await screen.unmount();
    });
});

describe('finite resource lifetime control', () => {
    it('names the retention choice group for native and web accessibility', async () => {
        const screen = await renderScreen(<ManagedMachineKeepControl
            policy={{ retention: { kind: 'until-delete' }, wakeOnAcceptedMessage: false }}
            inherited presentation="choices" consequence={() => 'Kept'}
            onChange={() => {}} onReset={() => {}} testID="retention" />);
        const group = screen.findAllByType('View' as never).find(node => node.props.accessibilityRole === 'radiogroup');
        expect(group).toBeDefined();
        expect(group?.props.accessibilityLabel).toBeTruthy();
        expect(group?.props.accessibilityLabel).toBe(group?.props['aria-label']);
    });

    it('discloses a known live native expiry as information without offering a creation duration mutation', async () => {
        const onChange = vi.fn();
        const screen = await renderScreen(<ManagedMachineKeepControl policy={{ retention: { kind: 'unused', afterMs: 3_600_000, effect: 'delete' }, wakeOnAcceptedMessage: false }}
            inherited presentation="field" finiteOnly effects={['delete']} canWake nativeExpiry="Native lease ends in two hours"
            consequence={() => 'Ends'} onChange={onChange} onReset={vi.fn()} testID="live-finite" />);
        const field = screen.tree.findAll(node => node.props.testID === 'live-finite:retention' && node.props.mode === 'info')[0];
        expect(field?.props.subtitle).toBe('Native lease ends in two hours');
        expect(field?.props.onPress).toBeUndefined();
        expect(screen.findByTestId('live-finite:wake:switch')).toBeNull();
        expect(onChange).not.toHaveBeenCalled();
        await screen.unmount();
    });
    it('offers one finite lifetime field with no retained-forever or wake option', async () => {
        const retention = { kind: 'unused', afterMs: 3_600_000, effect: 'delete' } as const;
        const onDuration = vi.fn(); const onPolicy = vi.fn();
        const screen = await renderScreen(<ManagedMachineKeepControl policy={{ retention, wakeOnAcceptedMessage: false }}
            inherited presentation="choices" finiteOnly effects={['delete']} canWake deadline
            nativeDuration={{ value: 'short', choices: [{ id: 'short', title: '1 hour' }, { id: 'long', title: '2 hours' }], onChange: onDuration }}
            consequence={() => 'Ends'} onChange={onPolicy} onReset={vi.fn()} testID="finite" />);
        expect(screen.findByTestId('finite:retention')).not.toBeNull();
        expect(screen.findByTestId('finite:choice:until-delete')).toBeNull();
        expect(screen.findByTestId('finite:wake:switch')).toBeNull();
        expect(screen.findByTestId('finite:choice:deadline')).toBeNull();
        expect(screen.findByTestId('finite:deadline-date-input')).toBeNull();
        const choices = buildRetentionChoices({ current: retention, effects: ['delete'], finiteOnly: true });
        expect(choices.length).toBeGreaterThan(1);
        expect(choices.every(choice => choice.retention.kind !== 'until-delete' && choice.retention.effect === 'delete')).toBe(true);
        const durationField = screen.tree.findAll(node => node.props.selectedId === 'short' && typeof node.props.onSelect === 'function')[0];
        await act(async () => durationField?.props.onSelect('long'));
        expect(onDuration).toHaveBeenCalledWith('long');
        expect(onPolicy).not.toHaveBeenCalled();
        await screen.unmount();
    });
    it.each([
        ['session', 'managedRetention.untilSessionArchived', 'managedRetention.stopWhenSessionArchived', 'managedRetention.untilSessionArchivedHint'],
        ['task', 'managedRetention.untilTaskFinishes', 'managedRetention.stopWhenTaskFinishes', 'managedRetention.untilTaskFinishesHint'],
    ] as const)('names the archive choice by what the machine was created for (%s)', async (scope, until, stop, hint) => {
        const { HappierChoiceField, HappierField } = await import('@happier-dev/plugin-ui/presentation');
        const screen = await renderScreen(<ManagedMachineKeepControl policy={{ retention: { kind: 'until-delete' }, wakeOnAcceptedMessage: false }}
            inherited presentation="flow" effects={['stop', 'delete']} consequence={() => 'Kept'}
            archive={{ effect: 'delete', effects: ['stop', 'delete'], scope, onChange: vi.fn() }}
            onChange={vi.fn()} onReset={vi.fn()} testID="keep" />);
        const field = screen.tree.findAllByType(HappierChoiceField).find(node => node.props.testID === 'keep:retention');
        const labels = field!.props.options.map((option: { label: string }) => option.label);
        expect(labels.slice(0, 2)).toEqual([t(until), t(stop)]);
        expect(field!.props.options[0].description).toBe(t('managedRetention.consequence.deleteOnEnd'));
        const consequence = screen.tree.findAllByType(HappierField).find(node => node.props.testID === 'keep:consequence');
        expect(consequence!.props.hint).toContain(t(hint));
        expect(consequence!.props.hint).toContain(t('managedRetention.consequence.deleteOnEnd'));
        await screen.unmount();
    });
});

import React from 'react';
import renderer, { act } from 'react-test-renderer';
import { describe, expect, it, vi } from 'vitest';
import { renderScreen } from '@/dev/testkit';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

let capturedSelectionListPopoverProps: any = null;

vi.mock('react-native', async () => {
    const { createReactNativeWebMock } = await import('@/dev/testkit/mocks/reactNative');
    return createReactNativeWebMock({
        Platform: {
            OS: 'web',
            select: (options: any) => (options && typeof options === 'object' ? options.web ?? options.default : undefined),
        },
        Pressable: (props: Record<string, unknown> & { children?: React.ReactNode }) =>
            React.createElement('Pressable', props, props.children),
        View: (props: Record<string, unknown> & { children?: React.ReactNode }) =>
            React.createElement('View', props, props.children),
    });
});

vi.mock('@expo/vector-icons', () => ({
    Ionicons: (props: Record<string, unknown>) => React.createElement('Ionicons', props),
}));

vi.mock('react-native-unistyles', async () => {
    const { createUnistylesMock } = await import('@/dev/testkit/mocks/unistyles');
    return createUnistylesMock({
        theme: {
            colors: {
                text: '#000000',
                textSecondary: '#49454F',
            },
        },
    });
});

vi.mock('@/text', async () => {
    const { createTextModuleMock } = await import('@/dev/testkit/mocks/text');
    return createTextModuleMock({ translate: (key: string, vars?: Record<string, unknown>) => {
        if (vars && typeof vars.label === 'string') return `${key}:${vars.label}`;
        if (vars && typeof vars.teamId === 'string') return `${key}:${vars.teamId}`;
        if (vars && typeof vars.runId === 'string') return `${key}:${vars.runId}`;
        return key;
    } });
});

vi.mock('@/components/ui/text/Text', () => ({
    Text: (props: Record<string, unknown> & { children?: React.ReactNode }) =>
        React.createElement('Text', props, props.children),
}));

vi.mock('@/components/sessions/agentInput/components/AgentInputSelectionListPopover', () => ({
    AgentInputSelectionListPopover: (props: any) => {
        capturedSelectionListPopoverProps = props;
        return null;
    },
}));

vi.mock('@/components/ui/popover', async () => ({
    ...await import('@/components/ui/popover/modalAwareFloatingPopoverPortalOptions'),
    Popover: (props: any) => React.createElement('Popover', props, props.children),
    PopoverScope: ({ children }: any) => React.createElement(React.Fragment, null, children),
}));

vi.mock('@/components/sessions/agentInput/components/AgentInputPopoverSurface', () => ({
    AgentInputPopoverSurface: (props: Record<string, unknown> & { children?: React.ReactNode }) =>
        React.createElement('AgentInputPopoverSurface', props, props.children),
}));

// Load the real graph after boundary mocks, before timed recipient interactions.
await import('./RecipientChip');

describe('RecipientChip', () => {
    it('does not render when there are no non-lead targets', async () => {
        capturedSelectionListPopoverProps = null;
        const { RecipientChip } = await import('./RecipientChip');
        const ctx = {
            chipStyle: () => ({ padding: 4 }),
            iconColor: '#000',
            showLabel: true,
            textStyle: {},
            popoverAnchorRef: null,
        } as any;

        let tree: renderer.ReactTestRenderer | null = null;
        tree = (await renderScreen(<RecipientChip ctx={ctx} targets={[]} recipient={null} onRecipientChange={() => {}} />)).tree;

        expect(tree!.toJSON()).toBeNull();
        expect(capturedSelectionListPopoverProps).toBeNull();
    });

    it('can transition from no targets to targets without a hooks-order crash', async () => {
        capturedSelectionListPopoverProps = null;
        const { RecipientChip } = await import('./RecipientChip');
        const ctx = {
            chipStyle: () => ({ padding: 4 }),
            iconColor: '#000',
            showLabel: true,
            textStyle: {},
            popoverAnchorRef: null,
        } as any;

        let tree: renderer.ReactTestRenderer | null = null;
        tree = (await renderScreen(<RecipientChip ctx={ctx} targets={[]} recipient={null} onRecipientChange={() => {}} />)).tree;

        expect(() => {
            act(() => {
                tree!.update(
                    <RecipientChip
                        ctx={ctx}
                        targets={[
                            {
                                key: 'agent_team_broadcast:team_1',
                                displayLabel: 'team_1',
                                recipient: { kind: 'agent_team_broadcast', teamId: 'team_1' },
                            },
                        ]}
                        recipient={null}
                        onRecipientChange={() => {}}
                    />,
                );
            });
        }).not.toThrow();
    });

    it('uses the shared SelectionList popover with lead and participant options', async () => {
        const { RecipientChip } = await import('./RecipientChip');
        const ctx = {
            chipStyle: () => ({ padding: 4 }),
            iconColor: '#000',
            showLabel: true,
            textStyle: {},
            popoverAnchorRef: null,
        } as any;

        let tree: renderer.ReactTestRenderer | null = null;
        tree = (await renderScreen(<RecipientChip
                    ctx={ctx}
                    targets={[
                        {
                            key: 'agent_team_broadcast:team_1',
                            displayLabel: 'team_1',
                            recipient: { kind: 'agent_team_broadcast', teamId: 'team_1' },
                        },
                    ]}
                    recipient={null}
                    onRecipientChange={() => {}}
                />)).tree;

        expect(tree!.toJSON()).not.toBeNull();
        expect(capturedSelectionListPopoverProps).toEqual(expect.objectContaining({
            selectedOptionId: 'lead',
        }));
        expect(capturedSelectionListPopoverProps?.rootStep?.title).toBe('session.participants.sendToTitle');
        expect(capturedSelectionListPopoverProps?.rootStep?.sections?.[0]?.options).toEqual([
            expect.objectContaining({ id: 'lead', label: 'session.participants.lead' }),
            expect.objectContaining({ id: 'agent_team_broadcast:team_1', label: 'session.participants.broadcast:team_1' }),
        ]);
    });

    it('presents a routed team member as selected and names its destination', async () => {
        capturedSelectionListPopoverProps = null;
        const { RecipientChip } = await import('./RecipientChip');
        const ctx = {
            chipStyle: () => ({ padding: 4 }),
            iconColor: '#000',
            showLabel: true,
            textStyle: {},
            popoverAnchorRef: null,
        } as any;
        const target = {
            key: 'agent_team_member:repo-inspectors:readme-inspector@snoopy-splashing-patterson',
            displayLabel: 'README inspector',
            recipient: {
                kind: 'agent_team_member' as const,
                teamId: 'repo-inspectors',
                memberId: 'readme-inspector@snoopy-splashing-patterson',
            },
        };

        const screen = await renderScreen(<RecipientChip
            ctx={ctx}
            targets={[target]}
            recipient={{
                kind: 'agent_team_member',
                teamId: 'snoopy-splashing-patterson',
                memberId: 'readme-inspector@snoopy-splashing-patterson',
            }}
            onRecipientChange={() => {}}
        />);

        expect(capturedSelectionListPopoverProps?.selectedOptionId).toBe(target.key);
        expect(screen.findByTestId('agent-input-recipient-chip')?.props.accessibilityLabel)
            .toBe('session.participants.cardTo:README inspector');
    });

    it('keeps the name of a helper that stopped while the message was being written', async () => {
        const { RecipientChip } = await import('./RecipientChip');
        const screen = await renderScreen(<RecipientChip
            ctx={{ chipStyle: () => ({ padding: 4 }), iconColor: '#000', showLabel: true, textStyle: {}, popoverAnchorRef: null } as any}
            targets={[{ key: 'execution_run:run_2', displayLabel: 'Oil the gate', recipient: { kind: 'execution_run', runId: 'run_2' } }]}
            recipient={{ kind: 'execution_run', runId: 'run_1', label: 'Count the cans' }}
            onRecipientChange={() => {}}
        />);

        expect(screen.findByTestId('agent-input-recipient-chip')?.props.accessibilityLabel)
            .toBe('session.participants.cardTo:Count the cans');
    });

    /**
     * FR4-W1-CHIP: the wrapper `AgentInputSelectionListPopover` is the SINGLE
     * close-after-select owner. The inline chip's wrapper-level `onSelect`
     * must NOT close the popover synchronously — closing synchronously on
     * web lets the click event fall through to the underlying chip anchor
     * and re-open the popover after the portaled popover unmounts. The chip
     * passes a no-op `onSelect` and relies on the wrapper to defer
     * `onRequestClose`, which is wired to `setOpen(false)` (single close path).
     *
     * Behavioral assertion: open the popover via the trigger, capture the
     * `open: true` snapshot, then invoke the wrapper-level `onSelect`. The
     * popover MUST still be open afterward because the wrapper-level
     * `onSelect` is a no-op. Closing happens only via `onRequestClose`.
     */
    it('wrapper-level onSelect does NOT close the popover synchronously (close happens only via onRequestClose)', async () => {
        capturedSelectionListPopoverProps = null;
        const { RecipientChip } = await import('./RecipientChip');
        const ctx = {
            chipStyle: () => ({ padding: 4 }),
            iconColor: '#000',
            showLabel: true,
            textStyle: {},
            popoverAnchorRef: null,
        } as any;

        const screen = await renderScreen(<RecipientChip
                    ctx={ctx}
                    targets={[
                        {
                            key: 'agent_team_broadcast:team_1',
                            displayLabel: 'team_1',
                            recipient: { kind: 'agent_team_broadcast', teamId: 'team_1' },
                        },
                    ]}
                    recipient={null}
                    onRecipientChange={() => {}}
                />);

        // Open the popover via its trigger.
        await screen.pressByTestIdAsync('agent-input-recipient-chip');
        expect(capturedSelectionListPopoverProps?.open).toBe(true);

        const wrapperOnSelect = capturedSelectionListPopoverProps.onSelect as (id: string) => void;
        expect(typeof wrapperOnSelect).toBe('function');

        // Invoke the wrapper-level onSelect. The chip MUST NOT close itself sync.
        act(() => {
            wrapperOnSelect('agent_team_broadcast:team_1');
        });

        // Popover should still be open — the wrapper owns the close path,
        // not the chip.
        expect(capturedSelectionListPopoverProps?.open).toBe(true);

        // Now invoke onRequestClose; THIS is the canonical close path.
        act(() => {
            (capturedSelectionListPopoverProps.onRequestClose as () => void)();
        });

        expect(capturedSelectionListPopoverProps?.open).toBe(false);
    });

    it('routes SelectionList selections back through onRecipientChange via per-option onSelect (RV-1 F1)', async () => {
        const { RecipientChip } = await import('./RecipientChip');
        const onRecipientChange = vi.fn();
        const ctx = {
            chipStyle: () => ({ padding: 4 }),
            iconColor: '#000',
            showLabel: true,
            textStyle: {},
            popoverAnchorRef: null,
        } as any;

        await renderScreen(<RecipientChip
                    ctx={ctx}
                    targets={[
                        {
                            key: 'agent_team_member:team_1:alpha',
                            displayLabel: 'alpha',
                            recipient: { kind: 'agent_team_member', teamId: 'team_1', memberId: 'alpha' },
                        },
                    ]}
                    recipient={null}
                    onRecipientChange={onRecipientChange}
                />);

        // Per-option onSelect (set inside `buildRecipientRootStep`) carries the
        // mutation. The popover-level onSelect is close-only.
        const memberOption = capturedSelectionListPopoverProps.rootStep.sections[0].options.find(
            (option: { id: string }) => option.id === 'agent_team_member:team_1:alpha',
        );
        expect(typeof memberOption?.onSelect).toBe('function');
        act(() => memberOption.onSelect());
        expect(onRecipientChange).toHaveBeenCalledWith({
            kind: 'agent_team_member',
            teamId: 'team_1',
            memberId: 'alpha',
        });
    });
    it('selects several recipients from one controlled model and keeps the picker open while toggling (C3 DISC-18)', async () => {
        capturedSelectionListPopoverProps = null;
        const { RecipientChip } = await import('./RecipientChip');
        const toggle = vi.fn();
        const ctx = { chipStyle: () => ({ padding: 4 }), iconColor: '#000', showLabel: true, textStyle: {}, popoverAnchorRef: null } as any;
        const multi = {
            targets: [
                { id: 'account:ana', label: 'Ana', recipient: { kind: 'account', accountId: 'ana' } },
                { id: 'session:sol', label: 'GPT-6 Sol', recipient: { kind: 'session', sessionId: 'sol' } },
                { id: 'session:ui', label: 'Checkout UI', recipient: { kind: 'session', sessionId: 'ui' } },
            ],
            selectedIds: ['account:ana', 'session:sol'],
            selectedRecipients: [],
            removedRecipients: [],
            toggle,
            clear: vi.fn(),
        };
        const screen = await renderScreen(<RecipientChip ctx={ctx} multi={multi} />);

        expect(screen.findByTestId('agent-input-recipient-chip')?.props.accessibilityLabel).toBe('session.participants.cardTo:Ana, GPT-6 Sol');
        await screen.pressByTestIdAsync('agent-input-recipient-chip');
        expect(capturedSelectionListPopoverProps?.open).toBe(true);
        expect(capturedSelectionListPopoverProps.selection).toEqual({ kind: 'multiple', selectedIds: new Set(['account:ana', 'session:sol']) });
        const options = capturedSelectionListPopoverProps.rootStep.sections[0].options;
        expect(options.map((option: { id: string }) => option.id)).toEqual(['account:ana', 'session:sol', 'session:ui']);
        act(() => options[2].onSelect());
        expect(toggle).toHaveBeenCalledWith('session:ui');
        act(() => capturedSelectionListPopoverProps.onSelect('session:ui'));
        expect(capturedSelectionListPopoverProps?.open).toBe(true);
    });
    it('gives a phone\'s one line to who answers, and says who else reads it to a screen reader', async () => {
        const { RecipientChip } = await import('./RecipientChip');
        const { SurfaceStateSizeProvider } = await import('@/components/ui/surfaces/surfaceStateSize');
        const ctx = { chipStyle: () => ({}), iconColor: '#000', showLabel: true, textStyle: {}, popoverAnchorRef: null } as any;
        const multi = { targets: [], selectedIds: [], selectedRecipients: [], removedRecipients: [], toggle: vi.fn(), clear: vi.fn(),
            summaryAudience: 'now or added later', summaryDetail: 'Lead answers' };
        for (const size of ['page', 'phone'] as const) {
            const screen = await renderScreen(<SurfaceStateSizeProvider size={size}><RecipientChip ctx={ctx} multi={multi} /></SurfaceStateSizeProvider>);
            expect(screen.getTextContent()).toContain('Lead answers');
            expect(screen.getTextContent().includes('now or added later')).toBe(size === 'page');
            expect(screen.findByTestId('agent-input-recipient-chip')?.props.accessibilityLabel).toContain('now or added later · Lead answers');
        }
    });

    it('opens the To list with the reasons when every chosen Session was skipped', async () => {
        const { createRecipientMultiSelectActionChip } = await import('../definitions/createRecipientActionChip');
        const ctx = { chipStyle: () => ({ padding: 4 }), iconColor: '#000', showLabel: true, textStyle: {}, popoverAnchorRef: null } as any;
        const chip = createRecipientMultiSelectActionChip({ isReadOnly: false, model: {
            targets: [], selectedIds: [], selectedRecipients: [], removedRecipients: [],
            skipped: [{ id: 'remote', label: 'Remote review', reason: 'Machine offline' }],
            toggle: vi.fn(), clear: vi.fn(),
        } });
        expect(chip).toBeDefined();
        const screen = await renderScreen(<>{chip!.render!(ctx)}</>);
        await screen.pressByTestIdAsync('agent-input-recipient-chip');
        expect(capturedSelectionListPopoverProps?.open).toBe(true);
        const skipped = { id: 'skipped:remote', label: 'Remote review', subtitle: 'Machine offline', disabled: true };
        expect(capturedSelectionListPopoverProps.rootStep.sections[1].options).toContainEqual(skipped);
        expect(chip?.collapsedOptionsPopover?.rootStep?.sections[1]).toMatchObject({ options: [skipped] });
    });
    it('names nobody chosen as everyone, as the message reaches everyone here (lab compose-disc)', async () => {
        const { resolveRecipientMultiSelectLabel } = await import('./RecipientChip');
        expect(resolveRecipientMultiSelectLabel({ targets: [{ id: 'account:ana', label: 'Ana', recipient: {} }], selectedIds: [] }))
            .toBe('session.participants.cardTo:session.participants.everyone');
    });
});

import { describe, expect, it } from 'vitest';
import { storage } from '@/sync/domains/state/storage';
import { settingsParse } from './settings';
import { isActionEnabledInState, isActionApprovalRequiredForHome, isActionApprovalRequiredInState, isActionApprovalSavedAsRequiredInState, resolveActionsSettingsV1FromState } from './actionsSettings';

describe('actionsSettings', () => {
    it('tells a saved Ask apart from the default question a shared window already answers', () => {
        const agent = { surface: 'agent' } as const;
        const fresh = { settings: settingsParse({}) };
        expect(isActionApprovalRequiredInState(fresh, 'computer.capture', agent)).toBe(true);
        expect(isActionApprovalSavedAsRequiredInState(fresh, 'computer.capture', agent)).toBe(false);
        const saved = { settings: settingsParse({ actionsSettingsV1: { v: 1,
            actions: { 'computer.capture': { approvalRequiredSurfaces: ['agent'] } } } }) };
        expect(isActionApprovalSavedAsRequiredInState(saved, 'computer.capture', agent)).toBe(true);
    });

    it("says that a person's own press is asked about where the Action itself asks, unless the Account waived it", async () => {
        const press = { surface: 'ui', authority: 'present_user' } as const;
        const previous = storage.getState().settings;
        const asks = (saved: Parameters<typeof settingsParse>[0]) => {
            storage.setState({ settings: settingsParse(saved) });
            return isActionApprovalRequiredForHome('machines.terminal.close', press);
        };
        try {
            expect(await asks({})).toBe(true);
            const waived = { v: 1, approvalWaivedSurfaces: { 'machines.terminal.close': ['ui'] } };
            expect(await asks({ actionsSettingsV1: waived })).toBe(false);
            expect(await asks({ actionsSettingsV1: { ...waived,
                actions: { 'machines.terminal.close': { approvalRequiredSurfaces: ['ui'] } } } })).toBe(true);
            // Opening one starts with the press alone.
            expect(await isActionApprovalRequiredForHome('machines.terminal.open', press)).toBe(false);
        } finally {
            storage.setState({ settings: previous });
        }
    });

    it('reuses admitted policy across checks and immediately reads a replacement revision', () => {
        const state = {
            settings: settingsParse({
                actionsSettingsV1: {
                    v: 1,
                    actions: { 'session.stop': { enabled: false, approvalRequiredSurfaces: ['ui'] } },
                },
            }),
        };
        const initial = resolveActionsSettingsV1FromState(state);
        expect(isActionEnabledInState(state, 'session.stop', { surface: 'ui' })).toBe(false);
        expect(isActionApprovalRequiredInState(state, 'session.stop', { surface: 'ui', authority: 'present_user' })).toBe(true);
        expect(resolveActionsSettingsV1FromState({ settings: { ...state.settings } })).toBe(initial);

        const changed = {
            settings: settingsParse({
                actionsSettingsV1: {
                    v: 1,
                    actions: { 'session.stop': { enabled: true } },
                    approvalWaivedSurfaces: { 'session.stop': ['ui'] },
                },
            }),
        };
        expect(isActionEnabledInState(changed, 'session.stop', { surface: 'ui' })).toBe(true);
        expect(isActionApprovalRequiredInState(changed, 'session.stop', { surface: 'ui', authority: 'present_user' })).toBe(false);
        expect(resolveActionsSettingsV1FromState(changed)).not.toBe(initial);
        expect(resolveActionsSettingsV1FromState(state)).toBe(initial);
    });

    it('treats per-action overrides as disabled and supports per-surface gating', () => {
        const state: any = {
            settings: settingsParse({
                experiments: true,
                featureToggles: { 'execution.runs': true },
                actionsSettingsV1: {
                    v: 1,
                    actions: {
                        'review.start': { enabled: false },
                        'subagents.plan.start': { disabledSurfaces: ['mcp'] },
                    },
                },
            }),
        };

        expect(isActionEnabledInState(state, 'review.start' as any, { surface: 'ui', placement: 'command_palette' } as any)).toBe(false);
        expect(isActionEnabledInState(state, 'subagents.plan.start' as any, { surface: 'ui', placement: 'command_palette' } as any)).toBe(true);
        expect(isActionEnabledInState(state, 'subagents.plan.start' as any, { surface: 'mcp' } as any)).toBe(false);
    });

    it('preserves valid sibling policy when one Action row is malformed', () => {
        const state: any = {
            settings: settingsParse({
                actionsSettingsV1: {
                    v: 1,
                    actions: {
                        'session.message.send': { enabled: false },
                        'session.stop': { disabledSurfaces: 'api' },
                    },
                },
            }),
        };

        expect(isActionEnabledInState(state, 'session.message.send', { surface: 'ui' } as any)).toBe(false);
        expect(isActionEnabledInState(state, 'session.stop', { surface: 'cli' } as any)).toBe(false);
    });

    it('withdraws starting work with Subagents, and keeps what continues a Run or a saved Review', () => {
        const state = { settings: settingsParse({ experiments: true, featureToggles: { 'execution.runs': false } }) } as Parameters<typeof isActionEnabledInState>[0];
        expect(isActionEnabledInState(state, 'review.import', { surface: 'ui' })).toBe(false);
        expect(isActionEnabledInState(state, 'review.get', { surface: 'ui' })).toBe(true);
    });

    it('treats review.start as an execution-runs-gated action', () => {
        const disabledState: any = {
            settings: settingsParse({
                experiments: false,
                featureToggles: { 'execution.runs': false },
                actionsSettingsV1: { v: 1, actions: {} },
            }),
        };
        const enabledState: any = {
            settings: settingsParse({
                experiments: true,
                featureToggles: { 'execution.runs': true },
                actionsSettingsV1: { v: 1, actions: {} },
            }),
        };

        expect(isActionEnabledInState(disabledState, 'review.start' as any, { surface: 'ui', placement: 'command_palette' } as any)).toBe(false);
        expect(isActionEnabledInState(enabledState, 'review.start' as any, { surface: 'ui', placement: 'command_palette' } as any)).toBe(true);
    });
});

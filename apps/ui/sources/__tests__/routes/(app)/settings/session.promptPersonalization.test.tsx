import * as React from 'react';
import { afterEach, describe, expect, it } from 'vitest';

import { renderSettingsView, standardCleanup } from '@/dev/testkit';
import {
    installSessionSettingsEntryModuleMocks,
    resetSessionSettingsEntryState,
    sessionSettingsEntryState,
} from './sessionSettingsEntryTestHelpers';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

installSessionSettingsEntryModuleMocks();

afterEach(() => {
    standardCleanup();
    resetSessionSettingsEntryState();
});

describe('Session settings (prompt personalization)', () => {
    it('renders prompt personalization controls in the agent personalization group', async () => {
        sessionSettingsEntryState.settingsState.codingPromptBehaviorV1 = {
            v: 1,
            sessionTitleUpdates: 'ongoing',
            responseOptions: 'agent',
        };

        const mod = await import('@/app/(app)/settings/session');
        const SessionSettingsScreen = mod.default;
        const screen = await renderSettingsView(React.createElement(SessionSettingsScreen));

        const groupTitles = screen.findAllByType('ItemGroup' as any).map((group) => group.props.title);
        expect(groupTitles).toContain('settingsSession.rootGroups.agentPersonalization.title');
        expect(screen.findRowByTitle('settingsSession.promptPersonalization.askAgentToRenameSessionsTitle')).toBeTruthy();
        expect(screen.findRowByTitle('settingsSession.promptPersonalization.askAgentToSuggestReplyOptionsTitle')).toBeTruthy();

        const dropdowns = screen.findAllByType('DropdownMenu' as any);
        const titleDropdown = dropdowns.find((node: any) =>
            node.props?.itemTrigger?.title === 'settingsSession.promptPersonalization.askAgentToRenameSessionsTitle');
        expect(titleDropdown).toBeTruthy();
        expect(titleDropdown?.props?.selectedId).toBe('ongoing');
        expect(titleDropdown?.props?.items?.map((item: any) => item.id)).toEqual(['disabled', 'initial', 'ongoing']);

        titleDropdown!.props.onSelect('initial');
        expect(sessionSettingsEntryState.settingsState.codingPromptBehaviorV1).toEqual({
            v: 1,
            sessionTitleUpdates: 'initial',
            planStepsGuidance: true,
            visualSuggestions: true,
            responseOptions: 'agent',
        });
    });

    it.each([
        ['planStepsGuidance', 'settings-session-plan-steps-guidance'],
        ['visualSuggestions', 'settings-session-visual-suggestions'],
    ] as const)('renders the %s switch on by default and writes the Account setting', async (key, testID) => {
        sessionSettingsEntryState.settingsState.codingPromptBehaviorV1 = {
            v: 1,
            sessionTitleUpdates: 'ongoing',
            responseOptions: 'disabled',
        };

        const mod = await import('@/app/(app)/settings/session');
        const screen = await renderSettingsView(React.createElement(mod.default));
        const row = screen.findAllByType('Item' as any).find((node: any) => node.props?.testID === testID);
        expect(row).toBeTruthy();
        expect(row!.props.rightElement.props.value).toBe(true);

        row!.props.rightElement.props.onValueChange(false);
        expect(sessionSettingsEntryState.settingsState.codingPromptBehaviorV1).toMatchObject({
            sessionTitleUpdates: 'ongoing',
            responseOptions: 'disabled',
            [key]: false,
        });
    });
});

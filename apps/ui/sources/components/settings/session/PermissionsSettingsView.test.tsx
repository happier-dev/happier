import * as React from 'react';
import { describe, expect, it, vi } from 'vitest';
import { resolveBackendTargetKeyV2 } from '@/agents/backendCatalog/backendTargetKeyV2';
import { renderSettingsView } from '@/dev/testkit/harness/settingsViewHarness';
import { installSessionSettingsCommonModuleMocks } from './sessionSettingsViewTestHelpers';
import { createUseSettingMutableMockFromReader } from '@/dev/testkit/mocks/storage';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

const setPermissionModeApplyTiming = vi.fn();
const setPermissionPromptSurface = vi.fn();
const setDefaultPersistenceMode = vi.fn();

installSessionSettingsCommonModuleMocks({
    unistyles: async () => {
        const { createUnistylesMock } = await import('@/dev/testkit/mocks/unistyles');
        return createUnistylesMock({
            theme: {
                colors: {
                    textSecondary: '#666',
                    success: '#0f0',
                },
            },
        });
    },
    storage: async (importOriginal) => {
        const { createStorageModuleMock, createUseSettingMock } = await import('@/dev/testkit/mocks/storage');
        return createStorageModuleMock({
            importOriginal,
            overrides: {
                useSetting: createUseSettingMock({
                    values: {
                        sessionDefaultPermissionModeByTargetKey: {},
                        newSessionDefaultPersistenceModeByTargetKeyV1: {
                            [resolveBackendTargetKeyV2({ kind: 'backend', backendId: 'codex' })]: 'direct',
                        },
                    },
                }),
                useSettingMutable: createUseSettingMutableMockFromReader((name) => {
                    if (name === 'sessionPermissionModeApplyTiming') return ['immediate', setPermissionModeApplyTiming];
                    if (name === 'permissionPromptSurface') return ['composer', setPermissionPromptSurface];
                    if (name === 'newSessionDefaultPersistenceModeV1') return ['direct', setDefaultPersistenceMode];
                    return [null, vi.fn()];
                }),
                useSettings: () => ({ schemaVersion: 1, opencodeBackendMode: 'server' } as any),
            },
        });
    },
});

vi.mock('@expo/vector-icons', () => ({
    Ionicons: 'Ionicons',
}));

vi.mock('@/hooks/server/useFeatureEnabled', () => ({
    useFeatureEnabled: (featureId: string) => featureId === 'sessions.direct',
}));

vi.mock('@/agents/hooks/useEnabledAgentIds', () => ({
    useEnabledAgentIds: () => ['codex', 'opencode', 'gemini'],
}));

vi.mock('@/agents/catalog/catalog', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@/agents/catalog/catalog')>();
    return {
        ...actual,
        DEFAULT_AGENT_ID: 'codex',
        resolveAgentIdFromFlavor: (agentId: string) => agentId,
        getAgentCore: (agentId: string) => ({
            displayNameKey: `agent.${agentId}`,
            permissions: {},
            sessionStorage: { direct: true, persisted: true },
            ui: { agentPickerIconName: 'sparkles-outline' },
        }),
        getAgentBehavior: () => ({
            newSession: {
                supportsTranscriptStorageMode: () => true,
            },
        }),
    };
});

vi.mock('@/sync/domains/permissions/permissionModeOptions', () => ({
    getPermissionModeOptionsForAgentType: () => [],
}));





// Load the real owner after boundaries during collection, outside behavior deadlines.
await import('./PermissionsSettingsView');

describe('PermissionsSettingsView', () => {
    it('does not render new-session shortcut settings', async () => {
        const { PermissionsSettingsView } = await import('./PermissionsSettingsView');
        const screen = await renderSettingsView(React.createElement(PermissionsSettingsView));

        expect(screen.findRowByTitle('settingsSession.sessionCreation.rememberLastProjectSelectionsTitle')).toBeNull();
    });

    it('offers Direct where an Agent can start one, and Happier again', async () => {
        const { PermissionsSettingsView } = await import('./PermissionsSettingsView');
        const screen = await renderSettingsView(React.createElement(PermissionsSettingsView));
        const choice = (prefix: string) => screen.findAll((node) => node.props?.testIDPrefix === prefix)[0] ?? null;
        const segmentDisabled = (testID: string) => screen.findByTestId(testID)?.props.accessibilityState?.disabled;

        const global = choice('settings-permissions-storage-global');
        expect(global?.props.value).toBe('direct');
        expect(segmentDisabled('settings-permissions-storage-global:direct')).toBe(false);
        expect(segmentDisabled('settings-permissions-storage-global:persisted')).toBe(false);
        global?.props.onChange('persisted');
        expect(setDefaultPersistenceMode).toHaveBeenCalledWith('persisted');

        const codex = choice('settings-permissions-storage-codex');
        expect(codex?.props.value).toBe('direct');
        expect(segmentDisabled('settings-permissions-storage-codex:direct')).toBe(false);

        expect(segmentDisabled('settings-permissions-storage-opencode:direct')).toBe(false);
        // This Agent can't start Direct, and without a saved choice there is nothing to change.
        expect(choice('settings-permissions-storage-gemini')).toBeNull();
    });

    it('chooses where prompts appear and when permission changes apply', async () => {
        const { PermissionsSettingsView } = await import('./PermissionsSettingsView');
        const screen = await renderSettingsView(React.createElement(PermissionsSettingsView));
        const choice = (prefix: string) => screen.findAll((node) => node.props?.testIDPrefix === prefix)[0] ?? null;

        expect(choice('settings-permissions-prompt-surface')?.props.value).toBe('composer');
        choice('settings-permissions-prompt-surface')?.props.onChange('transcript');
        expect(setPermissionPromptSurface).toHaveBeenCalledWith('transcript');

        expect(choice('settings-permissions-apply-timing')?.props.value).toBe('immediate');
        choice('settings-permissions-apply-timing')?.props.onChange('next_prompt');
        expect(setPermissionModeApplyTiming).toHaveBeenCalledWith('next_prompt');
    });

    it('does not render prompt personalization controls inside permissions settings', async () => {
        const { PermissionsSettingsView } = await import('./PermissionsSettingsView');
        const screen = await renderSettingsView(React.createElement(PermissionsSettingsView));

        expect(screen.findRowByTitle('settingsSession.promptPersonalization.askAgentToRenameSessionsTitle')).toBeNull();
        expect(screen.findRowByTitle('settingsSession.promptPersonalization.askAgentToSuggestReplyOptionsTitle')).toBeNull();
    });
});

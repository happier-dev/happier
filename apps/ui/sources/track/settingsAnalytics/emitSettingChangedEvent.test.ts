import { LlmTaskRunnerConfigV1Schema } from '@happier-dev/protocol/llm/tasks/llmTaskRunnerConfigV1';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { resolveBackendTargetKeyV2 } from '@/agents/backendCatalog/backendTargetKeyV2';
import { buildAgentUniverseBackendTargetKey } from '@/agents/catalog/agentUniverse';
import { ProviderConnectionIdSchema } from '@happier-dev/protocol/providers/ids';

const mocks = vi.hoisted(() => ({
    tracking: {
        capture: vi.fn(),
        identify: vi.fn(),
        flush: vi.fn(() => Promise.resolve()),
    },
}));

vi.mock('@/track', () => ({
    tracking: mocks.tracking,
    getTrackingAnonymousUserId: () => 'anon-user',
}));

import { applySettings, settingsDefaults, settingsParse } from '@/sync/domains/settings/settings';
import { buildUiFeatureToggleChange } from '@/sync/domains/features/registry/uiFeatureToggles';
import { buildFeatureAnalyticsSnapshot } from './buildFeatureAnalyticsSnapshot';
import { localSettingsDefaults, localSettingsParse } from '@/sync/domains/settings/localSettings';
import {
    readLocalConversationVoiceSettings,
    voiceSettingsParse,
    voiceSettingsDefaults,
} from '@/sync/domains/settings/voiceSettings';

import {
    emitAccountSettingChangedEvents,
    emitLocalSettingChangedEvents,
} from './emitSettingChangedEvent';

describe('emitAccountSettingChangedEvents', () => {
    beforeEach(() => {
        mocks.tracking.capture.mockReset();
        mocks.tracking.identify.mockReset();
        mocks.tracking.flush.mockReset();
        mocks.tracking.flush.mockResolvedValue(undefined);
    });

    it('reports the Workflows toggle once under the same ID in events and snapshot properties', () => {
        const previousSettings = settingsParse({ analyticsOptOut: false, featureToggles: { automations: true } });
        const nextSettings = applySettings(
            previousSettings,
            buildUiFeatureToggleChange(previousSettings, 'workflows', false),
        );

        emitAccountSettingChangedEvents({ previousSettings, nextSettings, source: 'ui' });
        const workflowEvents = mocks.tracking.capture.mock.calls.filter(([, props]) =>
            props.scope === 'feature_pref' && ['workflows', 'automations'].includes(props.setting_key),
        );
        expect.soft(workflowEvents).toEqual([[
            'setting_changed',
            expect.objectContaining({ setting_key: 'workflows', prev_value: true, next_value: false }),
        ]]);

        const { properties } = buildFeatureAnalyticsSnapshot({
            settings: nextSettings,
            mainSelectionSnapshot: { status: 'ready', serverIds: [], snapshotsByServerId: {} },
        });
        expect(Object.fromEntries(Object.entries(properties).filter(([key]) =>
            /^feature_(pref|effective)__(workflows|automations)$/.test(key),
        ))).toEqual({ feature_pref__workflows: false, feature_effective__workflows: false });
    });

    it('captures feature preference changes separately from account setting changes', () => {
        const nextSettings = {
            ...settingsDefaults,
            experiments: true,
            featureToggles: {
                // Voice is on by default; turning it off is the person's feature preference change.
                voice: false,
            },
        };

        emitAccountSettingChangedEvents({
            previousSettings: settingsDefaults,
            nextSettings,
            source: 'ui',
        });

        expect(mocks.tracking.capture).toHaveBeenCalledWith(
            'setting_changed',
            expect.objectContaining({
                setting_key: 'voice',
                scope: 'feature_pref',
                identity_scope: 'person',
                source: 'ui',
                prev_value: true,
                next_value: false,
            }),
        );
        expect(mocks.tracking.flush).toHaveBeenCalledTimes(1);
    });

    it('does not emit the opaque provider settings subtree', () => {
        emitAccountSettingChangedEvents({
            previousSettings: settingsDefaults,
            nextSettings: settingsParse({
                ...settingsDefaults,
                providerSettingsV1: {
                    v: 1,
                    providers: { opencode: { serverBaseUrl: 'https://example.com/' } },
                },
            }),
            source: 'ui',
        });

        expect(mocks.tracking.capture).not.toHaveBeenCalled();
        expect(mocks.tracking.flush).not.toHaveBeenCalled();
    });

    it('captures structured account settings through canonical analytics property serializers', () => {
        const claudeTargetKey = buildAgentUniverseBackendTargetKey('claude');
        const nextSettings = {
            ...settingsDefaults,
            backendEnabledByTargetKey: {
                [claudeTargetKey]: false,
            },
        };

        emitAccountSettingChangedEvents({
            previousSettings: settingsDefaults,
            nextSettings,
            source: 'ui',
        });

        expect(mocks.tracking.capture).toHaveBeenCalledWith(
            'setting_changed',
            expect.objectContaining({
                setting_key: `backendEnabledByTargetKey__${claudeTargetKey}`,
                scope: 'account_setting',
                identity_scope: 'person',
                source: 'ui',
                prev_value: true,
                next_value: false,
                was_default_before: true,
                is_default_after: false,
            }),
        );
        expect(mocks.tracking.flush).toHaveBeenCalledTimes(1);
    });

    it('does not emit transcript-storage target identities as account analytics', () => {
        const configuredTargetKey = resolveBackendTargetKeyV2({ kind: 'configuredAcpBackend', backendId: 'review-bot' });
        emitAccountSettingChangedEvents({
            previousSettings: settingsDefaults,
            nextSettings: {
                ...settingsDefaults,
                newSessionDefaultPersistenceModeV1: 'direct',
                newSessionDefaultPersistenceModeByTargetKeyV1: {
                    [configuredTargetKey]: 'direct',
                },
            },
            source: 'ui',
        });

        expect(mocks.tracking.capture).not.toHaveBeenCalled();
        expect(mocks.tracking.flush).not.toHaveBeenCalled();
    });

    it('captures structured voice settings through canonical account analytics serializers', () => {
        const localConversation = readLocalConversationVoiceSettings(voiceSettingsDefaults);
        const nextSettings = {
            ...settingsDefaults,
            voice: voiceSettingsParse({
                ...voiceSettingsDefaults,
                providerId: 'local_conversation',
                providers: {
                    ...voiceSettingsDefaults.providers,
                    local_conversation: {
                        schemaVersion: 1,
                        config: {
                    ...localConversation,
                    agent: {
                        ...localConversation.agent,
                        providerChat: {
                            status: 'needs_selection',
                            providerConnectionId: ProviderConnectionIdSchema.parse('voice-openai-compatible-chat'),
                            chatModelId: 'custom-chat',
                            commitModelId: 'custom-commit',
                            configuration: { temperature: 1.4 },
                        },
                    },
                        },
                    },
                },
            }),
        };

        emitAccountSettingChangedEvents({
            previousSettings: settingsDefaults,
            nextSettings: nextSettings as typeof settingsDefaults,
            source: 'ui',
        });

        expect(mocks.tracking.capture).toHaveBeenCalledWith(
            'setting_changed',
            expect.objectContaining({
                setting_key: 'voice__providerId',
                scope: 'account_setting',
                identity_scope: 'person',
                source: 'ui',
                prev_value: 'off',
                next_value: 'local_conversation',
            }),
        );

        expect(mocks.tracking.capture).toHaveBeenCalledWith(
            'setting_changed',
            expect.objectContaining({
                setting_key: 'voice__localConversationAgentProviderChatStatus',
                scope: 'account_setting',
                identity_scope: 'person',
                source: 'ui',
                prev_value: 'none',
                next_value: 'needs_selection',
            }),
        );
        expect(mocks.tracking.flush).toHaveBeenCalledTimes(1);
    });

    it('captures bucketed numeric account settings through canonical analytics serializers', () => {
        emitAccountSettingChangedEvents({
            previousSettings: settingsDefaults,
            nextSettings: {
                ...settingsDefaults,
                attachmentsUploadsMaxFileBytes: 100 * 1024 * 1024,
            },
            source: 'ui',
        });

        expect(mocks.tracking.capture).toHaveBeenCalledWith(
            'setting_changed',
            expect.objectContaining({
                setting_key: 'attachmentsUploadsMaxFileBytes',
                scope: 'account_setting',
                identity_scope: 'person',
                source: 'ui',
                value_kind: 'bucket',
                prev_value: 'medium',
                next_value: 'large',
            }),
        );
        expect(mocks.tracking.flush).toHaveBeenCalledTimes(1);
    });

    it('captures runtime and tool override summary settings through canonical analytics serializers', () => {
        emitAccountSettingChangedEvents({
            previousSettings: settingsDefaults,
            nextSettings: {
                ...settingsDefaults,
                sessionReplaySummaryRunnerV1: LlmTaskRunnerConfigV1Schema.parse({
                    v: 1,
                    modelSelection: {
                        agentTargetKey: 'agent:happier.agent.claude/claude',
                        providerConnectionId: null,
                        modelId: 'claude-sonnet-4-5',
                    },
                }),
                sessionTmuxIsolated: false,
                toolViewDetailLevelByToolName: {
                    ReadFile: 'summary',
                },
            },
            source: 'ui',
        });

        expect(mocks.tracking.capture).toHaveBeenCalledWith(
            'setting_changed',
            expect.objectContaining({
                setting_key: 'sessionReplaySummaryRunnerV1',
                scope: 'account_setting',
                identity_scope: 'person',
                source: 'ui',
                prev_value: false,
                next_value: true,
            }),
        );

        expect(mocks.tracking.capture).toHaveBeenCalledWith(
            'setting_changed',
            expect.objectContaining({
                setting_key: 'sessionTmuxIsolated',
                scope: 'account_setting',
                identity_scope: 'person',
                source: 'ui',
                prev_value: true,
                next_value: false,
            }),
        );

        expect(mocks.tracking.capture).toHaveBeenCalledWith(
            'setting_changed',
            expect.objectContaining({
                setting_key: 'toolViewDetailLevelByToolName__overrideCount',
                scope: 'account_setting',
                identity_scope: 'person',
                source: 'ui',
                prev_value: 0,
                next_value: 1,
            }),
        );
        expect(mocks.tracking.flush).toHaveBeenCalledTimes(1);
    });

    it('does not flush when no tracked analytics properties changed', () => {
        emitAccountSettingChangedEvents({
            previousSettings: settingsDefaults,
            nextSettings: settingsParse({
                ...settingsDefaults,
                inferenceOpenAIKey: 'sk-test',
            }),
            source: 'ui',
        });

        expect(mocks.tracking.capture).not.toHaveBeenCalled();
        expect(mocks.tracking.identify).not.toHaveBeenCalled();
        expect(mocks.tracking.flush).not.toHaveBeenCalled();
    });

    it('emits and flushes nothing when analyticsOptOut is true', () => {
        emitAccountSettingChangedEvents({
            previousSettings: { ...settingsDefaults, analyticsOptOut: false },
            nextSettings: { ...settingsDefaults, analyticsOptOut: true },
            source: 'ui',
        });

        expect(mocks.tracking.capture).not.toHaveBeenCalled();
        expect(mocks.tracking.identify).not.toHaveBeenCalled();
        expect(mocks.tracking.flush).not.toHaveBeenCalled();
    });

});

describe('emitLocalSettingChangedEvents', () => {
    beforeEach(() => {
        mocks.tracking.capture.mockReset();
        mocks.tracking.identify.mockReset();
        mocks.tracking.flush.mockReset();
        mocks.tracking.flush.mockResolvedValue(undefined);
    });

    it('captures bucketed preferences without publishing retained device history', () => {
        emitLocalSettingChangedEvents({
            previousSettings: { ...localSettingsDefaults, petsCompanionSizeScale: 1 },
            nextSettings: localSettingsParse({
                ...localSettingsDefaults,
                petsCompanionSizeScale: 1.5,
                acknowledgedCliVersions: {
                    'machine-a': '1.2.3',
                    'machine-b': '2.0.0',
                },
            }),
            source: 'ui',
        });

        expect(mocks.tracking.capture).toHaveBeenCalledWith(
            'setting_changed',
            expect.objectContaining({
                setting_key: 'petsCompanionSizeScale',
                scope: 'local_setting',
                identity_scope: 'device_user',
                source: 'ui',
                value_kind: 'bucket',
                prev_value: 'default',
                next_value: 'xlarge',
            }),
        );

        expect(mocks.tracking.capture).not.toHaveBeenCalledWith(
            'setting_changed',
            expect.objectContaining({
                setting_key: 'acknowledgedCliVersions',
            }),
        );
        expect(mocks.tracking.flush).toHaveBeenCalledTimes(1);
    });
});

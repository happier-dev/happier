import * as React from 'react';
import { act } from 'react-test-renderer';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { renderScreen } from '@/dev/testkit';

const pushMock = vi.hoisted(() => vi.fn());
vi.mock('expo-router', async () => {
    const { createExpoRouterMock } = await import('@/dev/testkit/mocks/router');
    const mock = createExpoRouterMock({
        router: { push: pushMock },
    });
    return mock.module;
});

vi.mock('@/sync/domains/state/storage', async (importOriginal) => {
    const { createPartialStorageModuleMock } = await import('@/dev/testkit/mocks/storage');
    return createPartialStorageModuleMock(importOriginal, {
    useLocalSettingMutable: () => ['auto', vi.fn()],
});
});

vi.mock('@/voice/settings/useVoiceSettingsMutable', () => ({
    useVoiceSettingsMutable: () => [{}, vi.fn()],
}));

vi.mock('@/voice/settings/panels/VoiceUiSection', () => ({
    VoiceUiSection: () => React.createElement('VoiceUiSection', { testID: 'voice-ui-section' }),
}));

vi.mock('@/voice/settings/panels/VoiceExecutionMachineSection', () => ({
    VoiceExecutionMachineSection: () => React.createElement('VoiceExecutionMachineSection', { testID: 'voice-execution-machine-section' }),
}));

vi.mock('@/voice/settings/panels/VoiceConnectionSection', () => ({
    VoiceConnectionSection: () => React.createElement('VoiceConnectionSection', { testID: 'voice-connection-section' }),
}));

const { VoiceAdvancedSettingsScreen } = await import('./VoiceAdvancedSettingsScreen');

describe('VoiceAdvancedSettingsScreen (Local models consolidation)', () => {
    beforeEach(() => {
        pushMock.mockReset();
    });

    it('links to the shared Local models screen filtered to speech instead of mounting duplicate inventory', async () => {
        const screen = await renderScreen(<VoiceAdvancedSettingsScreen />);

        // Preserves Voice Lab v12 inline execution machine controls and does not mount duplicate model inventory
        expect(screen.findByTestId('voice-execution-machine-section')).not.toBeNull();
        expect(screen.findByTestId('voice-model-catalog-status')).toBeNull();

        // Exposes link to shared Local models filtered to speech
        const link = screen.findByTestId('voice-advanced-local-models-link');
        expect(link).not.toBeNull();
        await act(async () => {
            link!.props.onPress();
        });
        expect(pushMock).toHaveBeenCalledWith('/settings/local-models?filter=speech');
    });
});

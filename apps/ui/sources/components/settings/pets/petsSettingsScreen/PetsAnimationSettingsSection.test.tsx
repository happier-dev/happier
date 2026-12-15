import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { invokeTestInstanceHandler, renderScreen, standardCleanup } from '@/dev/testkit';
import { PET_ANIMATION_STATES_V1 } from '@happier-dev/protocol';
import { PET_COMPANION_ANIMATION_SPEEDS_DEFAULT } from '@/sync/domains/pets/companionAnimationSpeeds';
import { t } from '@/text';

import { PetsAnimationSettingsSection } from './PetsAnimationSettingsSection';

describe('PetsAnimationSettingsSection', () => {
    afterEach(() => {
        vi.useRealTimers();
        standardCleanup();
    });

    it('renders nine independent speed sliders and an opt-in selected-state preview', async () => {
        const onAnimationSpeedChange = vi.fn();
        const screen = await renderScreen(
            <PetsAnimationSettingsSection
                animationSpeeds={PET_COMPANION_ANIMATION_SPEEDS_DEFAULT}
                selectedPetSource={{ kind: 'builtIn', petId: 'blink' }}
                onAnimationSpeedChange={onAnimationSpeedChange}
            />,
        );

        for (const state of PET_ANIMATION_STATES_V1) {
            expect(screen.findByTestId(`settings-pets-animation-speed-${state}`)).not.toBeNull();
            expect(screen.findByTestId(`settings-pets-animation-speed-${state}-value`)?.props.children).toBe('1.00x');
        }

        expect(screen.findByTestId('settings-pets-animation-preview-sprite')).not.toBeNull();
        expect(screen.findByTestId('settings-pets-animation-preview-toggle')?.props.accessibilityLabel).toBe(t('settingsPets.animationPreviewPlay'));

        await screen.pressByTestIdAsync('settings-pets-animation-state-jumping');
        expect(screen.root.findAll((node) => node.props?.['data-pet-state'] === 'jumping').length).toBeGreaterThan(0);

        await screen.pressByTestIdAsync('settings-pets-animation-preview-toggle');
        expect(screen.findByTestId('settings-pets-animation-preview-toggle')?.props.accessibilityLabel).toBe(t('settingsPets.animationPreviewStop'));
    });

    it('writes one slider change without altering other animation speeds', async () => {
        const onAnimationSpeedChange = vi.fn();
        const screen = await renderScreen(
            <PetsAnimationSettingsSection
                animationSpeeds={{ ...PET_COMPANION_ANIMATION_SPEEDS_DEFAULT, idle: 2, waiting: 0.5 }}
                selectedPetSource={{ kind: 'builtIn', petId: 'blink' }}
                onAnimationSpeedChange={onAnimationSpeedChange}
            />,
        );
        const track = screen.findByTestId('settings-pets-animation-speed-jumping-track');

        await act(async () => {
            invokeTestInstanceHandler(track, 'onLayout', {
                nativeEvent: { layout: { width: 200, height: 32, x: 0, y: 0 } },
            });
        });
        await act(async () => {
            invokeTestInstanceHandler(track, 'onResponderGrant', {
                nativeEvent: { locationX: 100 },
            });
        });

        expect(onAnimationSpeedChange).toHaveBeenCalledWith('jumping', 1.65);
        expect(screen.findByTestId('settings-pets-animation-speed-idle-value')?.props.children).toBe('2.00x');
        expect(screen.findByTestId('settings-pets-animation-speed-waiting-value')?.props.children).toBe('0.50x');
    });

    it('stops preview playback after three loops at the configured speed', async () => {
        vi.useFakeTimers();
        const screen = await renderScreen(
            <PetsAnimationSettingsSection
                animationSpeeds={{ ...PET_COMPANION_ANIMATION_SPEEDS_DEFAULT, waving: 2 }}
                selectedPetSource={{ kind: 'builtIn', petId: 'blink' }}
                onAnimationSpeedChange={vi.fn()}
            />,
        );

        await screen.pressByTestIdAsync('settings-pets-animation-state-waving');
        await screen.pressByTestIdAsync('settings-pets-animation-preview-toggle');
        expect(screen.findByTestId('settings-pets-animation-preview-toggle')?.props.accessibilityLabel).toBe(t('settingsPets.animationPreviewStop'));

        await act(async () => {
            vi.advanceTimersByTime(1100);
        });
        expect(screen.findByTestId('settings-pets-animation-preview-toggle')?.props.accessibilityLabel).toBe(t('settingsPets.animationPreviewPlay'));
    });
});

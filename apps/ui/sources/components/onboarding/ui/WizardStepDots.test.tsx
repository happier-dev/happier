import React from 'react';
import { describe, expect, it } from 'vitest';

import { renderScreen } from '@/dev/testkit';

import { WizardStepDots } from './WizardStepDots';

describe('WizardStepDots', () => {
    it('caps long step counts to a small visible dot window', async () => {
        const screen = await renderScreen(<WizardStepDots currentStepIndex={7} stepCount={15} />);

        expect(screen.findAllByType('Animated.View' as never)).toHaveLength(5);
        expect(screen.findByTestId('wizard-step-dots')?.props.accessibilityValue).toEqual({
            now: 8,
            min: 1,
            max: 15,
        });
    });

    it('names its progress for a screen reader, which reads the bar by its label (C77 aria-progressbar-name)', async () => {
        const { t } = await import('@/text');
        const screen = await renderScreen(<WizardStepDots currentStepIndex={0} stepCount={5} />);
        expect(screen.findByTestId('wizard-step-dots')?.props.accessibilityLabel)
            .toBe(t('welcome.stepProgressAccessibilityLabel', { current: 1, total: 5 }));
    });

    it('shows a flow’s finished steps, its current step and the steps still ahead', async () => {
        const screen = await renderScreen(<WizardStepDots kind="flow" currentStepIndex={2} stepCount={5} />);
        const states = screen.findAllByType('Animated.View' as never).map((dot) => dot.props.testID);
        expect(states).toEqual([
            'wizard-step-dots.done', 'wizard-step-dots.done', 'wizard-step-dots.current',
            'wizard-step-dots.upcoming', 'wizard-step-dots.upcoming',
        ]);
    });

    it('fills every dot of a finished flow and reports it complete', async () => {
        const screen = await renderScreen(<WizardStepDots kind="flow" complete currentStepIndex={1} stepCount={3} />);
        const states = screen.findAllByType('Animated.View' as never).map((dot) => dot.props.testID);
        expect(states).toEqual(['wizard-step-dots.done', 'wizard-step-dots.done', 'wizard-step-dots.done']);
        expect(screen.findByTestId('wizard-step-dots')?.props.accessibilityValue).toEqual({ now: 3, min: 1, max: 3 });
    });

    it('keeps a pager’s position dots unmarked: only its current dot stands out', async () => {
        const screen = await renderScreen(<WizardStepDots currentStepIndex={2} stepCount={4} />);
        const states = screen.findAllByType('Animated.View' as never).map((dot) => dot.props.testID);
        expect(states).toEqual([undefined, undefined, 'wizard-step-dots.current', undefined]);
    });
});

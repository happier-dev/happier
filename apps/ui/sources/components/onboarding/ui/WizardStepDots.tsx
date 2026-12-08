import * as React from 'react';
import { HappierStepDots, type HappierStepDotsKind } from '@happier-dev/plugin-ui/presentation';
import { useUnistyles } from 'react-native-unistyles';

import { useReducedMotionPreference } from '@/hooks/ui/useReducedMotionPreference';
import { t } from '@/text';

export type WizardStepDotsProps = Readonly<{
    currentStepIndex: number;
    maxVisibleDots?: number;
    stepCount: number;
    /** `flow`: a flow sheet's stepper (finished steps ink, the current a short pill). Absent, the slide pager. */
    kind?: HappierStepDotsKind;
    /** `flow` only: the result sheet, every step finished. */
    complete?: boolean;
}>;

/** Happier core's binding of the shared step dots (`HappierStepDots`): the app's inks, spacing and copy. */
export function WizardStepDots(props: WizardStepDotsProps) {
    const { theme } = useUnistyles();
    const reducedMotion = useReducedMotionPreference();
    const total = Math.max(0, props.stepCount);
    const current = props.complete && props.kind === 'flow'
        ? total
        : Math.max(0, Math.min(props.currentStepIndex, total - 1)) + 1;
    const colors = React.useMemo(() => ({
        ink: theme.colors.text.primary,
        secondary: theme.colors.text.secondary,
        faint: theme.colors.border.strong,
    }), [theme]);
    return (
        <HappierStepDots
            testID="wizard-step-dots"
            currentStepIndex={props.currentStepIndex}
            stepCount={props.stepCount}
            maxVisibleDots={props.maxVisibleDots}
            kind={props.kind}
            complete={props.complete}
            accessibilityLabel={t('welcome.stepProgressAccessibilityLabel', { current, total })}
            colors={colors}
            gap={theme.space.s6}
            reducedMotion={reducedMotion}
        />
    );
}

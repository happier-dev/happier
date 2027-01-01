import * as React from 'react';

import { Icon } from '@/components/ui/icons/Icon';
import { t } from '@/text';

import type { PlanCardStep } from './planCardModel';

export function readPlanStepAgent(step: PlanCardStep, leadMark?: React.ReactNode) {
    const who = step.who;
    const label = who === undefined ? undefined : who.kind === 'agent' ? who.name
        : t(who.kind === 'lead' ? 'session.planOutput.thisChat' : 'session.planOutput.chosenAtStart');
    const mark = who?.kind === 'agent' ? who.mark : who?.kind === 'lead' ? leadMark
        : who ? React.createElement(Icon, { name: 'sparkle', size: 16 }) : undefined;
    return { label, mark };
}

import * as React from 'react';

import { CaptureChoicePanel, type WorkflowCaptureChoices } from '@/components/discussions/DiscussionPatternCapturePanel';
import type { PopoverAnchor } from '@/components/ui/popover';
import { t } from '@/text';

import type { OpenSkillFromWork } from './openSkillFromFinishedWork';

/** Save as skill (Use again): choose what belongs in it, then the ordinary Skill editor opens unsaved. */
export function SkillFromWorkPanel({ title, choose, textOf, openSkill, ...panel }: Readonly<{
    open: boolean;
    anchor?: PopoverAnchor;
    onClose: () => void;
    /** The Session or Run the Skill comes from. */
    title: string;
    choose: string;
    groups: WorkflowCaptureChoices['groups'];
    state?: WorkflowCaptureChoices['state'];
    /** The words of one row, as they go into the Skill. */
    textOf: (id: string) => string;
    openSkill: OpenSkillFromWork;
}>) {
    return (
        <CaptureChoicePanel
            {...panel}
            copy={{
                icon: 'book-open',
                title: t('crews.useAgainSkill'),
                subtitle: t('workflows.start.capture.subtitle', { title }),
                choose,
                emptyTitle: t('crews.skill.empty'),
            }}
            openEditor={async ids => {
                const result = await openSkill(ids.map(textOf));
                return result.kind === 'opened' ? null : t(`crews.skill.reasons.${result.reason}`);
            }}
        />
    );
}

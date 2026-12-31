import * as React from 'react';

import { CaptureChoicePanel, toggled, type WorkflowCaptureChoices } from '@/components/discussions/DiscussionPatternCapturePanel';
import type { PopoverAnchor } from '@/components/ui/popover';
import { t } from '@/text';

import type { OpenSkillFromWork, SkillFromWorkRefusal } from './openSkillFromFinishedWork';

const NONE: ReadonlySet<string> = new Set();

/**
 * Save as skill (Use again): choose what belongs in it, then the ordinary Skill editor opens unsaved. Choosing nothing
 * is fine, and so is work that can't be read: the name and goal are enough to start.
 */
export function SkillFromWorkPanel(props: Readonly<{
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
    const { groups, onClose, state } = props;
    const [chosen, setChosen] = React.useState(NONE);
    const [opening, setOpening] = React.useState(false);
    const [refusal, setRefusal] = React.useState<SkillFromWorkRefusal | null>(null);
    const openEditor = async () => {
        setOpening(true);
        setRefusal(null);
        const texts = groups.flatMap(group => group.items).filter(item => chosen.has(item.id)).map(item => props.textOf(item.id));
        const result = await props.openSkill(texts);
        setOpening(false);
        if (result.kind === 'opened') onClose();
        else setRefusal(result.reason);
    };
    return (
        <CaptureChoicePanel
            open={props.open}
            anchor={props.anchor}
            onClose={onClose}
            copy={{
                icon: 'book-open',
                title: t('crews.useAgainSkill'),
                subtitle: t('workflows.start.capture.subtitle', { title: props.title }),
                choose: props.choose,
                emptyTitle: t('crews.skill.empty'),
            }}
            choices={{ groups, state, chosen, onToggle: id => {
                setRefusal(null);
                setChosen(current => toggled(current, id));
            } }}
            problem={refusal && t(`crews.skill.reasons.${refusal}`)}
            canOpenEditor={state?.kind !== 'loading'}
            openingEditor={opening}
            onOpenEditor={() => { void openEditor(); }}
        />
    );
}

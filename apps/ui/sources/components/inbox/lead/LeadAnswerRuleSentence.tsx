import * as React from 'react';

import type { LeadAnswerProject, LeadAnswerRule } from '@/activity/leadAnswers/leadAnswerTypes';
import type { DropdownMenuItem } from '@/components/ui/forms/dropdown/DropdownMenu';
import { SentenceChoice } from '@/components/workflows/sentence/SentenceChoice';
import { WorkflowSentenceTitle } from '@/components/workflows/sentence/WorkflowSentenceChip';
import { t } from '@/text';
import { describeLeadAnswerKinds, describeLeadAnswerProjects, LEAD_ANSWER_KINDS } from './leadAnswerPresentation';

const KINDS_SLOT = '\u0001';
const PROJECTS_SLOT = '\u0002';

/** "Claude may answer questions about [wording and pictures ⌄] in [shop ⌄]": the rule as the window's own title. */
export function LeadAnswerRuleSentence(props: Readonly<{
    name: string;
    rule: LeadAnswerRule;
    projects: readonly LeadAnswerProject[];
    disabled: boolean;
    onChange: (rule: LeadAnswerRule) => void;
}>) {
    const { rule, projects, onChange } = props;
    const kinds = React.useMemo<DropdownMenuItem[]>(() => LEAD_ANSWER_KINDS.map(kind => ({
        id: kind, testID: `lead-answers.kind:${kind}`, title: t(`inbox.work.lead.kindTitle.${kind}`), checked: rule.kinds.includes(kind),
    })), [rule.kinds]);
    const places = React.useMemo<DropdownMenuItem[]>(() => projects.map(project => ({
        id: project.id, testID: `lead-answers.project:${project.id}`, title: project.name, checked: rule.projectIds.includes(project.id),
    })), [projects, rule.projectIds]);
    // The sentence is one phrase in every language; its two choices stand where that language puts them.
    const parts = t('inbox.work.lead.sentence', { name: props.name, kinds: KINDS_SLOT, projects: PROJECTS_SLOT }).split(/([\u0001\u0002])/u);
    return <WorkflowSentenceTitle>{parts.map((part, index) => part === KINDS_SLOT ? (
        <SentenceChoice key={index} testID="lead-answers.kinds" size="title" title={t('inbox.work.lead.whichQuestions')} disabled={props.disabled}
            label={rule.kinds.length === 0 ? t('inbox.work.lead.chooseKinds') : describeLeadAnswerKinds(rule)} items={kinds}
            onSelect={id => onChange({ ...rule, kinds: LEAD_ANSWER_KINDS.filter(kind => rule.kinds.includes(kind) !== (kind === id)) })} />
    ) : part === PROJECTS_SLOT ? (
        <SentenceChoice key={index} testID="lead-answers.projects" size="title" title={t('inbox.work.lead.whichProjects')} disabled={props.disabled}
            label={rule.projectIds.length === 0 ? t('inbox.work.lead.chooseProjects') : describeLeadAnswerProjects(rule, projects)} items={places}
            onSelect={id => onChange({ ...rule, projectIds: rule.projectIds.includes(id) ? rule.projectIds.filter(other => other !== id) : [...rule.projectIds, id] })} />
    ) : <React.Fragment key={index}>{part}</React.Fragment>)}</WorkflowSentenceTitle>;
}

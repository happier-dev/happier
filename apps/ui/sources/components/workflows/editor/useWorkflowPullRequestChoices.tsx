import { HappierPageRowFieldLayoutContext } from '@happier-dev/plugin-ui/presentation';
import { readWorkflowPullRequestPolicyV1 } from '@happier-dev/protocol/workflows/workflowV1';
import * as React from 'react';

import { FieldValueText } from '@/components/ui/forms/FieldValueText';
import { SegmentedTabBar, type SegmentedTabBarProps } from '@/components/ui/navigation/SegmentedTabBar';
import type { WorkflowEditorDraft } from '@/sync/domains/workflows/workflowEditorDraft';
import {
    chooseWorkflowPullRequestComment,
    chooseWorkflowPullRequestPictures,
    type WorkflowPullRequestComment,
    type WorkflowPullRequestPictures,
} from '@/sync/domains/workflows/workflowPullRequestChoices';
import { t } from '@/text';
import type { TranslationKeyNoParams } from '@/text/i18n';

import { useWorkflowEditorSelector, type WorkflowEditorDraftStore } from './workflowEditorDraftStore';
import { WorkflowKindCardLabelTrack } from './WorkflowStepDataEditor';

const COMMENTS: readonly WorkflowPullRequestComment[] = ['off', 'on_failure', 'always'];
const PICTURES: readonly WorkflowPullRequestPictures[] = ['all', 'failed', 'none'];
const COMMENT_NAMES: Readonly<Record<WorkflowPullRequestComment, TranslationKeyNoParams>> = {
    off: 'workflowSuites.settings.commentNever', on_failure: 'workflowSuites.settings.commentOnFailure', always: 'workflowSuites.settings.commentAlways',
};
const PICTURE_NAMES: Readonly<Record<WorkflowPullRequestPictures, TranslationKeyNoParams>> = {
    all: 'workflowSuites.settings.picturesAll', failed: 'workflowSuites.settings.picturesFailed', none: 'workflowSuites.settings.picturesNone',
};
const readWritten = (draft: WorkflowEditorDraft) => draft.pullRequests;

/** What the definition chooses here beyond the defaults, for a closed line. */
export function describeWorkflowPullRequestChoices(written: WorkflowEditorDraft['pullRequests']): readonly string[] {
    const chosen = readWorkflowPullRequestPolicyV1(written);
    const standard = readWorkflowPullRequestPolicyV1(undefined);
    return [
        ...(chosen.comment === standard.comment ? [] : [`${t('workflowSuites.settings.comment')}: ${t(COMMENT_NAMES[chosen.comment])}`]),
        ...(chosen.comment === 'off' || chosen.pictures === standard.pictures ? [] : [`${t('workflowSuites.settings.pictures')}: ${t(PICTURE_NAMES[chosen.pictures])}`]),
    ];
}

/** Beside its label each segment takes its own width; under it (a phone) the segments share the whole row. */
function ChoiceBar<T extends string>(props: Omit<SegmentedTabBarProps<T>, 'segmentSizing' | 'overflow' | 'role'>): React.ReactElement {
    // A settings card says so on its label track, a page's row in its own layout.
    const track = React.useContext(WorkflowKindCardLabelTrack);
    const row = React.useContext(HappierPageRowFieldLayoutContext);
    const beneath = (track ?? row)?.stacked === true;
    return <SegmentedTabBar<T> {...props} role="radiogroup"
        {...(beneath ? { segmentSizing: 'equal-or-label' as const, overflow: { label: t('common.more') } } : { segmentSizing: 'content' as const })} />;
}

export type WorkflowPullRequestChoice = Readonly<{ key: string; label: string; note: string | null; control: React.ReactElement }>;

/** "On the pull request": when the result is posted as a comment, and with which pictures. The suite's page and Workflow settings lay out the same two. */
export function useWorkflowPullRequestChoices(props: Readonly<{
    draftStore: WorkflowEditorDraftStore;
    onChange: (next: WorkflowEditorDraft) => void;
    editable: boolean;
    testIDPrefix: string;
}>): readonly WorkflowPullRequestChoice[] {
    const written = useWorkflowEditorSelector(props.draftStore, readWritten);
    const { comment, pictures, status } = readWorkflowPullRequestPolicyV1(written);
    const statusBeforeNever = React.useRef<boolean | undefined>(undefined);
    const change = (choose: (current: WorkflowEditorDraft['pullRequests']) => WorkflowEditorDraft['pullRequests']) => {
        const { pullRequests, ...draft } = props.draftStore.get();
        const next = choose(pullRequests);
        props.onChange(next === undefined ? draft : { ...draft, pullRequests: next });
    };
    const commentLabel = t('workflowSuites.settings.comment');
    const picturesLabel = t('workflowSuites.settings.pictures');
    return [{
        key: 'comment', label: commentLabel,
        note: comment === 'off' && status ? t('workflowSuites.settings.statusOnly') : null,
        control: !props.editable ? <FieldValueText testID={`${props.testIDPrefix}-comment`}>{t(COMMENT_NAMES[comment])}</FieldValueText> : <ChoiceBar<WorkflowPullRequestComment>
            tabs={COMMENTS.map((id) => ({ id, label: t(COMMENT_NAMES[id]) }))}
            activeTabId={comment}
            onSelectTab={(next) => {
                if (next === comment) return;
                if (next === 'off') statusBeforeNever.current = props.draftStore.get().pullRequests?.status;
                change((current) => chooseWorkflowPullRequestComment(current, next, statusBeforeNever.current));
            }}
            accessibilityLabel={commentLabel}
            testIDPrefix={`${props.testIDPrefix}-comment`}
        />,
    }, {
        key: 'pictures', label: picturesLabel,
        note: comment === 'off' || pictures === 'none' ? null : t('workflowSuites.settings.picturesNote'),
        control: !props.editable ? <FieldValueText testID={`${props.testIDPrefix}-pictures`}>{t(PICTURE_NAMES[comment === 'off' ? 'none' : pictures])}</FieldValueText> : <ChoiceBar<WorkflowPullRequestPictures>
            tabs={PICTURES.map((id) => ({ id, label: t(PICTURE_NAMES[id]) }))}
            activeTabId={pictures}
            onSelectTab={(next) => { if (next !== pictures) change((current) => chooseWorkflowPullRequestPictures(current, next)); }}
            // Pictures stand in the comment: without one there is nothing to put them in.
            disabled={comment === 'off'}
            accessibilityLabel={picturesLabel}
            testIDPrefix={`${props.testIDPrefix}-pictures`}
        />,
    }];
}

import * as React from 'react';
import { ScrollView, View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';
import {
    AuthoredAgentParticipantSelectionV1Schema,
    type AuthoredAgentParticipantSelectionV1,
} from '@happier-dev/protocol/discussions/executableParticipants';
import type { WorkflowRunsOnTargetV1 } from '@happier-dev/protocol/workflows';

import { useExecutableParticipantLabel } from '@/components/sessions/authoring/useExecutableParticipantLabel';
import { useInlineExecutableParticipantPicker } from '@/components/sessions/authoring/useInlineExecutableParticipantPicker';
import type { IssueReviewerControls } from '@/components/sessions/new/starters/issueReviewers';
import { IconButton } from '@/components/ui/buttons/IconButton';
import { TextLinkButton } from '@/components/ui/buttons/TextLinkButton';
import { Item } from '@/components/ui/lists/Item';
import { SectionActionButton } from '@/components/ui/lists/SectionActionButton';
import { TriggerRunsOnRow } from '@/components/workflows/triggers/TriggerRunsOnRow';
import { useEventCallback } from '@/hooks/ui/useEventCallback';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { t } from '@/text';

/**
 * Who plans from the attached issue beside the agent. Nobody is added by itself: the row says so until the person
 * chooses, and only the picker's Done confirms. `step` replaces the Start as list while the picker is open.
 */
export function useIssueReviewersQuestion(input: Readonly<{
    controls?: IssueReviewerControls;
    accountLifetime?: ServerAccountScopeLifetime;
    serverId?: string | null;
    machineId: string | null;
    directory?: string;
    maxHeight: number;
}>): Readonly<{ row: React.ReactElement | null; step: React.ReactElement | null }> {
    const styles = stylesheet;
    const { controls, accountLifetime } = input;
    const facts = React.useMemo(() => controls?.read() ?? null, [controls]);
    const missingIssue = React.useMemo(() => controls?.missingIssue() ?? null, [controls]);
    const names = useExecutableParticipantLabel(facts?.participants, input.serverId ?? null, (facts?.participants.length ?? 0) > 0);
    const { pick, body } = useInlineExecutableParticipantPicker();
    const [subjectChanged, setSubjectChanged] = React.useState(false);
    // A start in the Cloud has no computer of its own: the person says where the reviewers work first.
    const [placing, setPlacing] = React.useState(false);
    const [project, setProject] = React.useState<WorkflowRunsOnTargetV1 | null>(null);
    const latestPick = React.useRef(0);

    const choosePeople = useEventCallback(async (subject: NonNullable<typeof facts>['subject'],
        participants: readonly AuthoredAgentParticipantSelectionV1[], place: WorkflowRunsOnTargetV1 | null) => {
        if (!accountLifetime) return;
        const request = ++latestPick.current;
        // A computer still to be made has no folder to name yet.
        const directory = !place ? input.directory : place.machineId === undefined ? undefined : place.directory;
        const accountLeft = new AbortController();
        const retirement = accountLifetime.onRetire(() => accountLeft.abort());
        const chosen = await pick({
            accountLifetime, multiple: true, savedAgentsOnly: true, whoLabel: t('newSession.issueReviewers.title'), signal: accountLeft.signal,
            machineId: place ? place.machineId : input.machineId,
            ...(directory ? { directory } : {}),
            ...(participants.length > 0 ? { selected: participants } : {}),
        });
        retirement.dispose();
        if (request !== latestPick.current) return;
        setPlacing(false);
        if (chosen) confirm(subject, [chosen].flat().map((entry) => AuthoredAgentParticipantSelectionV1Schema.parse(entry)), place);
    });
    // Reads the message as it is now, not as it was when the picker opened.
    const confirm = useEventCallback((subject: NonNullable<typeof facts>['subject'],
        participants: readonly AuthoredAgentParticipantSelectionV1[], place: WorkflowRunsOnTargetV1 | null) => {
        setSubjectChanged(controls?.confirm(subject, participants, place ?? undefined) === 'subjectChanged');
    });
    const choose = useEventCallback(() => {
        if (!facts) return;
        setSubjectChanged(false);
        if (controls?.requiresProject) {
            setPlacing(true);
            if (!project) return;
        }
        void choosePeople(facts.subject, facts.participants, controls?.requiresProject ? project : null);
    });
    const changePlace = useEventCallback((next: WorkflowRunsOnTargetV1) => {
        setProject(next);
        // Everybody works where the project is, so another place starts the choice over.
        if (facts) void choosePeople(facts.subject, [], next);
    });

    const chosen = facts !== null && facts.participants.length > 0;
    const remove = controls && (chosen || missingIssue) ? (
        <IconButton testID="new-session-issue-reviewers-remove" iconName="x" variant="plain"
            tooltip={t('newSession.issueReviewers.remove')} accessibilityLabel={t('newSession.issueReviewers.remove')}
            onPress={controls.remove} />
    ) : null;
    const subtitle = missingIssue ? t('newSession.issueReviewers.missing', { issue: missingIssue.presentation.label })
        : subjectChanged ? t('newSession.issueReviewers.changed')
            : chosen ? names
                : facts ? t('newSession.issueReviewers.none', { issue: facts.subject.presentation.label }) : undefined;
    const row = controls && accountLifetime && (facts || missingIssue) ? (
        <Item
            testID="new-session-issue-reviewers"
            title={t('newSession.issueReviewers.title')}
            subtitle={subtitle}
            subtitleLines={0}
            showChevron={false}
            accessoryLayout="adaptive"
            rightElement={(
                <View style={styles.actions}>
                    {missingIssue ? <SectionActionButton testID="new-session-issue-reviewers-add-issue"
                        title={t('newSession.issueReviewers.addIssue')} onPress={controls.addIssueAgain} />
                        : <SectionActionButton testID="new-session-issue-reviewers-choose"
                            title={chosen ? t('common.change') : t('newSession.issueReviewers.choose')} onPress={choose} />}
                    {remove}
                </View>
            )}
        />
    ) : null;

    const step = body || placing ? (
        <ScrollView testID="new-session-issue-reviewers-step" style={{ maxHeight: input.maxHeight }}
            contentContainerStyle={styles.step} keyboardShouldPersistTaps="handled">
            {placing ? <>
                {body ? null : <TextLinkButton testID="new-session-issue-reviewers-back" label={t('common.back')}
                    onPress={() => setPlacing(false)} />}
                <TriggerRunsOnRow testID="new-session-issue-reviewers-runs-on" target={project} onChange={changePlace}
                    accountLifetime={accountLifetime} description={t('workflows.triggers.editor.runsOnAccountDescription')} />
            </> : null}
            <React.Fragment key={project ? JSON.stringify(project) : 'here'}>{body}</React.Fragment>
        </ScrollView>
    ) : null;
    return { row, step };
}

const stylesheet = StyleSheet.create((theme) => ({
    actions: { flexDirection: 'row', alignItems: 'center', gap: theme.space.s4 },
    step: { padding: theme.space.s16, gap: theme.space.s12 },
}));

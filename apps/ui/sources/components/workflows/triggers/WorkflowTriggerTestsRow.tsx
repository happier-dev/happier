import type { WorkflowTriggerSetV1 } from '@happier-dev/protocol/workflows/triggers/workflowTriggerActionsV1';
import { GITHUB_EVENT_SETUP_ACTIONS_V1 } from '@happier-dev/protocol/automations/automationEventSetupResultV1';
import { listWorkflowSuiteTestsV1 } from '@happier-dev/protocol/workflows/workflowStartPreparationV1';
import type { WorkflowTriggerTestSelectionV1 } from '@happier-dev/protocol/workflows/workflowTestSelectionV1';
import { readWorkflowPullRequestPolicyV1, type WorkflowDefinitionV1 } from '@happier-dev/protocol/workflows/workflowV1';
import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';

import { TextLinkButton } from '@/components/ui/buttons/TextLinkButton';
import { FIELD_BOX_METRICS } from '@/components/ui/forms/fieldBox';
import { SEARCHABLE_CANDIDATE_THRESHOLD } from '@/components/ui/forms/dropdown/MultiSelectField';
import { ValueFieldSelect } from '@/components/ui/forms/ValueFieldSelect';
import { Text } from '@/components/ui/text/Text';
import { Typography } from '@/constants/Typography';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { t } from '@/text';

import { WorkflowSettingsOpenerContext } from '../editor/workflowSettingsReveal';
import { useCalledWorkflowNames } from '../presentation/useCalledWorkflowNames';
import { nameWorkflowTests, toggleWorkflowTest } from '../run/workflowTestChoice';
import type { TriggerWhenValue } from './sessionTriggerForm';
import { TrackRow } from './WorkflowTriggerBlock';
import { editWorkflowTriggerDraft, readWorkflowTriggerTestSelection, type WorkflowTriggerDraft } from './workflowTriggerDraft';

const styles = StyleSheet.create((theme) => ({
    value: { gap: theme.space.s4, paddingBottom: theme.space.s8, alignItems: 'flex-start', flexShrink: 1, minWidth: 0 },
    result: { minHeight: FIELD_BOX_METRICS.minHeightPx, flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', alignContent: 'center', columnGap: theme.space.s8, rowGap: theme.space.s4, flexShrink: 1, minWidth: 0 },
    note: { ...Typography.variant('meta'), color: theme.colors.text.tertiary },
}));

const ALL = 'all';
const CHANGED = 'changed-files';

/** The starts whose changed files the computer can read: GitHub's pull request triggers. */
export function bringsPullRequestFiles(when: TriggerWhenValue | null): boolean {
    if (when?.kind !== 'pluginEvent') return false;
    const eventRef = when.value?.eventRef ?? when.eventRef;
    return eventRef?.pluginId === GITHUB_EVENT_SETUP_ACTIONS_V1.pluginId && eventRef.localId.startsWith('automation/pull-request-');
}

/** What the page shows under these triggers while a pull request starts the Workflow: a suite's choices about its result. */
export const WorkflowPullRequestStartContext = React.createContext<React.ReactNode>(null);

const UNKNOWN_REPOSITORY: readonly (string | null)[] = [null];
/** The repositories ("owner/name") whose pull requests start it, for what stands there; null for a start that doesn't say. */
export const WorkflowPullRequestRepositoriesContext = React.createContext(UNKNOWN_REPOSITORY);

/** The repository a pull request start's own source names. */
export function readPullRequestStartRepository(sourceConfig: unknown): string | null {
    const repository = sourceConfig !== null && typeof sourceConfig === 'object' && 'repository' in sourceConfig ? sourceConfig.repository : null;
    const name = repository !== null && typeof repository === 'object' && 'nameWithOwner' in repository ? repository.nameWithOwner : null;
    return typeof name === 'string' && name.trim() !== '' ? name.trim() : null;
}

/** Said where a pull request trigger is added or read: its result, with test names, appears on the pull request. */
export function WorkflowTriggerResultRow(props: Readonly<{
    testIDPrefix: string;
    policy: WorkflowDefinitionV1['pullRequests'];
}>): React.ReactElement | null {
    const openSettings = React.useContext(WorkflowSettingsOpenerContext);
    const { posts, comment } = readWorkflowPullRequestPolicyV1(props.policy);
    if (!posts) return null;
    const testID = `${props.testIDPrefix}-trigger-result`;
    return (
        <TrackRow label={t('workflowSuites.settings.result')} trackKey={testID}>
            <View style={styles.result}>
                <Text testID={testID} style={styles.note}>
                    {comment === 'off' ? t('workflowSuites.settings.posted') : t('workflowSuites.settings.postedWithNames')}
                </Text>
                {openSettings === null ? null : <TextLinkButton testID={`${testID}-change`} size="meta" label={t('workflowSuites.settings.change')}
                    accessibilityLabel={`${t('workflowSuites.settings.change')}: ${t('workflowSuites.settings.onPullRequest')}`}
                    onPress={() => openSettings('suite')} />}
            </View>
        </TrackRow>
    );
}

/** One test leaves nothing to choose, unless a choice was saved while there were more. */
export function offersWorkflowTriggerTests(props: Readonly<{
    definition: Pick<WorkflowDefinitionV1, 'purpose' | 'blocks' | 'onRunFailure' | 'alwaysAtEnd'>;
    set: WorkflowTriggerSetV1 | null;
    draft: WorkflowTriggerDraft;
}>): boolean {
    return props.definition.purpose === 'suite'
        && (listWorkflowSuiteTestsV1(props.definition).length > 1 || readWorkflowTriggerTestSelection(props.set, props.draft) !== undefined);
}

/** Which tests of a suite its triggers run: all of them until the person asks for less, in the words a start by hand uses. */
export function WorkflowTriggerTestsRow(props: Readonly<{
    testIDPrefix: string;
    definition: Pick<WorkflowDefinitionV1, 'blocks' | 'onRunFailure' | 'alwaysAtEnd'>;
    set: WorkflowTriggerSetV1 | null;
    draft: WorkflowTriggerDraft;
    onChangeDraft: (next: WorkflowTriggerDraft) => void;
    accountLifetime?: ServerAccountScopeLifetime | null;
    /** A pull request starts it, so the changed files can choose. */
    pullRequests: boolean;
    /** Something other than a pull request starts it too. */
    otherStarts: boolean;
    sharedByTriggers: boolean;
}>): React.ReactElement {
    const calledNames = useCalledWorkflowNames(props.definition, props.accountLifetime);
    const names = React.useMemo(() => nameWorkflowTests(props.definition, calledNames), [calledNames, props.definition]);
    const selection = readWorkflowTriggerTestSelection(props.set, props.draft);
    const chosen = selection?.kind === 'exact' ? selection.tests.filter(test => names.has(test.blockId)) : [];
    const chosenIds = new Set(chosen.map(test => test.blockId));
    // The suite lost a test this choice still names.
    const gone = selection?.kind === 'exact' ? new Set(selection.tests.map(test => test.blockId)).size - chosenIds.size : 0;
    const choose = (testSelection: WorkflowTriggerTestSelectionV1) =>
        props.onChangeDraft(editWorkflowTriggerDraft(props.draft, { kind: 'setContext', context: { testSelection } }));
    const total = names.size;
    const label = t('workflows.start.tests.title');
    const note = gone > 0 ? t('workflowSuites.basis.gone', { count: gone })
        : selection?.kind === 'changed_files' && props.otherStarts ? t('workflows.start.tests.changedFilesNote')
            : props.sharedByTriggers ? t('workflows.triggers.editor.sameForAllTriggers') : null;
    const testID = `${props.testIDPrefix}-trigger-tests`;
    return (
        <TrackRow label={label} trackKey={testID}>
            <View style={styles.value}>
                <ValueFieldSelect
                    testID={testID}
                    label={label}
                    selectedId={selection === undefined ? ALL : selection.kind === 'changed_files' ? CHANGED : null}
                    {...(selection?.kind !== 'exact' ? {} : { selectedLabel: chosenIds.size === 0 ? t('workflows.start.tests.choose')
                        : t('workflows.start.tests.chosen', { chosen: chosenIds.size, total }) })}
                    invalid={selection?.kind === 'exact' && chosenIds.size === 0}
                    {...(total > SEARCHABLE_CANDIDATE_THRESHOLD ? { searchPlaceholder: t('workflows.start.tests.search') } : {})}
                    items={[
                        { id: ALL, title: t('workflows.start.tests.all', { count: total }) },
                        ...(props.pullRequests || selection?.kind === 'changed_files' ? [{ id: CHANGED, title: t('workflows.start.tests.changedFiles') }] : []),
                        ...[...names].map(([blockId, title]) => ({
                            id: `test:${blockId}`, title, category: t('workflowSuites.tests'), checked: chosenIds.has(blockId),
                        })),
                    ]}
                    keepsOpen={(id) => id !== ALL && id !== CHANGED}
                    onSelect={(id) => {
                        if (id === ALL) return choose({ kind: 'all' });
                        if (id === CHANGED) return choose({ kind: 'changed_files' });
                        const next = toggleWorkflowTest({ kind: 'exact', tests: chosen }, { blockId: id.slice('test:'.length) });
                        // Without the last chosen test nothing would run, so none chosen is all again.
                        choose(next?.kind === 'exact' && next.tests.length > 0 ? next : { kind: 'all' });
                    }}
                />
                {note === null ? null : <Text testID={`${testID}-note`} style={styles.note}>{note}</Text>}
            </View>
        </TrackRow>
    );
}

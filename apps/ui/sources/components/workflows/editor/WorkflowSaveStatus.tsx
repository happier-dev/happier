import { focusRingStyle } from '@/components/ui/interactions/interactionFeedback';
import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import { HappierDraftComparison, HappierPressable, HAPPIER_PRESS_FEEDBACK_V1, buildHappierWorkMap } from '@happier-dev/plugin-ui/presentation';

import { formatRelativeTime, formatRelativeTimeShort, readRelativeTimeShortRefreshAtMs } from '@/utils/time/formatShortRelativeTime';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { TextLinkButton } from '@/components/ui/buttons/TextLinkButton';
import { Text } from '@/components/ui/text/Text';
import { useSessionListRuntimeDeadlineNowMs } from '@/hooks/session/sessionListRuntimeClock';
import { useLayoutPresentationActive } from '@/components/ui/presentation/PluginSurfaceFocusEligibility';
import { Typography } from '@/constants/Typography';
import { readDocumentFocusReturnTarget, type FocusReturnTarget } from '@/keyboard/focusReturn';
import { useKeyboardShortcutLabel } from '@/keyboard/shortcutLabels';
import { useDeviceType } from '@/utils/platform/responsive';
import { t } from '@/text';
import type { WorkflowArtifactRevisionV1 } from '@happier-dev/protocol/workflows/workflowDefinitionV1';
import type { WorkflowDefinitionGetResultV1 } from '@happier-dev/protocol/workflows/actionsV1';
import type { WorkflowStoreVersionResultV1 } from '@happier-dev/protocol/workflows/workflowStoreActionsV1';
import type { WorkflowActionFieldBindingV1 } from '@happier-dev/protocol/workflows/workflowV1';

import { useSyncedAccountName } from '@/components/account/useSyncedAccountName';
import { formatAccountDisplayName } from '@/sync/domains/account/formatAccountDisplayName';
import { useActiveServerAccountScope } from '@/sync/store/hooks';
import { useWorkflowSourcePeople } from '../useWorkflowSourcePeople';
import { useWorkflowAccountLifetime } from '../workflowAccountScope';

import type { WorkflowEditorDraft } from '@/sync/domains/workflows/workflowEditorDraft';
import { buildWorkflowDefinitionCandidate, buildWorkflowEditorDraftFromDefinition } from '@/sync/domains/workflows/workflowAuthoring';
import type { CustomModalInjectedProps } from '@/modal';
import type { CustomModalChromeCardConfig } from '@/modal/types';
import { useModalCardChrome } from '@/modal/components/card/useModalCardChrome';
import {
    listWorkflowDraftDifferences, readComparedWorkflowNames, type WorkflowDraftAutomationDifference, type WorkflowDraftContentDifference,
    type WorkflowDraftDifferences, type WorkflowStoreComparisonMembers,
} from '@/sync/domains/workflows/workflowDraftDifferences';
import { WorkMapView } from '@/components/work/map/WorkMapView';
import { projectWorkflowFlow } from '@/components/workflows/flow/workflowFlowProjection';
import { formatTriggerSummary } from '@/components/workflows/triggers/formatTriggerSummary';
import { formatWorkflowFieldLabel, formatWorkflowValueReference } from '@/components/workflows/presentation/workflowValuePresentation';
import { TechnicalDetailsDisclosure } from '@/components/ui/lists/TechnicalDetailsDisclosure';
import { useWorkflowCardModal } from '../run/useWorkflowCardModal';
import { HAPPIER_PAGE_METRICS } from '@happier-dev/plugin-ui/presentation/pageMetrics';


export type WorkflowSaveConflict = Readonly<{
    currentDraft: WorkflowEditorDraft | null;
    currentDescription?: string | undefined;
    currentRevision: WorkflowArtifactRevisionV1 | null;
    /** Puts the person's own changes on the newer version, where a copy has no place (a running Run). */
    onKeepMine?: () => void;
} & Pick<WorkflowDefinitionGetResultV1, 'savedBy' | 'savedAt'>>;

/**
 * Where the explicit Save stands, as the host's save owner knows it. There is no
 * "ready" state and no revision number: a person reads whether their work is
 * kept, and exact versions appear only inside a conflict's Compare.
 */
export type WorkflowSaveStatusState =
    /** A new draft nothing has been written for, with nothing to keep yet. */
    | Readonly<{ kind: 'notSaved' }>
    | Readonly<{ kind: 'unsaved' }>
    | Readonly<{ kind: 'triggerPlacementRequired'; reason: string }>
    | Readonly<{ kind: 'saving' }>
    | Readonly<{ kind: 'checkingAutomations'; onCancel: () => void }>
    /** `savedAtMs` is the accepted revision time when available. */
    /** `discarded`: the saved version is back because edits were just discarded, and Undo can restore them. */
    /** `reason`: kept, but not in use yet; it says when. */
    | Readonly<{ kind: 'saved'; savedAtMs: number | null; reason?: string; savedBy?: WorkflowDefinitionGetResultV1['savedBy']; byAgent?: boolean; discarded?: boolean;
        agentComparison?: Omit<WorkflowSaveComparisonProps, 'testID' | 'nowMs' | 'basis'> }>
    /** `choices`: only the person can settle it. They take Try again's place, because saving again would only ask again. */
    /** `workflowSaved`: only what came after the Workflow's own save failed. The reason says so, so nothing says "Could not save". */
    | Readonly<{ kind: 'failed'; reason: string | null; workflowSaved?: true; recovery?: Readonly<{ label: string; onPress: () => void }>;
        choices?: readonly Readonly<{ id: string; label: string; onPress: () => void }>[] }>
    | Readonly<{ kind: 'conflict'; conflict: WorkflowSaveConflict }>;

const MINUTE_MS = 60_000;

const styles = StyleSheet.create((theme) => ({
    line: {
        flexDirection: 'row',
        alignItems: 'center',
        justifyContent: 'flex-end',
        flexWrap: 'wrap',
        columnGap: theme.space.s4,
    },
    lineStart: { justifyContent: 'flex-start' },
    status: {
        ...Typography.default('regular'),
        ...Typography.variant('meta'),
        color: theme.colors.text.secondary,
        flexShrink: 1,
        minWidth: 0,
    },
    // A sentence that wraps keeps the line's own end edge.
    readout: {
        ...Typography.default('regular'),
        ...Typography.variant('meta'),
        color: theme.colors.text.secondary,
        flexShrink: 1,
        minWidth: 0,
        textAlign: 'right',
    },
    separator: {
        ...Typography.default('regular'),
        ...Typography.variant('meta'),
        color: theme.colors.text.tertiary,
    },
    // A separator travels with the fact after it; it is quiet at a row boundary.
    segment: {
        flexDirection: 'row',
        alignItems: 'center',
        columnGap: theme.space.s4,
        maxWidth: '100%',
    },
    action: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: theme.space.s4,
        paddingHorizontal: theme.space.s4,
        // The press frame (padding and its ring's border) reaches into the line's gaps instead of
        // widening them, so every "·" sits the same distance from the words on both sides.
        marginHorizontal: -(theme.space.s4 + 1),
        flexShrink: 1,
        minWidth: 0,
        borderRadius: theme.borderRadius.sm,
        borderWidth: 1,
        borderColor: 'transparent',
    },
    actionLabel: {
        ...Typography.default('semiBold'),
        ...Typography.variant('meta'),
        color: theme.colors.text.primary,
    },
    keyHint: {
        ...({ ...Typography.variant('micro', 'regular'), ...Typography.mono(), ...Typography.tabular() }),
        color: theme.colors.text.tertiary,
    },
    detail: {
        ...Typography.default('regular'),
        ...Typography.variant('meta'),
        color: theme.colors.text.secondary,
        textAlign: 'right',
    },
    conflict: {
        gap: theme.space.s4,
        alignItems: 'flex-end',
        maxWidth: '100%',
        minWidth: 0,
    },
    conflictStart: { alignItems: 'flex-start' },
    detailStart: { textAlign: 'left' },
    // What happened, then the answers to it.
    partly: { gap: theme.space.s8 },
    answersEnd: { justifyContent: 'flex-end' },
    answers: {
        flexDirection: 'row',
        flexWrap: 'wrap',
        alignItems: 'center',
        gap: theme.space.s8,
    },
    /** The Compare card's body: the card's own text inset, so its lines start on the title's edge. */
    comparison: {
        gap: theme.space.s12,
        alignSelf: 'stretch',
        paddingHorizontal: HAPPIER_PAGE_METRICS.cardPaddingPx,
        paddingBottom: HAPPIER_PAGE_METRICS.cardPaddingPx,
    },
    comparisonLead: {
        ...Typography.variant('body'),
        color: theme.colors.text.secondary,
    },
    // One differing part: its name, and on the same line what differs about it.
    difference: {
        flexDirection: 'row',
        alignItems: 'baseline',
        justifyContent: 'space-between',
        columnGap: theme.space.s12,
        paddingVertical: theme.space.s4,
    },
    // A renamed part: its name, then yours and the saved value beneath.
    renamed: {
        gap: theme.space.s2,
        paddingVertical: theme.space.s4,
    },
    differenceLabel: {
        ...Typography.variant('body'),
        color: theme.colors.text.primary,
        flexShrink: 1,
        minWidth: 0,
    },
}));

/** A conflict's Compare is the one place exact revisions appear, behind its Technical details. */
export function formatWorkflowArtifactRevision(revision: WorkflowArtifactRevisionV1): string {
    return `h${revision.headerVersion} · b${revision.bodyVersion}`;
}

function readableDraft(draft: WorkflowEditorDraft, description: string | undefined): string {
    return JSON.stringify({ name: draft.name, ...(description === undefined ? {} : { description }),
        ...buildWorkflowDefinitionCandidate(draft) }, null, 2);
}

type WorkflowSaveComparisonProps = Readonly<{
    footer?: React.ReactNode;
    basis?: 'savedRevisions' | 'storeCopy' | 'proposal';
    sourceChangedSinceRun?: boolean;
    bundle?: WorkflowStoreVersionResultV1['comparison'];
    localDraft: WorkflowEditorDraft;
    localDescription?: string | undefined;
    currentDraft: WorkflowEditorDraft;
    nowMs?: number;
    testID: string;
} & Pick<WorkflowSaveConflict, 'currentDescription' | 'currentRevision' | 'savedBy' | 'savedAt'>>;

/**
 * The one workflow draft comparison (Plan D `UD3`): a save conflict, a repository file against its unsaved draft
 * and every other "your draft against another version" open the same card over `listWorkflowDraftDifferences`.
 * A host with no saver or revision (a file on disk) passes `null` for them and none is invented.
 */
export function useWorkflowDraftComparison(params: Readonly<{
    /** The two drafts while the card is open; `null` closes it. */
    comparison: Omit<WorkflowSaveComparisonProps, 'testID'> | null;
    title: string;
    testIDPrefix: string;
    focusReturnRef?: Parameters<typeof useWorkflowCardModal>[0]['focusReturnRef'];
    footer?: React.ReactNode;
    onRequestClose: () => void;
}>): void {
    const { comparison, testIDPrefix } = params;
    const props = React.useMemo(() => comparison === null ? null
        : { ...comparison, footer: params.footer, testID: `${testIDPrefix}-comparison-sheet` }, [comparison, params.footer, testIDPrefix]);
    useWorkflowCardModal({
        open: props !== null,
        component: WorkflowSaveComparisonSheet,
        props,
        title: params.title,
        testID: `${testIDPrefix}-comparison-modal`,
        phonePresentation: 'sheet',
        ...(params.focusReturnRef === undefined ? {} : { focusReturnRef: params.focusReturnRef }),
        scrollHost: 'bounded',
        onRequestClose: params.onRequestClose,
    });
}

type ComparisonRow = Readonly<{ key: string; label: string; word: string; blockId?: string; storePrompt?: true; values?: Readonly<{ yours: string; saved: string }> }>;

const DIFFERENCE_WORD = {
    changed: 'workflows.page.saveStatus.compareChanged',
    onlyLocal: 'workflows.page.saveStatus.compareOnlyYours',
    onlyCurrent: 'workflows.page.saveStatus.compareOnlyNewer',
} as const;

function comparisonFieldLabel(target: WorkflowDraftContentDifference['target']): string {
    if (target.kind === 'actionParameter') return formatWorkflowFieldLabel(target.input);
    const input = target.input === undefined ? undefined : formatWorkflowFieldLabel(target.input);
    if (target.kind === 'prompt') return input ?? t('runs.delivery.promptLabel');
    const references = t('agentInput.suggestionGroups.references');
    return input === undefined ? references : `${input} · ${references}`;
}

function comparisonFieldValue(draft: WorkflowEditorDraft,
    value: string | WorkflowActionFieldBindingV1 | undefined, input?: string): string {
    if (value === undefined) return t('common.notProvided');
    if (typeof value === 'string') return value || t('common.notProvided');
    switch (value.kind) {
        case 'list':
            return `[${value.items.map(item => formatWorkflowValueReference(draft, item)).join(', ')}]`;
        case 'object':
            return `{${Object.entries(value.fields).map(([field, binding]) =>
                `${formatWorkflowFieldLabel(field)} · ${formatWorkflowValueReference(draft, binding, field)}`).join(', ')}}`;
        case 'text':
            return [value.document.text, ...value.input.map(binding => formatWorkflowValueReference(draft, binding, input))]
                .filter(Boolean).join('\n') || t('common.notProvided');
        default:
            return formatWorkflowValueReference(draft, value, input);
    }
}

function comparisonAutomationValue(recipe: WorkflowDraftAutomationDifference['local']): string {
    return recipe?.triggers.map(trigger => {
        const summary = formatTriggerSummary(trigger);
        if (trigger.kind === 'pluginEvent') {
            return `${summary} · ${trigger.eventRef.pluginId}/${trigger.eventRef.localId} · ${t('common.version')} ${trigger.sourceContractVersion}`;
        }
        return trigger.schedule.kind !== 'once' && trigger.schedule.timezone
            ? `${summary} · ${trigger.schedule.timezone}` : summary;
    }).join('\n') ?? t('common.notProvided');
}

function comparisonRows(differences: WorkflowDraftDifferences, localDraft: WorkflowEditorDraft,
    currentDraft: WorkflowEditorDraft, savedRevisions: boolean,
    prompts?: NonNullable<WorkflowStoreVersionResultV1['comparison']>['prompts'],
    proposalLabels?: Readonly<{ yours: string; saved: string }>): readonly ComparisonRow[] {
        const changed = t(DIFFERENCE_WORD.changed);
        return [
            ...(differences.name ? [{ key: 'name', label: t('workflows.page.saveStatus.compareName'), word: changed,
                values: { yours: localDraft.name, saved: currentDraft.name } }] : []),
            ...(differences.description ? [{ key: 'description', label: t('workflows.page.descriptionLabel'), word: changed,
                values: { yours: differences.description.local || t('common.notProvided'),
                    saved: differences.description.current || t('common.notProvided') } }] : []),
            ...differences.blocks.flatMap(block => {
                const word = proposalLabels && block.kind !== 'changed' ? proposalLabels[block.kind === 'onlyLocal' ? 'yours' : 'saved']
                    : t(savedRevisions && block.kind === 'onlyLocal'
                        ? 'workflows.page.saveStatus.compareOnlyPrevious' : DIFFERENCE_WORD[block.kind]);
                const fields = block.fields ?? [];
                const names = block.names ?? [];
                const key = `block:${block.blockId}`;
                const general = block.otherChanges === true || (names.length === 0 && fields.length === 0);
                return [
                    ...fields.map((field, index) => ({ key: `${key}-field:${index}`, blockId: block.blockId, word,
                        label: t('workflows.page.saveStatus.compareFieldOf', { part: block.label,
                            field: comparisonFieldLabel(field.target) }),
                        values: { yours: comparisonFieldValue(localDraft, field.local, field.target.input),
                            saved: comparisonFieldValue(currentDraft, field.current, field.target.input) } })),
                    ...names.map((name, index) => ({
                        key: names.length === 1 && fields.length === 0 && !general ? key : `${key}-name:${index}`,
                        blockId: block.blockId, word,
                        label: t('workflows.page.saveStatus.compareFieldOf', { part: block.label, field: name.target.kind === 'name'
                            ? t('workflows.page.saveStatus.compareName')
                            : t('workflows.page.saveStatus.compareLaneName', { position: name.target.position }) }),
                        values: { yours: name.local, saved: name.current },
                    })),
                    ...(general ? [{ key, blockId: block.blockId, word, label: block.label }] : []),
                ];
            }),
            ...(prompts ?? []).map(({ key, local, current, locallyModified }) => {
                const title = local?.title ?? current?.title ?? '';
                const content = (prompt: typeof local) => prompt
                    ? prompt.title !== title ? `${prompt.title}
${prompt.markdown}` : prompt.markdown
                    : t('common.notProvided');
                return { key: `prompt:${key}`, storePrompt: true as const,
                    label: t('workflows.page.saveStatus.compareFieldOf', { part: title, field: t('runs.delivery.promptLabel') }),
                    word: locallyModified ? t('workflows.page.saveStatus.yourEdits')
                        : t(DIFFERENCE_WORD[local && current ? 'changed' : local ? 'onlyLocal' : 'onlyCurrent']),
                    values: { yours: content(local), saved: content(current) },
                };
            }),
            ...(differences.settings ? [{ key: 'settings', label: t('workflows.page.saveStatus.compareSettings'), word: changed }] : []),
        ];
}

/**
 * What differs between your edits and the newer saved version, named as the editor names it: the steps by
 * their names, the Workflow's name and its settings. The exact documents stay behind Technical details.
 */
function WorkflowSaveComparisonSheet(props: CustomModalInjectedProps & WorkflowSaveComparisonProps): React.ReactElement {
    useModalCardChrome(props.setChrome, React.useMemo((): CustomModalChromeCardConfig => ({ kind: 'card', footer: props.footer }), [props.footer]));
    return <WorkflowDraftComparisonContent {...props} />;
}

function useWorkflowSaverName(savedBy: WorkflowDefinitionGetResultV1['savedBy']): string | null {
    const saverId = savedBy?.kind === 'person' ? savedBy.accountId : undefined;
    const activeScope = useActiveServerAccountScope();
    const lifetime = useWorkflowAccountLifetime();
    const scope = lifetime === undefined ? activeScope : lifetime?.scope;
    const { profiles } = useWorkflowSourcePeople([savedBy]);
    const viewer = useSyncedAccountName(saverId === scope?.accountId ? scope ?? null : null);
    const profile = saverId === undefined ? null : profiles.get(saverId)?.profile;
    return savedBy?.kind === 'agent'
        ? t('workflows.authoring.agent')
        : viewer?.label ?? (profile ? formatAccountDisplayName(profile) : null);
}

function WorkflowDraftComparisonContent(props: WorkflowSaveComparisonProps): React.ReactElement {
    const { localDraft, localDescription, currentDraft, currentDescription, currentRevision, savedBy, savedAt } = props;
    const savedRevisions = props.basis === 'savedRevisions';
    const proposal = props.basis === 'proposal';
    const leftLabel = t(proposal ? 'workflows.review.proposal' : savedRevisions
        ? 'workflows.page.saveStatus.previousSavedVersion' : 'workflows.page.saveStatus.yourEdits');
    const rightLabel = t(proposal ? 'workflows.page.saveStatus.saved' : 'workflows.page.saveStatus.newerVersion');
    const name = useWorkflowSaverName(savedAt === undefined ? undefined : savedBy);
    const presented = useLayoutPresentationActive();
    const nowMs = useSaveAgeClock(presented && name !== null ? savedAt ?? null : null, props.nowMs);
    const attribution = name !== null && savedAt !== undefined
        ? t('workflows.page.saveStatus.compareSavedBy', { name, age: formatRelativeTime(savedAt, nowMs) })
        : null;
    const differences = React.useMemo(() => listWorkflowDraftDifferences(localDraft, currentDraft,
        { local: localDescription, current: currentDescription }, props.bundle), [localDraft, currentDraft, localDescription, currentDescription, props.bundle]);
    const prompts = props.bundle?.prompts;
    const proposalLabels = React.useMemo(() => proposal ? { yours: leftLabel, saved: rightLabel } : undefined,
        [proposal, leftLabel, rightLabel]);
    const rows = React.useMemo(() => comparisonRows(differences, localDraft, currentDraft, savedRevisions, prompts, proposalLabels),
        [differences, localDraft, currentDraft, savedRevisions, prompts, proposalLabels]);
    const technicalLines = React.useMemo(() => [
        { key: 'yours', label: leftLabel, value: readableDraft(localDraft, localDescription) },
        { key: 'newer', label: rightLabel, value: readableDraft(currentDraft, currentDescription) },
        ...(currentRevision === null ? [] : [{
            key: 'revision', label: t('workflows.page.saveStatus.compareRevision'), value: formatWorkflowArtifactRevision(currentRevision),
        }]),
    ], [leftLabel, rightLabel, localDraft, localDescription, currentDraft, currentDescription, currentRevision]);
    const same = rows.length === 0 && !differences.members?.length && !differences.automations?.length;
    const lead = attribution ?? (proposal ? (same ? t('files.noChanges') : null)
        : savedRevisions ? t('workflows.page.saveStatus.compareSavedRevisions')
        : t(same ? 'workflows.page.saveStatus.compareSame'
            : props.basis === 'storeCopy' ? 'workflows.page.saveStatus.compareStoreCopy' : 'workflows.page.saveStatus.compareIntro'));
    return (
        <HappierDraftComparison testID={props.testID} style={styles.comparison}>
            {props.sourceChangedSinceRun ? <Text style={styles.comparisonLead}>{t('workflows.run.stepIo.editedSinceRun')}</Text> : null}
            {lead === null ? null : <Text style={styles.comparisonLead}>{lead}</Text>}
            <WorkflowComparisonSection localDraft={localDraft} currentDraft={currentDraft} rows={rows}
                differences={differences} testID={props.testID} leftLabel={leftLabel} savedRevisions={savedRevisions}
                proposalLabels={proposalLabels} members={props.bundle?.members}
                storeCopy={props.basis === 'storeCopy'} />
            {differences.members?.map(member => {
                const content = props.bundle?.members.find(candidate => candidate.key === member.key);
                if (!content) return null;
                const local = content.local ?? content.current!;
                const current = content.current ?? content.local!;
                return <View key={member.key}>
                    <Text accessibilityRole="header" style={styles.differenceLabel}>{member.label}</Text>
                    <WorkflowMemberComparison member={member} local={local} current={current}
                        testID={`${props.testID}-member:${member.definitionId}`} leftLabel={leftLabel} savedRevisions={savedRevisions}
                        members={props.bundle?.members} />
                </View>;
            })}
            <TechnicalDetailsDisclosure testID={`${props.testID}-technical`} title={t('workflows.run.technicalDetails')} lines={technicalLines} />
        </HappierDraftComparison>
    );
}

type ComparisonContent = NonNullable<WorkflowStoreVersionResultV1['comparison']>['members'][number]['local'];

function WorkflowMemberComparison(props: Readonly<{
    member: NonNullable<WorkflowDraftDifferences['members']>[number];
    local: NonNullable<ComparisonContent>; current: NonNullable<ComparisonContent>;
    testID: string; leftLabel: string; savedRevisions: boolean; members?: WorkflowStoreComparisonMembers;
}>): React.ReactElement {
    const localDraft = React.useMemo(() => buildWorkflowEditorDraftFromDefinition({ draftId: props.member.key,
        name: props.local.title, definition: props.local.definition }), [props.local, props.member.key]);
    const currentDraft = React.useMemo(() => buildWorkflowEditorDraftFromDefinition({ draftId: props.member.key,
        name: props.current.title, definition: props.current.definition }), [props.current, props.member.key]);
    const differences = props.member.differences ?? { name: false, settings: false, blocks: [] };
    const rows = React.useMemo(() => comparisonRows(differences, localDraft, currentDraft, props.savedRevisions),
        [differences, localDraft, currentDraft, props.savedRevisions]);
    return <>
        {props.member.kind === 'changed' ? null : <Text style={styles.status}>{t(DIFFERENCE_WORD[props.member.kind])}</Text>}
        <WorkflowComparisonSection {...props} localDraft={localDraft} currentDraft={currentDraft} rows={rows}
            differences={differences} wholeKind={props.member.kind} storeCopy />
    </>;
}

const NO_MEMBERS: WorkflowStoreComparisonMembers = [];

/** Projects the owner's differences onto the shared map; it never compares definitions itself. */
function WorkflowComparisonSection(props: Readonly<{
    localDraft: WorkflowEditorDraft; currentDraft: WorkflowEditorDraft; rows: readonly ComparisonRow[];
    differences: WorkflowDraftDifferences; testID: string; leftLabel: string; savedRevisions: boolean;
    /** Compared with the Store's newer version: the map stands above the rows, and that side is never called saved. */
    storeCopy: boolean;
    proposalLabels?: Readonly<{ yours: string; saved: string }>;
    wholeKind?: 'changed' | 'onlyLocal' | 'onlyCurrent';
    /** The Store copy's other workflows: an unnamed step that runs one is titled with its name. */
    members?: WorkflowStoreComparisonMembers;
}>): React.ReactElement {
    const { theme } = useUnistyles();
    const members = props.members ?? NO_MEMBERS;
    const [selectedBlockId, setSelectedBlockId] = React.useState<string | null>(null);
    const projection = React.useMemo(() => {
        if (!props.storeCopy) return null;
        const local = projectWorkflowFlow(buildWorkflowDefinitionCandidate(props.localDraft), {},
            readComparedWorkflowNames(props.localDraft, members, 'local'));
        const current = projectWorkflowFlow(buildWorkflowDefinitionCandidate(props.currentDraft), {},
            readComparedWorkflowNames(props.currentDraft, members, 'current'));
        return buildHappierWorkMap({ relationships: 'authored', nodes: [...current.nodes,
            ...local.nodes.filter(node => !current.nodesById.has(node.nodeId))] });
    }, [props.localDraft, props.currentDraft, props.storeCopy, members]);
    const status = React.useMemo(() => new Map(props.differences.blocks.map(block => [block.blockId,
        { label: t(DIFFERENCE_WORD[block.kind]) }])), [props.differences.blocks]);
    const automations = props.differences.automations ?? [];
    const automationRows: readonly ComparisonRow[] = automations.map((automation, index) => ({
        key: `automation:${index}`, label: automation.name, word: t(DIFFERENCE_WORD[automation.kind]),
        values: { yours: comparisonAutomationValue(automation.local), saved: comparisonAutomationValue(automation.current) },
    }));
    const rows = [...props.rows, ...automationRows];
    return <>
        {projection !== null && (rows.length > 0 || props.wholeKind === 'onlyLocal' || props.wholeKind === 'onlyCurrent') ?
            <WorkMapView mode="compare" map={projection} selectedNodeId={selectedBlockId} nodeStatus={status} rootLayout="sequence"
                testIDPrefix={`${props.testID}-map`} accessibilityLabelForNode={node => node.label}
                onOpen={node => setSelectedBlockId(node.blockId)} /> : null}
        <View accessibilityRole="list">
            {rows.map(row => {
                const content = <>
                    <Text style={styles.differenceLabel}>{row.label}</Text>
                    {row.storePrompt ? <Text style={styles.status}>{row.word}</Text> : null}
                    {row.values ? (['yours', 'saved'] as const).map(side => <Text key={side}
                        testID={`${props.testID}-${row.key}-${side}`} style={styles.status}>
                        {props.proposalLabels ? `${props.proposalLabels[side]} · ${row.values![side]}`
                            : props.savedRevisions && side === 'yours' ? `${props.leftLabel} · ${row.values![side]}`
                            : props.storeCopy && side === 'saved' ? `${t('workflows.page.saveStatus.newerVersion')} · ${row.values!.saved}`
                            : t(side === 'yours' ? 'workflows.page.saveStatus.compareYours' : 'workflows.page.saveStatus.compareSaved',
                                { value: row.values![side] })}
                    </Text>) : <Text style={styles.status}>{row.word}</Text>}
                </>;
                return !props.storeCopy || row.blockId === undefined ? <View key={row.key} testID={`${props.testID}-${row.key}`}
                    style={row.values ? styles.renamed : styles.difference}>{content}</View>
                    : <HappierPressable key={row.key} testID={`${props.testID}-${row.key}`} accessibilityRole="button"
                        accessibilityLabel={row.label} selected={selectedBlockId === row.blockId}
                        onPress={() => setSelectedBlockId(row.blockId!)} style={state => [styles.renamed,
                            selectedBlockId === row.blockId ? { backgroundColor: theme.colors.surface.elevated } : null,
                            focusRingStyle({ focused: state.focused, color: theme.colors.border.focus })]}>{content}</HappierPressable>;
            })}
        </View>
    </>;
}

/** Compact and full save ages share the same display boundaries. */
function useSaveAgeClock(savedAtMs: number | null, fixedNowMs: number | undefined): number {
    const readNextRefresh = React.useCallback((nowMs: number) =>
        savedAtMs === null ? null : readRelativeTimeShortRefreshAtMs(savedAtMs, nowMs),
    [savedAtMs]);
    const nowMs = useSessionListRuntimeDeadlineNowMs(readNextRefresh, savedAtMs !== null && fixedNowMs === undefined);
    return fixedNowMs ?? nowMs;
}

function StatusAction(props: Readonly<{
    label: string;
    keyHint?: string;
    onPress: () => void;
    preserveFocusOnPress?: boolean;
    /** `quiet`: a fact that also leads somewhere (the issue count), read in the line's own tone. */
    tone?: 'action' | 'quiet';
    testID: string;
}>): React.ReactElement {
    const { theme } = useUnistyles();
    return (
        <HappierPressable
            testID={props.testID}
            accessibilityRole="button"
            accessibilityLabel={props.label}
            onPress={props.onPress}
            preserveFocusOnPress={props.preserveFocusOnPress}
            style={(state) => [styles.action, state.pressed ? { opacity: HAPPIER_PRESS_FEEDBACK_V1.opacitySubtle } : null, focusRingStyle({ focused: state.focused, color: theme.colors.border.focus })]}
        >
            <Text style={props.tone === 'quiet' ? styles.readout : styles.actionLabel}>{props.label}</Text>
            {props.keyHint === undefined ? null : <Text style={styles.keyHint}>{props.keyHint}</Text>}
        </HappierPressable>
    );
}

/**
 * Separators belong to the following fact. Measured rows hide the leading
 * separator on a wrap, retaining its space so that visibility cannot reflow it.
 * At the start edge the fact is drawn over that space, so every row begins at one edge.
 */
function StatusLine(props: Readonly<{ children: React.ReactNode; alignStart?: boolean }>): React.ReactElement {
    const { theme } = useUnistyles();
    // Keys follow each fact's slot, so a fact keeps its mount (and its live region) as others come and go.
    const segments = React.Children.toArray(props.children).filter(React.isValidElement);
    const [rows, setRows] = React.useState<Readonly<Record<string, number>>>({});
    const [separatorWidth, setSeparatorWidth] = React.useState(0);
    /** Whether a fact stands in the row of the one before it; unknown until both are laid out. */
    const sharesRow = (index: number): boolean | undefined => {
        const own = rows[String(segments[index]!.key)];
        const before = index === 0 ? undefined : rows[String(segments[index - 1]!.key)];
        return own === undefined || before === undefined ? undefined : Math.abs(own - before) <= 2;
    };
    return (
        <View style={[styles.line, props.alignStart ? styles.lineStart : null]}>
            {segments.map((segment, index) => (
                <View key={segment.key} style={[styles.segment, props.alignStart && sharesRow(index) === false
                    ? { transform: [{ translateX: -(separatorWidth + theme.space.s4) }] } : null]} onLayout={event => {
                    const top = event.nativeEvent.layout.y;
                    const key = String(segment.key);
                    setRows(current => current[key] === top ? current : { ...current, [key]: top });
                }}>
                    {index === 0 ? null : <Text accessibilityElementsHidden importantForAccessibility="no-hide-descendants"
                        onLayout={event => setSeparatorWidth(event.nativeEvent.layout.width)}
                        style={[styles.separator, { opacity: sharesRow(index) ? 1 : 0 }]}>·</Text>}
                    {segment}
                </View>
            ))}
        </View>
    );
}

/**
 * The draft's validity readout leads to the repair or the list of issues, drawn
 * as one fact of the status line — or alone, on a page without a save line.
 */
export function WorkflowStatusReadout(props: Readonly<{
    text: string;
    onPress?: () => void;
    link?: boolean;
    testID: string;
}>): React.ReactElement {
    if (props.onPress === undefined) return <Text testID={props.testID} style={styles.status}>{props.text}</Text>;
    if (props.link) return <TextLinkButton testID={props.testID} label={props.text} presentation="inline" size="meta" onPress={props.onPress} />;
    return <StatusAction testID={props.testID} label={props.text} tone="quiet" onPress={props.onPress} />;
}

/**
 * The editor's save status and its explicit Save, as one element (B1).
 *
 * While there are changes it reads "Unsaved changes · Save ⌘S"; pressing Save
 * turns this same element into "Saving…", then "Saved just now", which ages to
 * "Saved 2m ago". It leads the header's right-aligned actions (beside the name on
 * a phone), so its changing length moves only its own start, never a control
 * after it. Every committed transition is
 * announced once through the polite live region; nothing toasts.
 */
export function WorkflowSaveStatus(props: Readonly<{
    state: WorkflowSaveStatusState;
    localDraft: WorkflowEditorDraft;
    localDescription?: string | undefined;
    /** The page's gated Save. Absent hides Save (a host that cannot save). */
    onSave?: () => void;
    onChooseWhere?: () => void;
    /** Reverses the last change; offered beside "Changes discarded". */
    onUndo?: () => void;
    onSaveAsCopy: () => void;
    /**
     * The draft's one validity readout ("3 things to fix", 07; a `WorkflowStatusReadout`; never "Ready", §2.3
     * item 11), on this same line after the save state, so it never
     * stacks a row of its own.
     */
    readout?: React.ReactNode;
    /** A fixed clock, for a deterministic render. */
    nowMs?: number;
    testIDPrefix: string;
    /** A one-line band says a failure's reason below itself, so the line keeps its one row. */
    hideReason?: boolean;
    /** The line starts on the page's text edge (a phone, under a band), instead of ending under the actions. */
    alignStart?: boolean;
}>): React.ReactElement {
    const { state, testIDPrefix, alignStart } = props;
    const [comparing, setComparing] = React.useState(false);
    const comparisonFocusReturnRef = React.useRef<FocusReturnTarget>(null);
    // A phone has no keyboard to press it on.
    const saveKeyHint = useKeyboardShortcutLabel(useDeviceType() === 'phone' ? undefined : 'workflow.save');
    const presented = useLayoutPresentationActive();
    const nowMs = useSaveAgeClock(presented && state.kind === 'saved' && !state.discarded ? state.savedAtMs : null, props.nowMs);
    const saverName = useWorkflowSaverName(presented && state.kind === 'saved' && !state.discarded && !state.byAgent ? state.savedBy : undefined);
    // The status line hangs in the page header's action column, too narrow for two documents: Compare opens
    // them in the canonical card, a centred dialog wide enough to set them side by side, a bottom sheet on a phone.
    const conflict = state.kind === 'conflict' ? state.conflict : null;
    const agentComparison = state.kind === 'saved' ? state.agentComparison : undefined;
    const sheetComparison = React.useMemo((): Omit<WorkflowSaveComparisonProps, 'testID'> | null => agentComparison !== undefined
        ? { ...agentComparison, basis: 'savedRevisions', nowMs: props.nowMs } : conflict === null || conflict.currentDraft === null ? null : {
        localDraft: props.localDraft, localDescription: props.localDescription,
        currentDraft: conflict.currentDraft, currentDescription: conflict.currentDescription, currentRevision: conflict.currentRevision,
        savedBy: conflict.savedBy, savedAt: conflict.savedAt, nowMs: props.nowMs,
    }, [agentComparison, conflict, props.localDraft, props.localDescription, props.nowMs]);
    useWorkflowDraftComparison({
        comparison: comparing ? sheetComparison : null,
        title: t(agentComparison === undefined ? 'workflows.save.conflictTitle' : 'workflows.save.compare'),
        testIDPrefix,
        focusReturnRef: comparisonFocusReturnRef,
        onRequestClose: () => setComparing(false),
    });
    const compareAction = sheetComparison === null ? null : (
        <StatusAction testID={`${testIDPrefix}-compare`} label={t('workflows.save.compare')} preserveFocusOnPress
            onPress={() => {
                if (!comparing) comparisonFocusReturnRef.current = typeof document === 'undefined' ? null : readDocumentFocusReturnTarget(document);
                setComparing(!comparing);
            }} />
    );

    if (state.kind === 'conflict') {
        return (
            <View testID={`${testIDPrefix}-save-status`} style={[styles.conflict, alignStart ? styles.conflictStart : null]} accessibilityRole="alert">
                <StatusLine alignStart={alignStart}>
                    <Text style={styles.status}>{t('workflows.save.conflictTitle')}</Text>
                    <Text style={styles.status}>{t('workflows.save.conflictBody')}</Text>
                    {compareAction}
                    {state.conflict.onKeepMine !== undefined ? <StatusAction
                        testID={`${testIDPrefix}-keep-mine`}
                        label={t('workflows.run.stepsEdit.keepMine')}
                        onPress={state.conflict.onKeepMine}
                    /> : <StatusAction
                        testID={`${testIDPrefix}-save-as-copy`}
                        label={t('workflows.save.saveAsCopy')}
                        onPress={props.onSaveAsCopy}
                    />}
                </StatusLine>
            </View>
        );
    }

    if (state.kind === 'failed' && state.workflowSaved && state.reason !== null) {
        const answers = [
            ...(state.recovery ? [{ id: 'use-current-turn', ...state.recovery }] : []),
            ...(state.choices ?? (props.onSave === undefined ? [] : [{ id: 'save-retry', label: t('workflows.retry'), onPress: props.onSave }])),
        ];
        return (
            <View testID={`${testIDPrefix}-save-status`} style={styles.partly}>
                <Text testID={`${testIDPrefix}-save-status-text`} style={[styles.detail, alignStart ? styles.detailStart : null]}
                    accessibilityRole="alert" accessibilityLiveRegion="polite">{state.reason}</Text>
                <View style={[styles.answers, alignStart ? null : styles.answersEnd]}>
                    {answers.map(answer => <RoundButton key={answer.id} testID={`${testIDPrefix}-${answer.id}`} size="small" display="secondary"
                        title={answer.label} onPress={answer.onPress} preserveFocusOnPress />)}
                    {props.readout ?? null}
                </View>
            </View>
        );
    }

    let statusText: string;
    switch (state.kind) {
        case 'notSaved': statusText = t('workflows.page.saveStatus.notSaved'); break;
        case 'triggerPlacementRequired':
        case 'unsaved': statusText = t('workflows.page.saveStatus.unsaved'); break;
        case 'checkingAutomations': statusText = t('workflows.triggers.checks.checking'); break;
        case 'saving': statusText = t('workflows.page.saveStatus.saving'); break;
        case 'failed': statusText = t('workflows.page.saveStatus.failed'); break;
        case 'saved':
            if (saverName !== null && state.savedAtMs !== null) {
                statusText = t('workflows.page.saveStatus.compareSavedBy', { name: saverName, age: formatRelativeTime(state.savedAtMs, nowMs) });
                break;
            }
            statusText = state.discarded === true ? t('workflows.page.saveStatus.discarded') : state.byAgent === true
                ? state.savedAtMs !== null && nowMs - state.savedAtMs >= MINUTE_MS
                    ? t('workflows.authoring.savedAge', { age: formatRelativeTimeShort(state.savedAtMs, nowMs) })
                    : t('workflows.authoring.saved')
                : state.savedAtMs === null
                ? t('workflows.page.saveStatus.saved')
                : nowMs - state.savedAtMs < MINUTE_MS
                    ? t('workflows.page.saveStatus.savedJustNow')
                    : t('workflows.page.saveStatus.savedAge', { age: formatRelativeTimeShort(state.savedAtMs, nowMs) });
            break;
    }

    return (
        <View testID={`${testIDPrefix}-save-status`}>
            <StatusLine alignStart={alignStart}>
                <Text
                    testID={`${testIDPrefix}-save-status-text`}
                    style={styles.status}
                    accessibilityLiveRegion="polite"
                    {...(state.kind === 'saving' || state.kind === 'checkingAutomations' ? { accessibilityState: { busy: true } } : {})}
                >
                    {statusText}
                </Text>
                {compareAction}
                {state.kind === 'checkingAutomations' ? (
                    <StatusAction
                        testID={`${testIDPrefix}-save-cancel`}
                        label={t('common.cancel')}
                        onPress={state.onCancel}
                    />
                ) : null}
                {state.kind === 'unsaved' && props.onSave !== undefined ? (
                    <StatusAction
                        testID={`${testIDPrefix}-save`}
                        label={t('workflows.page.save')}
                        {...(saveKeyHint === undefined ? {} : { keyHint: saveKeyHint })}
                        onPress={props.onSave}
                        preserveFocusOnPress
                    />
                ) : null}
                {state.kind === 'triggerPlacementRequired' && props.onChooseWhere !== undefined ? (
                    <StatusAction testID={`${testIDPrefix}-save-choose-where`}
                        label={t('workflows.page.where.choose')} onPress={props.onChooseWhere} />
                ) : null}
                {state.kind === 'saved' && state.discarded === true && props.onUndo !== undefined ? (
                    <StatusAction
                        testID={`${testIDPrefix}-undo-discard`}
                        label={t('workflows.editor.undo')}
                        onPress={props.onUndo}
                    />
                ) : null}
                {state.kind === 'failed' && state.recovery ? (
                    <StatusAction testID={`${testIDPrefix}-use-current-turn`} label={state.recovery.label}
                        onPress={state.recovery.onPress} />
                ) : null}
                {state.kind === 'failed' ? state.choices?.map(choice => (
                    <StatusAction key={choice.id} testID={`${testIDPrefix}-${choice.id}`} label={choice.label} onPress={choice.onPress} />
                )) : null}
                {state.kind === 'failed' && state.choices === undefined && props.onSave !== undefined ? (
                    <StatusAction
                        testID={`${testIDPrefix}-save-retry`}
                        label={t('workflows.retry')}
                        onPress={props.onSave}
                        preserveFocusOnPress
                    />
                ) : null}
                {props.readout ?? null}
            </StatusLine>
            {(state.kind === 'failed' || state.kind === 'saved') && state.reason && props.hideReason !== true ? (
                <Text style={[styles.detail, alignStart ? styles.detailStart : null]}>{state.reason}</Text>
            ) : null}
        </View>
    );
}

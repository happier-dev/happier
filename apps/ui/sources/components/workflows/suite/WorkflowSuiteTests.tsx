import type { WorkflowSuiteMemberResultV1 } from '@happier-dev/protocol/workflows/actionsV1';
import { moveWorkflowBlock, type WorkflowBlockRemoval } from '@happier-dev/protocol/workflows/workflowDefinitionEditV1';
import { parseWorkflowDefinitionRefV1 } from '@happier-dev/protocol/workflows/workflowDefinitionRefV1';
import type { WorkflowBlock } from '@happier-dev/protocol/workflows/workflowV1';
import * as React from 'react';
import { Platform, View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';

import { useRouter } from '@/components/appShell/workspace/destinationRoute';
import type { AuthoringComposerScope } from '@/components/sessions/authoring/ScopedAuthoringComposer';
import { useCoarsePrimaryPointer } from '@/components/sessions/transcript/messageActions/rowActionRevealHost';
import { Icon, ICON_SIZE } from '@/components/ui/icons/Icon';
import { Item } from '@/components/ui/lists/Item';
import { ItemAddRow } from '@/components/ui/lists/ItemAddRow';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { useItemRowHovered } from '@/components/ui/lists/ItemRowHover';
import { RowActionRevealSlot } from '@/components/ui/lists/RowActionRevealSlot';
import { ManagedSectionCount } from '@/components/settings/machines/managed/ManagedSectionCount';
import { Modal } from '@/modal';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { workflowBlockCardName, workflowBlockCardSubtitle } from '@/sync/domains/workflows/workflowBlockLabel';
import type { WorkflowEditorDraft } from '@/sync/domains/workflows/workflowEditorDraft';
import { createWorkflowDefinitionRoute } from '@/sync/domains/workflows/workflowRunRoute';
import { moveSuiteTest, readSuiteStartingState, removeSuiteTest } from '@/sync/domains/workflows/workflowSuiteStartingState';
import { addWorkflowSuiteTest, readSuiteTestInputs } from '@/sync/domains/workflows/workflowSuiteDraft';
import { createRepositoryWorkflowEditorRoute } from '@/sync/domains/workflows/workflowRepositoryEditorSeed';
import { t } from '@/text';

import { WorkflowAddBlockMenu, type WorkflowAddTestRepository } from '../editor/WorkflowAddBlockMenu';
import { WorkflowBlockActionsMenu, type WorkflowBlockAction } from '../editor/WorkflowBlockActionsMenu';
import { removeWorkflowBlockAction, type WorkflowBlockEditActionContext } from '../editor/workflowBlockEditActions';
import { useWorkflowEditorSelector, type WorkflowEditorDraftStore } from '../editor/workflowEditorDraftStore';
import type { WorkflowRunWindow } from '../library/workflowLibraryReads';
import { workflowBlockGlyph } from '../presentation/workflowBlockKindGlyph';
import { useCalledWorkflowNames } from '../presentation/useCalledWorkflowNames';
import { formatWorkflowProblemMessage } from '../presentation/workflowProblemPresentation';
import { WorkflowRunStateMark } from '../presentation/WorkflowLifecycleStatus';
import { useWorkflowReferenceTitleRead } from '../presentation/workflowReferenceOptions';
import { countWorkflowSuiteTests, describeWorkflowSuiteTestStatus, formatWorkflowSuiteCounts } from '../run/workflowSuiteResult';
import { nameWorkflowTests } from '../run/workflowTestChoice';
import type { WorkflowSuiteRunResults } from './useWorkflowSuiteRunResults';
import { formatRunMoment } from './WorkflowSuiteLastRuns';
import { describeSuiteTestRefusal } from './suiteSizeRefusals';
import { foldSuiteTestLines, projectSuiteTestLines, readLatestSuiteTestResults, readSuiteRunTests, readSuiteTestEdits, type SuiteTestLine } from './suiteTestPresentation';

const readWholeDraft = (draft: WorkflowEditorDraft) => draft;
const INDENT_PX = 24;

/** A row's trailing slot: that it opens, and its ⋯ in the same place once the row is reached. Under a finger always the ⋯. */
function RowMenu(props: Readonly<{ label: string; actions: readonly WorkflowBlockAction[]; testID: string }>): React.ReactElement {
    const { theme } = useUnistyles();
    const hovered = useItemRowHovered();
    const coarse = useCoarsePrimaryPointer();
    const revealed = Platform.OS !== 'web' || coarse || hovered;
    return (
        <View style={styles.trailing}>
            {revealed ? null : <View pointerEvents="none" style={styles.chevron}><Icon name="caret-right" size={ICON_SIZE.sm} color={theme.colors.text.tertiary} /></View>}
            <RowActionRevealSlot revealed={revealed}>
                <WorkflowBlockActionsMenu blockLabel={props.label} actions={props.actions} testID={props.testID} />
            </RowActionRevealSlot>
        </View>
    );
}

/** What one Run said about one test; a repeated test says how many of its rows came to what. */
function describeTestResult(results: readonly WorkflowSuiteMemberResultV1[]): Readonly<{ words: string | undefined; failed: boolean }> {
    const tests = readSuiteRunTests(results);
    if (tests.length !== 1) return { words: formatWorkflowSuiteCounts(countWorkflowSuiteTests(tests)), failed: tests.some((test) => test.status === 'failed') };
    const status = tests[0]!.status!;
    return { words: status === 'passed' || status === 'skipped' ? undefined : describeWorkflowSuiteTestStatus(status).label, failed: status === 'failed' };
}

/** The suite's tests in their order, with every other step of the suite in its own place among them. */
export function WorkflowSuiteTests(props: Readonly<{
    draftStore: WorkflowEditorDraftStore;
    onChange: WorkflowBlockEditActionContext['onChange'];
    onBlockRemoved: ((removal: WorkflowBlockRemoval) => void) | undefined;
    onSelect: (blockId: string | null) => void;
    onOpenStep: (blockId: string, anchorRef: React.RefObject<View | null>) => void;
    onEditSteps: () => void;
    editable: boolean;
    /** The suite's Runs, newest first, and what the tests of the finished ones came to. */
    runs: readonly Pick<WorkflowRunWindow['rows'][number], 'id' | 'summary'>[];
    results: WorkflowSuiteRunResults;
    /** What a step still needs, once the page says so. */
    issues: ReadonlyMap<string, string>;
    composerScope: AuthoringComposerScope;
    currentWorkflowRef: string | null | undefined;
    accountLifetime: ServerAccountScopeLifetime | null | undefined;
    /** The checkout this suite is a file of: its other files can be its tests, and open there. */
    repository?: WorkflowAddTestRepository;
    testIDPrefix: string;
}>): React.ReactElement {
    const { theme } = useUnistyles();
    const router = useRouter();
    const draft = useWorkflowEditorSelector(props.draftStore, readWholeDraft);
    const lines = React.useMemo(() => projectSuiteTestLines(draft, readSuiteStartingState(draft).stepIds), [draft]);
    const { first, rest, tests } = React.useMemo(() => foldSuiteTestLines(lines), [lines]);
    const refs = React.useMemo(() => new Set(lines.flatMap(({ block, testIndex }) => testIndex !== null && block.kind === 'workflow' && block.workflowRef ? [block.workflowRef] : [])), [lines]);
    const refList = React.useMemo(() => [...refs], [refs]);
    const { isUnavailable } = useWorkflowReferenceTitleRead(refList, refList.length > 0, props.accountLifetime);
    const calledNames = useCalledWorkflowNames(draft, props.accountLifetime);
    const names = React.useMemo(() => nameWorkflowTests(draft, calledNames), [calledNames, draft]);
    const [expanded, setExpanded] = React.useState(false);
    const listRef = React.useRef<View | null>(null);
    const latest = React.useMemo(() => readLatestSuiteTestResults(props.runs.map((run) => run.id), props.results), [props.results, props.runs]);
    const newestRunId = props.runs.find((run) => props.results.has(run.id))?.id;
    /** When a result was made that isn't the newest Run's. */
    const olderMoment = (runId: string): string | null => {
        const summary = runId === newestRunId ? null : props.runs.find((run) => run.id === runId)?.summary ?? null;
        return summary === null ? null : formatRunMoment(Date.parse(summary.createdAt), Date.now());
    };

    // A suite whose tests stand inside other steps (one repeated per item) is arranged in its steps' editor.
    const { adds, arranges } = React.useMemo(() => readSuiteTestEdits(draft), [draft]);
    const change = (next: WorkflowEditorDraft, block: WorkflowBlock) =>
        props.onChange(next, t('workflows.editor.history.moveStep'), undefined, { kind: 'reordered', blockId: block.id });
    const moveTest = (block: WorkflowBlock, position: number) => change(moveSuiteTest(props.draftStore.get(), block.id, position), block);
    const removeTest = (block: WorkflowBlock) => {
        const { draft: next, removal } = removeSuiteTest(props.draftStore.get(), block.id);
        if (!removal) return;
        const label = names.get(block.id) ?? workflowBlockCardName(block, calledNames[block.id]);
        props.onChange(next, t('workflows.editor.removedBlock', { block: label }), undefined, { kind: 'removed', blockId: block.id, label });
        props.onBlockRemoved?.(removal);
    };
    const actionsOf = ({ block, testIndex, canMoveUp, canMoveDown }: SuiteTestLine): readonly WorkflowBlockAction[] => {
        const moves = (up: () => void, down: () => void): WorkflowBlockAction[] => [
            ...(canMoveUp ? [{ id: 'moveUp' as const, label: t('workflows.editor.moveUp'), onSelect: up }] : []),
            ...(canMoveDown ? [{ id: 'moveDown' as const, label: t('workflows.editor.moveDown'), onSelect: down }] : []),
        ];
        if (testIndex === null) return [
            ...moves(() => change(moveWorkflowBlock(props.draftStore.get(), block.id, 'up'), block), () => change(moveWorkflowBlock(props.draftStore.get(), block.id, 'down'), block)),
            removeWorkflowBlockAction({ readDraft: props.draftStore.get, onChange: props.onChange, onSelect: props.onSelect, onBlockRemoved: props.onBlockRemoved }, block),
        ];
        return [
            // Pressing a test opens the test itself, so what this suite gives it is opened from here.
            { id: 'open', label: t('workflows.page.inspector.stepOptions'), onSelect: () => props.onOpenStep(block.id, listRef) },
            ...(arranges ? [...moves(() => moveTest(block, testIndex - 1), () => moveTest(block, testIndex + 1)),
                { id: 'remove' as const, label: t('common.remove'), destructive: true, onSelect: () => removeTest(block) }] : []),
        ];
    };
    const [adding, setAdding] = React.useState(false);
    const shown = React.useRef(true);
    React.useEffect(() => { shown.current = true; return () => { shown.current = false; }; }, []);
    const addTest = async ({ workflowRef, name }: Readonly<{ workflowRef: string; name?: string }>) => {
        setAdding(true);
        try {
            const inputs = await readSuiteTestInputs(workflowRef, { accountLifetime: props.accountLifetime, project: props.repository?.project });
            if (!shown.current) return;
            const result = addWorkflowSuiteTest(props.draftStore.get(), { workflowRef, name, inputs });
            if (result.kind === 'updated') props.onChange(result.draft);
            else void Modal.alert(name ?? t('workflowSuites.page.addTests'), describeSuiteTestRefusal(result.reason));
        } catch (error) {
            if (shown.current) void Modal.alert(name ?? t('workflowSuites.page.addTests'), formatWorkflowProblemMessage(error));
        } finally {
            if (shown.current) setAdding(false);
        }
    };
    const line = (entry: SuiteTestLine) => {
        const { block, depth } = entry;
        const test = entry.testIndex !== null;
        const ref = block.kind === 'workflow' ? block.workflowRef : '';
        const lost = test && ref !== '' && isUnavailable(ref);
        const name = lost && !block.name?.trim() ? t('workflowSuites.page.testUnavailable')
            : test ? names.get(block.id) ?? workflowBlockCardName(block, calledNames[block.id]) : workflowBlockCardName(block, calledNames[block.id]);
        const issue = props.issues.get(block.id);
        const own = test ? latest.get(block.id) : undefined;
        const read = own?.results;
        const result = read === undefined ? null : describeTestResult(read);
        const only = read?.length === 1 ? read[0]!.outcome : null;
        const mark = read === undefined ? null : describeWorkflowSuiteTestStatus(only ?? (result?.failed ? 'failed' : read.every((row) => row.outcome === 'passed') ? 'passed' : 'not_run'));
        const subtitle = lost ? t('workflowSuites.page.testUnavailableNote') : issue ?? (test ? undefined : workflowBlockCardSubtitle(block, name) ?? undefined);
        const inRepository = parseWorkflowDefinitionRefV1(ref)?.kind === 'repo';
        const testRoute = !test || ref === '' || lost ? null : !inRepository ? createWorkflowDefinitionRoute(ref)
            : props.repository ? createRepositoryWorkflowEditorRoute({ project: props.repository.project, workflow: ref }, props.repository.accountLifetime) : null;
        return (
            <Item
                key={block.id}
                testID={`${props.testIDPrefix}-line-${block.id}`}
                title={name}
                titleLines={2}
                titleStyle={lost ? { color: theme.colors.text.secondary } : undefined}
                subtitle={subtitle}
                subtitleLines={0}
                subtitleStyle={issue !== undefined && !lost ? { color: theme.colors.state.danger.textForeground } : undefined}
                {...(depth === 0 ? {} : { treeIndentPx: depth * INDENT_PX })}
                // A test nobody ran yet keeps the empty ring its result will fill.
                icon={mark !== null && !lost ? <WorkflowRunStateMark presentation={mark} size={ICON_SIZE.sm} />
                    : <Icon name={lost ? 'warning-circle' : test ? 'circle' : workflowBlockGlyph(block)} size={ICON_SIZE.sm} color={theme.colors.text.tertiary} />}
                detail={result?.words}
                detailStyle={result?.failed ? { color: theme.colors.state.danger.textForeground } : undefined}
                accessibilityLabel={[name, subtitle, mark?.label ?? null, own === undefined ? null : olderMoment(own.runId)].filter(Boolean).join(' · ')}
                {...(props.editable ? {
                    rightElementOutsidePressable: true,
                    rightElement: <RowMenu label={name} actions={actionsOf(entry)} testID={`${props.testIDPrefix}-line-${block.id}-menu`} />,
                } : {})}
                onPress={() => testRoute !== null ? router.push(testRoute as never) : props.onOpenStep(block.id, listRef)}
            />
        );
    };
    return (
        <View ref={listRef} collapsable={false}>
            <ItemGroup constrainToContentWidth={false} title={t('workflowSuites.tests')} titleAccessory={tests === 0 ? undefined : <ManagedSectionCount count={tests} />}>
                {lines.length > 0 ? null : (
                    <Item testID={`${props.testIDPrefix}-none`} mode="info" title={t('workflowSuites.page.noTests')}
                        titleStyle={{ color: theme.colors.text.secondary }} showChevron={false} />
                )}
                {first.map(line)}
                {expanded ? rest.map(line) : null}
                {rest.length === 0 ? null : (
                    <Item testID={`${props.testIDPrefix}-show-all`} quietTitle showChevron={false}
                        title={expanded ? t('workflowSuites.page.seeLess') : t('workflowSuites.page.showAll', { count: tests })}
                        icon={<Icon name={expanded ? 'caret-up' : 'caret-down'} size={ICON_SIZE.sm} color={theme.colors.text.secondary} />}
                        accessibilityState={{ expanded }} onPress={() => setExpanded((value) => !value)} />
                )}
                {!props.editable ? null : !adds ? (
                    <Item testID={`${props.testIDPrefix}-edit-steps`} quietTitle showChevron={false} title={t('workflowSuites.page.editSteps')}
                        icon={<Icon name="pencil-simple" size={ICON_SIZE.sm} color={theme.colors.text.secondary} />} onPress={props.onEditSteps} />
                ) : (
                    <WorkflowAddBlockMenu
                        purpose="test"
                        includedRefs={refs}
                        {...(props.repository === undefined ? {} : { repository: props.repository })}
                        scopeLabel={t('workflowSuites.tests')}
                        composerScope={props.composerScope}
                        {...(props.currentWorkflowRef === undefined ? {} : { currentWorkflowRef: props.currentWorkflowRef })}
                        testID={`${props.testIDPrefix}-add`}
                        onAdd={(request) => {
                            if ('workflowRef' in request) void addTest(request);
                        }}
                        renderTrigger={({ open, toggle, anchorRef }) => (
                            <View ref={anchorRef} collapsable={false}>
                                <ItemAddRow testID={`${props.testIDPrefix}-add`} title={t('workflowSuites.page.addTests')} expanded={open} disabled={adding} onPress={toggle} />
                            </View>
                        )}
                    />
                )}
            </ItemGroup>
        </View>
    );
}

const styles = StyleSheet.create(() => ({
    trailing: { justifyContent: 'center' },
    chevron: { position: 'absolute', end: 0, top: 0, bottom: 0, justifyContent: 'center' },
}));

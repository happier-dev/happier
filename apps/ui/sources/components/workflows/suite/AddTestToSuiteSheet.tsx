import { readWorkflowDocumentAuthoredDetailsV1 } from '@happier-dev/protocol/workflows/workflowDocumentV1';
import { listWorkflowSuiteTestsV1 } from '@happier-dev/protocol/workflows/workflowStartPreparationV1';
import type { WorkflowDefinitionV1 } from '@happier-dev/protocol/workflows/workflowV1';
import type { WorkflowProjectTargetV1 } from '@happier-dev/protocol/workflows/workflowWorkspaceV1';
import * as React from 'react';
import { useUnistyles } from 'react-native-unistyles';

import { Icon, ICON_SIZE } from '@/components/ui/icons/Icon';
import type { PopoverAnchor } from '@/components/ui/popover/_types';
import { SelectionList, type SelectionListOption, type SelectionListStep } from '@/components/ui/selectionList';
import { Modal, type CustomModalInjectedProps } from '@/modal';
import { createAnchoredPickerChrome } from '@/modal/components/card/anchoredSheetChrome';
import { randomUUID } from '@/platform/randomUUID';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { buildWorkflowEditorDraftFromDefinition } from '@/sync/domains/workflows/workflowAuthoring';
import { getWorkflowDefinition, updateWorkflowDefinition } from '@/sync/domains/workflows/workflowDefinitionActions';
import { storeWorkflowDefinitionDraftSeed } from '@/sync/domains/workflows/workflowDefinitionDraftSeed';
import { getRepositoryWorkflow, updateRepositoryWorkflow } from '@/sync/domains/workflows/workflowRepositoryActions';
import { createRepositoryWorkflowEditorRoute } from '@/sync/domains/workflows/workflowRepositoryEditorSeed';
import { createWorkflowDefinitionRoute } from '@/sync/domains/workflows/workflowRunRoute';
import { addWorkflowSuiteTest, createWorkflowSuiteDraft, type WorkflowSuiteTestAddResult, type WorkflowSuiteTestReference } from '@/sync/domains/workflows/workflowSuiteDraft';
import { t } from '@/text';

import { useRepositoryWorkflowCatalog } from '../library/useRepositoryWorkflowCatalog';
import { useWorkflowReferenceLibrary } from '../presentation/workflowReferenceOptions';
import { formatWorkflowProblemMessage } from '../presentation/workflowProblemPresentation';
import { describeSuiteTestRefusal } from './suiteSizeRefusals';

const TEST_ID = 'workflow-add-to-suite';

type Suite = Readonly<{ ref: string; title: string }>;
type Place = Readonly<{
    lifetime: ServerAccountScopeLifetime;
    /** The checkout the test is a file of. Absent for a test of the Account. */
    project?: WorkflowProjectTargetV1;
}>;
type Props = Place & Readonly<{
    test: WorkflowSuiteTestReference;
    /** Shows the suite with the test in it. */
    onOpen: (route: ReturnType<typeof suiteRoute> | ReturnType<typeof newSuiteRoute>) => void;
}>;

function suiteRoute({ lifetime, project }: Place, ref: string) {
    return project ? createRepositoryWorkflowEditorRoute({ project, workflow: ref }, lifetime) : createWorkflowDefinitionRoute(ref, lifetime.scope.serverId);
}

function newSuiteRoute({ lifetime, project }: Place, test: WorkflowSuiteTestReference) {
    return project ? createRepositoryWorkflowEditorRoute({ project, workflow: '', newSuite: { tests: [test] } }, lifetime)
        : { pathname: '/workflows/new' as const, params: { serverId: lifetime.scope.serverId,
            definitionDraftSeedId: storeWorkflowDefinitionDraftSeed({ name: '', draft: createWorkflowSuiteDraft(randomUUID(), [test]) }, lifetime) } };
}

class SuiteTestAddRefused extends Error {
    constructor(readonly refusal: Extract<WorkflowSuiteTestAddResult, { kind: 'unavailable' }>) {
        super(refusal.reason);
    }
}

/** The suite with the test in it; `null` when it stands there already. */
function withTest(suite: Suite, definition: WorkflowDefinitionV1, test: WorkflowSuiteTestReference): WorkflowDefinitionV1 | null {
    if (listWorkflowSuiteTestsV1(definition).some(block => block.kind === 'workflow' && block.workflowRef === test.workflowRef)) return null;
    const draft = buildWorkflowEditorDraftFromDefinition({ draftId: suite.ref, name: suite.title, definition });
    const result = addWorkflowSuiteTest(draft, test);
    if (result.kind === 'unavailable') throw new SuiteTestAddRefused(result);
    return { ...definition, inputs: [...result.draft.inputs], blocks: result.draft.blocks };
}

/** Saves over the version just read: a change made meanwhile is refused by the suite's own revision check. */
async function addToSavedSuite({ lifetime: accountLifetime, project }: Place, suite: Suite, test: WorkflowSuiteTestReference): Promise<void> {
    if (project) {
        const file = await getRepositoryWorkflow({ project, workflow: suite.ref, accountLifetime });
        const definition = withTest(suite, file.document.definition, test);
        if (definition !== null) await updateRepositoryWorkflow({ project, workflow: suite.ref, accountLifetime, expectedHash: file.digest,
            content: { ...readWorkflowDocumentAuthoredDetailsV1(file.document), definition } });
        return;
    }
    const saved = await getWorkflowDefinition({ definitionId: suite.ref, accountLifetime });
    const definition = withTest(suite, saved.definition, test);
    if (definition !== null) await updateWorkflowDefinition({ definitionId: saved.definitionId, expectedRevision: saved.revision,
        definition, metadata: saved.metadata, accountLifetime });
}

/** The suites kept where the test is: files of the same checkout, or the Account's own. */
function useSuites({ lifetime, project }: Place) {
    const files = useRepositoryWorkflowCatalog(project, lifetime, project !== undefined);
    const library = useWorkflowReferenceLibrary({ enabled: project === undefined, accountLifetime: lifetime });
    if (project !== undefined) return { loading: files.loading, failed: files.failure !== undefined, retry: files.retry, more: undefined,
        suites: files.rows.flatMap((row): Suite[] => row.status === 'available' && row.purpose === 'suite' ? [{ ref: row.workflow, title: row.displayTitle }] : []) };
    return { loading: library.status === 'loading' || library.loadingMore, failed: library.status === 'failed' || library.loadMoreFailed,
        retry: library.status === 'failed' ? library.retry : library.loadMore, more: library.hasMore ? library.loadMore : undefined,
        suites: library.options.flatMap((option): Suite[] => option.purpose === 'suite' && option.unavailableReason === undefined ? [option] : []) };
}

function AddTestToSuiteSheet({ onClose, onOpen, test, lifetime, project }: Props & CustomModalInjectedProps) {
    const { theme } = useUnistyles();
    const place = React.useMemo((): Place => ({ lifetime, ...(project ? { project } : {}) }), [lifetime, project]);
    const { suites, loading, failed, retry, more } = useSuites(place);
    const [busy, setBusy] = React.useState<string | null>(null);
    React.useEffect(() => {
        const retirement = lifetime.onRetire(onClose);
        return () => retirement.dispose();
    }, [lifetime, onClose]);
    const add = async (suite: Suite) => {
        if (busy !== null || !lifetime.isCurrent()) return;
        setBusy(suite.ref);
        try {
            await addToSavedSuite(place, suite, test);
            if (!lifetime.isCurrent()) return;
            onClose();
            onOpen(suiteRoute(place, suite.ref));
        } catch (error) {
            if (!lifetime.isCurrent()) return;
            setBusy(null);
            // A size is the test's own matter, the steps are the suite's: the title names whichever it is.
            if (error instanceof SuiteTestAddRefused) void Modal.alert(error.refusal.reason === 'unsupported_suite_layout' ? suite.title : test.name ?? suite.title, describeSuiteTestRefusal(error.refusal.reason));
            else void Modal.alert(suite.title, formatWorkflowProblemMessage(error));
        }
    };
    const icon = (name: 'stack' | 'plus') => () => <Icon name={name} size={ICON_SIZE.sm} color={theme.colors.text.secondary} />;
    const option = (suite: Suite): SelectionListOption => ({ id: suite.ref, testID: `${TEST_ID}:${suite.ref}`, label: suite.title, icon: icon('stack'),
        disabled: busy !== null, onSelect: () => { void add(suite); } });
    const rootStep: SelectionListStep = {
        id: 'suites',
        ...(suites.length > 6 ? { inputPlaceholder: t('common.search') } : {}),
        sections: [
            { kind: 'static', id: 'new', options: [{ id: 'new', testID: `${TEST_ID}:new`, label: t('workflowSuites.page.newSuite'), icon: icon('plus'),
                disabled: busy !== null, onSelect: () => { onClose(); onOpen(newSuiteRoute(place, test)); } }] },
            ...(suites.length === 0 && !failed && !loading && more === undefined ? [] : [{ kind: 'static' as const, id: 'saved', options: suites.map(option),
                ...(loading ? { resultHint: t('common.loading') } : failed ? { resultHint: t('workflows.loadFailedTitle'),
                    action: { testID: `${TEST_ID}:retry`, label: t('common.retry'), onPress: retry } }
                    : more ? { action: { testID: `${TEST_ID}:more`, label: t('common.more'), onPress: more } } : {}) }]),
        ],
    };
    return <SelectionList testID={TEST_ID} listAccessibilityLabel={t('workflowSuites.page.addToSuite')} rootStep={rootStep} surface="none"
        onSelect={() => undefined} onRequestClose={onClose} />;
}

/** "Add to a suite…" of a saved test: the suites kept in the same place, or a new one with this test already in it. */
export function showAddTestToSuite({ anchor, ...props }: Props & Readonly<{ anchor?: PopoverAnchor }>): void {
    if (!props.lifetime.isCurrent()) return;
    Modal.show({ component: AddTestToSuiteSheet, props, closeOnBackdrop: true,
        chrome: createAnchoredPickerChrome({ title: t('workflowSuites.page.addToSuite'), testID: TEST_ID, anchor }) });
}

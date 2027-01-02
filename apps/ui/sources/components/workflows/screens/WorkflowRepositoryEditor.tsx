import * as React from 'react';
import { z } from 'zod/mini';
import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';
import { formatWorkflowDefinitionRefV1, parseWorkflowDefinitionRefV1, WORKFLOW_REPOSITORY_DIRECTORY_V1, WorkflowRepositoryPathV1Schema } from '@happier-dev/protocol/workflows/workflowDefinitionRefV1';
import { WorkflowRepositoryDefinitionGetResultV1Schema } from '@happier-dev/protocol/workflows/actionsV1';
import { parseWorkflowDocumentYamlIngressV1, readWorkflowDocumentAuthoredDetailsV1, readStoredWorkflowDocumentYamlV1, replaceStoredWorkflowDocumentYamlV1, serializeWorkflowDocumentYamlV1, WorkflowDocumentParseFailureV1Schema, type WorkflowDocumentAuthoredDetailsV1, type WorkflowDocumentV1 } from '@happier-dev/protocol/workflows/workflowDocumentV1';
import { findWorkflowBlock } from '@happier-dev/protocol/workflows/workflowDefinitionEditV1';
import { prepareEditableWorkflowDefinitionV1 } from '@happier-dev/protocol/workflows/workflowDefinitionRunWhenV1';
import { useNavigation, useOpenAppSection, useRouter } from '@/components/appShell/workspace/destinationRoute';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { CodeEditor } from '@/components/ui/code/editor/CodeEditor';
import type { CodeEditorHandle } from '@/components/ui/code/editor/codeEditorTypes';
import { PageHeader } from '@/components/ui/layout/PageHeader';
import { PageHeaderMenu, type PageHeaderMenuAction } from '@/components/ui/layout/PageHeaderEntityParts';
import { SurfaceFreshnessLine, SurfaceFreshnessOnSheetProvider } from '@/components/ui/surfaces/SurfaceFreshnessLine';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { useWorkspaceFileOpener } from '@/components/workspaces/files/useWorkspaceFileOpener';
import { reviewTestFirstSave } from '../editor/reviewTestFirstSave';
import { useMountedRef } from '@/hooks/ui/useMountedRef';
import type { PopoverAnchor } from '@/components/ui/popover/_types';
import { useEventCallback } from '@/hooks/ui/useEventCallback';
import { Modal, type CustomModalInjectedProps } from '@/modal';
import { getRepositoryWorkflow, readRefusedRepositoryWorkflowYaml, listRepositoryWorkflows, withdrawRepositoryApprovals } from '@/sync/domains/workflows/workflowRepositoryActions';
import { WorkflowActionError } from '@/sync/domains/workflows/workflowActionError';
import { createWorkflowSuiteDraft } from '@/sync/domains/workflows/workflowSuiteDraft';
import { workflowRepositoryFileName } from '@/sync/domains/workflows/workflowRepositoryFileName';
import { showAddTestToSuite } from '../suite/AddTestToSuiteSheet';
import { buildWorkflowDefinitionCandidate, buildWorkflowEditorDraftFromDefinition, firstBlockingWorkflowIssue, toWorkflowRunDefinition, validateWorkflowEditorDraft, type WorkflowDraftValidation } from '@/sync/domains/workflows/workflowAuthoring';
import { createRepositoryWorkflowEditorRoute, readRepositoryWorkflowEditorContext, readRepositoryWorkflowEditorSeed,
    type RepositoryEditorSeed as Seed } from '@/sync/domains/workflows/workflowRepositoryEditorSeed';
import { useWorkflowEditorDraftSeed } from '@/sync/domains/workflows/workflowEditorDraftSeed';
import { createWorkflowRunRoute } from '@/sync/domains/workflows/workflowRunRoute';
import { useServerScopedMachine } from '@/sync/store/hooks';
import type { Machine } from '@/sync/domains/state/storageTypes';

const selectRepositoryMachineName = (machine: Machine | null): string | null => (machine ? getMachineDisplayName(machine) : null);
const selectRepositoryMachineHomeDir = (machine: Machine | null): string | undefined => machine?.metadata?.homeDir ?? undefined;
import { useWorkspaceScmSummarySnapshot } from '@/sync/store/scmHooks';
import { t } from '@/text';
import { getMachineDisplayName } from '@/utils/sessions/machineDisplayNames';
import { formatPathRelativeToHome } from '@/utils/sessions/formatPathRelativeToHome';
import { useUnsavedDraftNavigationGuard } from '@/utils/navigation/useUnsavedDraftNavigationGuard';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { WorkspaceLocalChangesBody } from '@/components/projects/scm/WorkspaceLocalChangesBody';
import { saveRepositoryWorkflowEditorDefinition } from '../editor/saveWorkflowEditorDefinition';
import { repositoryWorkflowTitle, resolveRepositoryWorkflowProblem, resolveRepositoryWorkflowSaveProblem } from '../presentation/repositoryWorkflowPresentation';
import { WorkflowStartDetailsBody } from '../run/WorkflowStartDetails';
import { useWorkflowComposerStart } from '../run/useWorkflowComposerStart';
import { useWorkflowRunComposerModal } from '../run/useWorkflowRunComposerModal';
import { createWorkflowEditorReadable, useWorkflowEditorSelector } from '../editor/workflowEditorDraftStore';
import type { WorkflowTestStepRequest, WorkflowTestStepSource } from '../editor/stepIo/WorkflowStepIoOverlay';
import { draftForWorkflowTestStep, workflowEditorBlockIdForRunOccurrence, workflowEditorCallingBlockIdForRunOccurrence } from '../editor/stepIo/workflowStepOccurrence';
import { useWorkflowEditorHistory, workflowEditorSnapshotsEqual } from '../editor/useWorkflowEditorHistory';
import { useWorkflowDebugOccurrence } from '../editor/stepIo/useWorkflowDebugOccurrence';
import { readWorkflowDocumentClipboard, reviewImportedWorkflowDocument, useCopyWorkflowDocument, workflowClipboardMenuActions } from '../editor/workflowEditorInterchange';
import { useDeviceType } from '@/utils/platform/responsive';
import { formatWorkflowIssueText } from '../editor/workflowIssueText';
import { WorkflowManualStartClause } from '../sentence/WorkflowSentenceView';
import { describeWorkflowTriggerUnavailableSource } from '@/components/workflows/triggers/sessionTriggerGroups';
import { RepositoryScheduleConsentNotice } from '../triggers/RepositoryScheduleConsentNotice';
import { describeWaitingRepositoryFiles, useRepositoryWorkflowApproval, type RepositoryWorkflowFile } from '../triggers/useRepositoryWorkflowApproval';
import { useWorkflowTriggerEditing, type WorkflowTriggerSaveFailure } from '../triggers/useWorkflowTriggerEditing';
import { WorkflowTriggerSection } from '../triggers/WorkflowTriggerSection';
import { removeWorkflowTriggerRow, type WorkflowTriggerIncomplete } from '../triggers/workflowTriggerStarts';
import { projectWorkflowTriggerRows, type WorkflowTriggerSnapshot } from '../triggers/workflowTriggerDraft';
import { describeWorkflowInputRepair } from '../presentation/workflowBlockedReasonText';
import { resolveDefaultWorkflowEditorView, WorkflowEditorBody, type WorkflowEditorBodyProps, type WorkflowEditorCommands, type WorkflowEditorView } from './WorkflowEditorBody';
import { useWorkflowAuthoringHost } from './useWorkflowAuthoringHost';
import { WorkflowAccountLifetimeProvider } from '../workflowAccountScope';
import { WorkflowMissingDefinitionState } from './WorkflowMissingDefinitionState';
import { useWorkflowDraftComparison } from '../editor/WorkflowSaveStatus';
import { RepositoryWorkflowSaveBuffers } from '../editor/RepositoryWorkflowSaveBuffers';
import type { WorkflowEditorDraft } from '@/sync/domains/workflows/workflowEditorDraft';
import { showTextComparison } from '@/components/ui/code/diff/TextComparisonModal';

type Document = Awaited<ReturnType<typeof getRepositoryWorkflow>>;
/** `digest: null`: nothing is written yet. */
type Baseline = Omit<Document, 'document' | 'consent' | 'digest'> & Readonly<{ digest: string | null }> & Partial<Pick<Document, 'document' | 'consent'>>;
const repositorySourceSchema = z.pick(WorkflowRepositoryDefinitionGetResultV1Schema, { workflow: true, path: true, digest: true, yaml: true });
type ComparisonDocument = Document | Readonly<{ yaml: string }>;
type ReadComparisonFile = (options?: Readonly<{ afterSaveConflict?: boolean }>) => Promise<ComparisonDocument | null>;
type ReadVisualDraft = () => Promise<WorkflowDocumentV1 | null | undefined>;
type SaveOptions = Readonly<{ readDraft?: ReadVisualDraft; compareConflict?: () => void }>;
type RepositoryTriggerSnapshot = Readonly<{ rows: WorkflowTriggerSnapshot; incomplete: WorkflowTriggerIncomplete }>;
/** `triggers` is held only by an edit of the triggers, which are saved beside the file and not in it. */
type RepositoryDraftSnapshot = Readonly<{ draft: WorkflowEditorDraft; authored: WorkflowDocumentAuthoredDetailsV1;
    triggers?: RepositoryTriggerSnapshot }>;
const readDraftInputs = (draft: WorkflowEditorDraft) => draft.inputs;

function repositoryDraftSnapshot(workflow: string, path: string, document: WorkflowDocumentV1): RepositoryDraftSnapshot {
    return {
        draft: buildWorkflowEditorDraftFromDefinition({
            draftId: workflow, name: document.title ?? repositoryWorkflowTitle(path), definition: document.definition,
        }),
        authored: readWorkflowDocumentAuthoredDetailsV1(document),
    };
}

/** The open file is "this file"; one it calls is named. */
function describeEditorWaitingFiles(files: readonly RepositoryWorkflowFile[], open: string): string {
    if (files.length !== 1 || files[0]!.workflow !== open) return describeWaitingRepositoryFiles(files);
    return t(files[0]!.consent === 'changed_since_approved' ? 'workflows.destination.repository.scheduleChanged'
        : 'workflows.destination.repository.scheduleReview');
}

type RepositoryEditorRouteProps = Readonly<{ lifetime: ServerAccountScopeLifetime; onOpenCollection: () => void }>;
const EMPTY_SUITE = { tests: [] };

type RepositoryEditorAddress = Readonly<{ project: Seed['project']; workflow?: string; contextId?: string }>;

export function WorkflowRepositoryEditorRoute(props: Readonly<{ lifetime: ServerAccountScopeLifetime }>
    & (Readonly<{ seedId: string }> | RepositoryEditorAddress)) {
    const openSection = useOpenAppSection();
    const onOpenCollection = () => openSection('/workflows', true);
    return 'seedId' in props ? <LegacyRepositoryEditor {...props} onOpenCollection={onOpenCollection} />
        : <AddressedRepositoryEditor {...props} onOpenCollection={onOpenCollection} />;
}

function LegacyRepositoryEditor(props: RepositoryEditorRouteProps & Readonly<{ seedId: string }>) {
    const { seed } = useWorkflowEditorDraftSeed(props.seedId, readRepositoryWorkflowEditorSeed, props.lifetime);
    if (!seed) return <WorkflowMissingDefinitionState testID="workflow-detail-unavailable" source="unsaved-copy"
        onOpenCollection={props.onOpenCollection} />;
    return <WorkflowRepositoryEditorWithLifetime key={props.seedId} seed={seed} {...props} />;
}

function AddressedRepositoryEditor(props: RepositoryEditorRouteProps & RepositoryEditorAddress) {
    const { lifetime, contextId, workflow, project: { machineId, directory, workspaceRefId } } = props;
    const { seed: context } = useWorkflowEditorDraftSeed(contextId ?? null, readRepositoryWorkflowEditorContext, lifetime);
    const seed = React.useMemo((): Seed => ({
        project: {
            machineId, directory,
            ...(workspaceRefId === undefined ? {} : { workspaceRefId }),
            ...(context?.sessionPlacement === undefined ? {} : { sessionPlacement: context.sessionPlacement }),
        },
        workflow: workflow ?? '',
        ...(workflow === undefined ? context?.newTest ? { newTest: context.newTest } : { newSuite: context?.newSuite ?? EMPTY_SUITE } : { debugRun: context?.debugRun }),
    }), [machineId, directory, workspaceRefId, workflow, context]);
    if (workflow === undefined && contextId !== undefined && context?.newSuite === undefined && context?.newTest === undefined) {
        return <WorkflowMissingDefinitionState testID="workflow-detail-unavailable" source="unsaved-copy"
            onOpenCollection={props.onOpenCollection} />;
    }
    return <WorkflowRepositoryEditorWithLifetime seed={seed} {...props} />;
}

function WorkflowRepositoryEditorWithLifetime(props: RepositoryEditorRouteProps & Readonly<{ seed: Seed }>) {
    return <WorkflowAccountLifetimeProvider value={props.lifetime}>
        <WorkflowRepositoryEditor {...props} />
    </WorkflowAccountLifetimeProvider>;
}

/** What a new file starts from: a suite with the tests it was opened with, or a test that isn't saved yet. */
function newFileBaseline({ newSuite, newTest }: Seed): Baseline | null {
    const document: WorkflowDocumentV1 | undefined = newTest?.document ?? (newSuite && { kind: 'happier.workflow', version: 1,
        definition: buildWorkflowDefinitionCandidate(createWorkflowSuiteDraft('', newSuite.tests)) });
    return document ? { workflow: '', path: '', digest: null, yaml: '', document } : null;
}

function WorkflowRepositoryEditor({ seed: opened, lifetime, onOpenCollection }: RepositoryEditorRouteProps & Readonly<{ seed: Seed }>) {
    // A new suite or test has no file until its first Save writes one; from then on this editor is that file's.
    const [createdFile, setCreatedFile] = React.useState<string | null>(null);
    const seed = React.useMemo((): Seed => createdFile === null ? opened : { project: opened.project, workflow: createdFile }, [createdFile, opened]);
    const creating = seed.newSuite !== undefined || seed.newTest !== undefined;
    const router = useRouter();
    const navigation = useNavigation();
    const file = useWorkspaceFileOpener();
    const mounted = useMountedRef();
    const [attempt, retry] = React.useReducer((value: number) => value + 1, 0);
    const [visualAdoption, advanceVisualAdoption] = React.useReducer((value: number) => value + 1, 0);
    const [baseline, setBaseline] = React.useState<Baseline | null>(() => newFileBaseline(opened));
    const [yaml, setYaml] = React.useState('');
    const [mode, setMode] = React.useState<'visual' | 'yaml'>('visual');
    const [visualSeed, setVisualSeed] = React.useState<WorkflowDocumentV1>();
    const [visualDirty, setVisualDirty] = React.useState((opened.newSuite?.tests.length ?? 0) > 0 || opened.newTest !== undefined);
    const [failure, setFailure] = React.useState<ReturnType<typeof resolveRepositoryWorkflowSaveProblem> | null>(null);
    const [saved, setSaved] = React.useState(false);
    const reviewTestProof = React.useRef<WorkflowDocumentV1['definition'] | null>(null);
    const rememberReviewTestProof = React.useCallback((definition: WorkflowDocumentV1['definition'] | null) => {
        reviewTestProof.current = definition;
    }, []);
    /** The start is open; `tests` when it was opened to choose a suite's tests. */
    const [run, setRun] = React.useState<boolean | 'tests'>(false);
    const [pending, setPending] = React.useState(false);
    const saving = React.useRef(false);
    const loadedAttempt = React.useRef<number | null>(null);
    const editor = React.useRef<CodeEditorHandle>(null);
    React.useEffect(() => {
        if (mode === 'yaml' && failure && 'yamlLocation' in failure && failure.yamlLocation) {
            editor.current?.revealLine(failure.yamlLocation.line, { behavior: 'instant' });
        }
    }, [failure, mode]);
    const source = React.useMemo(() => ({ kind: 'repo' as const, workflow: seed.workflow }), [seed.workflow]);
    const scope = React.useMemo(() => ({ serverId: lifetime.scope.serverId, machineId: seed.project.machineId,
        rootPath: seed.project.directory }), [lifetime.scope.serverId, seed.project]);
    const machineName = useServerScopedMachine(scope.serverId, scope.machineId, selectRepositoryMachineName);
    const machineHomeDir = useServerScopedMachine(scope.serverId, scope.machineId, selectRepositoryMachineHomeDir);
    const scm = useWorkspaceScmSummarySnapshot(scope);
    // A schedule or a pull request of this checkout's own GitHub repository starts the file.
    const githubRepository = scm?.hostingProvider?.kind === 'github' ? scm.hostingProvider.nameWithOwner ?? null : null;
    const startContext = React.useMemo(() => ({ repositoryFile: { githubRepository } }), [githubRepository]);
    const reference = parseWorkflowDefinitionRefV1(seed.workflow);
    const path = reference?.kind === 'repo' ? reference.path : '';
    const visualDocument = visualSeed ?? baseline?.document;
    const title = visualDocument?.title ?? (creating ? '' : repositoryWorkflowTitle(path));
    const isCurrent = () => mounted.current && lifetime.isCurrent();
    // The triggers stay with the open file while it is shown as Steps or as YAML.
    const readInputs = React.useRef<(() => WorkflowEditorDraft['inputs']) | null>(null);
    const discardSteps = React.useRef<((file: WorkflowDocumentV1) => void) | null>(null);
    const readTriggerInputs = React.useCallback(() => readInputs.current?.() ?? [], []);
    const triggers = useWorkflowTriggerEditing({ definitionId: creating || seed.project.workspaceRefId === undefined ? null : seed.workflow,
        sourceKey: opened.workflow, projectTarget: seed.project, accountLifetime: lifetime, readInputs: readTriggerInputs });
    const [triggerFailure, setTriggerFailure] = React.useState<Pick<WorkflowTriggerSaveFailure, 'message' | 'workflowSaved'> | null>(null);
    const yamlDirty = baseline !== null && yaml !== baseline.yaml;
    // A file deleted under this editor exists only here until it is saved again.
    const fileGone = !creating && baseline?.digest === null;
    const fileDirty = yamlDirty || fileGone || (mode === 'visual' && visualDirty);
    const dirty = fileDirty || triggers.dirty;
    React.useEffect(() => {
        // The adopted editor survives a same-Account credential refresh. Keep
        // its draft until the person explicitly asks to read the file again.
        if (creating || !lifetime.isCurrent() || loadedAttempt.current === attempt) return;
        const controller = new AbortController();
        const retirement = lifetime.onRetire(() => controller.abort());
        void getRepositoryWorkflow({ ...seed, accountLifetime: lifetime, signal: controller.signal }).then(value => {
            if (controller.signal.aborted) return;
            loadedAttempt.current = attempt;
            advanceVisualAdoption();
            setBaseline(value);
            setYaml(value.yaml);
            setVisualSeed(undefined);
            setVisualDirty(false);
            setFailure(null);
            setSaved(false);
        }, error => {
            if (controller.signal.aborted) return;
            const details = error instanceof WorkflowActionError && error.rawCode === 'invalid_input' ? error.rawDetails : null;
            if (details && typeof details === 'object' && 'code' in details
                && WorkflowDocumentParseFailureV1Schema.shape.code.safeParse(details.code).success) {
                const source = repositorySourceSchema.safeParse({
                    workflow: 'workflow' in details ? details.workflow : undefined,
                    path: 'path' in details ? details.path : undefined,
                    digest: 'digest' in details ? details.digest : undefined,
                    yaml: 'yaml' in details ? details.yaml : undefined,
                });
                if (source.success && source.data.workflow === seed.workflow && source.data.path === path) {
                    loadedAttempt.current = attempt;
                    advanceVisualAdoption();
                    setBaseline(source.data);
                    setYaml(source.data.yaml);
                    setVisualSeed(undefined);
                    setVisualDirty(false);
                    setMode('yaml');
                    setSaved(false);
                }
            }
            setFailure(resolveRepositoryWorkflowProblem(error, path));
        });
        return () => { controller.abort(); retirement.dispose(); };
    }, [attempt, creating, lifetime, path, seed]);
    /** Writes the file when its contents changed. `unchanged` leaves only its triggers to save. */
    const saveFile = async ({ readDraft, compareConflict }: SaveOptions): Promise<Readonly<{ kind: 'saved' | 'unchanged'; workflow: string }> | null> => {
        const unchanged = { kind: 'unchanged' as const, workflow: seed.workflow };
        if (!baseline) return null;
        // A read-only file has no edits of its own to write.
        if (readDraft && baseline.editability !== undefined) return unchanged;
        let value = yaml;
        try {
            // Steps must publish buffered input before the draft becomes read-only.
            const authoredDocument = readDraft ? await readDraft() : undefined;
            if (authoredDocument === null || !isCurrent()) return null;
            setPending(true);
            if (!readDraft) {
                await editor.current?.flushPendingChange();
                if (!isCurrent()) return null;
                value = editor.current?.getValue() ?? yaml;
            }
            const reviewTrial = creating ? seed.newTest?.reviewTestTrial : undefined;
            if (reviewTrial) {
                let definition = authoredDocument?.definition;
                if (!definition) {
                    const parsed = await parseWorkflowDocumentYamlIngressV1(value);
                    if (!isCurrent()) return null;
                    if (!parsed.ok) throw new WorkflowActionError({ message: parsed.code, rawCode: 'invalid_input', rawDetails: parsed });
                    definition = parsed.document.definition;
                }
                if (!await reviewTestFirstSave(definition, reviewTrial, reviewTestProof.current, true) || !isCurrent()) return null;
            }
            const authoredYaml = authoredDocument === undefined ? undefined : await serializeWorkflowDocumentYamlV1(authoredDocument);
            if (!isCurrent()) return null;
            // Steps opened from edited YAML carry the whole document, including deliberate metadata removals.
            const content = visualSeed === undefined && authoredDocument && baseline.document
                && authoredDocument.title === baseline.document.title && authoredDocument.description === baseline.document.description
                ? { ...readWorkflowDocumentAuthoredDetailsV1(authoredDocument), definition: authoredDocument.definition }
                : { yaml: authoredYaml ?? value };
            let { workflow } = seed;
            if (creating) {
                const title = authoredDocument?.title ?? '';
                const testSeed = seed.newTest;
                let destination = testSeed && title === (testSeed.document.title?.trim() ?? '') ? testSeed.path : undefined;
                if (destination === undefined) {
                    const { rows } = await listRepositoryWorkflows({ project: seed.project, accountLifetime: lifetime });
                    if (!isCurrent()) return null;
                    const taken = new Set(rows.map(row => row.path.slice(row.path.lastIndexOf('/') + 1)));
                    destination = WorkflowRepositoryPathV1Schema.parse(`${WORKFLOW_REPOSITORY_DIRECTORY_V1}/${workflowRepositoryFileName(title, taken)}`);
                }
                workflow = formatWorkflowDefinitionRefV1({ kind: 'repo', path: destination });
            }
            const result = await saveRepositoryWorkflowEditorDefinition({ project: seed.project, workflow, accountLifetime: lifetime,
                expectedHash: baseline.digest, content,
                changed: authoredDocument !== undefined || value !== baseline.yaml });
            if (!isCurrent()) return null;
            if (!result) return unchanged;
            // The Machine accepted the write; reuse the document owner to advance the local saved projection.
            const nextYaml = authoredYaml ?? value;
            const savedYaml = baseline.digest !== null && baseline.document
                ? await replaceStoredWorkflowDocumentYamlV1(baseline.yaml, nextYaml) : nextYaml;
            const parsed = authoredDocument === undefined ? await readStoredWorkflowDocumentYamlV1(savedYaml) : undefined;
            if (!isCurrent()) return null;
            const savedDocument = parsed?.ok ? parsed.document : authoredDocument;
            setBaseline({ ...baseline, ...result, yaml: savedYaml,
                ...(savedDocument ? { document: savedDocument } : {}) });
            setYaml(savedYaml);
            setVisualSeed(undefined);
            setVisualDirty(false);
            setFailure(null);
            setSaved(true);
            setRun(false);
            if (creating) {
                // Its bytes are the ones just written, so the file isn't read again.
                loadedAttempt.current = attempt;
                setCreatedFile(workflow);
            }
            return { kind: 'saved', workflow };
        } catch (error) {
            if (isCurrent()) {
                const problem = resolveRepositoryWorkflowSaveProblem(error, path, creating);
                setFailure(problem);
                // The next Save writes the deleted file again; there is nothing to compare with.
                if (problem.fileDeleted) setBaseline(current => current && { ...current, digest: null });
                else if (problem.code === 'currentness_conflict' && !creating) {
                    if (compareConflict) compareConflict();
                    else void compareYamlWithFile(value, { afterSaveConflict: true });
                }
            }
            return null;
        }
    };
    /** The file first, then its triggers: they start what was just saved. Answers whether the file was written. */
    const save = async (options: SaveOptions = {}) => {
        if (!baseline || saving.current || !isCurrent()) return { file: false, done: false };
        if (triggers.dirty && (triggers.hasInvalidInputText() || triggers.hasExpiredOnceTime() || !triggers.complete)) {
            setTriggerFailure({ message: t('workflows.triggers.card.incomplete') });
            return { file: false, done: false };
        }
        saving.current = true;
        setTriggerFailure(null);
        try {
            const written = await saveFile(options);
            const file = written?.kind === 'saved';
            if (written === null || !triggers.dirty) return { file, done: file };
            setPending(true);
            const outcome = await triggers.save(written.workflow, isCurrent);
            if (outcome !== 'saved' && outcome !== 'stale' && isCurrent()) setTriggerFailure(outcome);
            return { file, done: outcome === 'saved' };
        } finally {
            saving.current = false;
            if (mounted.current) setPending(false);
        }
    };
    // The address names the file as soon as nothing here is unsaved, so a reload opens it again.
    React.useEffect(() => {
        if (createdFile === null || dirty || pending) return;
        router.replace(createRepositoryWorkflowEditorRoute({ project: seed.project, workflow: createdFile }, lifetime) as never);
        // eslint-disable-next-line react-hooks/exhaustive-deps -- once per created file; the router's identity is not a reason to go there again
    }, [createdFile, dirty, pending]);
    const [reviewing, setReviewing] = React.useState(false);
    const heldFile = React.useMemo(() => baseline?.document && baseline.consent !== undefined && baseline.digest !== null
        ? { ...baseline, document: baseline.document, consent: baseline.consent, digest: baseline.digest } : undefined, [baseline]);
    const startApproval = useRepositoryWorkflowApproval({ project: seed.project, workflow: heldFile?.workflow ?? null, held: heldFile, triggers: triggers.set,
        accountLifetime: lifetime, onApproved: approved => {
            const own = approved.find(file => file.workflow === seed.workflow);
            if (own === undefined) return;
            // Another version than the one open here is read again, unless that would drop unsaved steps.
            if (own.digest === baseline?.digest) setBaseline(current => current && { ...current, consent: own.consent });
            else if (!fileDirty) retry();
        } });
    const withdrawApproval = async () => {
        const confirmed = await Modal.confirm(t('workflows.destination.repository.withdrawApprovalTitle'),
            t('workflows.destination.repository.withdrawApprovalMessage'),
            { confirmText: t('workflows.destination.repository.withdrawApproval'), destructive: true });
        if (!confirmed || !isCurrent()) return;
        setReviewing(true);
        try {
            await withdrawRepositoryApprovals({ ...seed, accountLifetime: lifetime });
            if (!isCurrent()) return;
            setSaved(false);
            setBaseline(current => current && { ...current, consent: 'review_required' });
        } catch (error) {
            if (isCurrent()) void Modal.alertAsync(t('workflows.destination.repository.withdrawApprovalFailed'),
                resolveRepositoryWorkflowProblem(error).message);
        } finally {
            if (mounted.current) setReviewing(false);
        }
    };
    const scheduleNotice = triggers.set?.health === 'source_unavailable'
        ? <SurfaceFreshnessOnSheetProvider>
            <SurfaceFreshnessLine testID="workflow-repository-editor-schedule-unavailable" tone="warning"
                reason={describeWorkflowTriggerUnavailableSource(triggers.set, machineName) ?? t('workflows.triggers.row.workflowUnavailable')} />
        </SurfaceFreshnessOnSheetProvider>
        : startApproval.approval?.state === 'waiting'
        ? <RepositoryScheduleConsentNotice testID="workflow-repository-editor-schedule-consent"
            reason={describeEditorWaitingFiles(startApproval.approval.files, seed.workflow)}
            set={triggers.set} accountLifetime={lifetime} busy={reviewing || startApproval.busy} disabled={pending || !lifetime.isCurrent()}
            onReview={startApproval.review} />
        // Without a schedule, a file that is already approved has nothing to say about how it would start.
        : startApproval.approval?.state === 'unreadable' && (triggers.set !== null || baseline?.consent !== 'trusted')
        ? <SurfaceFreshnessOnSheetProvider>
            <SurfaceFreshnessLine testID="workflow-repository-editor-schedule-unreadable" tone="warning" busy={startApproval.busy}
                reason={startApproval.approval.message}
                {...(startApproval.offline ? {} : { action: { testID: 'workflow-repository-editor-schedule-unreadable-retry',
                    label: t('common.retry'), disabled: startApproval.busy, onPress: startApproval.retry } })} />
        </SurfaceFreshnessOnSheetProvider> : null;
    useUnsavedDraftNavigationGuard({ navigation, isDirty: dirty || pending,
        ...(mode === 'yaml' ? { onSave: async () => (await save()).done } : {}), captureDecisionCurrentness: () => isCurrent,
        tag: 'WorkflowRepositoryEditor.beforeRemove' });
    const openFile = (view: 'edit' | 'changes') => {
        if (!isCurrent() || !seed.project.workspaceRefId) return;
        void file.open({ kind: 'project', serverId: scope.serverId, workspaceRefId: seed.project.workspaceRefId, path },
            { view, intent: 'pinned' });
    };
    const openCommit = () => {
        if (!isCurrent()) return;
        Modal.show({ component: RepositoryWorkflowCommitSheet, props: { scope, lifetime },
            chrome: { kind: 'card', title: t('workflows.destination.repository.commit'), phonePresentation: 'sheet' } });
    };
    const reload = async () => {
        if (fileDirty) {
            // A file that can't be read leaves the edits alone.
            const current = await readFile();
            if (current === null) return;
            if (discardSteps.current && 'document' in current && current.editability === undefined) {
                // The open steps take the file's version as one change, so Undo brings the edits back.
                discardSteps.current(current.document);
                setBaseline(current);
                setYaml(current.yaml);
                setVisualSeed(undefined);
                setSaved(false);
                setFailure(null);
                return;
            }
            // Nothing brings edited YAML back, or steps whose file no longer opens as steps.
            if (!await Modal.confirm(t('common.discardChanges'), t('common.unsavedChangesWarning'),
                { confirmText: t('common.discard'), cancelText: t('common.keepEditing'), destructive: true })) return;
        }
        if (!isCurrent()) return;
        setFailure(null);
        retry();
    };
    /** The file as it is on disk now, for comparing an unsaved draft with it (never adopted as the baseline). */
    const readFile: ReadComparisonFile = async (options) => {
        if (!isCurrent()) return null;
        try {
            const current = await getRepositoryWorkflow({ ...seed, accountLifetime: lifetime });
            return isCurrent() ? current : null;
        } catch (error) {
            if (!isCurrent()) return null;
            const yaml = readRefusedRepositoryWorkflowYaml(error);
            if (yaml !== null) return { yaml };
            if (!options?.afterSaveConflict) setFailure(resolveRepositoryWorkflowProblem(error));
            return null;
        }
    };
    const compareYamlWithFile = async (localYaml: string, options?: Parameters<ReadComparisonFile>[0]) => {
        const current = await readFile(options);
        if (current === null) return;
        showTextComparison({ oldText: current.yaml, newText: localYaml, filePath: path,
            subtitle: t('workflows.destination.repository.compareFileSubtitle') });
    };
    // The route lends a non-current lifetime only while the same Account's credential is being rechecked, so
    // `!authorized` means resolving here, never refused.
    const authorized = lifetime.isCurrent();
    if (!authorized && !baseline) return <SurfaceStateCard kind="loading" title={t('common.loading')} />;
    const disabled = pending || !authorized;
    const checkout = [formatPathRelativeToHome(scm?.repo.rootPath ?? scope.rootPath, machineHomeDir), scm?.branch.head, path].filter(Boolean).join(' · ');
    const location = [machineName, checkout].filter(Boolean).join(' · ');
    const reopenFileAs = (nextMode: typeof mode) => {
        setMode(nextMode);
        setBaseline(null);
        setFailure(null);
        retry();
    };
    const showYaml = async (readDraft?: () => Promise<string | null>) => {
        if (!isCurrent() || saving.current) return;
        if (!fileDirty) {
            reopenFileAs('yaml');
            return;
        }
        const draft = visualDirty && readDraft ? await readDraft() : yaml;
        if (draft === null || !isCurrent() || saving.current) return;
        setYaml(draft);
        setVisualDirty(false);
        setMode('yaml');
    };
    const showSteps = async () => {
        if (!isCurrent() || saving.current || !baseline) return;
        try {
            await editor.current?.flushPendingChange();
        } catch (error) {
            if (isCurrent()) setFailure(resolveRepositoryWorkflowProblem(error));
            return;
        }
        if (!isCurrent() || saving.current) return;
        const value = editor.current?.getValue() ?? yaml;
        if (value === baseline.yaml && baseline.document && baseline.digest !== null) {
            reopenFileAs('visual');
            return;
        }
        const parsed = await parseWorkflowDocumentYamlIngressV1(value, undefined, baseline.digest !== null && baseline.document
            ? { previousStoredYaml: baseline.yaml } : undefined);
        if (!isCurrent() || saving.current || editor.current?.getValue() !== value) return;
        if (!parsed.ok) {
            setFailure(resolveRepositoryWorkflowProblem(new WorkflowActionError({
                rawCode: 'invalid_input', message: parsed.code, rawDetails: parsed,
            })));
            return;
        }
        const { definition, editability } = prepareEditableWorkflowDefinitionV1(parsed.document.definition);
        if (editability) {
            setFailure(resolveRepositoryWorkflowProblem(new WorkflowActionError({
                rawCode: 'invalid_input', message: editability.issue.code,
                rawDetails: { code: 'workflow_document_invalid_definition', issues: [editability.issue] },
            })));
            return;
        }
        setYaml(value);
        setVisualSeed({ ...parsed.document, definition });
        advanceVisualAdoption();
        setFailure(null);
        setMode('visual');
    };
    // The files it calls start with it: while one of them waits, the page doesn't say "Approved" about this one.
    const calledApproval = heldFile?.consent === 'trusted' ? startApproval.approval : undefined;
    const startConsent = calledApproval === undefined ? baseline?.consent
        : calledApproval?.state === 'waiting' ? calledApproval.files.some(called => called.consent === 'changed_since_approved')
            ? 'changed_since_approved' : 'review_required'
        : calledApproval?.state === 'approved' || calledApproval?.state === 'unreadable' && scheduleNotice === null ? 'trusted'
        : undefined;
    const notice = !authorized ? <SurfaceStateCard size="line" kind="loading" title={t('common.loading')} />
        : failure ? <SurfaceStateCard size="line" kind="error" title={failure.title}
        reason={failure.fileChanged && mode === 'visual' ? t('workflows.destination.repository.refreshThenUndo') : failure.message}
        action={creating || failure.fileDeleted ? undefined : { label: t('common.refresh'), onPress: () => { void reload(); } }} />
        : calledApproval === null ? <SurfaceStateCard size="line" kind="loading" title={t('common.loading')} />
        : startConsent !== undefined ? <SurfaceStateCard kind={startConsent === 'trusted' ? 'success' : 'warning'} size="line"
            title={saved && baseline?.consent !== 'trusted' ? t('workflows.destination.repository.savedReview')
                : t(`workflows.destination.repository.${startConsent}`)} accessibilitySemantics="status" /> : null;
    // A rare step back from what the line calls approved, so it stays out of the page and in its menu.
    const withdrawActions: readonly PageHeaderMenuAction[] = authorized && !failure && baseline?.consent === 'trusted'
        ? [{ id: 'withdraw-approval', testID: 'workflow-repository-editor-withdraw-approval',
            title: t('workflows.destination.repository.withdrawApproval'), disabled: disabled || reviewing, onSelect: withdrawApproval }] : [];
    const canOpenFile = file.canOpen && Boolean(seed.project.workspaceRefId);
    if (baseline && visualDocument && mode === 'visual' && !run) return <RepositoryWorkflowVisualEditor key={visualAdoption}
        seed={seed} baseline={baseline} document={visualDocument} lifetime={lifetime} title={title} location={location} checkout={checkout}
        notice={baseline.editability === undefined ? notice : <>
            {notice}
            <SurfaceStateCard size="line" kind="warning" testID="workflow-repository-legacy-read-only"
                title={t(`workflows.issue.${baseline.editability.issue.code}`)}
                action={{ label: t('workflows.destination.repository.yaml'), disabled, onPress: () => { void showYaml(); } }} />
        </>} machineName={machineName}
        pending={pending} authorized={authorized} dirty={dirty} fileDirty={fileDirty} setDirty={setVisualDirty} readFile={readFile}
        triggers={triggers} startContext={startContext} triggerFailure={triggerFailure} readInputs={readInputs} discardSteps={discardSteps} scheduleNotice={scheduleNotice}
        onSave={async (readDraft, compareConflict) => (await save({ readDraft, compareConflict })).file}
        rememberReviewTestProof={rememberReviewTestProof}
        onTestPreparationError={error => { if (isCurrent()) setFailure(resolveRepositoryWorkflowProblem(error)); }}
        onShowYaml={showYaml}
        onRun={choosingTests => { if (isCurrent()) setRun(choosingTests ? 'tests' : true); }}
        onBackToRun={seed.debugRun === undefined ? undefined : () => {
            if (isCurrent() && seed.debugRun) router.pushRetainingCurrent(createWorkflowRunRoute(seed.debugRun.runId, scope.serverId) as never);
        }}
        menuActions={creating ? [] : [
            ...(visualDocument.definition.purpose === 'test' ? [{ id: 'add-to-suite', title: t('workflowSuites.page.addToSuite'), opensChooser: true,
                testID: 'workflow-repository-editor-menu-add-to-suite', disabled: !authorized,
                onSelect: (intent?: Readonly<{ anchor?: PopoverAnchor }>) => showAddTestToSuite({ lifetime, project: seed.project, test: { workflowRef: seed.workflow, name: title, inputs: visualDocument.definition.inputs },
                    anchor: intent?.anchor, onOpen: route => router.pushRetainingCurrent(route as never) }) }] : []),
            ...(canOpenFile ? [{ id: 'diff', title: t('workflows.destination.repository.fileDiff'), disabled: !authorized, onSelect: () => openFile('changes') }] : []),
            { id: 'commit', title: t('workflows.destination.repository.commit'), disabled: !authorized, onSelect: openCommit },
            ...withdrawActions,
        ]} />;
    return <View style={styles.page} testID="workflow-repository-editor">
        <PageHeader title={title} description={location} actions={<View style={styles.actions}>
            {file.canOpen && seed.project.workspaceRefId ? <RoundButton size="small" display="inverted"
                title={t('workflows.destination.repository.fileDiff')} disabled={!authorized}
                testID="workflow-repository-editor:diff" onPress={() => openFile('changes')} /> : null}
            <RoundButton size="small" display="inverted" title={t('workflows.destination.repository.commit')}
                testID="workflow-repository-editor:commit" disabled={!authorized} onPress={openCommit} />
            {baseline ? <>
                {!run ? <RoundButton size="small" display="inverted" title={t('workflows.destination.repository.compareFile')}
                    testID="workflow-repository-editor:compare-file" disabled={!yamlDirty || !authorized}
                    onPress={() => { void compareYamlWithFile(editor.current?.getValue() ?? yaml); }} /> : null}
                <RoundButton size="small" display="inverted" title={t(run ? 'common.back' : 'workflows.start.start')}
                    testID="workflow-repository-editor:run" disabled={disabled || fileDirty || !baseline.document} onPress={() => { if (isCurrent()) setRun(!run); }} />
                {!run ? <>
                    <RoundButton size="small" title={t('workflows.tabs.steps')} display="inverted" disabled={disabled}
                        testID="workflow-repository-editor:steps"
                        onPress={() => { void showSteps(); }} />
                    <RoundButton size="small" title={t('common.save')} testID="workflow-repository-editor:save"
                        disabled={disabled || !dirty} loading={pending} onPress={() => { void save(); }} />
                </> : null}
            </> : null}
        </View>} menu={withdrawActions.length === 0 ? undefined
            : <PageHeaderMenu testID="workflow-repository-editor-menu" actions={withdrawActions} />} />
        {notice}
        {baseline ? <View style={styles.body}>
            {run && yaml === baseline.yaml ? <WorkflowStartDetailsBody source={source} project={seed.project} accountLifetime={lifetime}
                // A file the person hasn't trusted yet is shown before it starts.
                startWhenNothingToChoose={baseline.consent === 'trusted'}
                choosingTests={run === 'tests'}
                onStarted={result => {
                    setRun(false);
                    router.pushRetainingCurrent(createWorkflowRunRoute(result.run.id, scope.serverId) as never);
                }} />
                : <CodeEditor ref={editor} key={attempt} resetKey={seed.workflow} value={yaml} language="yaml"
                    testID="workflow-repository-editor:yaml" readOnly={disabled} onChange={setYaml} />}
        </View> : failure ? <>
            <RoundButton size="small" display="inverted" title={t('workflows.openCollection')}
                onPress={onOpenCollection} testID="workflow-repository-editor:open-collection" />
            {canOpenFile ? <RoundButton size="small" display="inverted"
                title={t('common.edit')} onPress={() => openFile('edit')} /> : null}
        </>
            : <SurfaceStateCard size="line" kind="loading" title={t('common.loading')} />}
    </View>;
}

function RepositoryWorkflowVisualEditor(props: Readonly<{
    seed: Seed;
    baseline: Baseline;
    document: WorkflowDocumentV1;
    lifetime: ServerAccountScopeLifetime;
    title: string;
    location: string;
    /** The checkout's folder, its branch and the file, for a header that names the computer itself. */
    checkout: string;
    machineName: string | null;
    notice: React.ReactNode;
    /** The file or its triggers have edits to save. */
    dirty: boolean;
    fileDirty: boolean;
    pending: boolean;
    authorized: boolean;
    triggers: ReturnType<typeof useWorkflowTriggerEditing>;
    startContext: React.ComponentProps<typeof WorkflowTriggerSection>['startContext'];
    triggerFailure: Pick<WorkflowTriggerSaveFailure, 'message' | 'workflowSaved'> | null;
    readInputs: React.RefObject<(() => WorkflowEditorDraft['inputs']) | null>;
    /** Replaces the steps with the file's as one change that Undo takes back. */
    discardSteps: React.RefObject<((file: WorkflowDocumentV1) => void) | null>;
    scheduleNotice: React.ReactNode;
    setDirty: (dirty: boolean) => void;
    onSave: (readDraft: ReadVisualDraft, compareConflict: () => void) => Promise<boolean>;
    rememberReviewTestProof: (definition: WorkflowDocumentV1['definition'] | null) => void;
    onTestPreparationError: (error: unknown) => void;
    onShowYaml: (readDraft: () => Promise<string | null>) => Promise<void>;
    onRun: (choosingTests?: boolean) => void;
    onBackToRun?: () => void;
    readFile: ReadComparisonFile;
    menuActions: WorkflowEditorBodyProps['menuActions'];
}>) {
    const [openingSnapshot] = React.useState(() => repositoryDraftSnapshot(props.seed.workflow, props.baseline.path, props.document));
    const savedSnapshot = React.useRef(openingSnapshot);
    const [draftStore] = React.useState(() => createWorkflowEditorReadable(openingSnapshot.draft));
    const [authored, setAuthored] = React.useState(openingSnapshot.authored);
    const editable = props.authorized && props.baseline.editability === undefined && !props.pending;
    const { triggers } = props;
    const creating = props.seed.newSuite !== undefined || props.seed.newTest !== undefined;
    const restore = useEventCallback((snapshot: RepositoryDraftSnapshot) => {
        draftStore.set(snapshot.draft);
        setAuthored(snapshot.authored);
        const fileSnapshot: RepositoryDraftSnapshot = { draft: snapshot.draft, authored: snapshot.authored };
        props.setDirty(!workflowEditorSnapshotsEqual(fileSnapshot, savedSnapshot.current));
        if (snapshot.triggers) {
            const { rows, incomplete } = snapshot.triggers;
            triggers.restoreSnapshot(rows, 'edit');
            triggers.updateIncomplete(() => incomplete);
        }
    });
    const history = useWorkflowEditorHistory(props.seed.workflow, restore);
    const change = useEventCallback((snapshot: RepositoryDraftSnapshot, label: string, committed?: boolean) => {
        const before = { draft: draftStore.get(), authored, ...(snapshot.triggers === undefined ? {} : {
            triggers: { rows: triggers.captureSnapshot(), incomplete: triggers.incomplete } }) };
        if ((editable || snapshot.triggers !== undefined) && history.record(before, snapshot, label, committed)) restore(snapshot);
    });
    const onChange = useEventCallback((draft: WorkflowEditorDraft, label: string = t('workflows.editor.history.edited'), committed?: boolean) => {
        change({ draft, authored }, label, committed);
    });
    const discardToFile = useEventCallback((file: WorkflowDocumentV1) => {
        const snapshot = repositoryDraftSnapshot(props.seed.workflow, props.baseline.path, file);
        savedSnapshot.current = snapshot;
        history.record({ draft: draftStore.get(), authored }, snapshot, t('common.discardChanges'));
        restore(snapshot);
        setSelected(null);
    });
    const { readInputs, discardSteps } = props;
    React.useEffect(() => {
        readInputs.current = () => draftStore.get().inputs;
        discardSteps.current = discardToFile;
        return () => { readInputs.current = null; discardSteps.current = null; };
    }, [discardSteps, discardToFile, draftStore, readInputs]);
    // Undo covers a trigger edit like any other, and leaves the triggers alone when it takes back a step.
    const changeTriggers = useEventCallback((next: ReturnType<typeof triggers.readDraft>,
        update?: Parameters<typeof triggers.updateIncomplete>[0]) => {
        if (!props.authorized || props.pending) return;
        const { incomplete } = triggers;
        change({ draft: draftStore.get(), authored, triggers: { rows: triggers.captureSnapshot(next),
            incomplete: update ? update(incomplete) : incomplete } }, t('workflows.editor.history.triggers'));
    });
    const triggerInputs = useWorkflowEditorSelector(draftStore, readDraftInputs);
    const stepsUnsaved = React.useRef(createWorkflowEditorReadable(props.fileDirty)).current;
    React.useEffect(() => { stepsUnsaved.set(props.fileDirty); }, [props.fileDirty, stepsUnsaved]);
    const headerMeta = React.useMemo(() => [...(props.machineName === null ? [] : [{ key: 'machine', text: props.machineName }]),
        { key: 'repository', text: props.checkout }], [props.checkout, props.machineName]);
    const triggerSection = {
        accountLifetime: props.lifetime, testIDPrefix: 'workflow-repository-editor', startContext: props.startContext,
        set: triggers.set, draft: triggers.draft, onChangeDraft: changeTriggers,
        scheduleModes: triggers.scheduleModes, inputText: triggers.inputText, status: triggers.status, onRetry: triggers.retry,
        whereTarget: props.seed.project, whereSummary: props.location, inputs: triggerInputs, stepsUnsavedSource: stepsUnsaved,
        definitionSource: draftStore, scheduleNotice: props.scheduleNotice,
        incomplete: { state: triggers.incomplete, onChange: update => changeTriggers(triggers.readDraft(), update), onChangeWithDraft: changeTriggers },
        onRemoveRow: (row, rowKey) => changeTriggers(removeWorkflowTriggerRow(triggers.readDraft(), row), current => {
            const { [rowKey]: _removed, ...edits } = current.edits;
            return { ...current, edits, pending: row.kind === 'new' ? current.pending.filter(item => item.clientId !== row.clientId) : current.pending };
        }),
    } satisfies React.ComponentProps<typeof WorkflowTriggerSection>;
    const canSchedule = props.seed.project.workspaceRefId !== undefined;
    const copyDocument = useCopyWorkflowDocument();
    const copy = useEventCallback((format: 'yaml' | 'json') => {
        const draft = draftStore.get();
        const definition = readValidation.current?.().normalizedDefinition;
        const sourceIsCurrent = () => props.lifetime.isCurrent() && mounted.current;
        void copyDocument(format, definition === undefined ? { draft, description: authored.description, accountLifetime: props.lifetime }
            : { definition, ...authored, accountLifetime: props.lifetime }, sourceIsCurrent);
    });
    const mounted = useMountedRef();
    const paste = useEventCallback(async () => {
        if (!editable) return;
        const draft = draftStore.get();
        const revision = history.getRevision();
        const sourceIsCurrent = () => props.lifetime.isCurrent() && mounted.current && history.getRevision() === revision;
        const text = await readWorkflowDocumentClipboard();
        if (text === null || !sourceIsCurrent()) return;
        await reviewImportedWorkflowDocument({ source: text, draft, draftId: draft.draftId, pasted: true,
            accountLifetime: props.lifetime, sourceIsCurrent,
            openReviewDraft: (review, description) => {
                if (!sourceIsCurrent()) return;
                if (review.editability !== undefined) {
                    return Modal.alert(t('workflows.interchange.importFailedPastedTitle'), t(`workflows.issue.${review.editability.issue.code}`));
                }
                const title = review.name || undefined;
                change({ draft: { ...review, name: title ?? repositoryWorkflowTitle(props.baseline.path) },
                    authored: readWorkflowDocumentAuthoredDetailsV1({ title, description }) }, t('workflows.pasteWorkflow'));
                setSelected(null);
            } });
    });
    const readValidation = React.useRef<(() => WorkflowDraftValidation) | null>(null);
    const commands = React.useRef<WorkflowEditorCommands | null>(null);
    const field = React.useRef<(() => boolean) | null>(null);
    const code = React.useRef<(() => Promise<void>) | null>(null);
    const buffers = React.useMemo(() => ({ field, code }), []);
    const [selected, setSelected] = React.useState<string | null>(null);
    const isPhone = useDeviceType() === 'phone';
    const [view, setView] = React.useState<WorkflowEditorView>(() => resolveDefaultWorkflowEditorView(isPhone));
    const host = useWorkflowAuthoringHost({ projectTarget: props.seed.project, serverId: props.lifetime.scope.serverId });
    // Unsaved draft against the file as it is now (Plan D UD3), in the same comparison a save conflict opens. A
    // file has no saver and no revision, so the card names none.
    const [comparison, setComparison] = React.useState<Parameters<typeof useWorkflowDraftComparison>[0]['comparison']>(null);
    useWorkflowDraftComparison({ comparison, title: t('workflows.destination.repository.compareFile'),
        testIDPrefix: 'workflow-repository-editor', onRequestClose: () => setComparison(null) });
    const readYamlDraft = async () => {
        const draft = draftStore.get();
        // An unfinished JSON default has no YAML value that round-trips to its edit buffer.
        const unfinished = draft.inputs.find(input => input.unresolvedDefaultText !== undefined);
        if (unfinished !== undefined) {
            const reason = describeWorkflowInputRepair({ valueType: unfinished.valueType, errorCode: 'invalid_input' });
            if (reason !== null) commands.current?.revealIssue(reason, 'inputs');
            return null;
        }
        const definition = readValidation.current?.().normalizedDefinition;
        const yaml = definition
            ? await serializeWorkflowDocumentYamlV1({ ...authored, kind: props.document.kind, version: props.document.version, definition })
            : (await import('yaml')).stringify({ ...authored, kind: props.document.kind, version: props.document.version,
                definition: buildWorkflowDefinitionCandidate(draft) }, { aliasDuplicateObjects: false });
        return draftStore.get() === draft ? yaml : null;
    };
    const compareWithFile = useEventCallback(async (options?: Parameters<ReadComparisonFile>[0]) => {
        const current = await props.readFile(options);
        if (current === null) return;
        if (!('document' in current)) {
            const yaml = await readYamlDraft();
            if (yaml === null || !props.lifetime.isCurrent()) return;
            showTextComparison({ oldText: current.yaml, newText: yaml, filePath: props.baseline.path,
                subtitle: t('workflows.destination.repository.compareFileSubtitle') });
            return;
        }
        setComparison({ localDraft: draftStore.get(), localDescription: authored.description,
            currentDescription: current.document.description, currentRevision: null,
            currentDraft: buildWorkflowEditorDraftFromDefinition({ draftId: props.seed.workflow,
                name: current.document.title ?? repositoryWorkflowTitle(props.baseline.path), definition: current.document.definition }) });
    });
    // The parent rebuilds its actions each render, so this list is rebuilt with them.
    const menuActions = [
        ...(creating ? [] : [{ id: 'compareFile', title: t('workflows.destination.repository.compareFile'), disabled: !props.fileDirty || !props.authorized,
            onSelect: () => { void compareWithFile(); } },
        { id: 'yaml', title: t('workflows.destination.repository.yaml'), disabled: props.pending || !props.authorized,
            onSelect: () => { void props.onShowYaml(readYamlDraft); } }]),
        ...workflowClipboardMenuActions('workflow-repository-editor', copy, editable ? paste : undefined),
        ...(props.menuActions ?? []),
    ];
    const readCheckedDefinition = async (revealIssue = false, testStep?: WorkflowTestStepRequest) => {
        if (field.current?.() === false) return null;
        if (code.current !== null) await code.current();
        const validation = testStep === undefined ? readValidation.current?.()
            : validateWorkflowEditorDraft(draftForWorkflowTestStep(draftStore.get(), testStep));
        if (validation?.valid) return validation.normalizedDefinition ?? null;
        if (revealIssue && validation && mounted.current && props.lifetime.isCurrent()) {
            const issue = firstBlockingWorkflowIssue(validation);
            if (issue !== null) commands.current?.revealIssue(formatWorkflowIssueText(issue, draftStore.get()));
        }
        return null;
    };
    const saveDraft = useEventCallback(async () => {
        let writtenSnapshot = savedSnapshot.current;
        const saved = await props.onSave(async () => {
            const definition = await readCheckedDefinition();
            if (definition === null) return null;
            writtenSnapshot = { draft: draftStore.get(), authored };
            if (creating) return { kind: props.document.kind, version: props.document.version, ...authored, title: draftStore.get().name.trim(), definition };
            return workflowEditorSnapshotsEqual(writtenSnapshot, savedSnapshot.current) ? undefined
                : { kind: props.document.kind, version: props.document.version, ...authored, definition };
        }, () => { void compareWithFile({ afterSaveConflict: true }); });
        if (saved && mounted.current) savedSnapshot.current = writtenSnapshot;
    });
    const [testRun, setTestRun] = React.useState<Readonly<{
        runId: string;
        definition: Parameters<typeof toWorkflowRunDefinition>[0];
        stepSource?: WorkflowTestStepSource;
    }> | null>(null);
    const testRunAnchorRef = React.useRef<View>(null);
    const startTest = useWorkflowComposerStart({
        project: props.seed.project,
        accountLifetime: props.lifetime,
        testRun: true,
        onStarted: (result, _serverId, definition, stepSource) => {
            if (stepSource === undefined) props.rememberReviewTestProof(null);
            setTestRun({ runId: result.run.id, definition, ...(stepSource === undefined ? {} : { stepSource }) });
        },
    });
    useWorkflowRunComposerModal({ open: startTest.composerProps !== null, props: startTest.composerProps,
        accountLifetime: props.lifetime, anchorRef: testRunAnchorRef, waitForStart: !startTest.composerProps?.privateTestStep });
    const startDraftTest = useEventCallback(async (step?: WorkflowTestStepRequest) => {
        const checked = await readCheckedDefinition(true, step).catch(error => {
            if (mounted.current) props.onTestPreparationError(error);
            return null;
        });
        if (checked === null || !mounted.current || !props.lifetime.isCurrent()) return;
        const definition = toWorkflowRunDefinition(checked);
        const selection = { name: draftStore.get().name, description: authored.description ?? '', definition };
        if (step === undefined) startTest.start({ ...selection, source: { kind: 'inline', definition } });
        else startTest.startStep(selection, step);
    });
    const pinWorkflowId = JSON.stringify([props.seed.project.machineId,
        props.seed.project.workspaceRefId ?? props.seed.project.directory, props.seed.workflow]);
    const debugRunSeed = props.seed.debugRun;
    const [debugOccurrence, selectDebugOccurrence] = useWorkflowDebugOccurrence(debugRunSeed ?? null);
    const debugRun = React.useMemo(() => debugRunSeed === undefined || debugOccurrence === null ? undefined
        : { ...debugRunSeed, ...debugOccurrence }, [debugRunSeed, debugOccurrence]);
    const debugBlockId = debugRun === undefined ? null : workflowEditorBlockIdForRunOccurrence(debugRun.fromOccurrencePath);
    const debugCallerId = debugRun === undefined ? null : workflowEditorCallingBlockIdForRunOccurrence(debugRun.fromOccurrencePath);
    const debugLocalId = debugBlockId ?? debugCallerId;
    const debugBlockRemoved = useWorkflowEditorSelector(draftStore, draft =>
        debugLocalId !== null && findWorkflowBlock(draft, debugLocalId) === null);
    const debugStepName = debugRun?.stepLabel ?? debugRun?.fromOccurrencePath.blockId ?? '';
    return <RepositoryWorkflowSaveBuffers.Provider value={buffers}><WorkflowEditorBody accountLifetime={props.lifetime} draftStore={draftStore}
        commandsRef={commands} documentPresentation={{ editable }}
        description={authored.description}
        onChange={onChange} {...(editable ? { history: history.controls, onCommitChange: history.commit } : {})}
        calledFileProblemSaid={props.scheduleNotice !== null
            && projectWorkflowTriggerRows(triggers.set, triggers.draft).some(row => row.effectiveEnabled)}
        machineName={props.machineName} projectTarget={props.seed.project} repositoryWorkflowRef={creating ? null : props.seed.workflow} repositoryBranch={props.baseline.branch} {...(creating ? {} : { pinWorkflowId })}
        showNameField={creating} selectedBlockId={selected} onSelectBlock={setSelected} onCustomizeBlock={setSelected}
        view={view} onChangeView={setView} headerMeta={headerMeta}
        {...(canSchedule ? {
            triggersSummary: triggers.summary, triggersOff: triggers.set?.enabled === false,
            triggersSection: <WorkflowTriggerSection {...triggerSection} />,
            triggersSentence: <WorkflowTriggerSection {...triggerSection} presentation="sentence" />,
        } : { triggersSentence: <WorkflowManualStartClause /> })}
        authoringFacts={host.authoringFacts} composerScope={host.composerScope}
        sessionBindingScope={editable ? host.sessionBindingScope : null}
        existingSessions={host.existingSessions} sessionOptionsStatus={host.sessionOptionsStatus}
        onRetrySessionOptions={host.retrySessionOptions} onSessionOptionsDemandChange={host.onSessionOptionsDemandChange}
        onValidationChange={(_result, readCurrent) => { readValidation.current = readCurrent; }}
        onSave={(props.fileDirty || creating ? editable : props.dirty && props.authorized && !props.pending) ? () => { void saveDraft(); } : undefined}
        onRunNow={choosingTests => { if (!props.fileDirty && !props.pending) props.onRun(choosingTests); }}
        runPending={props.fileDirty || props.pending || !props.authorized}
        onTestRun={editable ? () => { void startDraftTest(); } : undefined} testRunPending={startTest.composerProps !== null}
        onTestStep={editable ? request => { void startDraftTest(request); } : undefined}
        testStepPending={startTest.composerProps?.privateTestStep} testStepSource={testRun?.stepSource}
        testRunAnchorRef={testRunAnchorRef} testRunId={testRun?.runId} testRunDefinition={testRun?.definition}
        {...(props.seed.newTest?.reviewTestTrial ? { reviewTestTrial: props.seed.newTest.reviewTestTrial,
            onReviewTestProven: props.rememberReviewTestProof } : {})}
        saveStatus={props.pending ? { kind: 'saving' } : props.dirty && props.triggerFailure !== null ? { kind: 'failed', reason: props.triggerFailure.message, ...(props.triggerFailure.workflowSaved ? { workflowSaved: true } : {}) } : props.dirty ? { kind: 'unsaved' } : creating ? { kind: 'notSaved' } : { kind: 'saved', savedAtMs: null }}
        savePending={props.pending} menuActions={menuActions} reviewNotice={debugRun !== undefined && (debugBlockId === null || debugBlockRemoved) ? <>
            {props.notice}
            <SurfaceStateCard size="line" kind="warning" testID={debugBlockRemoved ? 'workflow-repository-editor-debug-removed' : 'workflow-repository-editor-debug-child-step'}
                title={debugCallerId === null ? t('workflows.editor.removedBlock', { block: debugStepName })
                    : t('workflows.run.failedStepOnlySentence', { step: debugStepName })}
                reason={debugCallerId !== null && debugBlockRemoved
                    ? t('workflows.editor.removedBlock', { block: debugRun.callingStepLabel ?? debugCallerId }) : undefined} />
        </> : props.notice}
        debugRun={debugRun} onBackToRun={props.onBackToRun}
        {...(debugRun === undefined ? {} : { onSelectDebugOccurrence: selectDebugOccurrence })}
        testIDPrefix="workflow-repository-editor" /></RepositoryWorkflowSaveBuffers.Provider>;
}

function RepositoryWorkflowCommitSheet({ lifetime, scope, onClose }: CustomModalInjectedProps & Readonly<{
    scope: Readonly<{ serverId: string; machineId: string; rootPath: string }>;
    lifetime: ServerAccountScopeLifetime;
}>) {
    React.useEffect(() => {
        if (!lifetime.isCurrent()) { onClose(); return; }
        const subscription = lifetime.onRetire(onClose);
        return () => subscription.dispose();
    }, [lifetime, onClose]);
    return lifetime.isCurrent() ? <WorkspaceLocalChangesBody scope={scope} /> : null;
}

const styles = StyleSheet.create(theme => ({
    page: { flex: 1, minHeight: 0, paddingHorizontal: theme.space.s12, gap: theme.space.s8 },
    body: { flex: 1, minHeight: 0 },
    actions: { flexDirection: 'row', flexWrap: 'wrap', gap: theme.space.s8 },
}));

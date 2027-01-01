import * as React from 'react';
import { sameStrictJsonValue } from '@happier-dev/protocol/json/strictJsonValue';
import { BUILTIN_WORKFLOW_CATALOG_V1 } from '@happier-dev/protocol/workflows/builtins/catalog';
import type { JsonValue } from '@happier-dev/protocol/json/strictJsonValue';
import type { RoleOverrideV1 } from '@happier-dev/protocol/prompts/roles/rolesV1';
import { internalTaskAddressFromRefV1 } from '@happier-dev/protocol/tasks/entryRefV1';
import type { WorkflowPluginSourceV1 } from '@happier-dev/protocol/workflows/workflowPluginSourceContractV1';
import { readWorkflowSourceDefinitionId, type WorkflowRunStartRequestV1, type WorkflowRunStartResultV1 } from '@happier-dev/protocol/workflows/actionsV1';
import type { WorkflowTestSelectionRequestV1 } from '@happier-dev/protocol/workflows/workflowTestSelectionV1';
import type { WorkflowStartSelection } from '@/components/workflows/run/WorkflowStartPicker';

import type { WorkflowRunComposerModalProps } from '@/components/workflows/run/useWorkflowRunComposerModal';
import { useWorkflowRunNowController, withWorkflowStartVisibility, type WorkflowRunNowRequest, type WorkflowReviewedSetup } from '@/components/workflows/run/useWorkflowRunNowController';
import type { WorkflowTriggerProjectV1 } from '@happier-dev/protocol/workflows/workflowWorkspaceV1';
import { randomUUID } from '@/platform/randomUUID';
import { captureActiveServerAccountScopeLifetime, type ActiveServerAccountScopeLifetime } from '@/sync/domains/scope/activeServerAccountScope';
import { useMountedRef } from '@/hooks/ui/useMountedRef';
import { toWorkflowRunDefinition } from '@/sync/domains/workflows/workflowAuthoring';
import { isWorkflowTriggerProject, type WorkflowAuthoringTarget } from '@/sync/domains/workflows/workflowProjectTarget';
import type { WorkflowTestStepRequest, WorkflowTestStepSource } from '../editor/stepIo/WorkflowStepIoOverlay';
import { projectWorkflowTestStepCut } from '../editor/stepIo/workflowStepOccurrence';
import { findWorkflowMainInput } from '../presentation/workflowBuiltinInputPresentation';
import { projectWorkflowTestStepInputSeed, readWorkflowReviewCompositionInputs } from './WorkflowReviewCompositionControl';
import { readRepositoryWorkflowCheckout } from './repositoryWorkflowRuns';
import { readBuiltinWorkflowCatalogEntry } from './useWorkflowCatalogStart';

type InlineStartSelection = Pick<WorkflowStartSelection, 'name' | 'description' | 'definition'> & Readonly<{
    source: Extract<WorkflowRunStartRequestV1['source'], { kind: 'inline' }>;
}>;

type PendingStart = Readonly<{
    entry: Readonly<{ definition: WorkflowPluginSourceV1['definition']; title: string; description: string; source: WorkflowRunStartRequestV1['source'];
        repositoryBranch?: string | null }>;
    lifetime: ActiveServerAccountScopeLifetime;
    testRun?: true;
    testStep?: WorkflowTestStepRequest;
    subject?: WorkflowRunNowRequest['subject'];
    taskInputs?: Readonly<Record<string, JsonValue>>;
    reviewedInputs: WorkflowPluginSourceV1['definition']['inputs'];
    project?: WorkflowTriggerProjectV1;
    placementRecovered?: true;
    originSession?: Readonly<{ serverId?: string; sessionId: string }>;
    origin: { current: WorkflowRunNowRequest['origin'] };
    onComplete?: WorkflowRunNowRequest['onComplete'];
    prepareOrigin?: (request: Readonly<{ runId: string; supersededRunId?: string; inputs: Readonly<Record<string, JsonValue>> | undefined;
        retainedDraft: string; submittedDraft: string | null; previousOrigin?: WorkflowRunNowRequest['origin'] }>) => Promise<NonNullable<WorkflowRunNowRequest['origin']>>;
    retainedDraft: string;
    mainInputName: string | null;
    values: Readonly<Record<string, JsonValue | undefined>>;
    rawTextValues: Readonly<Record<string, string>>;
    roleOverrides?: readonly RoleOverrideV1[];
    visibleTeamId?: string;
}>;

/**
 * One retained input review and admission for both composers. Placement and origin are captured
 * with the selected source; the caller supplies navigation after the existing start owner settles.
 */
export function useWorkflowComposerStart(params: Readonly<{
    /** Undefined lets ordinary admission derive placement from the invoking Session; null is unavailable. */
    project?: WorkflowTriggerProjectV1 | null;
    subject?: WorkflowRunNowRequest['subject'];
    originSession?: Readonly<{ serverId?: string; sessionId: string }>;
    origin?: WorkflowRunNowRequest['origin'];
    onComplete?: WorkflowRunNowRequest['onComplete'];
    accountLifetime?: ActiveServerAccountScopeLifetime | null;
    /** Stable contextual Start identity; direct instance consumers may omit it. */
    intentKey?: string;
    prepareOrigin?: PendingStart['prepareOrigin'];
    testRun?: true;
    onStarted: (result: WorkflowRunStartResultV1, serverId: string, definition: PendingStart['entry']['definition'],
        testStep?: WorkflowTestStepSource, inputs?: Readonly<Record<string, JsonValue>>) => void;
}>) {
    const [pending, setPending] = React.useState<PendingStart | null>(null);
    const pendingRef = React.useRef(pending);
    pendingRef.current = pending;
    const runNow = useWorkflowRunNowController(pending?.lifetime ?? params.accountLifetime, params.intentKey);
    const { clearRefusal } = runNow;
    const mounted = useMountedRef();
    // One press is one admission: a retry after a lost response reuses the same Run id.
    const pendingRunIdRef = React.useRef<string | null>(null);
    const pendingRunId = params.intentKey === undefined ? pendingRunIdRef.current : runNow.pendingRunId;
    const onStartedRef = React.useRef(params.onStarted);
    onStartedRef.current = params.onStarted;
    const directory = params.project?.directory ?? null;

    const admit = React.useCallback(async (
        selected: PendingStart,
        reviewedInputs: Readonly<Record<string, JsonValue>> | undefined,
        roleOverrides?: readonly RoleOverrideV1[],
        visibleTeamId?: string,
        testSelection?: WorkflowTestSelectionRequestV1,
        resolvedTestStep?: Parameters<WorkflowRunComposerModalProps['onRun']>[5],
        workflowStartFormDisclosure?: WorkflowRunNowRequest['workflowStartFormDisclosure'],
        settings?: WorkflowRunNowRequest['settings'],
    ) => {
        const isCurrent = () => mounted.current && selected.lifetime.isCurrent() && pendingRef.current === selected;
        if (!isCurrent() || params.project === null) return;
        const { entry } = selected;
        const testStep = selected.testStep === undefined ? undefined : { ...selected.testStep, ...resolvedTestStep };
        const source = entry.source.kind !== 'inline' || resolvedTestStep === undefined || testStep === undefined ? entry.source
            : { ...entry.source, testStep: projectWorkflowTestStepCut(testStep) };
        const inputs = selected.taskInputs === undefined ? reviewedInputs : { ...reviewedInputs, ...selected.taskInputs };
        const runId = params.intentKey === undefined ? pendingRunIdRef.current ?? randomUUID() : undefined;
        if (runId !== undefined) pendingRunIdRef.current = runId;
        const submittedDraft = selected.mainInputName === null ? null : inputs?.[selected.mainInputName];
        const prepared: WorkflowRunNowRequest = {
            source: withWorkflowStartVisibility(source, visibleTeamId),
            reviewedDefinition: entry.definition,
            subject: selected.subject,
            metadata: { title: entry.title },
            ...(inputs === undefined ? {} : { inputs: { ...inputs } }),
            ...(settings === undefined ? {} : { settings }),
            ...(roleOverrides === undefined ? {} : { roleOverrides: [...roleOverrides] }),
            ...(testSelection === undefined ? {} : { testSelection }),
            project: selected.project,
            workflowStartFormDisclosure,
            originSessionId: selected.originSession?.sessionId,
            origin: selected.origin.current,
            onComplete: selected.onComplete,
        };
        const prepareOrigin = selected.prepareOrigin;
        const admitted = await runNow.runNow({
            runId,
            ...(prepareOrigin ? { preparation: { inputs }, prepareRequest: async (runId: string, supersededRunId?: string) => {
                const origin = await prepareOrigin({ runId, supersededRunId, inputs, retainedDraft: selected.retainedDraft, previousOrigin: selected.origin.current,
                    submittedDraft: submittedDraft === null ? null : typeof submittedDraft === 'string' ? submittedDraft : '' });
                // A definite Start refusal releases its Run id, but its committed question stays.
                selected.origin.current = origin;
                return { ...prepared, origin };
            } } : prepared),
            isInvocationCurrent: isCurrent,
            // The start form stays open and says why beside Start, with its inputs and draft kept (lab T4-ST).
            refusal: 'inline',
        });
        if (admitted === null || !isCurrent()) return;
        pendingRunIdRef.current = null;
        setPending(null);
        onStartedRef.current(admitted, selected.lifetime.scope.serverId, entry.definition, testStep === undefined ? undefined : {
            fromOccurrencePath: testStep.fromOccurrencePath,
            ...(testStep.seed === undefined ? {} : { seed: testStep.seed }),
            ...(testStep.sourceProject === undefined ? {} : { sourceProject: testStep.sourceProject }),
            ...(testStep.eventSourceRunId === undefined ? {} : { eventSourceRunId: testStep.eventSourceRunId }),
            ...(testStep.lastResults === undefined ? {} : { lastResults: testStep.lastResults }),
            ...(testStep.sourceInputs === undefined ? {} : { sourceInputs: testStep.sourceInputs }), ...(inputs === undefined ? {} : { sourceInputs: { ...inputs } }),
        }, inputs);
    }, [mounted, params.intentKey, params.project, runNow]);

    const start = React.useCallback((
        workflow: string | WorkflowPluginSourceV1 | WorkflowStartSelection | InlineStartSelection,
        options?: Readonly<{ retainedDraft?: string; reuseInputs?: boolean; originSession?: PendingStart['originSession']; project?: WorkflowTriggerProjectV1; testStep?: WorkflowTestStepRequest }>,
    ) => {
        const existingRunId = params.intentKey === undefined ? pendingRunIdRef.current : runNow.pendingRunId;
        if (pendingRef.current !== null && options?.reuseInputs && existingRunId !== null
            && runNow.hasUnsettledAdmission(existingRunId)) return false;
        const lifetime = params.accountLifetime === undefined ? captureActiveServerAccountScopeLifetime() : params.accountLifetime;
        if (lifetime === null || !lifetime.isCurrent() || params.project === null
            || (params.project !== undefined && !directory)) return false;
        let entry: PendingStart['entry'];
        if (typeof workflow === 'string') {
            const builtin = BUILTIN_WORKFLOW_CATALOG_V1.find((candidate) => candidate.id === workflow);
            if (!builtin) return false;
            entry = readBuiltinWorkflowCatalogEntry(builtin);
        } else if ('source' in workflow) {
            // A Run… picker choice (built-in, saved or plugin) already names its exact start source.
            entry = { definition: workflow.definition, title: workflow.name, description: workflow.description, source: workflow.source,
                ...('repositoryBranch' in workflow ? { repositoryBranch: workflow.repositoryBranch } : {}) };
        } else {
            entry = { definition: workflow.definition, title: workflow.title, description: workflow.description ?? '',
                source: { kind: 'catalog', workflow: workflow.workflow, pluginVersion: workflow.version } };
        }
        if (params.intentKey === undefined) pendingRunIdRef.current = null;
        if (existingRunId === null || !runNow.hasUnsettledAdmission(existingRunId)) clearRefusal();
        const entryRef = params.subject?.entryRef;
        const address = entryRef && internalTaskAddressFromRefV1(entryRef, lifetime.scope.accountId);
        const declarations = entry.definition.inputs;
        const taskInputs = address && entryRef
            && declarations.some(({ name, valueType }) => name === 'taskEntry' && valueType === 'json')
            && declarations.some(({ name, valueType }) => name === 'taskId' && valueType === 'string')
            && declarations.some(({ name, valueType }) => name === 'ownerAccountId' && valueType === 'string')
            ? { ...address, taskEntry: entryRef } : undefined;
        const reviewedInputs = taskInputs === undefined ? declarations
            : declarations.filter(({ name }) => !Object.hasOwn(taskInputs, name));
        const text = options?.retainedDraft ?? '';
        const review = readWorkflowReviewCompositionInputs(entry.definition);
        const main = findWorkflowMainInput(reviewedInputs, review?.kind === 'repository' ? review.instructions : undefined);
        const draft = main && text.trim() ? { [main.name]: text } : {};
        const dismissed = runNow.reviewedSetup();
        const retained = dismissed?.retainedDraft === text
            && (options?.reuseInputs || sameStrictJsonValue(dismissed.source, entry.source, { omitUndefinedObjectMembers: true })) ? dismissed : null;
        const inputSeed = projectWorkflowTestStepInputSeed(entry.definition, options?.testStep?.sourceInputs, {
            values: retained?.values ?? draft, rawTextValues: retained?.rawTextValues ?? draft,
        });
        const next = { entry, lifetime, ...inputSeed,
            roleOverrides: retained?.roleOverrides, visibleTeamId: retained?.visibleTeamId, project: options?.project ?? params.project,
            subject: params.subject, taskInputs, reviewedInputs, origin: { current: params.origin }, testRun: params.testRun,
            ...(options?.testStep === undefined ? {} : { testStep: options.testStep }),
            originSession: options?.originSession ?? params.originSession, onComplete: params.onComplete,
            retainedDraft: text, mainInputName: main?.name ?? null, prepareOrigin: params.prepareOrigin };
        pendingRef.current = next;
        runNow.retainReviewedSetup({ source: entry.source, retainedDraft: text, values: next.values, rawTextValues: next.rawTextValues,
            roleOverrides: next.roleOverrides, visibleTeamId: next.visibleTeamId });
        setPending(next);
        return true;
    }, [clearRefusal, directory, params.accountLifetime, params.intentKey, params.onComplete, params.origin, params.originSession, params.prepareOrigin, params.project, params.subject, params.testRun, runNow]);

    const startStep = React.useCallback((selection: Omit<InlineStartSelection, 'source'>, request: WorkflowTestStepRequest) =>
        start({ ...selection, source: { kind: 'inline', definition: toWorkflowRunDefinition(selection.definition), testStep: projectWorkflowTestStepCut(request) } },
            { testStep: request }), [start]);

    const cancel = React.useCallback(() => {
        pendingRef.current = null;
        clearRefusal();
        setPending(null);
    }, [clearRefusal]);
    const changeSetup = React.useCallback((change: Partial<Pick<WorkflowReviewedSetup, 'values' | 'rawTextValues' | 'roleOverrides' | 'visibleTeamId'>>) => {
        const current = pendingRef.current;
        if (!current) return;
        const next = { ...current, ...change };
        pendingRef.current = next;
        runNow.retainReviewedSetup({ source: next.entry.source, retainedDraft: next.retainedDraft,
            values: next.values, rawTextValues: next.rawTextValues, roleOverrides: next.roleOverrides, visibleTeamId: next.visibleTeamId });
        setPending(next);
    }, [runNow]);
    const changeValues = React.useCallback((values: PendingStart['values']) => changeSetup({ values }), [changeSetup]);
    const changeRawTextValues = React.useCallback((rawTextValues: PendingStart['rawTextValues']) => changeSetup({ rawTextValues }), [changeSetup]);
    const changeRoleOverrides = React.useCallback((roleOverrides: readonly RoleOverrideV1[]) => changeSetup({ roleOverrides }), [changeSetup]);
    const changeVisibleTeamId = React.useCallback((visibleTeamId: string) => changeSetup({ visibleTeamId }), [changeSetup]);
    const changeReviewedPlacement = React.useCallback((target: WorkflowAuthoringTarget) => {
        const current = pendingRef.current;
        if (!current?.lifetime.isCurrent() || !isWorkflowTriggerProject(target)) return;
        const next = { ...current, project: target, placementRecovered: true } as const;
        pendingRef.current = next;
        pendingRunIdRef.current = null;
        setPending(next);
        clearRefusal();
    }, [clearRefusal]);
    const hasUnsettledAdmission = runNow.hasUnsettledAdmission(pendingRunId ?? '');
    React.useEffect(() => {
        if (!params.project || hasUnsettledAdmission) return;
        const project = params.project;
        setPending(current => current && !current.placementRecovered
            && !sameStrictJsonValue(current.project, project, { omitUndefinedObjectMembers: true })
            ? { ...current, project } : current);
    }, [hasUnsettledAdmission, params.project]);
    // The review of an unknown outcome is the request this selection already sent. A new selection
    // resets the id, so it never shows another selection's request; Try again keeps this one.
    const retainedRequest = runNow.retainedRequest?.input.runId === pendingRunId
        ? runNow.retainedRequest : null;
    const repositoryCheckout = React.useMemo(() => pending?.entry.source.kind === 'repo'
        ? readRepositoryWorkflowCheckout(pending.entry.source.workflow, pending.entry.repositoryBranch, pending.project) : null, [pending?.entry, pending?.project]);
    const modalProps = React.useMemo(() => pending === null ? null : {
        // The composer asks only for person inputs; host-bound ones keep their defaults in the submission.
        inputs: pending.reviewedInputs,
        definition: retainedRequest?.reviewedDefinition ?? pending.entry.definition,
        sourceArtifactId: readWorkflowSourceDefinitionId(pending.entry.source),
        repositoryCheckout,
        optionsConsumer: pending.entry.source.kind === 'catalog' ? { kind: 'workflow', workflow: pending.entry.source.workflow }
            : pending.entry.source.kind === 'saved' ? { kind: 'workflow', workflow: pending.entry.source.definitionId } : undefined,
        values: pending.values,
        onChangeValues: changeValues,
        rawTextValues: pending.rawTextValues,
        onChangeRawTextValues: changeRawTextValues,
        roleOverrides: pending.roleOverrides,
        onChangeRoleOverrides: changeRoleOverrides,
        visibleTeamId: pending.visibleTeamId,
        onChangeVisibleTeamId: changeVisibleTeamId,
        workflowName: pending.entry.title,
        testRun: pending.testRun,
        privateTestStep: pending.entry.source.kind === 'inline' && pending.entry.source.testStep !== undefined,
        testStep: pending.testStep,
        preview: pending.entry.description,
        machineId: pending.project?.machineId,
        directory: pending.project?.directory,
        serverId: pending.lifetime.scope.serverId,
        originSession: pending.originSession ? { serverId: pending.originSession.serverId ?? pending.lifetime.scope.serverId,
            sessionId: pending.originSession.sessionId } : undefined,
        onRun: (inputs: Readonly<Record<string, JsonValue>> | undefined, roleOverrides?: readonly RoleOverrideV1[], visibleTeamId?: string,
            _directory?: string, testSelection?: WorkflowTestSelectionRequestV1,
            resolvedTestStep?: Parameters<WorkflowRunComposerModalProps['onRun']>[5],
            workflowStartFormDisclosure?: WorkflowRunNowRequest['workflowStartFormDisclosure'],
            settings?: WorkflowRunNowRequest['settings']) => {
            const selected = pendingRef.current;
            if (selected) void admit(selected, inputs, roleOverrides, visibleTeamId, testSelection, resolvedTestStep, workflowStartFormDisclosure, settings);
        },
        onCancel: cancel,
        retainedRequest,
        pending: runNow.isPending(pendingRunId ?? ''),
        pendingApproval: runNow.pendingApproval,
        pendingStop: runNow.pendingStop,
        pendingComputer: runNow.pendingComputer,
        reconciling: runNow.stateFor(pendingRunId ?? '') === 'reconciling',
        startProblem: runNow.refusal,
        ...(pending.entry.source.kind !== 'repo'
            && (pending.placementRecovered || runNow.refusal?.startRecovery === 'choose_own_machine') ? {
            startPlacement: {
                target: retainedRequest?.project ?? pending.project, machineName: null, accountLifetime: pending.lifetime,
                testID: 'workflow-start-where-chip', testIDPrefix: 'workflow-start-where',
                ...(hasUnsettledAdmission || params.project === null ? {} : { onChange: changeReviewedPlacement }),
            },
        } : {}),
        startDisabled: params.project === null,
    } satisfies WorkflowRunComposerModalProps, [admit, cancel, changeRawTextValues, changeReviewedPlacement, changeRoleOverrides, changeVisibleTeamId, changeValues, hasUnsettledAdmission, params.project, pending, pendingRunId, repositoryCheckout, retainedRequest, runNow]);
    React.useEffect(() => pending?.lifetime.onRetire(cancel).dispose, [cancel, pending?.lifetime]);
    return { start, startStep, composerProps: modalProps };
}

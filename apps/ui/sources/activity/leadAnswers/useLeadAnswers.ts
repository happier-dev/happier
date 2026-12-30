import { useEffect, useMemo, useRef, useState } from 'react';

import { isActionExecuteFailure, readActionErrorCodeV1, type ActionExecuteFailure } from '@happier-dev/protocol/actions/actionExecutionResult';
import { readActionFailureEnvelope } from '@happier-dev/protocol/actions/executor/actionFailureEnvelope';
import { buildBackendTargetKeyV2 } from '@happier-dev/protocol/backends/targets/backendTargetRefV2';
import { SESSION_USER_ACTION_ANSWER_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { toApprovalProfileContentV1 } from '@happier-dev/protocol/actions/approvalProfileArtifactV1';
import type { ApprovalProfileV1 } from '@happier-dev/protocol/actions/approvalProfiles';
import { AutomationTriggerIdSchema } from '@happier-dev/protocol/automations/automationTriggerIdentity';
import { ProjectsListOutputV1Schema } from '@happier-dev/protocol/projects/projectListProjectionV1';
import { readAgentQuestionAnswerRefusalV1 } from '@happier-dev/protocol/sessions/permissions/questionV1';
import { resolveWorkflowStepSelectionV1 } from '@happier-dev/protocol/workflows/workflowStepSelectionV1';
import { getWorkflowStarterExamplesV1 } from '@happier-dev/protocol/workflows/builtins/examples';
import { walkWorkflowBlocks, type WorkflowDefinitionV1 } from '@happier-dev/protocol/workflows/workflowV1';
import { resolveWorkspacePathBasenameV1 } from '@happier-dev/protocol/workspaces/workspaceRefResolutionV1';
import type { WorkflowTriggerSetV1 } from '@happier-dev/protocol/workflows/triggers/workflowTriggerActionsV1';

import { useMountedActionExecution } from '@/components/approvals/useMountedActionExecution';
import { useRoleEnginePresentation } from '@/components/roles/catalog/useRoleEnginePresentation';
import { storage, useStorage } from '@/sync/domains/state/storage';
import { createWorkflowDefinition, getWorkflowDefinition, listWorkflowDefinitions } from '@/sync/domains/workflows/workflowDefinitionActions';
import { WorkflowActionError } from '@/sync/domains/workflows/workflowActionError';
import { addWorkflowTrigger, listWorkflowTriggerSets, updateWorkflowTrigger } from '@/sync/domains/workflows/workflowTriggerActions';
import { executeUiApprovalProfileChange, readBoundApprovalProfile } from '@/sync/engine/settings/approvalProfileCatalog';
import { readCurrentProjectAccountRows } from '@/sync/domains/workspaces/projectAccountRows';
import { readProjectTitle } from '@/sync/domains/workspaces/projectGroupDisplay';
import { captureLazyActionAccountContext, type LazyActionAccountContext } from '@/sync/ops/actions/actionAccountContext';
import { t } from '@/text';

import type { LeadAnswerKind, LeadAnswerProject, LeadAnswerRule, LeadAnswerSave, UseLeadAnswers } from './leadAnswerTypes';
import { editLeadAnswerProfile, previewLeadAnswer, readLeadAnswerDecision } from './previewLeadAnswer';

const starter = getWorkflowStarterExamplesV1().find(example => example.key === 'triage-session-questions');
const handlerStepId = starter?.definition.blocks.find(block => block.kind === 'step' && block.execution?.roleId)?.id;
const suggested: LeadAnswerRule = { kinds: ['wording', 'pictures'], projectIds: [] };
const saved: LeadAnswerSave = { kind: 'saved' };

function initialProfile(): ApprovalProfileV1 {
    return {
        id: 'lead-answers',
        name: t('workflows.examples.triageSessionQuestions.title'),
        actions: {
            [SESSION_USER_ACTION_ANSWER_ACTION_ID_V1]: {
                sessionAttention: { allowedAttentionKinds: ['decision'], allowDanger: false },
            },
        },
    };
}

function failureForCode(errorCode: ActionExecuteFailure['errorCode']): ActionExecuteFailure {
    return { ok: false, errorCode, error: errorCode };
}

function refusal(code: ActionExecuteFailure['errorCode']): never {
    throw failureForCode(code);
}

function readLeadFailure(error: unknown): ActionExecuteFailure {
    if (error instanceof WorkflowActionError && error.actionFailure) return error.actionFailure;
    if (isActionExecuteFailure(error)) return error;
    const failure = failureForCode(readActionErrorCodeV1(error) ?? 'source_unavailable');
    return readActionFailureEnvelope({
        ...(error && typeof error === 'object' ? error : {}),
        ...failure,
        ...(error instanceof WorkflowActionError ? { details: error.rawDetails } : {}),
    }) ?? failure;
}

type LeadSource = Readonly<{
    definitionId: string;
    definitionExists: boolean;
    /** The Agent the rule's own step fixes. */
    agentTargetKey: string | null;
    triggerId: ReturnType<typeof AutomationTriggerIdSchema.parse>;
    set: WorkflowTriggerSetV1 | undefined;
    profile: ApprovalProfileV1;
    profileRevision?: Awaited<ReturnType<typeof readBoundApprovalProfile>>['revision'];
    projects: readonly LeadAnswerProject[];
}>;

function readRule(profile: ApprovalProfileV1): LeadAnswerRule {
    const bounds = profile.actions?.[SESSION_USER_ACTION_ANSWER_ACTION_ID_V1]?.sessionAttention;
    return {
        kinds: bounds?.allowedQuestionKinds?.filter((questionKind): questionKind is LeadAnswerKind =>
            readAgentQuestionAnswerRefusalV1({ kind: 'user_action', questionKind, questionV1: { lasting: false } }) === undefined) ?? [],
        projectIds: bounds?.allowedProjectIds ?? [],
    };
}

function managedTrigger(source: LeadSource) {
    return source.set?.triggers.find(trigger => trigger.id === source.triggerId);
}

/** Null while a role runs the step: the asking Session's own choice for that role wins, so its Agent is known only from the answer. */
function readFixedAgent(definition: WorkflowDefinitionV1): string | null {
    const step = walkWorkflowBlocks(definition.blocks).find(block => block.id === handlerStepId);
    if (step?.kind !== 'step') return null;
    const { agentTarget } = resolveWorkflowStepSelectionV1({ defaults: definition.defaults, step: step.execution, purpose: 'authoring' }).selection;
    return agentTarget ? buildBackendTargetKeyV2(agentTarget) : null;
}

async function readLeadSource(account: LazyActionAccountContext, signal: AbortSignal,
    execute: ReturnType<typeof useMountedActionExecution>['execute']): Promise<LeadSource> {
    if (starter?.triggerSeed?.kind !== 'sessionLifecycle') return refusal('source_unavailable');
    const { accountLifetime, accountId } = account;
    // The admitted Home scopes storage; its address and discovered identity can change.
    const source = ['lead-answers', accountId, starter.key];
    const [definitionId, childId] = await Promise.all([
        account.allocateLibraryArtifactId(JSON.stringify([...source, 'workflow']), signal),
        account.allocateLibraryArtifactId(JSON.stringify([...source, 'trigger']), signal),
    ]);
    const triggerId = AutomationTriggerIdSchema.parse(childId);
    const options = { accountLifetime, signal };
    const [{ definitions }, sets, projectResult] = await Promise.all([
        listWorkflowDefinitions({ definitionId, ...options }),
        listWorkflowTriggerSets({ workflow: definitionId }, options),
        execute('projects.list', {}, { signal }),
    ]);
    const definition = definitions.find(row => row.definitionId === definitionId);
    if (definition?.contentStatus === 'unavailable') return refusal(definition.contentUnavailableReason);
    const set = sets.find(candidate => candidate.triggers.some(trigger => trigger.id === triggerId));
    if (set?.health === 'source_unavailable') return refusal(set.sourceUnavailableCode ?? 'source_unavailable');
    // A profile belongs to its whole trigger set. Only our own child can identify an existing binding.
    if (!set && sets.length > 0) return refusal('approval_context_unavailable');
    const profileId = set?.context?.approvalProfileId;
    if (set && !profileId) return refusal('approval_context_unavailable');
    const [bound, authored] = await Promise.all([
        profileId ? readBoundApprovalProfile(account, profileId, signal) : undefined,
        definition ? getWorkflowDefinition({ definitionId, ...options }) : undefined,
    ]);
    if (bound && !bound.profile) return refusal('not_found');
    if (!projectResult.ok) throw projectResult;
    const projects = new Map<string, LeadAnswerProject>();
    const projectRows = readCurrentProjectAccountRows(storage.getState());
    for (const row of ProjectsListOutputV1Schema.parse(projectResult.result).items) {
        const id = row.project.projectKey;
        if (!projects.has(id)) projects.set(id, { id, name: readProjectTitle(projectRows, row.project) ?? row.label ?? resolveWorkspacePathBasenameV1(row.rootPath) ?? row.rootPath });
    }
    return {
        definitionId, definitionExists: definition !== undefined, triggerId, set,
        agentTargetKey: readFixedAgent(authored?.definition ?? starter.definition),
        profile: bound?.profile ?? initialProfile(), profileRevision: bound?.revision, projects: [...projects.values()],
    };
}

async function setManagedTrigger(source: LeadSource, enabled: boolean, account: LazyActionAccountContext, signal: AbortSignal) {
    if (!source.set) return refusal('source_unavailable');
    const { set } = await updateWorkflowTrigger({
        automationId: source.set.automationId, triggerId: source.triggerId, expectedRevision: source.set.revision,
        patch: { enabled },
    }, { accountLifetime: account.accountLifetime, signal, previousSet: source.set });
    return { ...source, set };
}

type LeadAnswerMount = Readonly<{
    binding: NonNullable<ReturnType<typeof useMountedActionExecution>['binding']>;
    controller: AbortController;
}>;

type OpenLeadAnswers = Readonly<{
    mount: LeadAnswerMount;
    source: LeadSource;
}>;

type UnavailableLeadAnswers = Readonly<{
    mount: LeadAnswerMount;
    failure: ActionExecuteFailure;
}>;

export const useLeadAnswers: UseLeadAnswers = (source) => {
    const target = useStorage(state => source === undefined ? state.profileScope : source);
    const serverId = target?.serverId;
    const accountId = target?.accountId;
    const scope = useMemo(() => serverId && accountId ? { serverId, accountId } : null, [serverId, accountId]);
    const { binding, execute, ready, resolution } = useMountedActionExecution(scope);
    const mount = useRef<LeadAnswerMount | null>(null);
    const open = useRef<OpenLeadAnswers | null>(null);
    const operation = useRef<Readonly<{ mount: LeadAnswerMount; result: Promise<LeadAnswerSave> }> | null>(null);
    const [view, setView] = useState<OpenLeadAnswers | UnavailableLeadAnswers | null>(null);

    function publish(entry: OpenLeadAnswers | UnavailableLeadAnswers) {
        if (entry.mount.controller.signal.aborted) return;
        open.current = 'source' in entry ? entry : null;
        setView(entry);
    }

    async function refresh(mounted: LeadAnswerMount, account: LazyActionAccountContext) {
        try {
            const source = await readLeadSource(account, mounted.controller.signal, execute);
            publish({ mount: mounted, source });
        } catch (error) {
            publish({ mount: mounted, failure: readLeadFailure(error) });
        }
    }

    useEffect(() => {
        if (!ready || !binding) return;
        const controller = new AbortController();
        const { signal } = controller;
        const mounted = { binding, controller };
        mount.current = mounted;
        const { scope } = binding;
        void captureLazyActionAccountContext(scope.serverId, signal, undefined, scope)
            .then(async account => {
                try { await refresh(mounted, account); }
                finally { account.dispose(); }
            })
            .catch(error => publish({ mount: mounted, failure: readLeadFailure(error) }));
        return () => controller.abort();
    }, [binding, execute, ready]);

    const mounted = mount.current;
    const active = ready && mounted && mounted.binding === binding && !mounted.controller.signal.aborted ? mounted : null;
    const observation = active && view?.mount === active ? view : null;
    const current = observation && 'source' in observation ? observation.source : null;
    const scopeCause = resolution.kind === 'unavailable' ? resolution.reason ?? resolution.kind
        : resolution.kind === 'resolving' ? undefined
        : ready ? undefined : resolution.kind === 'bound' ? 'action_account_scope_changed' : resolution.kind;
    const unavailable = observation && 'failure' in observation ? observation.failure : scopeCause ? failureForCode(scopeCause) : undefined;
    const rule = current ? readRule(current.profile) : suggested;
    const child = current && managedTrigger(current);
    const activePreview: ReturnType<UseLeadAnswers>['activePreview'] = current?.set?.enabled && child?.enabled
        ? {
            // Either the child or its set can be re-enabled. Only explain asks after both recorded writes.
            since: Math.max(child.updatedAt, current.set.updatedAt ?? child.updatedAt),
            decide: subject => readLeadAnswerDecision(current.profile, subject),
        }
        : undefined;
    const presentEngine = useRoleEnginePresentation(serverId ?? null, { recorded: true });
    const agentName = current?.agentTargetKey ? presentEngine({ agentTargetKey: current.agentTargetKey }).label : null;

    function change(nextRule?: LeadAnswerRule): Promise<LeadAnswerSave> {
        const entry = open.current;
        if (!binding?.isCurrent() || !entry || entry.mount !== mount.current || entry.mount.binding !== binding
            || entry.mount.controller.signal.aborted || !ready) {
            return Promise.resolve({ kind: 'failed', failure: unavailable ?? failureForCode('action_account_scope_changed') });
        }
        const { mount: mounted, source } = entry;
        if (operation.current?.mount === mounted) return operation.current.result;
        const { scope } = binding;
        const { signal } = mounted.controller;
        const publishChange = (next: LeadSource) => publish({ mount: mounted, source: next });
        const result: Promise<LeadAnswerSave> = captureLazyActionAccountContext(scope.serverId, signal, undefined, scope)
            .then<LeadAnswerSave>(async account => {
                try {
                    const child = managedTrigger(source);
                    let working = source;
                    if (child && (nextRule || child.enabled)) {
                        working = await setManagedTrigger(working, false, account, signal);
                        publishChange(working);
                    }
                    if (!nextRule) return saved;
                    if (working.set && !working.profileRevision) return refusal('forbidden');
                    const profile = editLeadAnswerProfile(working.profile, nextRule);
                    const content = toApprovalProfileContentV1(profile);
                    const receipt = await executeUiApprovalProfileChange(account, working.profileRevision
                        ? { kind: 'update', id: profile.id, expectedRevision: working.profileRevision, profile: content }
                        : { kind: 'create', profile: content }, signal);
                    if (!receipt.ok) throw receipt;
                    const { id, revision } = receipt.result.profileChange;
                    working = { ...working, profile: { ...profile, id }, profileRevision: revision };
                    publishChange(working);
                    if (working.set) {
                        publishChange(await setManagedTrigger(working, true, account, signal));
                        return saved;
                    }
                    if (starter?.triggerSeed?.kind !== 'sessionLifecycle') return refusal('source_unavailable');
                    if (!working.definitionExists) {
                        await createWorkflowDefinition({ definitionId: working.definitionId, definition: starter.definition,
                            metadata: { title: profile.name }, accountLifetime: account.accountLifetime, signal });
                        working = { ...working, definitionExists: true };
                        publishChange(working);
                    }
                    const written = await addWorkflowTrigger({ workflow: working.definitionId, trigger: starter.triggerSeed,
                        approvalProfileId: id }, { newTriggerId: working.triggerId, accountLifetime: account.accountLifetime, signal });
                    publishChange({ ...working, set: written.set });
                    return saved;
                } catch (error) {
                    const failure = readLeadFailure(error);
                    if (failure.errorCode === 'currentness_conflict' && !signal.aborted) await refresh(mounted, account);
                    return { kind: 'failed', failure };
                } finally {
                    account.dispose();
                }
            })
            .catch<LeadAnswerSave>(error => ({ kind: 'failed', failure: readLeadFailure(error) }))
            .finally(() => { if (operation.current?.result === result) operation.current = null; });
        operation.current = { mount: mounted, result };
        return result;
    }

    return {
        status: current ? 'ready' : unavailable ? 'unavailable' : 'loading',
        failure: unavailable,
        triggerId: current?.triggerId,
        handler: agentName ? { name: agentName } : null,
        rule: activePreview ? rule : null,
        activePreview,
        projects: current?.projects ?? [],
        suggested: current?.profileRevision ? rule : suggested,
        preview: (candidate, row) => previewLeadAnswer(current?.profile ?? initialProfile(), candidate, row),
        save: change,
        turnOff: () => change(),
    };
};

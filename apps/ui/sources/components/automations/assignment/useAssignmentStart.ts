import { GITHUB_CONNECTED_ACCOUNT_SERVICE } from '@happier-dev/plugins-scm-github/connected-account-service';
import { ASSIGNMENT_FIX_RESPONDER_ROLE_ID_V1 } from '@happier-dev/protocol/workflows/builtins/examples';
import { WorkflowRoleOverridesV1Schema } from '@happier-dev/protocol/workflows/workflowRoleOverridesV1';
import { useCallback, useEffect, useRef, useState } from 'react';

import { readOrCreateAssignmentWorkflow } from '../editor/readOrCreateAssignmentWorkflow';
import { resolveAssignmentSourceFailure } from '../editor/resolveAssignmentSourceFailure';
import { formatAutomationSourceStatusWarning } from '../list/automationListFormatting';
import { loadAssignmentAutomation, useAssignmentAutomation } from '../editor/assignmentAutomationActions';
import { applyAssignmentStart, assignmentStartTriggerId, findAssignmentStartTrigger, type AssignmentStartInput, type AssignmentStartSource } from './assignmentStartActions';
import { readAssignmentSourcePresentation } from './assignmentStartSource';

import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { t, tLoose } from '@/text';
import { useMachinePresenceSummary } from '@/sync/domains/machines/reachability/useMachinePresenceSummary';
import { useServerMachineRemoved } from '@/sync/domains/machines/useServerMachineRemoved';
import { useActiveServerAccountScope, useAutomationDefinitionsById } from '@/sync/store/hooks';
import { subscribeHomeAccountChange } from '@/sync/runtime/orchestration/homeAccountChange';

type Workflow = Awaited<ReturnType<typeof readOrCreateAssignmentWorkflow>>;
type ApplyOptions = Parameters<typeof applyAssignmentStart>[0];
type Responder = Readonly<{ id: string; name: string; mark?: string }>;

type WorkflowRead =
    | Readonly<{ status: 'loading' }>
    | Readonly<{ status: 'ready'; workflow: Workflow }>
    | Readonly<{ status: 'failed'; failure: unknown }>;

type AssignmentStartState =
    | Readonly<{ status: 'loading' }>
    | Readonly<{ status: 'ready' }>
    | Readonly<{ status: 'failed'; failure: unknown; retry: () => void }>;

function useAssignmentWorkflow(accountLifetime: ServerAccountScopeLifetime, title: string) {
    const [read, setRead] = useState<Readonly<{ accountLifetime: ServerAccountScopeLifetime; value: WorkflowRead }>>();
    const request = useRef<() => void>(() => {});
    const retry = useCallback(() => request.current(), []);
    useEffect(() => {
        let pending: AbortController | undefined;
        const readWorkflow = () => {
            pending?.abort();
            const controller = new AbortController();
            pending = controller;
            const options = { accountLifetime, title, signal: controller.signal };
            void readOrCreateAssignmentWorkflow(options).then(workflow => {
                if (!controller.signal.aborted && accountLifetime.isCurrent()) {
                    setRead({ accountLifetime, value: { status: 'ready', workflow } });
                }
            }, failure => {
                if (!controller.signal.aborted && accountLifetime.isCurrent()) {
                    setRead({ accountLifetime, value: { status: 'failed', failure } });
                }
            });
        };
        request.current = readWorkflow;
        const stop = subscribeHomeAccountChange(event => {
            if (event.workflowDefinitionsAffect === true) readWorkflow();
        }, { serverIds: [accountLifetime.scope.serverId] });
        readWorkflow();
        return () => {
            stop();
            pending?.abort();
            request.current = () => {};
        };
    }, [accountLifetime, title]);
    const value: WorkflowRead = read?.accountLifetime === accountLifetime ? read.value : { status: 'loading' };
    return {
        value, retry,
        remember: (workflow: Workflow) => setRead({ accountLifetime, value: { status: 'ready', workflow } }),
    };
}

function readResponderId(overrides: ApplyOptions['roleOverrides']): string | null {
    return overrides.find(override => override.roleId === ASSIGNMENT_FIX_RESPONDER_ROLE_ID_V1)?.engine?.agentTargetKey ?? null;
}

function selectResponder(id: string | null, overrides: ApplyOptions['roleOverrides']) {
    const current = overrides.find(override => override.roleId === ASSIGNMENT_FIX_RESPONDER_ROLE_ID_V1);
    const { engine: _engine, ...role } = current ?? { roleId: ASSIGNMENT_FIX_RESPONDER_ROLE_ID_V1 };
    const next = overrides.filter(override => override !== current);
    const replacement = id === null
        ? Object.keys(role).length > 1 ? role : null
        // Model and Provider settings belong to the previous Agent's engine.
        : { ...role, engine: { agentTargetKey: id } };
    return WorkflowRoleOverridesV1Schema.safeParse(replacement ? [...next, replacement] : next).data ?? null;
}

function useSavedAssignmentProblem(accountLifetime: ServerAccountScopeLifetime, saved: ApplyOptions['set']) {
    const machineId = saved?.enabled ? saved.project?.machineId ?? null : null;
    const serverId = machineId ? accountLifetime.scope.serverId : null;
    const removed = useServerMachineRemoved(serverId, machineId);
    const presence = useMachinePresenceSummary(serverId, machineId, accountLifetime);
    const activeScope = useActiveServerAccountScope(accountLifetime.scope.serverId);
    const automationId = saved?.enabled && activeScope?.accountId === accountLifetime.scope.accountId
        ? saved.automationId : null;
    const catalog = useAutomationDefinitionsById(automationId ? [automationId] : []);
    if (!saved?.enabled) return null;

    if (removed) {
        return { kind: 'machine_unavailable' as const, sentence: t('session.collaboration.readiness.cause.machineRemoved') };
    }
    if (presence.presenceOnline === false && presence.reachability === 'unreachable') {
        return { kind: 'machine_offline' as const, sentence: t('workflows.triggers.row.sourceComputerOff', { machine: presence.name }) };
    }
    for (const trigger of saved.triggers) {
        if (trigger.kind !== 'pluginEvent' || !trigger.enabled
            || trigger.eventRef?.pluginId !== GITHUB_CONNECTED_ACCOUNT_SERVICE.pluginId) continue;
        // The catalog receives source-status updates independently of the saved trigger.
        const listed = catalog[saved.automationId]?.triggers.find(row => row.id === trigger.id && row.revision === trigger.revision);
        const status = listed?.kind === 'pluginEvent' ? listed.sourceStatus : trigger.sourceStatus;
        const kind = status?.code;
        if (kind !== 'credentialMissing' && kind !== 'credentialRevoked') continue;
        const sentence = formatAutomationSourceStatusWarning(status);
        if (!sentence) continue;
        const { remediation, remediationLabel } = resolveAssignmentSourceFailure({
            kind: 'connectedAccountRequired', account: tLoose('plugins.scmGithub.text.githubAccount'),
            remediation: { kind: 'selectAccount', service: GITHUB_CONNECTED_ACCOUNT_SERVICE },
        }, GITHUB_CONNECTED_ACCOUNT_SERVICE.pluginId);
        return { kind, sentence, remediation, remediationLabel };
    }
    return null;
}

export function useAssignmentStart({
    accountLifetime, workflowTitle, sources, computer, project, responders, defaultAtOnce,
    confirmWebhookSetup,
}: Readonly<{
    accountLifetime: ServerAccountScopeLifetime;
    workflowTitle: string;
    /** Ready once PRs & Issues' configured sources and this computer's eligible events have settled. */
    sources: readonly AssignmentStartSource[] | null;
    computer: Readonly<{ machineId: string; name: string }> | null;
    project: ApplyOptions['project'] | null;
    responders: readonly Responder[];
    defaultAtOnce: number | null;
    confirmWebhookSetup?: ApplyOptions['confirmWebhookSetup'];
}>) {
    const { value, retry: retryWorkflow, remember } = useAssignmentWorkflow(accountLifetime, workflowTitle);
    const workflow = value.status === 'ready' ? value.workflow : null;
    const automation = useAssignmentAutomation(workflow?.workflow ?? null, accountLifetime);
    const problem = useSavedAssignmentProblem(accountLifetime, automation.set);
    const selectedProject = automation.set?.project ?? project;
    const selectedComputer = computer && selectedProject && 'machineId' in selectedProject && computer.machineId === selectedProject.machineId ? computer : null;
    const saving = useRef<AbortController | null>(null);
    useEffect(() => () => saving.current?.abort(), [accountLifetime]);

    const state: AssignmentStartState = value.status === 'failed' ? { ...value, retry: retryWorkflow }
        : workflow && (automation.status === 'failed' || automation.unavailable)
            ? { status: 'failed', failure: automation.failure ?? automation.unavailable, retry: automation.retry }
            : value.status === 'ready' && (!workflow || automation.status === 'ready') && sources !== null
                ? { status: 'ready' }
                : { status: 'loading' };

    const apply = async (input: AssignmentStartInput) => {
        const refused = (failure: unknown): { kind: 'refused'; failure: unknown; sentence: string } =>
            ({ kind: 'refused', failure, sentence: t('errors.operationFailed') });
        if (state.status !== 'ready' || saving.current || !sources || !accountLifetime.isCurrent()) {
            return refused({ kind: 'assignmentUnavailable' });
        }
        let current = workflow;
        if (!input.on && !current) {
            const unchanged: { kind: 'saved'; set: null } = { kind: 'saved', set: null };
            return unchanged;
        }
        if (!selectedProject) return refused({ kind: 'projectUnavailable' });
        const controller = new AbortController();
        const signal = controller.signal;
        saving.current = controller;
        try {
            const previous = automation.readCurrent();
            if (previous.unavailable) return refused(previous.unavailable);
            const overrides = previous.set?.context?.roleOverrides ?? [];
            const changedResponder = input.on && input.responderId !== readResponderId(overrides);
            const requestedOverrides = !changedResponder ? overrides
                : input.responderId === null || responders.some(responder => responder.id === input.responderId)
                    ? selectResponder(input.responderId, overrides) : null;
            if (!requestedOverrides) return refused({ kind: 'responderUnavailable' });
            let set = previous.set;
            if (!current) {
                const options = { accountLifetime, title: workflowTitle, create: true, signal };
                current = await readOrCreateAssignmentWorkflow(options);
                if (!current || signal.aborted) return refused({ kind: 'assignmentUnavailable' });
                remember(current);
                const loaded = await loadAssignmentAutomation(current.workflow, { accountLifetime, signal });
                if (loaded.unavailable) return refused(loaded.unavailable);
                set = loaded.set;
            }
            const currentWorkflow = current.workflow;
            const result = await applyAssignmentStart({
                workflow: currentWorkflow, project: set?.project ?? selectedProject, set, input, sources,
                roleOverrides: requestedOverrides, accountLifetime, signal, confirmWebhookSetup,
            });
            if (result.kind === 'refused') return refused(result.failure);
            if (result.kind !== 'partly') return result;
            const sourceResults = sources.map(source => {
                const failure = result.failures.find(item => item.id === source.id)?.failure;
                const triggerId = assignmentStartTriggerId(currentWorkflow, source.id);
                return {
                    failed: failure !== undefined,
                    source: {
                        id: source.id,
                        on: findAssignmentStartTrigger(result.set, triggerId)?.enabled === true,
                        ...readAssignmentSourcePresentation(source, failure),
                    },
                };
            });
            return {
                ...result,
                sources: sourceResults.map(({ source }) => source),
                failures: sourceResults.flatMap(({ failed, source }) => failed && source.unavailable
                    ? [{ id: source.id, ...source.unavailable }] : []),
            };
        } catch (failure) {
            return refused(failure);
        } finally {
            if (saving.current === controller) saving.current = null;
        }
    };

    return {
        state, problem, workflowRoute: workflow?.workflowRoute ?? null,
        // The set stays enabled when its triggers are deleted in Workflows. Nothing starts by itself then.
        on: automation.set?.enabled === true
            && automation.set.triggers.some(trigger => trigger.kind === 'pluginEvent' && trigger.enabled),
        atOnce: automation.set ? automation.set.maxActiveRuns ?? null : defaultAtOnce,
        responderId: readResponderId(automation.set?.context?.roleOverrides ?? []),
        project: selectedProject, computer: selectedComputer, responders,
        sources: sources?.map(source => {
            const trigger = workflow ? findAssignmentStartTrigger(automation.set, assignmentStartTriggerId(workflow.workflow, source.id)) : null;
            return { id: source.id, sourceName: source.sourceName, place: source.place,
                ...readAssignmentSourcePresentation(source), checkout: source.checkout, on: trigger?.enabled === true,
                ...(trigger?.kind === 'pluginEvent' && trigger.defaultApprovalProfileId !== undefined
                    ? { defaultApprovalProfileId: trigger.defaultApprovalProfileId }
                    : {}) };
        }) ?? [],
        apply,
    };
}

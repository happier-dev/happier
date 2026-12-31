import * as React from 'react';
import type { WorkflowProjectTargetV1 } from '@happier-dev/protocol/workflows/workflowWorkspaceV1';
import { projectWorkflowRepositoryDefinitionV1 } from '@happier-dev/protocol/workflows/workflowDefinitionResolverV1';
import { isWorkflowRepositorySourceRefusalCodeV1, parseWorkflowDefinitionRefV1, workflowRepositoryFileNameV1 } from '@happier-dev/protocol/workflows/workflowDefinitionRefV1';

import { readWorkflowFlowChildren, WorkflowFlowChildUnreadableError } from '@/components/workflows/flow/readWorkflowFlowChildren';
import { describeRepositoryWorkflowSourceRefusal, resolveRepositoryWorkflowProblem } from '@/components/workflows/presentation/repositoryWorkflowPresentation';
import { useMountedRef } from '@/hooks/ui/useMountedRef';
import { useMachinePresenceSummary } from '@/sync/domains/machines/reachability/useMachinePresenceSummary';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { WorkflowActionError } from '@/sync/domains/workflows/workflowActionError';
import type { WorkflowActionOperation } from '@/sync/domains/workflows/callWorkflowAction';
import { getWorkflowDefinition, listWorkflowDefinitions } from '@/sync/domains/workflows/workflowDefinitionActions';
import { getRepositoryWorkflow, updateRepositoryWorkflow, type RepositoryWorkflowDefinition } from '@/sync/domains/workflows/workflowRepositoryActions';
import { isMachineUnreachableFailureCode } from '@/sync/ops/actions/resolveActionExecutionFailureMessage';
import { t } from '@/text';
import { joinList } from '@/utils/text/joinList';

import { showRepositoryWorkflowFileReview } from './RepositoryScheduleConsentNotice';

export type RepositoryWorkflowFile = Pick<RepositoryWorkflowDefinition, 'workflow' | 'path' | 'digest' | 'yaml' | 'consent' | 'document'>;

export type RepositoryWorkflowApproval =
    | Readonly<{ state: 'approved' }>
    /** Exactly the files that wait for this person's yes: the one that starts and those it calls. */
    | Readonly<{ state: 'waiting'; files: readonly RepositoryWorkflowFile[] }>
    | Readonly<{ state: 'unreadable'; message: string }>;

/** Which file waits, and why. */
export function describeWaitingRepositoryFiles(files: readonly Pick<RepositoryWorkflowFile, 'path' | 'consent'>[]): string {
    const names = files.map(file => workflowRepositoryFileNameV1(file.path));
    if (names.length !== 1) return t('workflows.destination.repository.waitingSeveral', { files: joinList(names) });
    return t(files[0]!.consent === 'changed_since_approved' ? 'workflows.destination.repository.waitingChanged'
        : 'workflows.destination.repository.waitingUnapproved', { file: names[0]! });
}

function describeUnreadable(error: unknown, workflow: string | null, machine: string | null): string {
    const code = error instanceof WorkflowActionError ? error.rawCode : null;
    if (isMachineUnreachableFailureCode(code)) return t('workflows.triggers.row.sourceComputerOff', { machine });
    const ref = workflow === null ? null : parseWorkflowDefinitionRefV1(workflow);
    if (ref?.kind === 'repo' && code !== 'approval_required' && isWorkflowRepositorySourceRefusalCodeV1(code)) {
        return describeRepositoryWorkflowSourceRefusal(code, workflowRepositoryFileNameV1(ref.path));
    }
    if (error instanceof WorkflowFlowChildUnreadableError) return t('workflows.problem.calledWorkflowUnreadable', { step: error.stepName });
    const { title, message } = resolveRepositoryWorkflowProblem(error);
    return message ?? title;
}

async function readRepositoryWorkflowApproval({ project, workflow, held, machineName, ...operation }: WorkflowActionOperation & Readonly<{
    project: WorkflowProjectTargetV1;
    workflow: string;
    held?: RepositoryWorkflowFile;
    machineName: string | null;
    accountLifetime: ServerAccountScopeLifetime;
}>): Promise<RepositoryWorkflowApproval> {
    const files = new Map<string, RepositoryWorkflowFile>();
    let refused: string | null = null;
    const read = async (ref: string) => {
        try {
            const file = await getRepositoryWorkflow({ ...operation, project, workflow: ref });
            files.set(ref, file);
            return file;
        } catch (error) {
            refused ??= ref;
            throw error;
        }
    };
    try {
        const start = held ?? await read(workflow);
        files.set(workflow, start);
        await readWorkflowFlowChildren(start.document.definition, {
            signal: operation.signal,
            readArtifact: (definitionId, signal) => getWorkflowDefinition({ ...operation, definitionId, signal }),
            readPluginWorkflows: async ref => (await listWorkflowDefinitions({ ...operation, workflow: ref })).pluginWorkflows ?? [],
            readRepository: async ref => projectWorkflowRepositoryDefinitionV1(await read(ref)),
        });
    } catch (error) {
        return { state: 'unreadable', message: describeUnreadable(error, refused, machineName) };
    }
    const waiting = [...files.values()].filter(file => file.consent !== 'trusted');
    return waiting.length === 0 ? { state: 'approved' } : { state: 'waiting', files: waiting };
}

/**
 * Whether a repository file and every file it calls may start by themselves, and the review that takes the yes for
 * those that may not. The Run a schedule could not start and the file's editor both read it here.
 */
export function useRepositoryWorkflowApproval({ project, workflow, held, accountLifetime, onApproved }: Readonly<{
    project: WorkflowProjectTargetV1 | null;
    /** Nothing is read until there is a file. */
    workflow: string | null;
    /** The file as the caller already holds it, instead of a second read of it. */
    held?: RepositoryWorkflowFile;
    accountLifetime: ServerAccountScopeLifetime | null;
    onApproved?: (approved: readonly Pick<RepositoryWorkflowDefinition, 'workflow' | 'digest' | 'consent'>[]) => void;
}>) {
    const mounted = useMountedRef();
    const presence = useMachinePresenceSummary(accountLifetime?.scope.serverId, workflow === null ? null : project?.machineId, accountLifetime);
    const offline = presence.reachability === 'unreachable';
    const machineName = React.useRef(presence.name);
    machineName.current = presence.name;
    const address = project === null || workflow === null ? null : JSON.stringify([project.machineId, project.directory, workflow]);
    const currentAddress = React.useRef(address);
    currentAddress.current = address;
    const [attempt, retry] = React.useReducer((value: number) => value + 1, 0);
    const [reviewing, setReviewing] = React.useState(false);
    const [read, setRead] = React.useState<Readonly<{ address: string; attempt: number; approval: RepositoryWorkflowApproval }> | null>(null);
    React.useEffect(() => {
        if (address === null || project === null || workflow === null || offline || !accountLifetime?.isCurrent()) return;
        const controller = new AbortController();
        const retirement = accountLifetime.onRetire(() => controller.abort());
        void readRepositoryWorkflowApproval({ project, workflow, held, accountLifetime, signal: controller.signal,
            machineName: machineName.current }).then(approval => {
            if (!controller.signal.aborted) setRead({ address, attempt, approval });
        });
        return () => { controller.abort(); retirement.dispose(); };
    }, [accountLifetime, address, attempt, held, offline, project, workflow]);

    /** Reads the files again and shows the ones that wait; the yes is for exactly those contents. */
    const review = async () => {
        if (address === null || project === null || workflow === null || reviewing || !accountLifetime?.isCurrent()) return;
        const isCurrent = () => mounted.current && accountLifetime.isCurrent() && currentAddress.current === address;
        setReviewing(true);
        const approval = await readRepositoryWorkflowApproval({ project, workflow, accountLifetime, machineName: machineName.current });
        if (mounted.current) setReviewing(false);
        if (!isCurrent()) return;
        setRead({ address, attempt, approval });
        if (approval.state !== 'waiting') return;
        const { files } = approval;
        showRepositoryWorkflowFileReview({ files, accountLifetime, onApprove: async () => {
            const approved: Awaited<ReturnType<typeof updateRepositoryWorkflow>>[] = [];
            try {
                for (const file of files) {
                    // Saving a file unchanged writes nothing: it approves these contents, or refuses when they changed since.
                    approved.push(await updateRepositoryWorkflow({ project, workflow: file.workflow, accountLifetime,
                        expectedHash: file.digest, content: { yaml: file.yaml } }));
                }
            } finally {
                if (approved.length > 0 && isCurrent()) {
                    const waiting = files.slice(approved.length);
                    setRead({ address, attempt, approval: waiting.length === 0 ? { state: 'approved' } : { state: 'waiting', files: waiting } });
                    onApproved?.(approved);
                }
            }
        } });
    };
    const settled = read !== null && read.address === address ? read : null;
    return {
        /** `null` until the files are read. */
        approval: address === null ? null
            : offline ? { state: 'unreadable' as const, message: t('workflows.triggers.row.sourceComputerOff', { machine: presence.name }) }
            : settled?.approval ?? null,
        /** An offline computer is read again when it is back; there is nothing to press. */
        offline,
        busy: reviewing || (address !== null && !offline && settled?.attempt !== attempt),
        review: () => { void review(); },
        retry,
    };
}

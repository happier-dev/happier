import { ActionApprovalRequestCreatedResultAnswerSchema } from '@happier-dev/protocol/actions/actionApprovalRequestCreatedResultV1';
import type { Message, ToolCall } from '@happier-dev/session-core/messages';
import { ActionOperationCompletionOutputV1Schema } from '@happier-dev/protocol/actions/actionCompletion';
import { ActionOperationSnapshotV1Schema } from '@happier-dev/protocol/actions/operations/v1';
import { WaitActionResultV1Schema } from '@happier-dev/protocol/actions/specs/wait';
import { ScmPullRequestOpenOrReuseResponseSchema } from '@happier-dev/protocol/scm/pullRequests';
import { DeploymentReceiptAcceptedResultV1Schema } from '@happier-dev/protocol/deployments/deploymentReceiptResultV1';
import { isDeploymentActionIdV1 } from '@happier-dev/protocol/deployments/deploymentActionIdsV1';
import type { OperationsRunProducedResults } from '@/sync/domains/workflows/operationsRunOutcome';
import { actionOperationAddressKey, type QualifiedActionOperation } from '@/sync/domains/actionOperations/qualifiedActionOperation';
import { isRecord, readHappierActionCallId, readHappierActionCallInput, readHappierActionToolResultCandidates } from './happierActionToolResult';

type ExtractedToolOperation = Readonly<{
    explicitServerId: string | null;
    snapshot: QualifiedActionOperation['snapshot'];
}>;

type ExtractedToolReceipt = Readonly<{
    environmentId: string;
    deploymentId: string;
    state: OperationsRunProducedResults['receipts'][number]['state'];
}>;

type CachedToolExtraction = Readonly<{
    state: ToolCall['state'];
    name: string;
    input: unknown;
    result: unknown;
    explicitServerId: string | null;
    approvals: readonly OperationsRunProducedResults['approvals'][number]['request'][];
    pullRequests: readonly OperationsRunProducedResults['pullRequests'][number][];
    receipts: readonly ExtractedToolReceipt[];
    pendingOperations: readonly OperationsRunProducedResults['pendingOperations'][number][];
    operations: readonly ExtractedToolOperation[];
}>;

const EMPTY_TOOL_EXTRACTION_ITEMS = {
    approvals: [] as readonly OperationsRunProducedResults['approvals'][number]['request'][],
    pullRequests: [] as readonly OperationsRunProducedResults['pullRequests'][number][],
    receipts: [] as readonly ExtractedToolReceipt[],
    pendingOperations: [] as readonly OperationsRunProducedResults['pendingOperations'][number][],
    operations: [] as readonly ExtractedToolOperation[],
} as const;

const toolExtractionCache = new WeakMap<ToolCall, CachedToolExtraction>();

function extractCompletedToolCallResults(tool: ToolCall): CachedToolExtraction {
    const cached = toolExtractionCache.get(tool);
    if (
        cached
        && cached.state === tool.state
        && cached.name === tool.name
        && cached.input === tool.input
        && cached.result === tool.result
    ) {
        return cached;
    }

    const actionId = readHappierActionCallId(tool.name, tool.input);
    if (!actionId) {
        const empty: CachedToolExtraction = {
            state: tool.state,
            name: tool.name,
            input: tool.input,
            result: tool.result,
            explicitServerId: null,
            ...EMPTY_TOOL_EXTRACTION_ITEMS,
        };
        toolExtractionCache.set(tool, empty);
        return empty;
    }

    const input = readHappierActionCallInput(tool.name, tool.input);
    const explicitServerId = isRecord(input) && typeof input.serverId === 'string' && input.serverId.trim()
        ? input.serverId
        : null;

    let approvals: OperationsRunProducedResults['approvals'][number]['request'][] | null = null;
    let pullRequests: OperationsRunProducedResults['pullRequests'][number][] | null = null;
    let receipts: ExtractedToolReceipt[] | null = null;
    let pendingOperations: OperationsRunProducedResults['pendingOperations'][number][] | null = null;
    let operations: ExtractedToolOperation[] | null = null;

    const isPrAction = actionId === 'scm.pullRequest.openOrReuse';
    const isDeploymentAction = isDeploymentActionIdV1(actionId);
    const isWaitAction = actionId === 'wait';

    for (const candidate of readHappierActionToolResultCandidates(tool.result, tool.input)) {
        const unwrapped = isRecord(candidate) && candidate.ok === true ? candidate.result : undefined;
        for (let pass = 0; pass < 2; pass += 1) {
            const value = pass === 0 ? candidate : unwrapped;
            if (!isRecord(value)) continue;

            if (value.kind === 'approval_request_created' && typeof value.artifactId === 'string') {
                const approval = ActionApprovalRequestCreatedResultAnswerSchema.safeParse(value);
                if (approval.success) {
                    (approvals ??= []).push(approval.data);
                }
            }
            if (isPrAction && value.success === true && isRecord(value.pullRequest)) {
                const parsed = ScmPullRequestOpenOrReuseResponseSchema.safeParse(value);
                if (parsed.success && parsed.data.success && parsed.data.pullRequest) {
                    (pullRequests ??= []).push(parsed.data.pullRequest);
                }
            }
            if (isDeploymentAction && (typeof value.deploymentId === 'string' || isRecord(value.operation))) {
                const parsed = DeploymentReceiptAcceptedResultV1Schema.safeParse(value);
                if (parsed.success && 'deploymentId' in parsed.data) {
                    (receipts ??= []).push({
                        environmentId: parsed.data.environmentId,
                        deploymentId: parsed.data.deploymentId,
                        state: parsed.data.state,
                    });
                } else if (parsed.success && 'operation' in parsed.data && parsed.data.operation) {
                    (pendingOperations ??= []).push(parsed.data.operation);
                }
            }
            if (isRecord(value.operation)) {
                const completion = ActionOperationCompletionOutputV1Schema.safeParse(value);
                if (completion.success) {
                    const snapshot = completion.data.operation;
                    const ref = snapshot.domainRef;
                    (operations ??= []).push({
                        explicitServerId: ref && 'serverId' in ref ? ref.serverId : null,
                        snapshot,
                    });
                }
            }
            if (
                isWaitAction
                && value.disposition === 'matched'
                && isRecord(value.target)
                && value.target.kind === 'action_operation'
            ) {
                const wait = WaitActionResultV1Schema.safeParse(value);
                if (!wait.success || wait.data.disposition !== 'matched' || wait.data.target.kind !== 'action_operation') continue;
                const snapshot = ActionOperationSnapshotV1Schema.safeParse(wait.data.snapshot);
                if (
                    snapshot.success
                    && snapshot.data.operationId === wait.data.target.operationId
                    && snapshot.data.scope.machineId === wait.data.target.machineId
                ) {
                    (operations ??= []).push({
                        explicitServerId: wait.data.target.serverId,
                        snapshot: snapshot.data,
                    });
                }
            }
        }
    }

    const extracted: CachedToolExtraction = {
        state: tool.state,
        name: tool.name,
        input: tool.input,
        result: tool.result,
        explicitServerId,
        approvals: approvals ?? EMPTY_TOOL_EXTRACTION_ITEMS.approvals,
        pullRequests: pullRequests ?? EMPTY_TOOL_EXTRACTION_ITEMS.pullRequests,
        receipts: receipts ?? EMPTY_TOOL_EXTRACTION_ITEMS.receipts,
        pendingOperations: pendingOperations ?? EMPTY_TOOL_EXTRACTION_ITEMS.pendingOperations,
        operations: operations ?? EMPTY_TOOL_EXTRACTION_ITEMS.operations,
    };
    toolExtractionCache.set(tool, extracted);
    return extracted;
}

/** The loaded, addressed transcript is evidence of produced handles, never an authority on recovery.
 * Reuse the Action envelope reader and output schemas; prose and compose-only PR responses name none. */
export function readTranscriptOperationsProducedResults(messages: readonly Message[], sessionServerId: string): OperationsRunProducedResults {
    const pullRequests = new Map<string, OperationsRunProducedResults['pullRequests'][number]>();
    const approvals = new Map<string, OperationsRunProducedResults['approvals'][number]>();
    const operations = new Map<string, QualifiedActionOperation>();
    const pendingOperations = new Map<string, OperationsRunProducedResults['pendingOperations'][number]>();
    const receipts = new Map<string, OperationsRunProducedResults['receipts'][number]>();
    const putOperation = (operation: QualifiedActionOperation) => {
        const key = actionOperationAddressKey({ serverId: operation.serverId, operationId: operation.snapshot.operationId });
        const previous = operations.get(key);
        if (!previous || previous.snapshot.revision < operation.snapshot.revision) operations.set(key, operation);
        pendingOperations.delete(key);
    };
    const readTool = (tool: ToolCall) => {
        if (tool.state !== 'completed') return;
        const extracted = extractCompletedToolCallResults(tool);
        if (
            extracted.approvals.length === 0
            && extracted.pullRequests.length === 0
            && extracted.receipts.length === 0
            && extracted.pendingOperations.length === 0
            && extracted.operations.length === 0
        ) {
            return;
        }
        const serverId = extracted.explicitServerId ?? sessionServerId;
        for (let i = 0; i < extracted.approvals.length; i += 1) {
            const request = extracted.approvals[i]!;
            approvals.set(JSON.stringify([serverId, request.artifactId]), { serverId, request });
        }
        for (let i = 0; i < extracted.pullRequests.length; i += 1) {
            const pr = extracted.pullRequests[i]!;
            pullRequests.set(pr.url, pr);
        }
        for (let i = 0; i < extracted.receipts.length; i += 1) {
            const receipt = extracted.receipts[i]!;
            receipts.set(JSON.stringify([serverId, receipt.environmentId, receipt.deploymentId]), {
                serverId,
                environmentId: receipt.environmentId,
                deploymentId: receipt.deploymentId,
                state: receipt.state,
            });
        }
        for (let i = 0; i < extracted.pendingOperations.length; i += 1) {
            const operation = extracted.pendingOperations[i]!;
            const key = actionOperationAddressKey(operation);
            if (!operations.has(key)) pendingOperations.set(key, operation);
        }
        for (let i = 0; i < extracted.operations.length; i += 1) {
            const op = extracted.operations[i]!;
            putOperation({ serverId: op.explicitServerId ?? serverId, snapshot: op.snapshot });
        }
    };
    const visit = (message: Message) => {
        if (message.kind !== 'tool-call') return;
        readTool(message.tool);
        for (const child of message.children) visit(child);
    };
    for (const message of messages) visit(message);
    return { pullRequests: [...pullRequests.values()], approvals: [...approvals.values()],
        operations: [...operations.values()], pendingOperations: [...pendingOperations.values()], receipts: [...receipts.values()] };
}

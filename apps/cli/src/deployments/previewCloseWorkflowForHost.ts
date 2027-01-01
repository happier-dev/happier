import { ActionApprovalRequestCreatedResultAnswerSchema } from '@happier-dev/protocol/actions/actionApprovalRequestCreatedResultV1';
import { ActionExecuteFailureSchema, createActionExecuteFailureError } from '@happier-dev/protocol/actions/actionExecutionResult';
import type { DeploymentEnvironmentHeaderV1, WorkflowDefinitionV1 } from '@happier-dev/protocol';
import type { DeploymentEnvironmentDetailV1 } from '@happier-dev/deployments/contracts/v1';
import type { WorkflowInvocationListResultV1Schema } from '@happier-dev/protocol/workflows/actionsV1';
import type { z } from 'zod/mini';
import { createHash } from 'node:crypto';
import { DEPLOYMENT_DEPLOY_ACTION_ID_V1 } from '@happier-dev/protocol/deployments/deploymentActionIdsV1';
import { WorkflowDefinitionV1Schema } from '@happier-dev/protocol/workflows/workflowV1';
import { readDeploymentManagedPreviewRuntimeV1 } from '@happier-dev/protocol/deployments/deploymentPreviewProvenanceV1';
import { normalizeStrictJsonValue } from '@happier-dev/protocol/json/strictJsonValue';
import { isRecord } from '@happier-dev/protocol/inputs/inputRecords';
import { readWorkflowDataCreationResult } from './targets/workflowDataCreationResult';
import { DeploymentDeployActionInputV1Schema, DeploymentReceiptResultV1Schema,
    type DeploymentPreviewCleanupV1 } from '@happier-dev/protocol/deployments/deploymentActionsV1';
import { mapWithConcurrency } from '@/utils/async/mapWithConcurrency';
import { requireOpenedDeploymentEnvironmentForHost } from './readEnvironmentForHost';

export type PreviewCloseWorkflowHost = Readonly<{
    readEnvironments(): Promise<readonly DeploymentEnvironmentHeaderV1[]>;
    readCompanions?(environmentId: string): Promise<readonly DeploymentEnvironmentHeaderV1[]>;
    /** Null when the Environment's own content does not name this pull request. */
    readEnvironment(environmentId: string): Promise<DeploymentEnvironmentDetailV1 | null>;
    readInvocations(input: Readonly<{ runId: string; cursor?: string }>): Promise<z.infer<typeof WorkflowInvocationListResultV1Schema>>;
    /** What the last start of this preview's own database recorded for its removal. */
    readDatabaseCleanup?(environment: DeploymentEnvironmentHeaderV1): Promise<DeploymentPreviewCleanupV1 | undefined>;
}>;

/** PR close consumes the existing authenticated Workflow captures and teardown Actions. */
export async function readPreviewCloseWorkflowForHost(host: PreviewCloseWorkflowHost): Promise<WorkflowDefinitionV1 | null> {
    const blocks: WorkflowDefinitionV1['blocks'][number][] = [];
    const literal = (value: unknown) => ({ kind: 'literal' as const, value: normalizeStrictJsonValue(value) });
    const result = (blockId: string, ...path: (string | number)[]) => ({
        kind: 'result' as const, producer: { blockId, scope: { kind: 'current' as const } }, path,
    });
    const key = (...parts: string[]) => createHash('sha256').update(JSON.stringify(parts)).digest('hex');
    const candidates: DeploymentEnvironmentHeaderV1[] = [];
    const previews = await host.readEnvironments();
    const companionLists = host.readCompanions
        ? await mapWithConcurrency(previews, 6, preview => host.readCompanions!(preview.id))
        : previews.map(() => [] as readonly DeploymentEnvironmentHeaderV1[]);
    for (const [index, preview] of previews.entries()) {
        // The app may still use the companion's native network.
        if (preview.deletedAtMs === undefined) candidates.push(preview);
        // Relation lookup keeps failed or partially provisioned companions reachable on close.
        candidates.push(...(companionLists[index] ?? []));
    }
    type InvocationDetail = NonNullable<Awaited<ReturnType<PreviewCloseWorkflowHost['readInvocations']>>['invocationDetails']>[number];
    const runInvocations = new Map<string, Promise<readonly InvocationDetail[]>>();
    const readRunInvocations = (runId: string) => {
        let inflight = runInvocations.get(runId);
        if (!inflight) {
            inflight = (async () => {
                const details: InvocationDetail[] = [];
                let cursor: string | undefined;
                do {
                    const page = await host.readInvocations({ runId, ...(cursor ? { cursor } : {}) });
                    if (page.invocationDetails?.length) details.push(...page.invocationDetails);
                    cursor = page.nextCursor ?? undefined;
                } while (cursor);
                return details;
            })();
            runInvocations.set(runId, inflight);
        }
        return inflight;
    };
    const candidateReads = (await mapWithConcurrency(candidates, 6, async candidate => {
        const detail = await host.readEnvironment(candidate.id);
        if (!detail) return null;
        const child = requireOpenedDeploymentEnvironmentForHost(detail);
        const header = child.environment;
        const runId = child.content.previewCreationRunId;
        let nativeCleanup: DeploymentPreviewCleanupV1 | undefined;
        const captures: { runId: string; invocationId: string; targetLinkId: string }[] = [];
        if (runId) {
            for (const invocation of await readRunInvocations(runId)) {
                const execution = invocation.progress.execution;
                const output = execution?.kind === 'action' ? execution.output : undefined;
                if (execution?.kind === 'action' && execution.actionId === DEPLOYMENT_DEPLOY_ACTION_ID_V1 && output !== undefined) {
                    if (invocation.index.runId !== runId) throw createActionExecuteFailureError({ ok: false, errorCode: 'target_mismatch', error: 'target_mismatch' });
                    const input = DeploymentDeployActionInputV1Schema.parse(execution.input);
                    if (input.serverId !== header.serverId || input.environmentId !== header.id
                        || input.targetLinkId !== header.runtimeTargetLinkId) continue;
                    // Settlement retains the approval request unless the Deploy captured preview cleanup.
                    if (invocation.index.lifecycle === 'waiting_for_approval'
                        || ActionApprovalRequestCreatedResultAnswerSchema.safeParse(output).success) continue;
                    // A failed Action provides no cleanup receipt. Independent data captures still need teardown.
                    if (invocation.index.lifecycle === 'failed' && ActionExecuteFailureSchema.safeParse(output).success) continue;
                    const result = DeploymentReceiptResultV1Schema.parse(output);
                    if (result.ok && 'state' in result && result.state === 'succeeded'
                        && result.environmentId === header.id && result.previewCleanup) nativeCleanup = result.previewCleanup;
                    continue;
                }
                if (!isRecord(output) || output.kind !== 'deployment_data_created') continue;
                const captured = readWorkflowDataCreationResult({ invocation }, { runId, invocationId: invocation.index.id });
                // The Run may contain other effects; choose only this child's captured DATA creation.
                if ((captured.input && captured.input.serverId !== header.serverId) || captured.link.environmentId !== header.id) continue;
                const row = child.targetLinks.find(row => row.targetLink.id === captured.link.targetLinkId);
                if (!row) {
                    throw createActionExecuteFailureError({ ok: false, errorCode: 'target_mismatch', error: 'target_mismatch' });
                }
                captures.push({ runId, invocationId: invocation.index.id, targetLinkId: row.targetLink.id });
            }
        }
        // A later push started the database when the first Run could not.
        if (!nativeCleanup && header.runtimeTargetLinkId && child.content.template?.data?.length)
            nativeCleanup = await host.readDatabaseCleanup?.(header);
        return { child, header, nativeCleanup, captures };
    })).filter(read => read !== null);
    // None of the listed Environments is this pull request's preview: remove nothing and say so in the failed Run.
    if (candidates.length && !candidateReads.length)
        throw createActionExecuteFailureError({ ok: false, errorCode: 'target_mismatch', error: 'target_mismatch' });
    for (const { child, header, nativeCleanup, captures } of candidateReads) {
        const teardownIds: string[] = [];
        const runtime = child.targetLinks.find(row => row.targetLink.id === header.runtimeTargetLinkId)?.targetLink;
        const hosted = runtime && readDeploymentManagedPreviewRuntimeV1(runtime) === 'vercel';
        const addRuntimeClose = () => {
            const id = `runtime-close-${blocks.length}`;
            blocks.push({ kind: 'action', id, actionId: 'deployments.teardown', input: {
                serverId: literal(header.serverId), environmentId: literal(header.id), reason: literal('previewClosed'),
                requestKey: literal(key('preview-close', header.id)),
                ...(nativeCleanup ? { volumes: literal(nativeCleanup.volumes), machines: literal(nativeCleanup.machines) } : {}),
            } });
            teardownIds.push(id);
        };
        if (hosted) addRuntimeClose();
        for (const capture of captures) {
            const link = child.targetLinks.find(row => row.targetLink.id === capture.targetLinkId)!.targetLink;
            const previous = teardownIds.at(-1);
            const id = `data-close-${blocks.length}`;
            blocks.push({ kind: 'action', id, actionId: 'deployments.teardown',
                ...(hosted && previous ? { onlyWhen: { kind: 'compare' as const, operator: 'eq' as const,
                    left: result(previous, 'state'), right: literal('succeeded') } } : {}), input: {
                serverId: literal(header.serverId), environmentId: literal(header.id),
                expectedRevision: previous ? result(previous, 'revision') : literal(header.revision),
                targetLinkId: literal(link.id), expectedTargetLinkRevision: literal(link.revision),
                dataCreation: literal({ runId: capture.runId, invocationId: capture.invocationId }), reason: literal('previewClosed'),
                requestKey: literal(key('preview-data-close', capture.runId, capture.invocationId)),
            } });
            teardownIds.push(id);
        }
        if (!hosted && header.runtimeTargetLinkId) addRuntimeClose();
        if (teardownIds.length > 0) {
            // The Home already removes receiptless previews. The separate Delete
            // needs a successful receipt from every teardown.
            const succeeded = teardownIds.flatMap(blockId => {
                const state = result(blockId, 'state');
                return [{ kind: 'exists' as const, value: state },
                    { kind: 'compare' as const, operator: 'eq' as const, left: state, right: literal('succeeded') }];
            });
            blocks.push({ kind: 'action', id: `delete-close-${blocks.length}`, actionId: 'deployments.environments.delete',
                onlyWhen: { kind: 'all', conditions: succeeded },
                input: {
                    serverId: literal(header.serverId), environmentId: literal(header.id),
                    expectedRevision: result(teardownIds.at(-1)!, 'revision'),
                    requestKey: literal(key('preview-delete', header.id)),
                    teardownDeploymentIds: { kind: 'list', items: teardownIds.map(blockId => result(blockId, 'deploymentId')) },
                } });
        } else {
            // Empty previews have no native workload to tear down.
            blocks.push({ kind: 'action', id: `empty-close-${blocks.length}`, actionId: 'deployments.environments.delete', input: {
                serverId: literal(header.serverId), environmentId: literal(header.id), expectedRevision: literal(header.revision),
                requestKey: literal(key('preview-delete', header.id)),
            } });
        }
    }
    return blocks.length ? WorkflowDefinitionV1Schema.parse({ version: 1, defaults: {}, inputs: [], blocks }) : null;
}

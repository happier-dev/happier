import { createActionExecuteFailureError } from '@happier-dev/protocol/actions/actionExecutionResult';
import { SharedSavedSecretReferenceSelectionV1Schema } from '@happier-dev/protocol/account/settings/savedSecretReferenceV1';
import { WorkflowActionOutputSchemasV1 } from '@happier-dev/protocol/workflows/actionsV1';
import { DeploymentDataCreationReferenceV1Schema, type DeploymentDataCreationReferenceV1 } from '@happier-dev/protocol/deployments/deploymentActionsV1';
import { DeploymentDataParentBranchRefV1Schema, DeploymentTargetRoleInputSchemasV1, DeploymentTargetPreparationBaseV1Schema } from '@happier-dev/protocol/plugins/contributions/v2';
import { DeploymentTargetProviderIdentityV1Schema, DeploymentTargetProviderEnvironmentV1Schema }
    from '@happier-dev/protocol/plugins/contributions/v2';
import { parseQualifiedPluginActionId } from '@happier-dev/protocol/plugins/actions/qualifiedActionId';
import { sameStrictJsonValue, StrictJsonValueSchema, type JsonValue } from '@happier-dev/protocol/json/strictJsonValue';
import { PluginContributionIdentityV1Schema, type PluginContributionIdentityV1 } from '@happier-dev/protocol/plugins/contribution-identity';
import { z } from 'zod/mini';
import { DeploymentRunBranchCreateInputV1Schema } from '@happier-dev/protocol/plugins/contributions/deploymentTargetRolesV1';
import { readResolvedActionContribution } from '@/plugins/projection/registry/actions';
import type { ResolvedExecutablePluginRuntimeRegistry } from '@/plugins/runtime/resolveExecutablePluginRuntimeRegistry';
import { readDeploymentTargetV1 } from './deploymentTargetCatalog';

export function readSuiteDatabaseSetupRefusal(actionId: string,
    contributes: ResolvedExecutablePluginRuntimeRegistry['contributes']) {
    const action = parseQualifiedPluginActionId(actionId);
    if (action?.pluginId !== 'happier.deploy.supabase') return;
    if (!readResolvedActionContribution(contributes, action)?.admittedTarget?.deploymentTargetRoles
        ?.some(role => role.role === 'branches.create')) return;
    return { code: 'deployment_data_suite_database_unsupported',
        message: 'Supabase does not support a suite test database. Choose a project script or a Neon database.' } as const;
}

const isArray: (value: unknown) => value is readonly unknown[] = Array.isArray;

/** Host-private authority-bearing projection; provider operands remain governed
 * by the captured paired delete declaration, never by unknown wrapper fields. */
const contributionIdentity = z.custom<PluginContributionIdentityV1>(value => PluginContributionIdentityV1Schema.safeParse(value).success);
export const WorkflowDataCreationResultSchema = z.strictObject({
    kind: z.literal('deployment_data_created'), v: z.literal(1),
    source: contributionIdentity, deleteAction: contributionIdentity,
    providerIdentity: DeploymentTargetProviderIdentityV1Schema,
    providerEnvironment: DeploymentTargetProviderEnvironmentV1Schema,
    operands: z.record(z.string(), StrictJsonValueSchema),
    connectionSave: z.optional(z.strictObject({
        status: z.enum(['complete', 'partial']),
        code: z.optional(z.string()),
        references: z.array(SharedSavedSecretReferenceSelectionV1Schema),
    })),
});
export type WorkflowDataCreationResult = z.infer<typeof WorkflowDataCreationResultSchema>;

const connectionSaveResult = z.object({
    audience: z.record(z.string(), z.array(z.string())),
    status: z.enum(['complete', 'partial']),
    code: z.optional(z.string()),
    connections: z.record(z.string(), SharedSavedSecretReferenceSelectionV1Schema),
});

/** Snapshot only the declared data-create/delete pair before the one-shot effect.
 * Ordinary Action results retain their existing storage and capacity behavior. */
export function prepareWorkflowDataCreationResultCapture(actionId: string,
    contributes: ResolvedExecutablePluginRuntimeRegistry['contributes']): ((output: JsonValue) => JsonValue | undefined) | undefined {
    const action = parseQualifiedPluginActionId(actionId);
    if (!action) return;
    const declaration = readResolvedActionContribution(contributes, action);
    const roles = declaration?.admittedTarget?.deploymentTargetRoles?.filter(role => role.role === 'branches.create');
    if (!roles || roles.length !== 1) return;
    const source = { kind: 'plugin' as const, contribution: { pluginId: action.pluginId, localId: roles[0]!.targetLocalId } };
    const target = readDeploymentTargetV1(source, contributes.deploymentTargets);
    if (target?.role !== 'data') return;
    const deleteReference = target.dataV1?.branches?.delete;
    const deleteAction = deleteReference?.kind === 'plugin' ? parseQualifiedPluginActionId(deleteReference.actionId) : null;
    if (!deleteAction) return;
    const deleteDeclaration = readResolvedActionContribution(contributes, deleteAction);
    const properties = deleteDeclaration?.definition.inputSchema?.properties;
    if (!properties || typeof properties !== 'object' || Array.isArray(properties)) return;
    // The paired delete consumes the native operands and releases any returned Run Secret references.
    const common = new Set(Object.keys(DeploymentTargetPreparationBaseV1Schema.shape));
    const operands = Object.keys(properties).filter(key => !common.has(key));
    return output => {
        if (!output || typeof output !== 'object' || isArray(output)
            || output.status === 'outcome_unknown') return;
        const identity = DeploymentTargetProviderIdentityV1Schema.safeParse(output.providerIdentity);
        const environment = DeploymentTargetProviderEnvironmentV1Schema.safeParse(output.providerEnvironment);
        if (!identity.success || !environment.success) return;
        const save = DeploymentDataCreationReferenceV1Schema.safeParse(output.correlation).success
            ? connectionSaveResult.safeParse(output.connectionSave) : undefined;
        const privateSave = save?.success && !Object.values(save.data.audience).some(grants => grants.length > 0)
            ? save.data : undefined;
        return WorkflowDataCreationResultSchema.parse({ kind: 'deployment_data_created', v: 1,
            source: source.contribution, deleteAction,
            providerIdentity: identity.data, providerEnvironment: environment.data,
            operands: Object.fromEntries(operands.filter(key => Object.hasOwn(output, key)).map(key => [key, output[key]])),
            ...(privateSave ? { connectionSave: { status: privateSave.status,
                ...(privateSave.code ? { code: privateSave.code } : {}),
                references: Object.values(privateSave.connections) } } : {}),
        });
    };
}

function refuseTargetMismatch(): never {
    throw createActionExecuteFailureError({ ok: false, errorCode: 'target_mismatch', error: 'target_mismatch' });
}

/** Consumes the incumbent authenticated Workflow getter; storage and envelope custody stay there. */
export function readWorkflowDataCreationResult(opened: unknown, reference: DeploymentDataCreationReferenceV1) {
    const record = WorkflowActionOutputSchemasV1['workflow.run.invocations.get'].parse(opened).invocation;
    const execution = record.progress.execution;
    if (record.index.runId !== reference.runId || record.index.id !== reference.invocationId
        || record.progress.blockKind !== 'action' || execution?.kind !== 'action') return refuseTargetMismatch();
    const envelope = execution.actionId === 'action.invoke' ? execution.input : undefined;
    const action = envelope ? PluginContributionIdentityV1Schema.parse(envelope.action)
        : parseQualifiedPluginActionId(execution.actionId);
    const raw = envelope ? envelope.input : execution.input;
    if (!action || !raw || typeof raw !== 'object' || Array.isArray(raw)) return refuseTargetMismatch();
    const shape = DeploymentTargetRoleInputSchemasV1['branches.create'].shape;
    const compact = DeploymentRunBranchCreateInputV1Schema.safeParse(raw);
    const input = compact.success ? undefined : DeploymentTargetRoleInputSchemasV1['branches.create'].parse(Object.fromEntries(
        Object.keys(shape).filter(key => Object.hasOwn(raw, key)).map(key => [key, Reflect.get(raw, key)])));
    const link = input ?? (compact.success ? compact.data : refuseTargetMismatch());
    const result = WorkflowDataCreationResultSchema.parse(execution.output);
    if (action.pluginId !== result.source.pluginId || action.pluginId !== result.deleteAction.pluginId) return refuseTargetMismatch();
    const correlation = result.operands.correlation;
    const authoredCorrelation = Reflect.get(raw, 'correlation');
    const run = z.partial(DeploymentDataCreationReferenceV1Schema, { invocationId: true }).safeParse(correlation);
    if (run.success && (run.data.runId !== reference.runId
        || (run.data.invocationId !== undefined && run.data.invocationId !== record.index.id)
        || ((authoredCorrelation !== undefined || run.data.invocationId === undefined)
            && !sameStrictJsonValue(correlation, authoredCorrelation)))) return refuseTargetMismatch();
    if (compact.success && (!run.success || run.data.invocationId !== record.index.id)) return refuseTargetMismatch();
    const parentBranchRef = compact.success && compact.data.parentBranchId !== undefined
        ? { providerProjectId: result.providerIdentity.providerResourceId, branchId: compact.data.parentBranchId }
        : run.success && Object.hasOwn(raw, 'parentBranchRef')
            ? DeploymentDataParentBranchRefV1Schema.parse(Reflect.get(raw, 'parentBranchRef')) : undefined;
    return { input, link, result, action, runOwned: run.success, parentBranchRef };
}

export function workflowDataCreationTargetsSourceBranch(retained: ReturnType<typeof readWorkflowDataCreationResult>,
    current: WorkflowDataCreationResult['providerIdentity'] | undefined): boolean {
    const child = retained.result.providerIdentity;
    const isChild = (identity: Pick<typeof child, 'providerResourceId' | 'providerEnvironment'> | undefined) => identity?.providerResourceId === child.providerResourceId
        && identity.providerEnvironment === child.providerEnvironment;
    const parent = retained.parentBranchRef;
    const source = parent ? { providerResourceId: parent.providerProjectId, providerEnvironment: parent.branchId }
        : retained.input?.providerIdentity;
    return retained.runOwned && (isChild(source) || isChild(current));
}

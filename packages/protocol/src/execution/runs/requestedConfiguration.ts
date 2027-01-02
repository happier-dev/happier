import { lazyZodSchema } from '../../lazyZodSchema.js';
import { z } from '../../zodRuntimePolicy.js';

import type { ExecutionRunPublicState } from './responseSchemas.js';
import type { QualifiedConnectedAccountGroupRef } from '../../connect/qualifiedConnectedAccountProjectionsV4.js';
import { POOL_WITHOUT_ACCOUNT } from '../../connect/connectedServiceAuthGroupMemberRuntimeStatePolicy.js';
import { parseQualifiedPluginContributionKey } from '../../plugins/contributionIdentity.js';
import type { AcpConfigOptionOverridesV1 } from '../../sessions/metadata/metadataOverridesV1.js';
import { PersonalSessionModelRefSchema, type PersonalSessionModelRef } from '../../providers/selection/v2.js';
import { PROVIDER_REASONING_EFFORT_OPTION_ID } from '../../providers/catalog/reasoningEffort.js';
import { TeamCredentialProviderModelSelectionV1Schema, type TeamCredentialProviderModelSelectionV1 } from '../../teams/credentials/providerModelCatalogV1.js';
import { ConnectedServiceBindingsV2Schema, type ConnectedServiceBindingsV2 } from '../../connect/connectedServiceBindings.js';

/** Safe projection of the host-admitted child choice, never an input or a credential materialization. */
export const ExecutionRunResolvedSelectionSchema = lazyZodSchema(() => z.strictObject({
  source: z.enum(['inherited', 'explicit', 'independent', 'retained']),
  modelSelection: z.optional(PersonalSessionModelRefSchema),
  teamCredentialModel: z.optional(TeamCredentialProviderModelSelectionV1Schema),
  modelId: z.optional(z.string().check(z.trim(), z.minLength(1), z.maxLength(1000))),
  connectedServices: z.optional(z.nullable(ConnectedServiceBindingsV2Schema)),
}).check(z.superRefine((value, context) => {
  if (value.modelSelection && value.teamCredentialModel) {
    context.addIssue({ code: 'custom', message: 'Resolved model selections must not compete' });
  }
  const selectedModelId = value.modelSelection?.modelId ?? value.teamCredentialModel?.modelId;
  if (selectedModelId && value.modelId !== undefined && selectedModelId !== value.modelId) {
    context.addIssue({ code: 'custom', path: ['modelId'], message: 'Resolved model id must match its selection' });
  }
})));
export type ExecutionRunResolvedSelection = z.infer<typeof ExecutionRunResolvedSelectionSchema>;

export function projectKeptRunSignInSelectionV1(run: Pick<ExecutionRunPublicState, 'backendTarget' | 'resolvedSelection'>) {
  return {
    backendTarget: run.backendTarget,
    modelSelection: run.resolvedSelection?.modelSelection,
    teamCredentialModel: run.resolvedSelection?.teamCredentialModel,
    connectedServices: run.resolvedSelection?.connectedServices ?? null,
  };
}

export function projectExecutionRunResolvedSelection(params: Readonly<{
  source?: ExecutionRunResolvedSelection['source'];
  modelSelection?: PersonalSessionModelRef;
  teamCredentialModel?: TeamCredentialProviderModelSelectionV1;
  modelId?: string;
  connectedServices?: ConnectedServiceBindingsV2 | null;
}>): ExecutionRunResolvedSelection | undefined {
  if (params.source === undefined) return undefined;
  const parsed = ExecutionRunResolvedSelectionSchema.safeParse({
    source: params.source,
    ...(params.modelSelection !== undefined ? { modelSelection: params.modelSelection } : {}),
    ...(params.teamCredentialModel !== undefined ? { teamCredentialModel: params.teamCredentialModel } : {}),
    ...(params.modelId !== undefined ? { modelId: params.modelId } : {}),
    ...(params.connectedServices !== undefined ? { connectedServices: params.connectedServices } : {}),
  });
  return parsed.success ? parsed.data : undefined;
}

/** The failed pool of a Run or a Workflow step can be named from its starter's inventory when its recorded choice is unambiguous. */
export function readExecutionRunEmptyPoolRef(
  run: Pick<ExecutionRunPublicState, 'startedByAccountId'> & Readonly<{
    resolvedSelection?: Pick<ExecutionRunResolvedSelection, 'connectedServices'>;
    error?: Pick<NonNullable<ExecutionRunPublicState['error']>, 'code'>;
  }> | undefined,
): QualifiedConnectedAccountGroupRef | undefined {
  if (!run?.startedByAccountId || run.error?.code !== POOL_WITHOUT_ACCOUNT) return undefined;
  let pool: QualifiedConnectedAccountGroupRef | undefined;
  for (const [key, binding] of Object.entries(run.resolvedSelection?.connectedServices?.bindingsByServiceId ?? {})) {
    if (binding.source !== 'connected' || binding.selection !== 'group') continue;
    const service = parseQualifiedPluginContributionKey(key);
    if (!service || pool) return undefined;
    pool = { service, groupId: binding.groupId };
  }
  return pool;
}

/**
 * Privacy-bounded echo of the launch configuration accepted by an execution-run host.
 * This is requested configuration, not proof of what the provider ultimately realized.
 */
export const ExecutionRunRequestedConfigurationSchema = lazyZodSchema(() => z.object({
  modelId: z.optional(z.string().check(z.trim(), z.minLength(1), z.maxLength(1000))),
  reasoningEffort: z.optional(z.string().check(z.trim(), z.minLength(1), z.maxLength(1000))),
}).check(z.refine((value) => value.modelId !== undefined || value.reasoningEffort !== undefined, { message: 'requested configuration must contain at least one projected field' })));
export type ExecutionRunRequestedConfiguration = z.infer<typeof ExecutionRunRequestedConfigurationSchema>;

function readBoundedNonEmptyString(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const normalized = value.trim();
  return normalized.length > 0 && normalized.length <= 1000 ? normalized : undefined;
}

export function projectExecutionRunRequestedConfiguration(params: Readonly<{
  modelId?: string;
  sessionConfigOptionOverrides?: AcpConfigOptionOverridesV1;
  /** What the running Agent calls its effort option, once it has said so. */
  effortOptionId?: string;
}>): ExecutionRunRequestedConfiguration | undefined {
  const modelId = readBoundedNonEmptyString(params.modelId);
  const reasoningEffort = readBoundedNonEmptyString(
    params.sessionConfigOptionOverrides?.overrides[params.effortOptionId ?? PROVIDER_REASONING_EFFORT_OPTION_ID]?.value,
  );
  if (modelId === undefined && reasoningEffort === undefined) return undefined;
  return {
    ...(modelId !== undefined ? { modelId } : {}),
    ...(reasoningEffort !== undefined ? { reasoningEffort } : {}),
  };
}

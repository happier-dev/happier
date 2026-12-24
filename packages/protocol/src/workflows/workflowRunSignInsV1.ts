import { AgentExecutionTargetV1Schema, type AgentExecutionTargetV1 } from '../agents/executionTargetV1.js';
import { buildBackendTargetKeyV2 } from '../backends/targets/backendTargetRefV2.js';
import { ConnectedServiceBindingsV2IngressSchema, ConnectedServiceBindingsV2Schema, type ConnectedServiceBindingsV2 } from '../connect/connectedServiceBindings.js';
import { QualifiedConnectedAccountRefSchema, sameQualifiedConnectedAccountRef, type QualifiedConnectedAccountRef } from '../connect/qualifiedConnectedAccountPersistence.js';
import { asProtocolZod } from '../plugins/actions/internalProtocolZodAdapter.js';
import { MachineSessionSecretGrantContentV1Schema } from '../deployments/machineSessionSecretGrantV1.js';
import { lazyZodSchema } from '../lazyZodSchema.js';
import { readRestrictedSpawnConnectedServiceSelectionV1, type RestrictedSpawnSelectedGrantV1 } from '../sessions/creation/sessionCreationAuthorizationV1.js';
import { z } from '../zodRuntimePolicy.js';
import type { WorkflowRunStartRequestV1 } from './actionsV1.js';
import type { WorkflowRunSavedSourceV1 } from './workflowRunSourcesV1.js';

/** Why a connected account could not be lent, as its export owner says it. */
const refusalSchema = lazyZodSchema(() => z.enum(['connected_account_not_lendable', 'access_only_expiry_unavailable', 'access_only_expired']));

/**
 * The connected accounts an encrypted guest's device lends one Run: those its steps name, and the guest's default for
 * each Agent they name. No device is there when a step starts, so they are kept with the Run key until the Run ends.
 */
export const WorkflowRunSignInsV1Schema = lazyZodSchema(() => z.strictObject({
  defaultsByAgentTargetKey: z.record(z.string(), ConnectedServiceBindingsV2Schema),
  accounts: z.array(z.strictObject({
    account: asProtocolZod(QualifiedConnectedAccountRefSchema),
    content: z.union([
      MachineSessionSecretGrantContentV1Schema.check(z.refine(content => content.kind === 'connectedService')),
      z.strictObject({ refusal: refusalSchema }),
    ]),
  })),
}));
export type WorkflowRunSignInsV1 = Readonly<z.infer<typeof WorkflowRunSignInsV1Schema>>;

/** Every Agent and account choice authored in the Workflows this start uses and in its input values. */
export function readWorkflowRunSignInNeedsV1(input: Readonly<{
  request: Pick<WorkflowRunStartRequestV1, 'source' | 'inputs'>;
  savedSources: readonly WorkflowRunSavedSourceV1[];
}>): Readonly<{ agentTargets: ReadonlyMap<string, AgentExecutionTargetV1>; connectedServices: readonly ConnectedServiceBindingsV2[] }> {
  const agentTargets = new Map<string, AgentExecutionTargetV1>();
  const connectedServices: ConnectedServiceBindingsV2[] = [];
  const visit = (value: unknown): void => {
    if (!value || typeof value !== 'object') return;
    if (Array.isArray(value)) { value.forEach(visit); return; }
    for (const [key, child] of Object.entries(value)) {
      if (key === 'agentTarget') {
        const target = AgentExecutionTargetV1Schema.safeParse(child);
        if (target.success) agentTargets.set(buildBackendTargetKeyV2(target.data), target.data);
      } else if (key === 'connectedServices') {
        const bindings = ConnectedServiceBindingsV2IngressSchema.safeParse(child);
        if (bindings.success) connectedServices.push(bindings.data);
      } else visit(child);
    }
  };
  visit(input.request.source);
  visit(input.request.inputs);
  for (const { body } of input.savedSources) {
    try { visit(JSON.parse(body)); } catch { /* The materializer refuses a saved Workflow it cannot read. */ }
  }
  return { agentTargets, connectedServices };
}

/** The accounts named by these choices, each once. A Pool or a Team's account names none; the step that picks it stops. */
export function listWorkflowRunLentAccountsV1(choices: Iterable<ConnectedServiceBindingsV2>): QualifiedConnectedAccountRef[] {
  const accounts: QualifiedConnectedAccountRef[] = [];
  for (const connectedServices of choices) {
    for (const credential of readChosenAccounts(connectedServices)) {
      if (!credential) continue;
      const { service, accountId } = credential;
      if (!accounts.some(known => sameQualifiedConnectedAccountRef(known, { service, accountId }))) accounts.push({ service, accountId });
    }
  }
  return accounts;
}

/** Each chosen account; null where the choice isn't one account of the person. The computer's own login is no choice. */
function readChosenAccounts(connectedServices: ConnectedServiceBindingsV2) {
  return Object.entries(connectedServices.bindingsByServiceId).flatMap(([serviceId, binding]) => binding.source === 'native' ? []
    : [readRestrictedSpawnConnectedServiceSelectionV1({ binding: { sessionCredentialGrants: true },
      connectedServices: { v: 2, bindingsByServiceId: { [serviceId]: binding } } })?.[0]?.credential ?? null]);
}

/** The grants of one step's Session, or the reason its account could not be lent. */
export function selectWorkflowStepSignInGrantsV1(signIns: WorkflowRunSignInsV1 | undefined, connectedServices: ConnectedServiceBindingsV2 | null | undefined):
  Readonly<{ ok: true; selected: RestrictedSpawnSelectedGrantV1[] }> | Readonly<{ ok: false; code: z.infer<typeof refusalSchema> }> {
  const selected: RestrictedSpawnSelectedGrantV1[] = [];
  for (const credential of connectedServices ? readChosenAccounts(connectedServices) : []) {
    if (!credential) return { ok: false, code: 'connected_account_not_lendable' };
    const content = signIns?.accounts.find(({ account }) => sameQualifiedConnectedAccountRef(account, credential))?.content;
    if (!content || 'refusal' in content) return { ok: false, code: content?.refusal ?? 'connected_account_not_lendable' };
    selected.push({ credential, open: async () => content });
  }
  return { ok: true, selected };
}

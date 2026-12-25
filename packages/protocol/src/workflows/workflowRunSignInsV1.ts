import { AgentExecutionTargetV1Schema, type AgentExecutionTargetV1 } from '../agents/executionTargetV1.js';
import { buildBackendTargetKeyV2, parseBackendTargetKeyV2, readBackendTargetKeyV2 } from '../backends/targets/backendTargetRefV2.js';
import { ConnectedServiceBindingsV2IngressSchema, ConnectedServiceBindingsV2Schema, type ConnectedServiceBindingsV2 } from '../connect/connectedServiceBindings.js';
import { QualifiedConnectedAccountRefSchema, sameQualifiedConnectedAccountRef, type QualifiedConnectedAccountRef } from '../connect/qualifiedConnectedAccountPersistence.js';
import { QualifiedConnectedAccountGroupRefSchema } from '../connect/qualifiedConnectedAccountProjectionsV4.js';
import { readRecord } from '../inputs/inputRecords.js';
import { asProtocolZod } from '../plugins/actions/internalProtocolZodAdapter.js';
import { buildQualifiedPluginContributionKey, parseQualifiedPluginContributionKey } from '../plugins/contributionIdentity.js';
import { ConnectedServiceSessionGrantContentV1Schema } from '../deployments/machineSessionSecretGrantV1.js';
import { lazyZodSchema } from '../lazyZodSchema.js';
import { RunOwnAgentV1Schema, type RunOwnAgentV1 } from '../sessions/creation/restrictedStartAgentV1.js';
import { readRestrictedSpawnConnectedServiceSelectionV1, type RestrictedSpawnSelectedGrantV1 } from '../sessions/creation/sessionCreationAuthorizationV1.js';
import { z } from '../zodRuntimePolicy.js';
import type { ArmedWorkflowCopyV1 } from './armedWorkflowCopyV1.js';
import type { RequesterRolesV1 } from '../prompts/roles/requesterRolesV1.js';
import type { WorkflowRunSavedSourceV1 } from './workflowRunSourcesV1.js';
import type { WorkflowDefinitionV1 } from './workflowV1.js';

/** Why a connected account could not be lent, as its export owner says it. */
const refusalSchema = lazyZodSchema(() => z.enum(['connected_account_not_lendable', 'access_only_expiry_unavailable', 'access_only_expired',
  'connected_service_credential_reconnect_required', 'hosted_worker_use_not_allowed']));

/**
 * The connected accounts an encrypted guest's device lends one Run: those its steps name, and the guest's default for
 * each Agent they name. No device is there when a step starts, so they are kept with the Run key until the Run ends.
 */
export const WorkflowRunSignInsV1Schema = lazyZodSchema(() => z.strictObject({
  defaultsByAgentTargetKey: z.record(z.string(), ConnectedServiceBindingsV2Schema),
  /** The account each named Pool used when the Run started. The Run keeps to it. */
  pools: z.optional(z.array(z.strictObject({ ...QualifiedConnectedAccountGroupRefSchema.shape, accountId: z.string().check(z.minLength(1)) }))),
  accounts: z.array(z.strictObject({
    account: asProtocolZod(QualifiedConnectedAccountRefSchema),
    content: z.union([
      ConnectedServiceSessionGrantContentV1Schema,
      /** `label`: the account's own name, to say which one it was. */
      z.strictObject({ refusal: refusalSchema, label: z.optional(z.string()) }),
    ]),
  })),
  /** The person's own Agents this Run names, for a start they make themselves. A saved start holds none. */
  ownAgents: z.optional(z.array(RunOwnAgentV1Schema)),
}));
export type WorkflowRunSignInsV1 = Readonly<z.infer<typeof WorkflowRunSignInsV1Schema>>;

/** Every Agent, account and Role choice authored in the Workflows this start uses and in its input values. */
export function readWorkflowRunSignInNeedsV1(input: Readonly<{
  request: Readonly<{ source: unknown; inputs?: unknown }>;
  savedSources: readonly WorkflowRunSavedSourceV1[];
  /** The Roles that go along; each may name its own Agent. */
  roles?: RequesterRolesV1;
}>): Readonly<{ agentTargets: ReadonlyMap<string, AgentExecutionTargetV1>; connectedServices: readonly ConnectedServiceBindingsV2[];
  roleIds: ReadonlySet<string> }> {
  const agentTargets = new Map<string, AgentExecutionTargetV1>();
  const connectedServices: ConnectedServiceBindingsV2[] = [];
  const roleIds = new Set<string>();
  const addAgent = (value: unknown) => {
    const target = AgentExecutionTargetV1Schema.safeParse(value);
    if (target.success) agentTargets.set(buildBackendTargetKeyV2(target.data), target.data);
  };
  const visit = (value: unknown): void => {
    if (!value || typeof value !== 'object') return;
    if (Array.isArray(value)) { value.forEach(visit); return; }
    for (const [key, child] of Object.entries(value)) {
      if (key === 'agentTarget') addAgent(child);
      else if (key === 'agentTargetKey' && typeof child === 'string') {
        // A Role names its Agent by either of these keys.
        const targetKey = readBackendTargetKeyV2(child);
        addAgent(targetKey ? parseBackendTargetKeyV2(targetKey) : { kind: 'agent', identity: parseQualifiedPluginContributionKey(child) });
      } else if ((key === 'roleId' || key === 'role') && typeof child === 'string') roleIds.add(child);
      else if (key === 'connectedServices') {
        const bindings = ConnectedServiceBindingsV2IngressSchema.safeParse(child);
        if (bindings.success) connectedServices.push(bindings.data);
      } else visit(child);
    }
  };
  visit(input.request.source);
  visit(input.request.inputs);
  visit(input.roles);
  for (const { body } of input.savedSources) {
    try { visit(JSON.parse(body)); } catch { /* The materializer refuses a saved Workflow it cannot read. */ }
  }
  return { agentTargets, connectedServices, roleIds };
}

/** The same for a saved start: read from the Workflow and the Workflows inside it, exactly as the start holds them. */
export function readArmedWorkflowSignInNeedsV1({ definition, workflowCopy }: Readonly<{
  definition: Readonly<{ inlineDefinition?: WorkflowDefinitionV1; inputs?: unknown }>;
  workflowCopy?: ArmedWorkflowCopyV1;
}>): Pick<ReturnType<typeof readWorkflowRunSignInNeedsV1>, 'agentTargets' | 'connectedServices'> {
  const own = workflowCopy?.target?.definition ?? definition.inlineDefinition;
  const needs = [...(own ? [own] : []), ...Object.values(workflowCopy?.children ?? {}).map(child => child.definition)].map(inner =>
    readWorkflowRunSignInNeedsV1({ request: { source: inner, inputs: definition.inputs }, savedSources: [] }));
  return { agentTargets: new Map(needs.flatMap(need => [...need.agentTargets])), connectedServices: needs.flatMap(need => need.connectedServices) };
}

/** The Agent one background Run starts, in the form Agents are chosen in. */
export function readBackgroundRunAgentTargetV1(input: unknown): Readonly<{ key: string; target: AgentExecutionTargetV1 }> | null {
  const { runnerAgentTarget, backendTarget } = readRecord(input);
  const key = readBackendTargetKeyV2(runnerAgentTarget ?? backendTarget);
  const target = key ? parseBackendTargetKeyV2(key) : null;
  return key && target?.kind === 'agent' ? { key, target } : null;
}

/** What one background Run needs: the accounts it names or, where it names none, the person's default for its Agent. */
export function readBackgroundRunSignInNeedsV1(input: unknown): ReturnType<typeof readWorkflowRunSignInNeedsV1> {
  const { connectedServices } = readRecord(input);
  if (connectedServices !== undefined) {
    const chosen = ConnectedServiceBindingsV2IngressSchema.safeParse(connectedServices);
    return { agentTargets: new Map(), connectedServices: chosen.success ? [chosen.data] : [], roleIds: new Set() };
  }
  const agent = readBackgroundRunAgentTargetV1(input);
  return { connectedServices: [], roleIds: new Set(), agentTargets: agent ? new Map([[agent.key, agent.target]]) : new Map() };
}

/** The own Agent to send along with this background Run. A Run in a Session starts in that Session's process, which takes none yet. */
export function listBackgroundRunOwnAgentTargetsV1(input: unknown): readonly AgentExecutionTargetV1[] {
  const agent = readRecord(input).sessionId ? null : readBackgroundRunAgentTargetV1(input);
  return agent ? [agent.target] : [];
}

/** The person's own Agent this target names, as their device sent it. */
export function selectRunOwnAgentV1(ownAgents: WorkflowRunSignInsV1['ownAgents'], agentTarget: AgentExecutionTargetV1 | null | undefined): RunOwnAgentV1 | undefined {
  return agentTarget?.definitionId ? ownAgents?.find(({ definition }) => definition.id === agentTarget.definitionId) : undefined;
}

export function withRunOwnAgentsV1(signIns: WorkflowRunSignInsV1 | undefined, ownAgents: readonly RunOwnAgentV1[]): WorkflowRunSignInsV1 | undefined {
  return ownAgents.length === 0 ? signIns : { defaultsByAgentTargetKey: {}, accounts: [], ...signIns, ownAgents: [...ownAgents] };
}

/** Why this Run can't start with its accounts, or null. Nothing runs without an account it was given. */
export function readBackgroundRunSignInRefusalV1(input: unknown, signIns: WorkflowRunSignInsV1 | undefined): z.infer<typeof refusalSchema> | null {
  for (const choice of [...readBackgroundRunSignInNeedsV1(input).connectedServices, ...Object.values(signIns?.defaultsByAgentTargetKey ?? {})]) {
    const lent = selectWorkflowStepSignInGrantsV1(signIns, choice);
    if (!lent.ok) return lent.code;
  }
  return null;
}

/** The accounts a Run starts with: those it names or, where it names none, the person's default for its Agent. For a Pool, the account it used at the start. */
export function readBackgroundRunAccountsV1(run: Readonly<{ agentTargetKey: string; connectedServices?: ConnectedServiceBindingsV2 | null }>,
  signIns: WorkflowRunSignInsV1 | undefined): ConnectedServiceBindingsV2 | null | undefined {
  const chosen = run.connectedServices === undefined ? signIns?.defaultsByAgentTargetKey[run.agentTargetKey] : run.connectedServices;
  return chosen && signIns ? replaceWorkflowRunPoolsV1(chosen, signIns.pools) : chosen;
}

/** Which account a step was stopped for, by its own name. */
export function describeWorkflowStepSignInRefusalV1({ code, label }: Readonly<{ code: string; label?: string }>): string {
  return label ? `Connected account: ${label}` : code;
}

type WorkflowRunPoolAccounts = NonNullable<WorkflowRunSignInsV1['pools']>;

/** The account each Pool in these choices uses now, read once. A Pool without one isn't listed; the step that picks it stops. */
export async function readWorkflowRunPoolAccountsV1(choices: Iterable<ConnectedServiceBindingsV2>,
  readPoolAccount: (pool: Omit<WorkflowRunPoolAccounts[number], 'accountId'>) => Promise<string | null>): Promise<WorkflowRunPoolAccounts> {
  const named = new Map([...choices].flatMap(({ bindingsByServiceId }) => Object.entries(bindingsByServiceId).flatMap(([serviceId, binding]) => {
    const service = parseQualifiedPluginContributionKey(serviceId);
    return service && binding.source === 'connected' && binding.selection === 'group' ? [[`${serviceId} ${binding.groupId}`,
      { service: { pluginId: service.pluginId, localId: service.localId }, groupId: binding.groupId }] as const] : [];
  })));
  const pools: WorkflowRunPoolAccounts = [];
  for (const pool of named.values()) {
    const accountId = await readPoolAccount(pool);
    if (accountId) pools.push({ ...pool, accountId });
  }
  return pools;
}

/** The same choice with each Pool replaced by the account it used when the Run started. */
export function replaceWorkflowRunPoolsV1(connectedServices: ConnectedServiceBindingsV2, pools: WorkflowRunSignInsV1['pools']): ConnectedServiceBindingsV2 {
  return { v: 2, bindingsByServiceId: Object.fromEntries(Object.entries(connectedServices.bindingsByServiceId).map(([serviceId, binding]) => {
    const profileId = binding.source === 'connected' && binding.selection === 'group' && pools?.find(pool =>
      pool.groupId === binding.groupId && buildQualifiedPluginContributionKey(pool.service) === serviceId)?.accountId;
    return [serviceId, profileId ? { source: 'connected' as const, selection: 'profile' as const, profileId } : binding];
  })) };
}

/** The accounts a step's Agent starts with: those the step names or, where it names none, the person's default for its Agent. */
export function readWorkflowStepAccountsV1(selection: Readonly<{ agentTarget?: AgentExecutionTargetV1 | null; connectedServices?: ConnectedServiceBindingsV2 | null }>,
  signIns: Pick<WorkflowRunSignInsV1, 'defaultsByAgentTargetKey'> | undefined): ConnectedServiceBindingsV2 | null | undefined {
  return selection.connectedServices !== undefined || !selection.agentTarget ? selection.connectedServices
    : signIns?.defaultsByAgentTargetKey[buildBackendTargetKeyV2(selection.agentTarget)];
}

/** The accounts named by these choices, each once. A Team's account names none; the step that picks it stops. */
export function listWorkflowRunLentAccountsV1(choices: Iterable<ConnectedServiceBindingsV2>, pools?: WorkflowRunSignInsV1['pools']): QualifiedConnectedAccountRef[] {
  const accounts: QualifiedConnectedAccountRef[] = [];
  for (const connectedServices of choices) {
    for (const credential of readChosenAccounts(replaceWorkflowRunPoolsV1(connectedServices, pools))) {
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
    : [readRestrictedSpawnConnectedServiceSelectionV1({ connectedServices: { v: 2, bindingsByServiceId: { [serviceId]: binding } } })?.[0]?.credential ?? null]);
}

/** The grants of one step's Session, or the reason its account could not be lent. */
export function selectWorkflowStepSignInGrantsV1(signIns: WorkflowRunSignInsV1 | undefined, connectedServices: ConnectedServiceBindingsV2 | null | undefined):
  Readonly<{ ok: true; selected: RestrictedSpawnSelectedGrantV1[] }> | Readonly<{ ok: false; code: z.infer<typeof refusalSchema>; label?: string }> {
  const selected: RestrictedSpawnSelectedGrantV1[] = [];
  for (const credential of connectedServices ? readChosenAccounts(replaceWorkflowRunPoolsV1(connectedServices, signIns?.pools)) : []) {
    if (!credential) return { ok: false, code: 'connected_account_not_lendable' };
    const content = signIns?.accounts.find(({ account }) => sameQualifiedConnectedAccountRef(account, credential))?.content;
    if (!content) return { ok: false, code: 'connected_account_not_lendable' };
    if ('refusal' in content) return { ok: false, code: content.refusal, ...(content.label ? { label: content.label } : {}) };
    selected.push({ credential, open: async () => content });
  }
  return { ok: true, selected };
}

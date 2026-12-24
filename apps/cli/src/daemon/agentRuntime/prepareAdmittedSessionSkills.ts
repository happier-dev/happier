import { PluginError } from '@happier-dev/cli-common/plugins/errors';

import { ActionExecuteFailureSchema, type ActionExecuteResult } from '@happier-dev/protocol/actions/actionExecutionResult';
import { SkillReadResultV1Schema } from '@happier-dev/protocol/prompts/library/skills/skillReadV1';

import type { RunnerAdmittedFacts, RunnerAdmittedFactsDemand } from '@/agent/runtime/session/process/agentRuntimeDaemonServiceProtocol';
import { SelectedSkillsFactsSchema } from '@/agent/runtime/session/process/selectedSessionCapabilityProtocol';
import { readRequiredRunSkillFailure, resolveRunnerSkills } from '@/prompts/skills/runtime/resolveRunnerSkills';
import { createCliActionDeps } from '@/session/actions/createCliActionDeps';
import type { SkillStore } from '@/prompts/skills/store/skillStore';

import { readAdmittedSessionCapabilitySource, type AdmittedSessionCapabilitySource } from './readAdmittedSessionCapabilitySource';

type SelectedSkillsFacts = Extract<RunnerAdmittedFacts, { kind: 'selected_skills' }>;

/**
 * Prepares a Session or attached Run's selected skills under the Session requester's
 * daemon-held custody. The client receives only the prepared delivery/index
 * projection, never the captured Account operation or its credentials.
 */
export async function prepareAdmittedSessionSkills(input: Parameters<typeof readAdmittedSessionCapabilitySource>[0] & Readonly<{
  runId?: string;
  lifecycle?: 'start' | 'reapply' | 'observe';
  accountChangesCursor?: number;
  contributes?: Parameters<typeof resolveRunnerSkills>[0]['contributes'];
  /** The attached Run has already captured the Session source and admitted Settings. */
  admittedSource?: AdmittedSessionCapabilitySource;
  isCurrent(): Promise<boolean>;
  machineId: string;
  directory: string;
  agentId: string;
  agentHasActionChannel: boolean;
  /** The daemon owns folder materialization under the captured requester custody. */
  skillStore?: Pick<SkillStore, 'ensureSkillSessionDir'>;
  capabilitySelection?: import('@happier-dev/protocol').SessionCapabilitySelectionV1;
  projectContext?: import('@happier-dev/protocol/projects/projectSessionDefaultsSelectionV1').ProjectSessionDefaultsContextSelectionV1;
}>): Promise<SelectedSkillsFacts | null> {
  if (input.bootstrap.settingsWithheld) {
    // The Session tells its person that their skills are missing here. A Run in it starts without them,
    // unless it was asked for with a skill or Project of its own.
    if (input.runId === undefined) return null;
    const { plan, indexItems, unavailable } = await resolveRunnerSkills({ ownerKey: `${input.sessionId}/runs/${input.runId}`, agentId: input.agentId,
      machineId: input.machineId, directory: input.directory, sessionMetadata: null, run: { kind: 'sealed' },
      ...(input.capabilitySelection ? { capabilitySelection: input.capabilitySelection } : {}),
      ...(input.projectContext ? { projectContext: input.projectContext } : {}),
      agentHasActionChannel: input.agentHasActionChannel, isCurrent: input.isCurrent });
    return unavailable ? null : SelectedSkillsFactsSchema.parse({ kind: 'selected_skills', plan, indexItems });
  }
  const source = input.admittedSource ?? await readAdmittedSessionCapabilitySource(input);
  if (!source || (!input.admittedSource && !await input.bootstrap.ensureAccountSettingsCurrent(input.signal))) return null;
  if (input.accountChangesCursor !== undefined) {
    await input.bootstrap.syncLaunchCatalogChanges?.(input.accountChangesCursor, input.signal);
  }
  const accountSnapshot = input.bootstrap.savedSecretOperationContext.readSnapshot();
  if (!accountSnapshot || !await input.isCurrent()) return null;
  const skills = await resolveRunnerSkills({
    ownerKey: input.runId === undefined ? input.sessionId : `${input.sessionId}/runs/${input.runId}`,
    lifecycle: input.lifecycle,
    contributes: input.contributes,
    agentId: input.agentId,
    machineId: input.machineId,
    directory: input.directory,
    sessionMetadata: source.metadata,
    ...(input.runId === undefined ? {
      credentials: input.bootstrap.credentials,
      accountSnapshot,
      operationContext: input.bootstrap.savedSecretOperationContext,
    } : { run: { kind: 'requester' as const, operationContext: input.bootstrap.savedSecretOperationContext } }),
    agentHasActionChannel: input.agentHasActionChannel,
    ...(input.capabilitySelection ? { capabilitySelection: input.capabilitySelection } : {}),
    ...(input.projectContext ? { projectContext: input.projectContext } : {}),
    isCurrent: async () => await input.isCurrent() && await input.bootstrap.isCurrent(input.signal),
  }, input.skillStore ? { ensureSessionDir: input.skillStore.ensureSkillSessionDir } : undefined);
  if (skills.unavailableReason === 'scope-retired' || skills.unavailableReason === 'requester_account_context_unavailable') return null;
  const failure = skills.unavailable ? skills.unavailableReason ?? 'skill_plan_unavailable'
    : readRequiredRunSkillFailure(skills, input.capabilitySelection);
  if (failure) throw new PluginError({ code: failure, message: 'Selected skill preparation was refused' });
  return SelectedSkillsFactsSchema.parse({
    kind: 'selected_skills',
    plan: skills.plan,
    ...(input.runId === undefined && skills.selectedIds ? { selectedIds: skills.selectedIds } : {}),
    ...(input.runId === undefined && skills.appliedSelection ? { appliedSelection: skills.appliedSelection } : {}),
    ...(skills.delivery ? { delivery: skills.delivery } : {}),
    indexItems: skills.indexItems,
    ...(skills.reach?.inheritedProject ? { inheritedProject: skills.reach.inheritedProject } : {}),
  });
}

/** Opens only the selected entry using the captured requester’s Account. */
export async function readAdmittedSessionSkillBody(input: Readonly<{
  sessionId: string;
  bootstrap: Parameters<typeof readAdmittedSessionCapabilitySource>[0]['bootstrap'];
  demand: Extract<RunnerAdmittedFactsDemand, { kind: 'selected_skill_body' }>;
  signal: AbortSignal;
}>): Promise<ActionExecuteResult> {
  const { sessionId, bootstrap, demand, signal } = input;
  const { credentials, serverHttpBaseUrl, savedSecretOperationContext } = bootstrap;
  const { skillsRead } = createCliActionDeps({
    token: credentials.token, credentials, sessionId, mode: 'plain', ctx: null,
    serverId: bootstrap.attribution.serverId, serverHttpBaseUrl,
    savedSecretOperationContext, isCredentialCurrent: () => bootstrap.isCurrent(signal),
    getCurrentSessionSkillItems: () => signal.aborted ? null : [demand.item],
  });
  if (!skillsRead || (demand.request.sessionId && demand.request.sessionId !== sessionId)) {
    return { ok: false, errorCode: 'not_found', error: 'not_found' };
  }
  const result = await skillsRead({ ...demand.request, signal }, { surface: 'mcp' });
  const failure = ActionExecuteFailureSchema.safeParse(result);
  return failure.success ? failure.data : { ok: true, result: SkillReadResultV1Schema.parse(result) };
}

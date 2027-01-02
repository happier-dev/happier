import { PluginError } from '@happier-dev/cli-common/plugins/errors';

import { ActionExecuteFailureSchema, type ActionExecuteResult } from '@happier-dev/protocol/actions/actionExecutionResult';
import { SkillReadResultV1Schema } from '@happier-dev/protocol/prompts/library/skills/skillReadV1';
import type { RestrictedSessionStartValuesV1 } from '@happier-dev/protocol/sessions/creation/restrictedSessionStartValuesV1';

import type { RunnerAdmittedFacts, RunnerAdmittedFactsDemand } from '@/agent/runtime/session/process/agentRuntimeDaemonServiceProtocol';
import { SelectedSkillsFactsSchema } from '@/agent/runtime/session/process/selectedSessionCapabilityProtocol';
import { homeInterruption, isHomeReconnectInterruption } from '@/api/client/retryHomeOperation';
import { readRequiredRunSkillFailure, resolveRunnerSkills, type RunnerSkillsResult } from '@/prompts/skills/runtime/resolveRunnerSkills';
import { readSkillInLibrary } from '@happier-dev/protocol/prompts/library/promptLibraryActionOperations';
import { createStartSkillSource, type StartSkills } from '@/prompts/skills/runtime/startSkills';
import { createCliActionDeps } from '@/session/actions/createCliActionDeps';
import type { SkillStore } from '@/prompts/skills/store/skillStore';

import { readAdmittedSessionCapabilitySource, type AdmittedSessionCapabilitySource } from './readAdmittedSessionCapabilitySource';

type SelectedSkillsFacts = Extract<RunnerAdmittedFacts, { kind: 'selected_skills' }>;

/** A failed preparation, or a skill a Run was asked for by name and can't have, is refused by its own reason. */
function admitSkillsFacts(skills: RunnerSkillsResult, { runId, lifecycle, capabilitySelection, reopeningRetainedRun }: Pick<
  Parameters<typeof prepareAdmittedSessionSkills>[0], 'runId' | 'lifecycle' | 'capabilitySelection' | 'reopeningRetainedRun'
>): SelectedSkillsFacts | null {
  if (skills.unavailableReason === 'scope-retired' || skills.unavailableReason === 'requester_account_context_unavailable') return null;
  // A starting Session opens without its Skills when their folders can't be read; the plan it gets says so.
  const opensWithout = runId === undefined && lifecycle === 'start' && skills.unavailableReason === 'native_scan_failed';
  const failure = skills.unavailable && !opensWithout ? skills.unavailableReason ?? 'skill_plan_unavailable'
    : readRequiredRunSkillFailure(skills, capabilitySelection, reopeningRetainedRun);
  if (failure) throw new PluginError({ code: failure, message: 'Selected skill preparation was refused' },
    isHomeReconnectInterruption(skills) ? { cause: homeInterruption(skills) } : undefined);
  return SelectedSkillsFactsSchema.parse({
    kind: 'selected_skills',
    plan: skills.plan,
    ...(runId === undefined && skills.selectedIds ? { selectedIds: skills.selectedIds } : {}),
    ...(runId === undefined && skills.appliedSelection ? { appliedSelection: skills.appliedSelection } : {}),
    ...(skills.delivery ? { delivery: skills.delivery } : {}),
    indexItems: skills.indexItems,
    ...(runId === undefined && skills.incomplete ? { incomplete: true } : {}),
    ...(skills.reach?.inheritedProject ? { inheritedProject: skills.reach.inheritedProject } : {}),
  });
}

/**
 * Prepares a Session or attached Run's selected skills under the Session requester's
 * daemon-held custody. The client receives only the prepared delivery/index
 * projection, never the captured Account operation or its credentials.
 */
export async function prepareAdmittedSessionSkills(input: Omit<Parameters<typeof readAdmittedSessionCapabilitySource>[0], 'bootstrap'> & Readonly<{
  /** Absent for a start without a sign-in: its person's Account is closed here too. */
  bootstrap?: Parameters<typeof readAdmittedSessionCapabilitySource>[0]['bootstrap'];
  runId?: string;
  reopeningRetainedRun?: true;
  lifecycle?: 'start' | 'reapply' | 'observe';
  accountChangesCursor?: number;
  contributes?: Parameters<typeof resolveRunnerSkills>[0]['contributes'];
  skillRuntimeRegistry?: Parameters<typeof resolveRunnerSkills>[0]['skillRuntimeRegistry'];
  /** The attached Run has already captured the Session source and admitted Settings. */
  admittedSource?: AdmittedSessionCapabilitySource;
  isCurrent(): Promise<boolean>;
  machineId: string;
  directory: string;
  home?: string | null;
  agentId: string;
  agentHasActionChannel: boolean;
  /** The daemon owns folder materialization under the captured requester custody. */
  skillStore?: Pick<SkillStore, 'ensureSkillSessionDir'>;
  capabilitySelection?: import('@happier-dev/protocol').SessionCapabilitySelectionV1;
  projectContext?: import('@happier-dev/protocol/projects/projectSessionDefaultsSelectionV1').ProjectSessionDefaultsContextSelectionV1;
  /** The Skills that came with this Session's start, whose person's Account is closed here. */
  startSkills?: StartSkills;
  /** What that start said about them. Unlike their files, a daemon restart keeps it. */
  startValues?: Pick<RestrictedSessionStartValuesV1, 'skills' | 'skillsIncomplete'>;
}>): Promise<SelectedSkillsFacts | null> {
  const { bootstrap } = input;
  if (!bootstrap || bootstrap.settingsWithheld) {
    // A start that brought no skills means there are none. When skills it named are gone, or its person's rules couldn't be
    // read, the Session says so. A Run in it starts without them, unless it was asked for with a skill or Project of its own.
    const { startSkills, startValues, runId } = input;
    if (runId === undefined && !startSkills && (startValues?.skills || startValues?.skillsIncomplete)) return null;
    const skills = await resolveRunnerSkills({ ownerKey: runId === undefined ? input.sessionId : `${input.sessionId}/runs/${runId}`,
      agentId: input.agentId, machineId: input.machineId, directory: input.directory, home: input.home, sessionMetadata: null,
      run: { kind: 'sealed', ...(startSkills ? { startSkills } : {}) }, lifecycle: input.lifecycle, contributes: input.contributes,
      ...(input.capabilitySelection ? { capabilitySelection: input.capabilitySelection } : {}),
      ...(input.projectContext ? { projectContext: input.projectContext } : {}),
      agentHasActionChannel: input.agentHasActionChannel, isCurrent: input.isCurrent,
    }, input.skillStore ? { ensureSessionDir: input.skillStore.ensureSkillSessionDir } : undefined);
    return admitSkillsFacts(skills, input);
  }
  const source = input.admittedSource ?? await readAdmittedSessionCapabilitySource({ ...input, bootstrap });
  if (!source || (!input.admittedSource && !await bootstrap.ensureAccountSettingsCurrent(input.signal))) return null;
  if (input.accountChangesCursor !== undefined) {
    await bootstrap.syncLaunchCatalogChanges?.(input.accountChangesCursor, input.signal);
  }
  const accountSnapshot = bootstrap.savedSecretOperationContext.readSnapshot();
  if (!accountSnapshot || !await input.isCurrent()) return null;
  const skills = await resolveRunnerSkills({
    ownerKey: input.runId === undefined ? input.sessionId : `${input.sessionId}/runs/${input.runId}`,
    lifecycle: input.lifecycle,
    contributes: input.contributes,
    skillRuntimeRegistry: input.skillRuntimeRegistry,
    agentId: input.agentId,
    machineId: input.machineId,
    directory: input.directory,
    home: input.home,
    sessionMetadata: source.metadata,
    ...(input.runId === undefined ? {
      credentials: bootstrap.credentials,
      accountSnapshot,
      operationContext: bootstrap.savedSecretOperationContext,
    } : { run: { kind: 'requester' as const, operationContext: bootstrap.savedSecretOperationContext } }),
    agentHasActionChannel: input.agentHasActionChannel,
    ...(input.capabilitySelection ? { capabilitySelection: input.capabilitySelection } : {}),
    ...(input.projectContext ? { projectContext: input.projectContext } : {}),
    isCurrent: async () => await input.isCurrent() && await bootstrap.isCurrent(input.signal),
  }, input.skillStore ? { ensureSessionDir: input.skillStore.ensureSkillSessionDir } : undefined);
  if (input.runId === undefined && input.lifecycle === 'start' && skills.reach?.rules === null
    && !isHomeReconnectInterruption(skills)) return null;
  return admitSkillsFacts(skills, input);
}

/** Opens only the selected entry using the captured requester’s Account. */
export async function readAdmittedSessionSkillBody(input: Readonly<{
  sessionId: string;
  bootstrap?: Parameters<typeof readAdmittedSessionCapabilitySource>[0]['bootstrap'];
  demand: Extract<RunnerAdmittedFactsDemand, { kind: 'selected_skill_body' }>;
  signal: AbortSignal;
  startSkills?: StartSkills;
}>): Promise<ActionExecuteResult> {
  const { sessionId, bootstrap, demand, signal, startSkills } = input;
  if (startSkills) {
    // The files the start brought are all there is of these Skills on this Machine: no library revision and no usage row.
    const read = await readSkillInLibrary({ request: demand.request, sessionItems: [demand.item], signal, store: { read: async skillId => {
      if (!startSkills.contents.has(skillId)) return null;
      const stored = await createStartSkillSource(startSkills).read(skillId);
      return stored && { ...stored, id: skillId, revision: { headerVersion: 1, bodyVersion: 1 } };
    } } });
    return 'skillId' in read ? { ok: true, result: read } : read;
  }
  if (!bootstrap) return { ok: false, errorCode: 'not_found', error: 'not_found' };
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

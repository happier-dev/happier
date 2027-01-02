import { PromptStackPreparationError } from '@happier-dev/protocol/prompts/library/resolvePromptStackSystemAppendBlocksV1';
import { readSessionAccessProjectionRoleV1 } from '@happier-dev/protocol/sessions/access/sessionEffectiveAccessV1';
import { createStoredReadSchema } from '@happier-dev/protocol/json/storedReadSchema';
import { migrateRetainedSessionWorkContextV1, readSessionMemoryEnabledV1,
  SessionDisabledInheritedEntryIdsV1Schema } from '@happier-dev/protocol/sessions/context/sessionContextV1';
import { REQUESTER_ADMITTED_FACTS_UNAVAILABLE, type AgentRuntimeDaemonServiceResponseV1,
  type RunnerAdmittedFacts, type RunnerAdmittedFactsDemand } from '@/agent/runtime/session/process/agentRuntimeDaemonServiceProtocol';
import { prepareSessionPromptStackInputs } from '@/agent/prompting/coding/sessionPromptStack';
import { classifySessionProjectPreparationRefusal, readSessionProjectDesignPrompt, readSessionProjectPromptContext,
  type SessionProjectPreparationReason } from '@/agent/prompting/coding/sessionProjectPromptStack';
import { HomeReadPreparationError, classifyHomeReadPreparationError, recordPromptPreparationFailure } from '@/agent/prompts/library/homeReadPreparationError';
import { resolveCliPromptStackSystemAppendBlocks, withCliPromptLibraryArtifactReader,
  type CliPromptLibraryArtifactReader } from '@/agent/prompts/library/resolveCliPromptStackSystemAppendBlocks';
import { classifyServerEndpointError } from '@/api/client/classifyServerEndpointError';
import { isHomeReconnectInterruption } from '@/api/client/retryHomeOperation';
import { tryDecryptSessionOwnerMetadataView } from '@/session/transport/encryption/sessionEncryptionContext';
import { fetchSessionById } from '@/session/transport/http/sessionsHttp';
import type { RestrictedStartPromptsV1 } from '@happier-dev/protocol/sessions/creation/restrictedStartPromptsV1';
import type { AdmittedRequesterSessionBootstrap } from '../sessionEncryption/requesterSessionCredentials';

const StoredDisabledEntriesSchema = createStoredReadSchema(SessionDisabledInheritedEntryIdsV1Schema);
type Demand = Extract<RunnerAdmittedFactsDemand, { kind: 'session_prompt_sources' | 'session_project_prompt' | 'prompt_library_sources' }>;
type Combined = Extract<RunnerAdmittedFacts, { kind: 'session_prompt_sources' }>;
type Project = NonNullable<Combined['project']>;
type Sources = NonNullable<Combined['sources']>;
type Context = Readonly<{
  demand: Demand;
  sessionId: string;
  machineId: string;
  bootstrap: AdmittedRequesterSessionBootstrap;
  signal?: AbortSignal;
}>;

function projectFailure(code: string, retryable = false): Extract<Project, { ok: false }> {
  return { ok: false, error: { code, message: code, retryable } };
}

function classifyProjectFailure(error: unknown, terminalReason: SessionProjectPreparationReason): Project {
  recordPromptPreparationFailure('project', error);
  const retryable = error instanceof Error && (error.cause instanceof HomeReadPreparationError && error.cause.classification.retryable
    || 'retryable' in error && error.retryable === true);
  if (retryable || classifyServerEndpointError(error).retryable) return projectFailure('preparation_pending', true);
  const refusal = classifySessionProjectPreparationRefusal(error instanceof Error && 'code' in error ? error.code : undefined);
  return projectFailure(refusal?.reason ?? terminalReason);
}

function classifySourcesFailure(error: unknown): Sources {
  recordPromptPreparationFailure('prompt-library.sources', error);
  const classified = classifyHomeReadPreparationError(error);
  if (classified instanceof PromptStackPreparationError) return { status: 'refused', reason: classified.reason };
  if (error instanceof Error && 'status' in error && error.status === 'preparation_pending') {
    return { status: 'refused', reason: 'unavailable' };
  }
  throw error;
}

/** A prompt plan reads both lists again when its Home is back. The voice and review readers keep their own answer. */
function throwStartHomeAway(demand: Demand, error: unknown): void {
  if (demand.kind === 'session_prompt_sources' && isHomeReconnectInterruption(error)) throw error;
}

async function renderProject(input: Context, projectKey: string | null | undefined, metadata: Record<string, unknown> | null,
  reader: CliPromptLibraryArtifactReader): Promise<Project> {
  const { sessionId, bootstrap, signal } = input;
  if (projectKey === null) return { ok: true, blocks: [], designPrompt: null };
  if (!projectKey || !metadata) return projectFailure('project_association_unavailable');
  const { credentials, savedSecretOperationContext: operationContext, attribution: { serverId, accountId } } = bootstrap;
  const projectInput = { credentials, metadata, machineId: input.machineId, signal, serverId, operationContext, admittedProjectKey: projectKey };
  let terminalReason: SessionProjectPreparationReason = 'project_source_unavailable';
  try {
    const project = await readSessionProjectPromptContext(projectInput);
    // Moved into a folder without a Project: Home's key still names the one left behind.
    if (project.projectKey === null) return { ok: true, blocks: [], designPrompt: null };
    terminalReason = 'project_prompt_entry_unavailable';
    const work = migrateRetainedSessionWorkContextV1(metadata.work);
    const [{ blocks }, designPrompt] = await Promise.all([
      resolveCliPromptStackSystemAppendBlocks({
        surface: 'coding', credentials, signal, operationContext, scope: { serverId, accountId, sessionId, projectKey: project.projectKey },
        projectEntries: project.entries, memoryEnabled: readSessionMemoryEnabledV1(metadata),
        disabledInheritedEntryIds: Array.isArray(work.disabledInheritedEntryIds)
          ? StoredDisabledEntriesSchema.parse(work.disabledInheritedEntryIds) : [],
      }, reader),
      project.designSystem ? readSessionProjectDesignPrompt({
        ...projectInput, designSystem: project.designSystem, designBreakpoints: project.designBreakpoints,
      }) : null,
    ]);
    return { ok: true, blocks, designPrompt };
  } catch (error) {
    signal?.throwIfAborted();
    throwStartHomeAway(input.demand, error);
    return classifyProjectFailure(error, terminalReason);
  }
}

async function renderSources(input: Context, metadata: Record<string, unknown>,
  reader: CliPromptLibraryArtifactReader): Promise<Sources> {
  const { sessionId, bootstrap: { credentials, savedSecretOperationContext: operationContext, attribution: { serverId } }, signal } = input;
  try {
    const prepared = await prepareSessionPromptStackInputs({ credentials, metadata, sessionId, machineId: input.machineId,
      serverId, signal, operationContext, projectEntries: [] });
    const render = (layers: Pick<typeof prepared, 'accountEntries' | 'profileEntries' | 'sessionEntries'>) =>
      resolveCliPromptStackSystemAppendBlocks({ surface: 'coding', credentials, signal, operationContext,
        scope: prepared.scope, memoryEnabled: prepared.memoryEnabled,
        disabledInheritedEntryIds: prepared.disabledInheritedEntryIds, projectEntries: [], ...layers }, reader);
    // Keep Project text between these two lists. Pass one reader across the layers.
    const [inherited, session] = await Promise.all([
      render({ accountEntries: prepared.accountEntries ?? [], profileEntries: prepared.profileEntries ?? [], sessionEntries: [] }),
      render({ accountEntries: [], profileEntries: [], sessionEntries: prepared.sessionEntries }),
    ]);
    prepared.assertCurrentAccount();
    const incomplete = [...inherited.admittedEntries, ...session.admittedEntries]
      .some(entry => entry.outcome === 'unavailable' && entry.reason === 'not_found');
    return { status: 'ready', inheritedBlocks: inherited.blocks, sessionBlocks: session.blocks, incomplete };
  } catch (error) {
    signal?.throwIfAborted();
    throwStartHomeAway(input.demand, error);
    return classifySourcesFailure(error);
  }
}

/** The prompts the requester's start brought, with those of their Project: all there is when this Machine can't open their Account. */
export function readBroughtPromptSources({ inheritedBlocks = [], sessionBlocks = [], incomplete }: Partial<RestrictedStartPromptsV1> = {}): Sources {
  return { status: 'ready', inheritedBlocks, sessionBlocks, incomplete: incomplete === true };
}

/** Read the placed Session once with its own Account, then render the requested prompt layers. */
export async function readAdmittedSessionPromptSources(input: Context & Readonly<{
  startPrompts?: RestrictedStartPromptsV1;
  startPromptBehavior?: Combined['codingPromptBehaviorV1'];
  isCurrent(): Promise<boolean>;
}>): Promise<AgentRuntimeDaemonServiceResponseV1> {
  const { demand, sessionId, bootstrap, signal } = input;
  const { credentials, accountEncryptionMode, savedSecretOperationContext: operationContext } = bootstrap;
  const unavailable: AgentRuntimeDaemonServiceResponseV1 = demand.kind === 'session_project_prompt'
    ? projectFailure(REQUESTER_ADMITTED_FACTS_UNAVAILABLE) : { ok: false, error: {
      code: REQUESTER_ADMITTED_FACTS_UNAVAILABLE, message: 'Requester Session facts are unavailable',
    } };
  const respond = (project: Combined['project'], sources: Combined['sources']): AgentRuntimeDaemonServiceResponseV1 => {
    if (demand.kind === 'session_project_prompt') {
      if (!project) return unavailable;
      if (!project.ok) return project;
      return { ok: true, result: { kind: 'admitted_facts', facts: {
        kind: demand.kind, blocks: project.blocks, designPrompt: project.designPrompt,
      } } };
    }
    if (demand.kind === 'prompt_library_sources') {
      if (!sources) return unavailable;
      return { ok: true, result: { kind: 'admitted_facts', facts: { kind: demand.kind, sources } } };
    }
    return { ok: true, result: { kind: 'admitted_facts', facts: { kind: demand.kind, project, sources,
      ...(bootstrap.settingsWithheld && input.startPromptBehavior ? { codingPromptBehaviorV1: input.startPromptBehavior } : {}),
    } } };
  };
  const includesProject = demand.kind === 'session_prompt_sources' && demand.includeProject;
  const wantsSources = demand.kind !== 'session_project_prompt' && !bootstrap.settingsWithheld;
  const brought = bootstrap.settingsWithheld ? readBroughtPromptSources(input.startPrompts) : null;
  const wantsProject = demand.kind === 'session_project_prompt' || includesProject && !brought;
  const current = async () => await bootstrap.isCurrent(signal) && await input.isCurrent();
  if (!wantsProject && !wantsSources) return await current()
    ? respond(brought && includesProject ? { ok: true, blocks: [], designPrompt: null } : null, brought) : unavailable;
  let rawSession;
  try {
    rawSession = await fetchSessionById({
      reason: 'session-control', token: credentials.token, sessionId, serverUrl: bootstrap.serverHttpBaseUrl, signal,
    });
  } catch (error) {
    signal?.throwIfAborted();
    if (!await current()) return unavailable;
    throwStartHomeAway(demand, error);
    return respond(wantsProject ? classifyProjectFailure(error, 'project_association_unavailable') : null,
      wantsSources ? classifySourcesFailure(error) : brought);
  }
  if (!rawSession || rawSession.id !== sessionId || readSessionAccessProjectionRoleV1(rawSession) !== 'owner'
    || !await current()) return unavailable;
  const { projectKey } = rawSession;
  const metadata = wantsSources || projectKey !== null
    ? tryDecryptSessionOwnerMetadataView({ rawSession, credentials, accountEncryptionMode }) : null;
  const { serverId } = bootstrap.attribution;
  const [project, sources] = await withCliPromptLibraryArtifactReader(reader => Promise.allSettled([
    wantsProject ? renderProject(input, projectKey, metadata, reader) : null,
    wantsSources && metadata ? renderSources(input, metadata, reader) : null,
  ]), { credentials, operationContext, serverId, signal });
  if (!await current()) return unavailable;
  if (project.status === 'rejected') throw project.reason;
  if (sources.status === 'rejected') throw sources.reason;
  return respond(project.value, sources.value ?? brought);
}

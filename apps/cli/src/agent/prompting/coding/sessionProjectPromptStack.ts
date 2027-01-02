import type { PromptStackEntryV1 } from '@happier-dev/protocol/prompts/library/promptStacksV1';
import { readSessionProjectAccountRows, resolveSessionProjectKey, type SessionProjectAccountRowsReader,
  type SessionProjectPromptStackInput, type SessionProjectKeyResolution } from '@/workspaces/resolveSessionProjectKey';
import { createCliProjectSourceActionDeps } from '@/session/actions/projectSourceActionDeps';
import { resolveCliPromptStackSystemAppendBlocks, withCliPromptLibraryArtifactReader } from '@/agent/prompts/library/resolveCliPromptStackSystemAppendBlocks';
import { resolveServerHttpBaseUrl, runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { configuration } from '@/configuration';
import { ProjectSourcesReadOutputV1Schema } from '@happier-dev/protocol/projects/sources/projectSourceV1';
import { migrateProjectPromptStackSkillRules, readProjectAccountRows, readProjectAccountRowsObservation,
  type ProjectStackSkillMigrationResult, type ProjectAccountRowsObservation } from '@/workspaces/projectAccountRows';
import { projectSourceContextV1, readProjectContextEntriesV1, REVIEW_INSTRUCTIONS_PROJECT_CONTEXT_ENTRY_ID_V1 } from '@happier-dev/protocol/projects/projectContextV1';
import { DESIGN_SYSTEM_ARTIFACT_KIND_V1 } from '@happier-dev/protocol/artifacts/artifactKindV1';
import { resolveProjectContextSourceV1, resolveSessionProjectPromptSourceV1 } from '@happier-dev/protocol/projects/projectListProjectionV1';
import type { QualifiedProjectKeyV1, WorkspaceRefV1 } from '@happier-dev/protocol/workspaces/workspaceRefV1';
import { isServerProfileHomeIdentity } from '@/server/serverProfiles';
import { classifyHomeReadPreparationError, HomeReadPreparationError, recordPromptPreparationFailure } from '@/agent/prompts/library/homeReadPreparationError';
import { classifyServerEndpointError } from '@/api/client/classifyServerEndpointError';
import { homeInterruption } from '@/api/client/retryHomeOperation';

export type { SessionProjectPromptStackInput } from '@/workspaces/resolveSessionProjectKey';

type SessionProjectPromptContext = Readonly<{
  entries: readonly PromptStackEntryV1[]; projectKey: string | null;
  workspaceRef?: WorkspaceRefV1 | null;
  designSystem?: NonNullable<ReturnType<typeof projectSourceContextV1>['designSystem']> & Readonly<{ projectSourceId: string }>;
  designBreakpoints?: ReturnType<typeof projectSourceContextV1>['designBreakpoints'];
}>;
type SessionProjectPromptStackResult = SessionProjectPromptContext & Readonly<{ skillMigration: ProjectStackSkillMigrationResult }>;
type ResolvedSessionProjectPromptAssociation = Extract<SessionProjectKeyResolution, { kind: 'resolved' }>
  & Readonly<{ sourceSelection: ReturnType<typeof resolveSessionProjectPromptSourceV1> }>;

const SESSION_PROJECT_PREPARATION_REQUIREMENT = {
  project_association_unavailable: 'optional',
  project_source_unavailable: 'optional',
  project_prompt_entry_unavailable: 'required',
} as const;
export type SessionProjectPreparationReason = keyof typeof SESSION_PROJECT_PREPARATION_REQUIREMENT;

export function classifySessionProjectPreparationRefusal(code: unknown) {
  if (typeof code !== 'string' || !Object.hasOwn(SESSION_PROJECT_PREPARATION_REQUIREMENT, code)) return null;
  const reason = code as SessionProjectPreparationReason;
  return { reason, requirement: SESSION_PROJECT_PREPARATION_REQUIREMENT[reason] };
}

export function throwSessionProjectPreparationPending(
  reason: SessionProjectPreparationReason,
  retryable = false,
  cause?: unknown,
): never {
  throw Object.assign(new Error(reason), {
    code: retryable ? 'preparation_pending' : reason,
    status: 'preparation_pending', reason, retryable, details: { v: 1, source: 'dependency_failure' },
    ...homeInterruption(cause),
  });
}

async function resolveSessionProjectPromptAssociation(input: SessionProjectPromptStackInput,
  readRows: SessionProjectAccountRowsReader = readProjectAccountRows) {
  let workspaceRefs: readonly WorkspaceRefV1[] = [];
  const association = await resolveSessionProjectKey(input, async rowsInput => {
    const { selection } = rowsInput;
    // The exact checkout still identifies the Session. Source inheritance needs
    // its Project's siblings, so use the same Home census for both decisions.
    const rows = await readRows('key' in selection && selection.key.kind === 'workspace-ref' ? { ...rowsInput,
      selection: { kinds: ['workspace-ref'], serverId: selection.key.serverId },
    } : rowsInput);
    workspaceRefs = rows.workspaceRefs;
    return rows;
  });
  if (association.kind !== 'resolved') return association;
  return { ...association, sourceSelection: resolveSessionProjectPromptSourceV1({ checkout: association.workspaceRef, workspaceRefs }) };
}

export type SessionProjectPromptStackPreparation = Readonly<{
  resolve(input: Pick<SessionProjectPromptStackInput, 'metadata' | 'machineId' | 'directory'>): Promise<SessionProjectPromptStackResult>;
  assertCurrent(): Promise<void>;
}>;

/** One fresh Project observation for a finite multi-Session preparation, never reused by another request. */
export function createSessionProjectPromptStackPreparation(binding: Readonly<{
  credentials: SessionProjectPromptStackInput['credentials']; serverId: string; signal?: AbortSignal;
}>): SessionProjectPromptStackPreparation {
  const serverHttpBaseUrl = resolveServerHttpBaseUrl();
  let observation: Promise<ProjectAccountRowsObservation> | undefined;
  const contexts = new Map<string, Promise<SessionProjectPromptStackResult>>();
  const assertCurrent = async () => {
    binding.signal?.throwIfAborted();
    if (observation && !await (await observation).isCurrent()) throwSessionProjectPreparationPending('project_association_unavailable');
    binding.signal?.throwIfAborted();
  };
  const readRows: SessionProjectAccountRowsReader = async input => {
    observation ??= runWithServerHttpBaseUrl(serverHttpBaseUrl, () => readProjectAccountRowsObservation(input));
    const current = await observation;
    await assertCurrent();
    return current.snapshot;
  };
  return { assertCurrent, resolve: async local => {
    binding.signal?.throwIfAborted();
    const input = { ...binding, metadata: local.metadata, machineId: local.machineId, directory: local.directory };
    const resolved = await resolveSessionProjectPromptAssociation(input, readRows);
    if (resolved.kind === 'none') return { entries: [], projectKey: null, skillMigration: { status: 'ready' } };
    if (resolved.kind === 'pending') return throwSessionProjectPreparationPending(resolved.reason);
    // Association remains per Session. Only the selected Project's identical
    // source/context read is shared, not its Session attachments or exclusions.
    const key = JSON.stringify([resolved.projectKey, resolved.sourceSelection.kind === 'source' ? resolved.sourceSelection.sourceId : null]);
    let context = contexts.get(key);
    if (!context) {
      context = readResolvedSessionProjectPromptContext(input, resolved, serverHttpBaseUrl)
        .then(value => withProjectPromptSkillMigration(input, value, serverHttpBaseUrl));
      contexts.set(key, context);
    }
    const result = await context;
    await assertCurrent();
    return { ...result, workspaceRef: resolved.workspaceRef };
  } };
}

/** Read a named Project without Session inference or preparation-time mutations. */
export async function readCliProjectPromptStackContext(input: Readonly<{
  credentials: SessionProjectPromptStackInput['credentials']; projectRef: QualifiedProjectKeyV1; signal?: AbortSignal;
}>): ReturnType<typeof readProjectContextEntriesV1> {
  const { credentials, projectRef, signal } = input;
  const sourceOwner = createCliProjectSourceActionDeps({ serverHttpBaseUrl: resolveServerHttpBaseUrl(),
    admitAccount: async target => await isServerProfileHomeIdentity(projectRef.serverId, target)
      ? null : { ok: false, errorCode: 'server_scope_mismatch', error: 'server_scope_mismatch' },
    resolveRequestHeaders: () => ({ Authorization: `Bearer ${credentials.token}` }),
  });
  return readProjectContextEntriesV1({
    readRows: async () => {
      const refs = await readProjectAccountRows({ credentials, serverId: projectRef.serverId, signal,
        selection: { kinds: ['workspace-ref'], serverId: projectRef.serverId } });
      const association = resolveProjectContextSourceV1({ projectRef, workspaceRefs: refs.workspaceRefs, organizationPresent: false });
      if (association.kind === 'source') return { workspaceRefs: refs.workspaceRefs, organizations: [] };
      const organization = await readProjectAccountRows({ credentials, serverId: projectRef.serverId, signal,
        selection: { key: { kind: 'project-organization', ...projectRef } } });
      return { workspaceRefs: refs.workspaceRefs, organizations: organization.organizations };
    },
    readSource: request => sourceOwner.projectSourcesRead!(request, { signal }),
  }, projectRef);
}

export async function resolveSessionProjectPromptStack(input: SessionProjectPromptStackInput): Promise<SessionProjectPromptStackResult> {
  const serverHttpBaseUrl = input.operationContext?.serverHttpBaseUrl ?? resolveServerHttpBaseUrl();
  const project = await readSessionProjectPromptContext(input);
  return withProjectPromptSkillMigration(input, project, serverHttpBaseUrl);
}

/** Read the Session's Project prompt sources without invoking the skills migration. */
export async function readSessionProjectPromptContext(input: SessionProjectPromptStackInput): Promise<SessionProjectPromptContext> {
  input.signal?.throwIfAborted();
  const serverHttpBaseUrl = input.operationContext?.serverHttpBaseUrl ?? resolveServerHttpBaseUrl();
  const resolved = await resolveSessionProjectPromptAssociation(input);
  if (resolved.kind === 'none') return { entries: [], projectKey: null };
  if (resolved.kind === 'pending') return throwSessionProjectPreparationPending(resolved.reason);
  return readResolvedSessionProjectPromptContext(input, resolved, serverHttpBaseUrl);
}

/** Read only the review document for this checkout, using the Session's ordinary Project and document readers. */
export async function readReviewProjectInstructions(input: SessionProjectPromptStackInput & Readonly<{ accountId: string }>): Promise<readonly string[]> {
  const project = await readSessionProjectPromptContext(input).catch(error => {
    input.signal?.throwIfAborted();
    const refusal = classifySessionProjectPreparationRefusal(error instanceof Error && 'code' in error ? error.code : undefined);
    if (refusal?.requirement !== 'optional') throw error;
    recordPromptPreparationFailure('project', error);
    return null;
  });
  const entry = project?.entries.find(entry => entry.id === REVIEW_INSTRUCTIONS_PROJECT_CONTEXT_ENTRY_ID_V1);
  if (!project?.projectKey || !entry) return [];
  const serverId = input.serverId ?? input.credentials.requesterSessionCredentialScope?.serverId ?? configuration.activeServerId;
  const { blocks } = await resolveCliPromptStackSystemAppendBlocks({
    surface: 'coding', credentials: input.credentials, signal: input.signal, operationContext: input.operationContext,
    scope: { serverId, accountId: input.accountId, projectKey: project.projectKey }, projectEntries: [entry],
  });
  return blocks;
}

async function withProjectPromptSkillMigration(input: SessionProjectPromptStackInput,
  project: SessionProjectPromptContext, serverHttpBaseUrl: string): Promise<SessionProjectPromptStackResult> {
  const { projectKey, entries } = project;
  const serverId = input.serverId ?? input.credentials.requesterSessionCredentialScope?.serverId ?? configuration.activeServerId;
  const skillMigration = projectKey === null ? { status: 'ready' as const }
    : await migrateProjectPromptStackSkillRules({ credentials: input.credentials, serverId, serverHttpBaseUrl,
        projectKey, entries, signal: input.signal, operationContext: input.operationContext });
  return { ...project, skillMigration };
}

export async function readSessionProjectDesignPrompt(input: Readonly<{
  designSystem: NonNullable<SessionProjectPromptStackResult['designSystem']>;
  designBreakpoints?: SessionProjectPromptStackResult['designBreakpoints'];
  credentials: SessionProjectPromptStackInput['credentials']; serverId: string; signal?: AbortSignal;
  operationContext?: SessionProjectPromptStackInput['operationContext'];
}>): Promise<string> {
  const unavailable = () => Object.assign(new Error('artifact_unavailable'), { code: 'artifact_unavailable' });
  try {
    const opened = await withCliPromptLibraryArtifactReader(
      reader => reader.readProjectRevision(input.designSystem.ref, {
        bodyVersion: input.designSystem.revision.bodyVersion, projectSourceId: input.designSystem.projectSourceId,
      }), input);
    if (!opened || opened.artifact.header.kind !== DESIGN_SYSTEM_ARTIFACT_KIND_V1) throw unavailable();
    const { projectDesignPromptText } = await import('@happier-dev/plugins-design/project-prompt');
    const text = projectDesignPromptText(opened.artifact.body, opened.bytes, input.designBreakpoints);
    if (text === null) throw unavailable();
    return text;
  } catch (error) {
    input.signal?.throwIfAborted();
    if (error instanceof Error && error.cause instanceof HomeReadPreparationError && error.cause.classification.retryable) throw error;
    throw unavailable();
  }
}

async function readResolvedSessionProjectPromptContext(input: SessionProjectPromptStackInput,
  resolved: ResolvedSessionProjectPromptAssociation,
  serverHttpBaseUrl: string): Promise<SessionProjectPromptContext> {
  const serverId = input.serverId ?? input.credentials.requesterSessionCredentialScope?.serverId ?? configuration.activeServerId;
  const workspaceRef = resolved.workspaceRef;
  let entries: readonly PromptStackEntryV1[];
  let designSystem: SessionProjectPromptContext['designSystem'];
  let designBreakpoints: SessionProjectPromptContext['designBreakpoints'];
  const { sourceSelection } = resolved;
  if (sourceSelection.kind === 'source') {
    const sourceOwner = createCliProjectSourceActionDeps({
      serverHttpBaseUrl,
      preserveReadTransportErrors: true,
      admitAccount: async target => await isServerProfileHomeIdentity(serverId, target)
        ? null : { ok: false, errorCode: 'server_scope_mismatch', error: 'server_scope_mismatch' },
      resolveRequestHeaders: () => ({ Authorization: `Bearer ${input.credentials.token}` }),
    });
    const result = await sourceOwner.projectSourcesRead!({ serverId, sourceId: sourceSelection.sourceId }, { signal: input.signal })
      .catch(error => {
        input.signal?.throwIfAborted();
        return throwSessionProjectPreparationPending('project_source_unavailable', classifyServerEndpointError(error).retryable, error);
      });
    const source = ProjectSourcesReadOutputV1Schema.safeParse(result);
    input.signal?.throwIfAborted();
    if (!source.success || !source.data.ok) return throwSessionProjectPreparationPending('project_source_unavailable');
    const context = projectSourceContextV1(source.data.source, serverId);
    entries = context.entries;
    designSystem = context.designSystem && { ...context.designSystem, projectSourceId: source.data.source.id };
    designBreakpoints = context.designBreakpoints;
  } else {
    try {
      const organization = await runWithServerHttpBaseUrl(serverHttpBaseUrl, () => readSessionProjectAccountRows(input,
        { key: { kind: 'project-organization', serverId: workspaceRef.serverId, projectKey: resolved.projectKey } }));
      const personal = organization.organizations.find(row => row.key.serverId === workspaceRef.serverId
        && row.key.projectKey === resolved.projectKey)?.value.promptStack ?? [];
      entries = personal.map(entry => ({ ...entry, ref: { ...entry.ref, serverId: entry.ref.serverId ?? serverId } }));
    } catch (error) {
      input.signal?.throwIfAborted();
      throw classifyHomeReadPreparationError(error);
    }
  }
  input.signal?.throwIfAborted();
  return { entries, projectKey: resolved.projectKey, workspaceRef,
    ...(designSystem ? { designSystem, designBreakpoints } : {}),
  };
}

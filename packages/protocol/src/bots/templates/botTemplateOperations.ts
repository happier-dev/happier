import { gt as semverGt } from 'semver';
import { RegistryFetchErrorV1 } from '../../registries/registryListV1.js';
import { readActionFailureEnvelope } from '../../actions/executor/actionFailureEnvelope.js';
import type { HomeHubArtifactTransportV1, HomeHubArtifactV1 } from '../../home/homeHubArtifactV1.js';
import type { ArtifactAccessGrantSetInputV1 } from '../../artifacts/artifactAccessV1.js';
export { projectBotTemplateInitialTriggersV1 } from './templateSetupV1.js';
export { bestEffortReportBotTemplateAcceptedVersionV1 } from './templateAcceptedVersionsV1.js';
import type { ArtifactListSelectionOptionsV1 } from '../../artifacts/artifactListSelectionV1.js';
import type { ArtifactKindCoverageV1 } from '../../artifacts/artifactKindV1.js';
import { artifactSavedByFromActionContextV1 } from '../../artifacts/artifactBinaryV1.js';
import type { ActionExecutorContext, ActionExecuteFailure, HostReviewedChildrenPreparationV1, HostReviewedChildrenPreparationRequestV1 } from '../../actions/executor/types.js';
import { SkillReadResultV1Schema } from '../../prompts/library/skills/skillReadV1.js';
import { readSessionCapabilitySelectionFromMetadataV1 } from '../../reach/sessionCapabilityMetadataV1.js';
import { readSessionCapabilityOverrideV1 } from '../../reach/sessionCapabilitySelectionV1.js';
import { prepareBotTemplateInstantiationV1, type BotTemplateRecipientPortV1 } from './templateInstantiationOperations.js';
import type { BotTemplateAuthoredDraftInputV1 } from './botTemplateActionSchemasV1.js';
import type { AgentExecutionTargetV1 } from '../../agents/executionTargetV1.js';
import { buildBackendTargetKeyV2 } from '../../backends/targets/backendTargetRefV2.js';
import { LaunchProfileV2Schema, SESSION_PRESET_BODY_VERSION } from '../../profiles/v2/schema.js';
import { sessionSelectionToRoleEngineV1 } from '../../prompts/roles/roleArtifactV1.js';
import { resolveRoleDefinitionV1 } from '../../prompts/roles/resolveRoleSelectionV1.js';
import { roleInstructionsFromTextV1 } from '../../prompts/roles/roleInstructionsV1.js';
import { readSessionRolesV1 } from '../../prompts/roles/sessionRolesSnapshot.js';
import type { SessionModelSelection } from '../../providers/selection/schemas.js';
import { sameStrictJsonValue } from '../../json/strictJsonValue.js';
import { readSessionBotFaceV1 } from '../../sessions/identity/sessionBotFaceV1.js';
import { readBotTemplateArtifactV1, projectBotTemplateFaceV1, projectBotTemplateReleaseV1, projectBotTemplateArtifactHeaderV1, projectBotTemplateDraftPublicationV1, projectPortableBotTemplateDraftV1,
  createBotTemplateDefaultRoleV1, projectPortableBotTemplateStartsAsV1, type BotTemplateContentV1, BOT_TEMPLATE_ARTIFACT_KIND_V1, BotTemplateArtifactHeaderV1StoredSchema, resolveBotTemplateArtifactReleaseSourceV2,
  type BotTemplateArtifactV1, type BotTemplateDraftV1, type BotTemplateReleaseV1, type BotTemplateReleaseSourceV1, type BotTemplateReleaseSourceV2,
  type ResolvedBotTemplateReleaseV1 } from './botTemplateV1.js';
import { BotTemplateActionInputSchemasV1, type BotTemplateActionIdV1, type BotTemplateOpenInputV1,
  type BotTemplateDraftResultV1, type BotTemplatePreviewResultV1, type BotTemplateExportFileResultV1 } from './botTemplateActionsV1.js';
import { readBotTemplateUpdateDiffV1, mutateBotTemplateFollowV1, prepareBotTemplateUpdateV1 } from './templateUpdateOperations.js';

type SourceRef = BotTemplateDraftV1['sourceSessionRef'];
type DraftRef = Readonly<{ serverId: string; artifactId: string }>;
const signedInLinkInput = (artifactId: string) => ({ artifactId, audience: 'signed_in' as const, preserveExisting: true as const });
export type BotTemplateOperationPortV1 = Readonly<{
  artifacts: HomeHubArtifactTransportV1;
  /** The Session owner-private metadata transport also admits source ownership. */
  readDraftSource(source: SourceRef, context: ActionExecutorContext, messageIds?: readonly string[]): Promise<Readonly<{
    draftRef: DraftRef | null;
    metadata: Readonly<Record<string, unknown>>;
    agentTarget?: AgentExecutionTargetV1 | null;
    modelSelection?: SessionModelSelection | null;
    requests?: readonly Readonly<{ id: string; requestText: string }>[];
    /** The id every device knows this Home by, when the caller used one only its own computer knows. */
    serverId?: string;
  }>>;
  writeSourceDraftRef(source: SourceRef, ref: DraftRef, context: ActionExecutorContext): Promise<void>;
  /** Already admitted parent operands; the existing Artifact sharing owner owns key preparation. */
  grant(input: ArtifactAccessGrantSetInputV1, context: ActionExecutorContext): Promise<void>;
  signedInLink?(input: ReturnType<typeof signedInLinkInput>, context: ActionExecutorContext): Promise<void>;
  open?(input: BotTemplateOpenInputV1): void | Promise<void>;
  /** Plugin acquisition stays with its registry/package owner; returned provenance is transport-owned. */
  resolvePluginRelease?(source: Extract<BotTemplateReleaseSourceV1, { kind: 'plugin' }>, context: ActionExecutorContext,
    signal?: AbortSignal, purpose?: 'update'): Promise<ResolvedBotTemplateReleaseV1>;
  /** Direct Store listings retain their exact registry item provenance. */
  resolveRegistryRelease?(source: Extract<BotTemplateReleaseSourceV2, { kind: 'registry' }>, context: ActionExecutorContext,
    signal?: AbortSignal, purpose?: 'update'): Promise<ResolvedBotTemplateReleaseV1>;
  recipient?: BotTemplateRecipientPortV1;
  isSameServerId?(left: string, right: string): boolean;
  randomId(): string;
  nowMs?(): number;
}>;
const failure = (code: string): never => { throw Object.assign(new Error(code), { code }); };
function readOperationFailure(error: unknown): ActionExecuteFailure | null {
  const observed = readActionFailureEnvelope(error);
  if (observed) return observed;
  if (!error || typeof error !== 'object') return null;
  const code: unknown = Reflect.get(error, 'code');
  return typeof code === 'string' ? readActionFailureEnvelope({ ...error, ok: false, errorCode: code, error: code }) : null;
}
/** The authoring boundary consumes the Artifact owner's admitted access. */
export function readBotTemplateAuthorDraftV1(resource: HomeHubArtifactV1 | null, purpose: 'edit' | 'release' = 'edit'): BotTemplateDraftV1 {
  if (!resource) return failure('artifact_not_found');
  const managesTeamDraft = resource.owner?.kind === 'team' && resource.canManageGrants === true;
  if (resource.access !== 'owner' && (purpose === 'release' || !managesTeamDraft)) return failure('artifact_access_forbidden');
  const draft = readBotTemplateArtifactV1(resource);
  if (!draft || draft.state !== 'draft') return failure('invalid_request');
  return draft;
}

/** `publishedAs` stays with its existing source Artifact; released bodies remain portable. */
function projectBotTemplateArtifactHeaderV1WithPublishedAs(artifact: BotTemplateArtifactV1, existing: HomeHubArtifactV1 | null) {
  const header = existing && BotTemplateArtifactHeaderV1StoredSchema.safeParse(existing.header);
  return { ...projectBotTemplateArtifactHeaderV1(artifact),
    ...(header?.success && header.data.publishedAs ? { publishedAs: header.data.publishedAs } : {}) };
}

export type SharedBotTemplateSummaryV1 = Readonly<{
  source: Extract<BotTemplateReleaseSourceV1, { kind: 'artifact' }>;
  /** Absent when a Team owns the template. */
  ownerAccountId?: string;
  /** Null asks the presentation owner to show its localized unknown-author label. */
  ownerDisplay: string | null;
  identity: Pick<BotTemplateReleaseV1['content']['identity'], 'name' | 'description' | 'face'>;
  version: string;
}>;

/** Header-only received discovery consumes the existing Artifact list owner, one structural page at a time. */
export async function listSharedBotTemplateSummariesV1(input: Readonly<{
  serverId: string;
  list(options: ArtifactListSelectionOptionsV1): Promise<Readonly<{
    items: readonly Readonly<{ artifactId: string; ownerAccountId?: string; ownerDisplayName?: string | null;
      header: Readonly<Record<string, unknown>> }>[];
    nextCursor?: string; coverage?: 'complete' | 'partial'; kindCoverage?: ArtifactKindCoverageV1;
  }>>;
  limit?: number; cursor?: string; query?: string; signal?: AbortSignal;
}>): Promise<Readonly<{ items: readonly SharedBotTemplateSummaryV1[]; nextCursor?: string; coverage: 'complete' | 'partial' }>> {
  input.signal?.throwIfAborted();
  const page = await input.list({ audience: 'received', kinds: [BOT_TEMPLATE_ARTIFACT_KIND_V1],
    ...(input.limit === undefined ? {} : { limit: input.limit }),
    ...(input.cursor === undefined ? {} : { cursor: input.cursor }),
    ...(input.signal === undefined ? {} : { signal: input.signal }) });
  input.signal?.throwIfAborted();
  const query = input.query?.trim().toLocaleLowerCase();
  let coverage: 'complete' | 'partial' = page.coverage === 'partial' || page.kindCoverage?.status === 'partial' ? 'partial' : 'complete';
  const items: SharedBotTemplateSummaryV1[] = [];
  for (const row of page.items) {
    const parsed = BotTemplateArtifactHeaderV1StoredSchema.safeParse(row.header);
    if (!parsed.success) { coverage = 'partial'; continue; }
    const header = parsed.data;
    if (header.state !== 'released' || (query && !header.title.toLocaleLowerCase().includes(query)
      && !header.description.toLocaleLowerCase().includes(query))) continue;
    items.push({ source: { kind: 'artifact', serverId: input.serverId, artifactId: row.artifactId },
      ...(row.ownerAccountId === undefined ? {} : { ownerAccountId: row.ownerAccountId }), ownerDisplay: row.ownerDisplayName ?? null,
      identity: { name: header.title, description: header.description, ...(header.face === undefined ? {} : { face: header.face }) },
      version: header.version });
  }
  return { items, ...(page.nextCursor === undefined ? {} : { nextCursor: page.nextCursor }), coverage };
}
/** The same addressed admission supplies preview, downloads and the reviewed application. */
export async function resolveBotTemplateReleaseV1(port: BotTemplateOperationPortV1, source: BotTemplateReleaseSourceV2,
  context: ActionExecutorContext, signal = context.signal, purpose?: 'update'): Promise<BotTemplatePreviewResultV1> {
  signal?.throwIfAborted();
  const resolveRegistryRelease = async (registrySource: Extract<BotTemplateReleaseSourceV2, { kind: 'registry' }>) => {
    if (!port.resolveRegistryRelease) return failure('unsupported_action');
    try { return await port.resolveRegistryRelease(registrySource, context, signal, purpose); }
    catch (error) {
      signal?.throwIfAborted();
      if (error instanceof RegistryFetchErrorV1) throw { ok: false, errorCode: error.code, error: error.code,
        details: { registryStatus: error.status } } satisfies ActionExecuteFailure;
      throw error;
    }
  };
  if (source.kind === 'plugin') {
    if (!port.resolvePluginRelease) return failure('unsupported_action');
    try { return await port.resolvePluginRelease(source, context, signal, purpose); }
    catch (error) {
      signal?.throwIfAborted();
      if (error instanceof RegistryFetchErrorV1) throw { ok: false, errorCode: error.code, error: error.code,
        details: { registryStatus: error.status } } satisfies ActionExecuteFailure;
      throw error;
    }
  }
  if (source.kind === 'registry') return resolveRegistryRelease(source);
  if (context.serverId && context.serverId !== source.serverId && !port.isSameServerId?.(context.serverId, source.serverId)) return failure('server_scope_mismatch');
  const stored = await port.artifacts.read(source.artifactId, { signal });
  signal?.throwIfAborted();
  if (!stored) return failure('artifact_not_found');
  const effectiveSource = resolveBotTemplateArtifactReleaseSourceV2({
    serverId: source.serverId, artifactId: source.artifactId, header: stored.header,
  });
  if (effectiveSource.kind === 'registry') return resolveRegistryRelease(effectiveSource);
  const artifact = readBotTemplateArtifactV1(stored);
  if (!artifact || artifact.state !== 'released') return failure('invalid_request');
  return { source, release: artifact.release, revision: stored.revision,
    presentation: {
    ...(stored.ownerDisplayName === undefined ? {} : { ownerDisplayName: stored.ownerDisplayName }),
    ...(stored.shared === undefined ? {} : { shared: stored.shared }),
  } };
}
function summary(draft: BotTemplateDraftV1): BotTemplateDraftResultV1['summary'] {
  const { content, removed } = projectBotTemplateDraftPublicationV1(draft);
  return { identity: content.identity, includes: { memoryRules: content.memoryRules.length, skills: content.startsAs.skills.length,
    software: draft.content.needs.software.length, connectedAccounts: draft.content.needs.connectedAccounts.length,
    mcpServers: draft.content.needs.mcpServers.length },
    leftOut: { memoryRules: draft.candidates.memoryRules.filter(item => !item.selected).length,
      skills: draft.candidates.skills.filter(item => item.selection === 'private').length,
      ...(removed.length ? { setup: removed } : {}) } };
}

function projectSessionTemplateDraftSetupV1(input: Readonly<{
  metadata: Readonly<Record<string, unknown>>;
  agentTarget?: AgentExecutionTargetV1 | null;
  modelSelection?: SessionModelSelection | null;
}>): BotTemplateContentV1 {
  const { metadata, agentTarget, modelSelection } = input;
  const snapshot = readSessionRolesV1(metadata);
  const resolved = snapshot?.roleId ? resolveRoleDefinitionV1({ roleId: snapshot.roleId, sessionRoles: snapshot }) : null;
  const sourceRole = resolved?.ok ? resolved.selection : null;
  const engine = sessionSelectionToRoleEngineV1({ agentTarget: agentTarget ?? undefined, modelSelection });
  const defaultRole = createBotTemplateDefaultRoleV1({ engine });
  const { name } = defaultRole;
  const role = {
    ...defaultRole,
    instructions: [
      ...(sourceRole?.instructions ?? []),
      ...roleInstructionsFromTextV1(snapshot?.startedCrewRow?.instructions ?? ''),
    ],
    workspaceWrites: sourceRole?.workspaceWrites ?? defaultRole.workspaceWrites,
    secondOpinion: sourceRole?.secondOpinion ?? defaultRole.secondOpinion,
  };
  const preset = LaunchProfileV2Schema.parse({
    v: SESSION_PRESET_BODY_VERSION, id: 'template-preset', name, createdAt: 0, updatedAt: 0,
    ...(agentTarget ? { preferredAgentTargetKey: buildBackendTargetKeyV2(agentTarget) } : {}),
    ...(modelSelection ? { preferredModelSelection: modelSelection } : {}),
  });
  const { startsAs } = projectPortableBotTemplateStartsAsV1({ preset, role, skills: [] });
  return { v: 1, identity: { name, description: '' }, startsAs,
    memoryRules: [], needs: { software: [], connectedAccounts: [], mcpServers: [] } };
}

async function readRecreatedDraftSkills(port: BotTemplateOperationPortV1, metadata: Readonly<Record<string, unknown>>,
  context: ActionExecutorContext): Promise<BotTemplateDraftV1['candidates']['skills']> {
  const saved = readSessionCapabilitySelectionFromMetadataV1(metadata);
  const selectedSkillIds = saved.skills.forceIncludeSkillIds.filter(
    skillId => readSessionCapabilityOverrideV1(saved, 'skill', skillId) === 'on',
  );
  if (!selectedSkillIds.length) return [];
  const read = port.recipient?.content?.skillsRead ?? failure('unsupported_action');
  return Promise.all(selectedSkillIds.map(async (skillId, index) => {
    const raw = await read({ skillId, includeFileContents: true, signal: context.signal }, context);
    context.signal?.throwIfAborted();
    const refused = readOperationFailure(raw);
    if (refused) throw refused;
    const skill = SkillReadResultV1Schema.safeParse(raw);
    if (!skill.success || !skill.data.fileContents) return failure('invalid_result');
    return { key: `skill-${index + 1}`, title: skill.data.name, sourceSkillId: skillId, bundleSchemaId: 'skills.skill_md_v1',
      entries: skill.data.fileContents, selection: 'as_is' } satisfies BotTemplateDraftV1['candidates']['skills'][number];
  }));
}

/** The admitted release supplies the same download bytes for granted and one-time link previews. */
export function readBotTemplateReleaseFileV1(release: BotTemplateReleaseV1, skillKey: string, path: string): BotTemplateExportFileResultV1 {
  const file = release.content.startsAs.skills.find(skill => skill.key === skillKey)?.entries.find(entry => entry.path === path);
  if (!file) return failure('not_found');
  return { fileName: file.path.split('/').at(-1)!, contentBase64: file.contentBase64, contentKind: file.contentKind };
}

/** One operation owner for UI, CLI and agent invocations; children retain the admitted parent context. */
export function createBotTemplateActionExecuteV1(port: BotTemplateOperationPortV1) {
  const execute = async (args: Readonly<{ actionId: BotTemplateActionIdV1; input: unknown; context: ActionExecutorContext; signal?: AbortSignal }>): Promise<unknown> => {
    const signal = args.signal ?? args.context.signal;
    signal?.throwIfAborted();
    try {
      if (args.actionId === 'template.updates.diff') return await readBotTemplateUpdateDiffV1(port, args.input, args.context,
        source => resolveBotTemplateReleaseV1(port, source, args.context, signal, 'update'));
      if (args.actionId === 'template.updates.skip' || args.actionId === 'template.follow.stop')
        return await mutateBotTemplateFollowV1(port, args.actionId, args.input, args.context);
      if (args.actionId === 'template.updates.apply') return failure('admission_unavailable');
      if (args.actionId === 'template.preview' || args.actionId === 'template.export_file') {
        const input = BotTemplateActionInputSchemasV1[args.actionId].parse(args.input);
        const resolved = await resolveBotTemplateReleaseV1(port, input.source, args.context, signal);
        if (args.actionId === 'template.preview') return resolved;
        const selection = BotTemplateActionInputSchemasV1['template.export_file'].parse(input);
        return readBotTemplateReleaseFileV1(resolved.release, selection.skillKey, selection.path);
      }
      if (args.actionId === 'template.instantiate') {
        // Effects exist only in the reviewed invocation's prepared continuation.
        return failure('admission_unavailable');
      }
      if (args.actionId === 'template.open') {
        const input = BotTemplateActionInputSchemasV1['template.open'].parse(args.input);
        if (!port.open) return failure('surface_unavailable');
        await port.open(input);
        return { opened: true };
      }
      if (args.actionId === 'template.draft') {
        const request = BotTemplateActionInputSchemasV1['template.draft'].parse(args.input);
        const capture = 'messageIds' in request;
        if (capture && args.context.surface !== 'ui' && args.context.surface !== 'cli') return failure('surface_unavailable');
        if (!capture && request.copy && (request.draftArtifactId || request.expectedRevision)) return failure('invalid_request');
        const source = await port.readDraftSource(request.sourceSessionRef, args.context,
          capture ? [...new Set(request.messageIds)] : undefined);
        const { metadata, serverId = request.sourceSessionRef.serverId } = source;
        // A new selection opens its own private draft. Existing editor addresses keep their edits.
        const ref = capture ? null : source.draftRef;
        signal?.throwIfAborted();
        let input: BotTemplateAuthoredDraftInputV1;
        if (capture) {
          if (!source.requests) return failure('unsupported_action');
          const content = projectSessionTemplateDraftSetupV1(source);
          const skills = (await readRecreatedDraftSkills(port, metadata, { ...args.context, signal }))
            .map(({ sourceSkillId: _id, ...skill }) => ({ ...skill, selection: 'private' as const }));
          input = { sourceSessionRef: request.sourceSessionRef, content, candidates: {
            skills,
            memoryRules: source.requests.map(({ id, requestText }, index) => ({
              key: `rule-${index + 1}`, text: requestText, selected: false, personal: false, sourceRef: id,
            })),
          } };
        } else {
          input = request;
        }
        // This Home just admitted the Session, so its id alone names the source; stored Home ids can differ by writer.
        const sourceSessionRef: SourceRef = { ...input.sourceSessionRef, serverId };
        const addressedDraft = input.draftArtifactId !== undefined && input.expectedRevision !== undefined;
        const draftArtifactId = input.copy ? port.randomId() : input.draftArtifactId ?? ref?.artifactId ?? port.randomId();
        const isDefaultDraft = !input.copy && ref?.artifactId === draftArtifactId;
        if (!input.copy && ref && !isDefaultDraft && !addressedDraft) return failure('invalid_request');
        const existing = isDefaultDraft || addressedDraft ? await port.artifacts.read(draftArtifactId, { signal }) : null;
        if (!existing && input.expectedRevision) return failure(addressedDraft && !isDefaultDraft ? 'invalid_request' : 'artifact_not_found');
        const previous = existing ? readBotTemplateAuthorDraftV1(existing) : null;
        if (previous && previous.sourceSessionRef.sessionId !== sourceSessionRef.sessionId) return failure('invalid_request');
        if (existing && input.owner && !sameStrictJsonValue(input.owner, existing.owner)) return failure('invalid_request');
        if (existing && input.expectedRevision && !sameStrictJsonValue(existing.revision, input.expectedRevision)) return failure('version_mismatch');
        const portableDraft = input.copy || (existing?.owner ?? input.owner)?.kind === 'team';
        const emptyCandidates = { memoryRules: [], skills: [] };
        let candidates = input.candidates ?? previous?.candidates ?? emptyCandidates;
        // Recreate may read private Session Skills for a personal draft. Portable drafts use the supplied selection.
        if (!portableDraft && isDefaultDraft && !existing && !input.expectedRevision && !candidates.skills.length && !input.content.startsAs.skills.length) {
          candidates = { ...candidates, skills: await readRecreatedDraftSkills(port, metadata, { ...args.context, signal }) };
        }
        // A first draft starts with the Bot's own face; later saves and copies say what the author chose.
        const sourceFace = capture || input.copy || previous || input.content.identity.face ? null : readSessionBotFaceV1(metadata.botFace);
        const content = sourceFace
          ? { ...input.content, identity: { ...input.content.identity, face: projectBotTemplateFaceV1(sourceFace) } } : input.content;
        let draft: BotTemplateDraftV1 = { v: 1, state: 'draft', sourceSessionRef,
          releaseArtifactId: previous?.releaseArtifactId ?? port.randomId(), content, candidates };
        if (portableDraft) draft = projectPortableBotTemplateDraftV1(draft);
        if (!capture && !input.copy && !ref && !addressedDraft) {
          await port.writeSourceDraftRef(input.sourceSessionRef, { serverId, artifactId: draftArtifactId }, args.context);
        }
        signal?.throwIfAborted();
        const write = { artifactId: draftArtifactId, header: projectBotTemplateArtifactHeaderV1WithPublishedAs(draft, existing), body: JSON.stringify(draft),
          savedBy: artifactSavedByFromActionContextV1(args.context), signal };
        let revision;
        if (existing) {
          const result = await port.artifacts.update({ ...write, expectedRevision: existing.revision });
          if (!result.ok) return result;
          revision = result.revision;
        } else {
          const created = await port.artifacts.create({ ...write, ...(input.owner ? { owner: input.owner } : {}) });
          const admitted = readBotTemplateAuthorDraftV1(created);
          if (!sameStrictJsonValue(admitted, draft)) return failure('version_mismatch');
          revision = created.revision;
        }
        return { draftArtifactId, revision, sourceSessionRef: draft.sourceSessionRef, summary: summary(draft) };
      }
      const input = BotTemplateActionInputSchemasV1['template.release'].parse(args.input);
      if (input.share?.signedInLink && !port.signedInLink) return failure('unsupported_action');
      const stored = await port.artifacts.read(input.draftArtifactId, { signal });
      signal?.throwIfAborted();
      if (!stored) return failure('artifact_not_found');
      const draft = readBotTemplateAuthorDraftV1(stored, 'release');
      if (!sameStrictJsonValue(stored.revision, input.expectedRevision)) return failure('version_mismatch');
      let release = projectBotTemplateReleaseV1(draft, { version: input.version, changelog: input.changelog,
        releasedAtMs: input.releasedAtMs ?? (port.nowMs ?? Date.now)() });
      const current = await port.artifacts.read(draft.releaseArtifactId, { signal });
      signal?.throwIfAborted();
      if (current && current.access !== 'owner') return failure('artifact_access_forbidden');
      const previous = current ? readBotTemplateArtifactV1(current) : null;
      if (current && (!previous || previous.state !== 'released')) return failure('invalid_request');
      const reused = previous?.state === 'released' && previous.release.version === release.version
        && previous.release.changelog === release.changelog
        && (input.releasedAtMs === undefined || previous.release.releasedAtMs === input.releasedAtMs)
        && sameStrictJsonValue(previous.release.content, release.content)
        && sameStrictJsonValue(previous.release.omittedSetup, release.omittedSetup);
      let revision;
      if (reused && previous?.state === 'released' && current) { release = previous.release; revision = current.revision; }
      else {
        if (previous?.state === 'released' && !semverGt(input.version, previous.release.version)) return failure('bot_template_release_version_required');
        const envelope = { v: 1 as const, state: 'released' as const, release };
        // Deliberately no savedBy or source: the released Artifact contains portable reviewed bytes only.
        const write = { artifactId: draft.releaseArtifactId, header: projectBotTemplateArtifactHeaderV1WithPublishedAs(envelope, current), body: JSON.stringify(envelope), savedBy: null, signal };
        if (current) {
          const result = await port.artifacts.update({ ...write, expectedRevision: current.revision });
          if (!result.ok) return result;
          revision = result.revision;
        } else {
          const created = await port.artifacts.create(write);
          const admitted = readBotTemplateArtifactV1(created);
          if (!admitted || admitted.state !== 'released' || !sameStrictJsonValue(admitted.release, release)) return failure('version_mismatch');
          revision = created.revision;
        }
      }
      for (const principal of input.share?.recipients ?? []) {
        signal?.throwIfAborted();
        await port.grant({ artifactId: draft.releaseArtifactId, principal, accessLevel: 'view' }, args.context);
      }
      if (input.share?.signedInLink) {
        signal?.throwIfAborted();
        await port.signedInLink!(signedInLinkInput(draft.releaseArtifactId), args.context);
      }
      return { artifactId: draft.releaseArtifactId, revision, release, reused };
    } catch (error) {
      signal?.throwIfAborted();
      const refused = readOperationFailure(error);
      if (refused) return refused;
      throw error;
    }
  };
  const prepareRelease = async (request: Readonly<{ input: unknown; context: ActionExecutorContext }>): Promise<HostReviewedChildrenPreparationV1 | ActionExecuteFailure> => {
    try {
      const input = BotTemplateActionInputSchemasV1['template.release'].parse(request.input);
      if (!input.share?.signedInLink) return { children: [] };
      const draft = readBotTemplateAuthorDraftV1(await port.artifacts.read(input.draftArtifactId, { signal: request.context.signal }), 'release');
      return { children: [{ action: 'artifact.public_link.create', role: 'signed_in_link',
        input: signedInLinkInput(draft.releaseArtifactId) }] };
    } catch (error) {
      request.context.signal?.throwIfAborted();
      const refused = readOperationFailure(error);
      if (refused) return refused;
      throw error;
    }
  };
  return Object.assign(execute, { prepareRelease, prepareUpdate: (request: HostReviewedChildrenPreparationRequestV1) =>
    prepareBotTemplateUpdateV1(port, request, (source, context) => resolveBotTemplateReleaseV1(port, source, context, context.signal, 'update')),
    prepareInstantiation: (request: HostReviewedChildrenPreparationRequestV1) =>
    prepareBotTemplateInstantiationV1(port, request, () => {
      const source = BotTemplateActionInputSchemasV1['template.instantiate'].parse(request.input).source;
      return resolveBotTemplateReleaseV1(port, source, request.context);
    }) });
}

export { prepareBotTemplateSetupV1, checkBotTemplateSetupReadinessV1, applyBotTemplateMcpSetupV1, buildBotTemplateMachineSetupPlanInputV1, projectBotTemplateSoftwareFactsV1, BotTemplateSoftwareFactV1Schema, type BotTemplateSoftwareFactV1 } from './templateSetupV1.js';

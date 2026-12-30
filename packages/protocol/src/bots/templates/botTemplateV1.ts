import { PetPortableImportSourceV1Schema } from '../../pets/importActionV1.js';
import { z } from '../../zodRuntimePolicy.js';
import { BotTemplateVersionV1Schema } from './templateVersionV1.js';
export { BotTemplateVersionV1Schema, type BotTemplateVersionV1 } from './templateVersionV1.js';
import { createStoredReadSchema } from '../../json/storedReadSchema.js';
import { lazyZodSchema } from '../../lazyZodSchema.js';
import { ArtifactCreateIdV1Schema } from '../../artifacts/artifactIdV1.js';
import { ArtifactRevisionV1Schema } from '../../artifacts/artifactRevisionV1.js';
import { SessionBotFaceV1Schema, SessionBotFaceV1AuthoringSchema, type SessionBotFaceV1 } from '../../sessions/identity/sessionBotFaceV1.js';
import { LeveledSettingChoicesV1Schema } from '../../teams/leveledSettingChoicesV1.js';
import { LaunchProfileV2Schema } from '../../profiles/v2/schema.js';
import { RoleArtifactV1Schema } from '../../prompts/roles/roleArtifactV1.js';
import { PortableStartOmissionV1Schema, projectPortablePresetV1, projectPortableRoleV1 } from '../../artifacts/portableStartArtifactsV1.js';
import { RegistryItemPointerV1Schema } from '../../registries/registryContentRefV1.js';
import { PromptBundleActionEntryV1Schema, readSkillBundleMarkdownV1, validatePromptBundleBodyV1AgainstSchemaId } from '../../prompts/library/promptBundleSchemas.js';
import { readSkillFrontmatterV1 } from '../../prompts/library/skills/skillLibraryItemV1.js';
import { createActionExecuteFailureError } from '../../actions/actionExecutionResult.js';
import { RegistryCopyLineageV1Schema, StorePublishedAsV1Schema } from '../../registries/registryCopyLineageV1.js';
import {
  SetupNeedsV1Schema, SetupNeedV1Schema, SetupSoftwareNeedV1Schema as BotTemplateSoftwareNeedV1Schema,
  SetupAccountNeedV1Schema as BotTemplateAccountNeedV1Schema, SetupMcpNeedV1Schema as BotTemplateMcpNeedV1Schema,
} from '../../sessions/creation/setupNeedsV1.js';
export { BotTemplateSoftwareNeedV1Schema, BotTemplateAccountNeedV1Schema, BotTemplateMcpNeedV1Schema };

import { WorkflowDefinitionV1Schema } from '../../workflows/workflowV1.js';
import { AutomationScheduleTriggerInputSchema,
  AutomationSessionLifecycleAuthoredTriggerInputSchema } from '../../automations/automationTriggerDefinition.js';
import { AutomationPullRequestTriggerSchema } from '../../automations/pullRequestTrigger.js';
import { AutomationQualifiedPluginContributionRefV1Schema } from '../../automations/automationEventDeclarationV1.js';
import { asProtocolZod } from '../../plugins/actions/internalProtocolZodAdapter.js';
import { AutomationSessionLifecyclePolicySchema } from '../../automations/automationSessionLifecycle.js';

export const BOT_TEMPLATE_ARTIFACT_KIND_V1 = 'bot_template.v1' as const;
const text = () => z.string().check(z.minLength(1));
export const BotTemplateSourceSessionRefV1Schema = lazyZodSchema(() => z.strictObject({ serverId: text(), sessionId: text() }));
export type BotTemplateSourceSessionRefV1 = z.infer<typeof BotTemplateSourceSessionRefV1Schema>;
export const BotTemplateDraftRefV1Schema = lazyZodSchema(() => z.strictObject({ serverId: text(), artifactId: text() }));
export const BotTemplateMemoryRuleV1Schema = lazyZodSchema(() => z.strictObject({ key: text(), text: text(), topic: z.optional(z.string()) }));
export const BotTemplateSkillV1Schema = lazyZodSchema(() => z.strictObject({
  key: text(), title: text(), bundleSchemaId: z.literal('skills.skill_md_v1'), entries: z.array(PromptBundleActionEntryV1Schema),
}).check(z.refine(skill => validatePromptBundleBodyV1AgainstSchemaId({ bundleSchemaId: skill.bundleSchemaId,
  body: { v: 1, entries: skill.entries, createdAtMs: 0, updatedAtMs: 0 } }).ok, 'Invalid portable skill bundle')));
export type BotTemplateSkillV1 = z.infer<typeof BotTemplateSkillV1Schema>;

export const BotTemplateChannelNeedV1Schema = lazyZodSchema(() => z.safeExtend(SetupNeedV1Schema, {
  providerKinds: z.array(z.string().check(z.trim(), z.minLength(1))).check(z.minLength(1),
    z.refine(kinds => new Set(kinds).size === kinds.length, 'Conversation kinds must be unique')),
}));
export type BotTemplateChannelNeedV1 = z.infer<typeof BotTemplateChannelNeedV1Schema>;

// A recipient chooses the concrete PR or Event source in the Automations editor.
export const BotTemplateSourceWorkflowV1Schema = lazyZodSchema(() => z.strictObject({
  kind: z.literal('sourceBound'), key: text(), title: text(), definition: WorkflowDefinitionV1Schema,
  source: z.strictObject({
    name: text(),
    trigger: z.union([
      z.strictObject({ kind: AutomationPullRequestTriggerSchema.shape.kind }),
      z.strictObject({ kind: z.literal('pluginEvent'), eventRef: asProtocolZod(AutomationQualifiedPluginContributionRefV1Schema) }),
    ]),
  }),
}));
export type BotTemplateSourceWorkflowV1 = z.infer<typeof BotTemplateSourceWorkflowV1Schema>;

const pausedWorkflowStarter = lazyZodSchema(() => z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('inline'), key: text(), title: text(), definition: WorkflowDefinitionV1Schema,
    trigger: z.discriminatedUnion('kind', [
      z.omit(AutomationScheduleTriggerInputSchema, { enabled: true }),
      z.strictObject({
        ...z.omit(AutomationSessionLifecycleAuthoredTriggerInputSchema, { enabled: true, subject: true }).shape,
        policy: z.union(AutomationSessionLifecyclePolicySchema._zod.def.options.filter(
          policy => policy.shape.kind._zod.def.values[0] !== 'currentTurn')),
      }),
    ]) }),
  z.strictObject({ kind: z.literal('memoryUpkeep'), key: text() }),
  BotTemplateSourceWorkflowV1Schema,
]));
export type BotTemplatePausedWorkflowV1 = z.infer<typeof pausedWorkflowStarter>;

export type BotTemplateSoftwareNeedV1 = z.infer<typeof BotTemplateSoftwareNeedV1Schema>;
export type BotTemplateAccountNeedV1 = z.infer<typeof BotTemplateAccountNeedV1Schema>;
export type BotTemplateMcpNeedV1 = z.infer<typeof BotTemplateMcpNeedV1Schema>;

const identity = lazyZodSchema(() => z.strictObject({ name: text(), description: z.string(),
  face: z.optional(SessionBotFaceV1Schema), madeFromName: z.optional(z.string()) }));
const uniqueKeys = (items: readonly { key: string }[]) => new Set(items.map(item => item.key)).size === items.length;
const BotTemplateStartsAsV1Schema = lazyZodSchema(() => z.strictObject({
  preset: LaunchProfileV2Schema, role: RoleArtifactV1Schema, skills: z.array(BotTemplateSkillV1Schema),
  settings: z.optional(LeveledSettingChoicesV1Schema),
}).check(z.overwrite(startsAs => {
  if (!startsAs.settings || Object.keys(startsAs.settings).length) return startsAs;
  const { settings: _empty, ...selection } = startsAs;
  return selection;
})));

export function projectPortableBotTemplateStartsAsV1(selection: z.infer<typeof BotTemplateStartsAsV1Schema>) {
  // The template carries its Role separately from the Preset.
  const { startsAs, ...definition } = selection.preset;
  const { preset, removed: presetOmissions } = projectPortablePresetV1(startsAs?.kind === 'role' ? definition : selection.preset);
  const { role, removed: roleOmissions } = projectPortableRoleV1(selection.role);
  return { startsAs: { preset: { ...preset, id: 'template-preset' }, role, skills: selection.skills,
    ...(selection.settings ? { settings: selection.settings } : {}) }, removed: [...new Set([...presetOmissions, ...roleOmissions])] };
}

/** What an example's answer was read from, shown under it with the mark of its kind. */
const exampleSource = lazyZodSchema(() => z.strictObject({ kind: z.enum(['shop', 'files', 'mail']), name: text() }));
const workedExample = lazyZodSchema(() => z.strictObject({ request: text(), reply: text(), sources: z.optional(z.array(exampleSource)) }));

export const BotTemplateContentV1Schema = lazyZodSchema(() => z.strictObject({
  v: z.literal(1), identity, pet: z.optional(z.strictObject({ name: text(), source: PetPortableImportSourceV1Schema })), startsAs: BotTemplateStartsAsV1Schema,
  memoryRules: z.array(BotTemplateMemoryRuleV1Schema),
  needs: z.safeExtend(SetupNeedsV1Schema, { channels: z.optional(z.array(BotTemplateChannelNeedV1Schema)) }),
  pausedWorkflows: z.optional(z.array(pausedWorkflowStarter).check(z.refine(
    workflows => workflows.filter(workflow => workflow.kind === 'memoryUpkeep').length <= 1, 'Memory upkeep may be suggested once'))),
  workedExample: z.optional(workedExample),
  moreExamples: z.optional(z.strictObject({ label: z.optional(text()), caption: z.optional(text()), items: z.array(workedExample) })),
  firstTask: z.optional(z.string()),
}).check(z.refine(value => [value.memoryRules, value.startsAs.skills, value.needs.channels ?? [], value.pausedWorkflows ?? []].every(uniqueKeys), 'Template item keys must be unique within their section')));
export type BotTemplateContentV1 = z.infer<typeof BotTemplateContentV1Schema>;
/** Admission for draft/release authors; Artifact and preview reads remain structural. */
const BotTemplateFaceV1AuthoringSchema = lazyZodSchema(() => SessionBotFaceV1AuthoringSchema.check(z.refine(
  face => face.pet?.kind !== 'accountPet', 'Account pets use the portable template pet field')));
export const BotTemplateContentV1AuthoringSchema = lazyZodSchema(() => z.safeExtend(BotTemplateContentV1Schema, {
  identity: z.safeExtend(identity, { face: z.optional(BotTemplateFaceV1AuthoringSchema) }),
}));

/** A reusable copy carries the source Bot's fallback face when its pet is private. */
export function projectBotTemplateFaceV1(face: SessionBotFaceV1): SessionBotFaceV1 {
  if (face.pet?.kind !== 'accountPet') return face;
  const { pet: _pet, ...fallback } = face;
  return fallback;
}

export const BotTemplateCandidatesV1Schema = lazyZodSchema(() => z.strictObject({
  roleSourceId: z.optional(text()),
  memoryRules: z.array(z.strictObject({ ...BotTemplateMemoryRuleV1Schema.shape,
    selected: z._default(z.boolean(), false), personal: z._default(z.boolean(), false), sourceRef: z.optional(text()) })),
  skills: z.array(z.strictObject({ ...BotTemplateSkillV1Schema.shape,
    sourceSkillId: z.optional(text()),
    selection: z.enum(['private', 'as_is', 'general_copy']),
    generalCopy: z.optional(z.strictObject({ title: text(), entries: z.array(PromptBundleActionEntryV1Schema) })),
  }).check(z.refine(value => validatePromptBundleBodyV1AgainstSchemaId({ bundleSchemaId: value.bundleSchemaId,
    body: { v: 1, entries: value.selection === 'general_copy' ? value.generalCopy?.entries ?? [] : value.entries,
      createdAtMs: 0, updatedAtMs: 0 } }).ok, 'A selected skill needs valid reviewed content'))),
}).check(z.refine(value => uniqueKeys(value.memoryRules) && uniqueKeys(value.skills), 'Candidate keys must be unique')));
export const BotTemplateDraftV1Schema = lazyZodSchema(() => z.strictObject({ v: z.literal(1), state: z.literal('draft'),
  sourceSessionRef: BotTemplateSourceSessionRefV1Schema, releaseArtifactId: ArtifactCreateIdV1Schema,
  content: BotTemplateContentV1Schema, candidates: BotTemplateCandidatesV1Schema }));
export type BotTemplateDraftV1 = z.infer<typeof BotTemplateDraftV1Schema>;
export const BotTemplateReleaseV1Schema = lazyZodSchema(() => z.strictObject({ v: z.literal(1), version: BotTemplateVersionV1Schema,
  releasedAtMs: z.number().check(z.int(), z.nonnegative()), changelog: z.string(), content: BotTemplateContentV1Schema,
  omittedSetup: z.optional(z.array(PortableStartOmissionV1Schema)) }));
export type BotTemplateReleaseV1 = z.infer<typeof BotTemplateReleaseV1Schema>;

/** Conversations are listed on their own. */
export function listBotTemplateNeedNamesV1(needs: BotTemplateReleaseV1['content']['needs']): string[] {
  return [...needs.software, ...needs.connectedAccounts, ...needs.mcpServers].map(need => need.name);
}
export const BotTemplateReleaseV1AuthoringSchema = lazyZodSchema(() => z.safeExtend(BotTemplateReleaseV1Schema, {
  content: BotTemplateContentV1AuthoringSchema,
}).check(z.superRefine((release, context) => {
  for (const [index, skill] of release.content.startsAs.skills.entries()) {
    const markdown = readSkillBundleMarkdownV1(skill.entries);
    if (markdown === null || readSkillFrontmatterV1(markdown).name) continue;
    context.addIssue({ code: 'custom', path: ['content', 'startsAs', 'skills', index, 'entries'],
      message: `Add a valid name to SKILL.md for “${skill.title}”.`,
      params: { skillKey: skill.key, skillTitle: skill.title, entryPath: 'SKILL.md' } });
  }
})));
export const BotTemplateReleasedArtifactV1Schema = lazyZodSchema(() => z.strictObject({ v: z.literal(1), state: z.literal('released'), release: BotTemplateReleaseV1Schema }));
export const BotTemplateArtifactV1Schema = lazyZodSchema(() => z.discriminatedUnion('state', [BotTemplateDraftV1Schema, BotTemplateReleasedArtifactV1Schema]));
export type BotTemplateArtifactV1 = z.infer<typeof BotTemplateArtifactV1Schema>;
const artifactHeaderFields = () => ({ v: z.literal(1), kind: z.literal(BOT_TEMPLATE_ARTIFACT_KIND_V1),
  title: text(), description: z.string(), face: z.optional(SessionBotFaceV1Schema),
  // The ordinary Artifact writer owns this body-derived projection.
  excerpt: z.optional(z.string()),
  /** Recipient-owned Store copy lineage; absent on locally authored templates. */
  storeCopy: z.optional(z.strictObject({ lineage: RegistryCopyLineageV1Schema })),
  /** Publisher-owned source listing identity so later edits publish v2 to the same listing. */
  publishedAs: z.optional(StorePublishedAsV1Schema) });
export const BotTemplateArtifactHeaderV1Schema = lazyZodSchema(() => z.discriminatedUnion('state', [
  z.strictObject({ ...artifactHeaderFields(), state: z.literal('draft') }),
  z.strictObject({ ...artifactHeaderFields(), state: z.literal('released'), version: BotTemplateVersionV1Schema, changelog: z.string() }),
]));
/** Every reader of a saved header: a field that a newer version added doesn't hide the template. */
export const BotTemplateArtifactHeaderV1StoredSchema = createStoredReadSchema(BotTemplateArtifactHeaderV1Schema);
export type BotTemplateArtifactHeaderV1 = z.infer<typeof BotTemplateArtifactHeaderV1Schema>;

export const BotTemplateArtifactReleaseSourceV1Schema = lazyZodSchema(() => z.strictObject({
  kind: z.literal('artifact'), serverId: text(), artifactId: text(),
}));
export const BotTemplatePluginReleaseSourceV1Schema = lazyZodSchema(() => z.strictObject({
  kind: z.literal('plugin'), registryItem: RegistryItemPointerV1Schema, contributionId: text(),
}));
/** Source forms persisted by V1 recipient instances. */
export const BotTemplateReleaseSourceV1Schema = lazyZodSchema(() => z.discriminatedUnion('kind', [
  BotTemplateArtifactReleaseSourceV1Schema,
  BotTemplatePluginReleaseSourceV1Schema,
]));
export type BotTemplateReleaseSourceV1 = z.infer<typeof BotTemplateReleaseSourceV1Schema>;
/** A direct Community source keeps the Store copy's immutable Registry lineage as the authority. */
export const BotTemplateRegistryReleaseSourceV2Schema = lazyZodSchema(() => z.strictObject({
  kind: z.literal('registry'), registryItem: RegistryItemPointerV1Schema,
}));
export type BotTemplateRegistryReleaseSourceV2 = z.infer<typeof BotTemplateRegistryReleaseSourceV2Schema>;
export const BotTemplateReleaseSourceV2Schema = lazyZodSchema(() => z.discriminatedUnion('kind', [
  BotTemplateArtifactReleaseSourceV1Schema,
  BotTemplatePluginReleaseSourceV1Schema,
  BotTemplateRegistryReleaseSourceV2Schema,
]));
export type BotTemplateReleaseSourceV2 = z.infer<typeof BotTemplateReleaseSourceV2Schema>;
export const BotTemplateArtifactPresentationV1Schema = lazyZodSchema(() => z.strictObject({
  ownerDisplayName: z.optional(z.nullable(z.string())), shared: z.optional(z.boolean()),
}));
export type BotTemplateArtifactPresentationV1 = z.infer<typeof BotTemplateArtifactPresentationV1Schema>;
export const BotTemplatePreviewResultV1Schema = lazyZodSchema(() => z.strictObject({ source: BotTemplateReleaseSourceV2Schema,
  release: BotTemplateReleaseV1Schema, revision: z.optional(ArtifactRevisionV1Schema),
  presentation: z.optional(BotTemplateArtifactPresentationV1Schema) }));
export type BotTemplatePreviewResultV1 = z.infer<typeof BotTemplatePreviewResultV1Schema>;
export type ResolvedBotTemplateReleaseV1 = Readonly<{ release: BotTemplateReleaseV1; source: BotTemplateReleaseSourceV2 }>;

/** The copied Artifact remains the UI entry point; the Store lineage names the update authority. */
export function resolveBotTemplateArtifactReleaseSourceV2(input: Readonly<{
  serverId: string; artifactId: string; header: unknown;
}>): BotTemplateReleaseSourceV2 {
  const header = BotTemplateArtifactHeaderV1StoredSchema.safeParse(input.header);
  const source = header.success ? header.data.storeCopy?.lineage.source : undefined;
  return source ? { kind: 'registry', registryItem: source } : {
    kind: 'artifact', serverId: input.serverId, artifactId: input.artifactId,
  };
}

/** Private candidates can replace, omit or generalize copied items. Only portable fields leave this owner. */
export function projectBotTemplateDraftPublicationV1(draft: BotTemplateDraftV1) {
  const memory = new Map(draft.content.memoryRules.map(item => [item.key, item]));
  for (const candidate of draft.candidates.memoryRules) {
    if (!candidate.selected) { memory.delete(candidate.key); continue; }
    memory.set(candidate.key, { key: candidate.key, text: candidate.text, ...(candidate.topic === undefined ? {} : { topic: candidate.topic }) });
  }
  const skills = new Map(draft.content.startsAs.skills.map(item => [item.key, item]));
  for (const candidate of draft.candidates.skills) {
    if (candidate.selection === 'private') { skills.delete(candidate.key); continue; }
    const selected = candidate.selection === 'general_copy' ? candidate.generalCopy! : candidate;
    skills.set(candidate.key, { key: candidate.key, title: selected.title,
      bundleSchemaId: candidate.bundleSchemaId, entries: selected.entries });
  }
  const face = draft.content.identity.face;
  const { startsAs, removed } = projectPortableBotTemplateStartsAsV1({ ...draft.content.startsAs, skills: [...skills.values()] });
  const content = { ...draft.content, identity: face ? { ...draft.content.identity, face: projectBotTemplateFaceV1(face) } : draft.content.identity,
    memoryRules: [...memory.values()], startsAs };
  return { content, removed };
}

export function projectBotTemplateContentV1(draft: BotTemplateDraftV1): BotTemplateContentV1 {
  return projectBotTemplateDraftPublicationV1(draft).content;
}

export function projectBotTemplateReleaseV1(draft: BotTemplateDraftV1,
  metadata: Pick<BotTemplateReleaseV1, 'version' | 'releasedAtMs' | 'changelog'>): BotTemplateReleaseV1 {
  const { content, removed } = projectBotTemplateDraftPublicationV1(draft);
  const parsed = BotTemplateReleaseV1AuthoringSchema.safeParse({ v: 1, ...metadata, content,
    ...(removed.length ? { omittedSetup: removed } : {}) });
  if (parsed.success) return parsed.data;
  for (const issue of parsed.error.issues) {
    if (issue.code === 'custom' && issue.params?.skillKey) {
      throw createActionExecuteFailureError({ ok: false, errorCode: 'invalid_skill_name', error: issue.message, details: issue.params });
    }
  }
  throw parsed.error;
}

export function projectBotTemplateArtifactHeaderV1(artifact: BotTemplateArtifactV1): BotTemplateArtifactHeaderV1 {
  const content = artifact.state === 'draft' ? artifact.content : artifact.release.content;
  const shared = { v: 1 as const, kind: BOT_TEMPLATE_ARTIFACT_KIND_V1, title: content.identity.name,
    description: content.identity.description, ...(content.identity.face ? { face: content.identity.face } : {}) };
  return artifact.state === 'draft' ? { ...shared, state: 'draft' } : { ...shared, state: 'released',
    version: artifact.release.version, changelog: artifact.release.changelog };
}

/** Input was already authorized and opened by the mode-aware Artifact reader. */
export function readBotTemplateArtifactV1(resource: Readonly<{ header: unknown; body?: unknown }>): BotTemplateArtifactV1 | null {
  if (resource.header && typeof resource.header === 'object'
      && Reflect.get(resource.header, 'kind') === BOT_TEMPLATE_ARTIFACT_KIND_V1) assertSupportedVersion(resource.header);
  const header = BotTemplateArtifactHeaderV1StoredSchema.safeParse(resource.header);
  if (!header.success || typeof resource.body !== 'string') return null;
  let body: unknown;
  try { body = JSON.parse(resource.body); } catch { return null; }
  assertSupportedContentVersion(body);
  if (body && typeof body === 'object') assertSupportedContentVersion(Reflect.get(body, 'release'));
  const parsed = BotTemplateArtifactV1Schema.safeParse(body);
  return parsed.success && parsed.data.state === header.data.state ? parsed.data : null;
}

function assertSupportedVersion(value: unknown): void {
  if (value && typeof value === 'object' && 'v' in value && value.v !== 1)
    throw Object.assign(new Error('update_required'), { code: 'update_required' });
}
function assertSupportedContentVersion(value: unknown): void {
  assertSupportedVersion(value);
  if (value && typeof value === 'object') assertSupportedVersion(Reflect.get(value, 'content'));
}

export function readBotTemplateReleaseV1(value: unknown): BotTemplateReleaseV1;
export function readBotTemplateReleaseV1(value: unknown, source: BotTemplateReleaseSourceV2): ResolvedBotTemplateReleaseV1;
/** Transport supplies provenance separately; portable authored bytes never attest their own source. */
export function readBotTemplateReleaseV1(value: unknown, source?: BotTemplateReleaseSourceV2): BotTemplateReleaseV1 | ResolvedBotTemplateReleaseV1 {
  assertSupportedContentVersion(value);
  const parsed = BotTemplateReleaseV1Schema.safeParse(value);
  if (!parsed.success) throw Object.assign(new Error('invalid_request'), { code: 'invalid_request' });
  return source ? { release: parsed.data, source } : parsed.data;
}

export { BotTemplateInstanceSchema, BotTemplateInstanceV1Schema, BotTemplateInstanceV2Schema,
  readBotTemplateInstance, readBotTemplateInstanceV1, type BotTemplateInstance, type BotTemplateInstanceV1, type BotTemplateInstanceV2 } from './templateInstanceV1.js';

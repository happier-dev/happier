import { z } from '../zodRuntimePolicy.js';
import { lazyZodSchema } from '../lazyZodSchema.js';
import type { AutomationTriggerDefinition } from '../automations/automationTriggerDefinition.js';
import { createStoredReadSchema } from '../json/storedReadSchema.js';
import { sameStrictJsonValue } from '../json/strictJsonValue.js';
import { formatInlineReferenceTokenV1, scanInlineReferenceTokensV1 } from '../runtime/input/inlineReferenceTokenV1.js';
import { buildMentionRefForKindV1, MENTION_KIND_V1, readMentionRefOpaqueForKindV1,
  type MentionRefV1 } from '../runtime/input/mentionRefV1.js';
import { PromptDocArtifactHeaderV1Schema, PromptDocBodyV1Schema } from '../prompts/library/promptDocV2.js';
import { readWorkflowStepInputIndexV1 } from '../workflows/workflowComposerDocumentV1.js';
import { WorkflowDefinitionRefV1StringSchema, parseWorkflowDefinitionRefV1 } from '../workflows/workflowDefinitionRefV1.js';
import { omitAuthorsAgentsV1, projectWorkflowActionLocalInputsV1 } from '../workflows/workflowEnvironmentNamesV1.js';
import { omitWorkflowSavedFromV1, WorkflowDefinitionV1Schema, walkWorkflowBlocks, workflowDefinitionInvocationBlocksV1,
  type WorkflowBlock, type WorkflowDefinitionV1, type WorkflowStepSelectionV1 } from '../workflows/workflowV1.js';
import { BUILT_IN_ROLES_V1 } from '../prompts/roles/builtInRolesV1.js';
import type { RegistryItemPointerV1 } from './registryContentRefV1.js';
import { RegistryCopyMemberKeyV1Schema, hashRegistryCopyContentV1 } from './registryCopyLineageV1.js';
import { StoreWorkflowAutomationRecipeV1Schema } from './storeWorkflowAutomationRecipeV1.js';
export { StoreWorkflowAutomationRecipeV1Schema } from './storeWorkflowAutomationRecipeV1.js';

const name = z.string().check(z.trim(), z.minLength(1));
const StoreWorkflowAutomationV1Schema = lazyZodSchema(() => z.strictObject({
  ...StoreWorkflowAutomationRecipeV1Schema.shape,
  memberKey: z.optional(RegistryCopyMemberKeyV1Schema),
}));
export type StoreWorkflowAutomationV1 = z.infer<typeof StoreWorkflowAutomationV1Schema>;
type StoreWorkflowTriggerV1 = StoreWorkflowAutomationV1['triggers'][number];
const StoreWorkflowAutomationsV1Schema = z.array(StoreWorkflowAutomationV1Schema);
export const StoreWorkflowAutomationsV1ReadSchema = createStoredReadSchema(StoreWorkflowAutomationsV1Schema);

/** Project declarative choices. The recipient supplies all local launch bindings; everyone has the built-in Roles. */
function portableSelection(selection: WorkflowStepSelectionV1, inlineRoles: ReadonlySet<string>): WorkflowStepSelectionV1 {
  const { agentTarget, permissionMode, roleId, engine, participant, executionTarget, conversation } = selection;
  return {
    ...(agentTarget && agentTarget.definitionId === undefined ? { agentTarget } : {}),
    ...(permissionMode === undefined ? {} : { permissionMode }),
    ...(roleId !== undefined && (inlineRoles.has(roleId) || Object.hasOwn(BUILT_IN_ROLES_V1, roleId)) ? { roleId } : {}),
    ...(engine === undefined ? {} : { engine }),
    ...(participant === undefined ? {} : { participant }),
    ...(executionTarget === undefined ? {} : { executionTarget }),
    ...(conversation && conversation.kind !== 'existing_session' ? { conversation } : {}),
  };
}

type WorkflowReferenceDocument = { text: string; references: MentionRefV1[] };
type ResolveBundleRef = (id: string) => string | undefined;
const omitPrompt: ResolveBundleRef = () => undefined;

function* referenceDocuments(blocks: Iterable<WorkflowBlock>) {
  for (const row of blocks) {
    if (row.kind === 'step' || row.kind === 'wait') yield row.document;
    if (row.kind === 'action') {
      for (const binding of Object.values(row.input)) if (binding.kind === 'text') yield binding.document;
    }
  }
}

function artifactReference(reference: MentionRefV1) {
  return reference.kind === MENTION_KIND_V1.artifact
    ? readMentionRefOpaqueForKindV1(MENTION_KIND_V1.artifact, reference.ref) : null;
}

export function readStoreWorkflowPromptCandidatesV1(definition: WorkflowDefinitionV1): ReadonlySet<string> {
  const candidates = new Set<string>();
  for (const document of referenceDocuments(walkWorkflowBlocks(workflowDefinitionInvocationBlocksV1(definition)))) {
    const tokens = new Map(scanInlineReferenceTokensV1(document.text)
      .map(token => [document.text.slice(token.start, token.end), token.ref]));
    for (const reference of document.references) {
      const id = artifactReference(reference);
      if (id !== null && tokens.get(reference.token) === reference.ref) candidates.add(id);
    }
  }
  return candidates;
}

function portableDocument(document: WorkflowReferenceDocument, resolvePrompt: ResolveBundleRef): WorkflowReferenceDocument {
  const tokens = scanInlineReferenceTokensV1(document.text);
  const inlineByToken = new Map(tokens.map(token => [document.text.slice(token.start, token.end), token]));
  const replacements = new Map<string, string>();
  const references = document.references.flatMap(reference => {
    if (readWorkflowStepInputIndexV1(reference.ref) !== null) return [reference];
    const id = artifactReference(reference);
    const key = id === null ? undefined : resolvePrompt(id);
    const inline = inlineByToken.get(reference.token);
    if (!key || !inline || inline.ref !== reference.ref) return [];
    const kind = MENTION_KIND_V1.artifact;
    const ref = buildMentionRefForKindV1(kind, key);
    const token = formatInlineReferenceTokenV1({ label: inline.label, ref });
    replacements.set(reference.token, token);
    return [{ kind, ref, token, ...(reference.label === undefined ? {} : { label: reference.label }) }];
  });
  const retained = new Set(references.map(reference => reference.token));
  let text = document.text;
  for (const token of tokens.reverse()) {
    const original = text.slice(token.start, token.end);
    const replacement = replacements.get(original) ?? (retained.has(original) ? original : token.label);
    if (replacement !== original) text = text.slice(0, token.start) + replacement + text.slice(token.end);
  }
  return { text, references };
}

function remapWorkflowReferences(
  definition: WorkflowDefinitionV1,
  resolveMember: (ref: string) => string | undefined,
): boolean {
  for (const block of walkWorkflowBlocks(workflowDefinitionInvocationBlocksV1(definition))) {
    if (block.kind !== 'workflow') continue;
    const ref = parseWorkflowDefinitionRefV1(block.workflowRef);
    if (ref?.kind === 'plugin' || ref?.kind === 'builtin') continue;
    const key = resolveMember(block.workflowRef);
    if (key === undefined) return false;
    block.workflowRef = key;
  }
  return true;
}

function projectPortableDefinition(
  definition: WorkflowDefinitionV1,
  resolveMember: ResolveBundleRef,
  resolvePrompt = omitPrompt,
): WorkflowDefinitionV1 | null {
  const copy = structuredClone(definition);
  if (!remapWorkflowReferences(copy, resolveMember)) return null;
  const roles = copy.roles?.flatMap(role => {
    if (!('instructions' in role)) return [];
    const { engine: _engine, ...inline } = role;
    return [inline];
  });
  const inlineRoles = new Set(roles?.map(role => role.roleId));
  for (const block of walkWorkflowBlocks(workflowDefinitionInvocationBlocksV1(copy))) {
    if ('execution' in block && block.execution) block.execution = portableSelection(block.execution, inlineRoles);
    if (block.kind === 'step' || block.kind === 'wait') {
      block.document = { ...portableDocument(block.document, resolvePrompt), attachments: [] };
      if (block.kind === 'step') delete block.discussionReplyTo;
      else delete block.links;
    }
    if (block.kind === 'loop' && block.repetition.kind === 'items' && block.repetition.items.kind === 'literal') {
      Object.assign(block.repetition.items, { value: omitAuthorsAgentsV1(block.repetition.items.value) });
    }
    if (block.kind === 'action') {
      block.input = projectWorkflowActionLocalInputsV1(block.actionId, block.input, true) ?? block.input;
      for (const binding of Object.values(block.input)) {
        if (binding.kind === 'text') binding.document = portableDocument(binding.document, resolvePrompt);
      }
    }
  }
  return {
    ...copy,
    defaults: portableSelection(copy.defaults, inlineRoles),
    inputs: copy.inputs.map(({ default: _default, optionsSourceId: _optionsSourceId, ...input }) =>
      _default === undefined ? input : { ...input, required: true }),
    ...(roles ? { roles } : {}),
  };
}

/**
 * A Workflow as another person can take it: no Account, Machine, credential, environment or attachment of the
 * author's, with nested Workflows still named by the reference they had. A Store publication and a public
 * link's copy share this one projection.
 */
export function projectPortableWorkflowDefinitionV1(definition: WorkflowDefinitionV1): WorkflowDefinitionV1 {
  return projectPortableDefinition(definition, ref => ref)!;
}

export function isStandalonePortableWorkflowDefinitionV1(definition: WorkflowDefinitionV1): boolean {
  return sameStrictJsonValue(projectPortableDefinition(definition, () => undefined), definition, { omitUndefinedObjectMembers: true });
}

const StoreWorkflowMemberV1Schema = lazyZodSchema(() => z.strictObject({
  key: RegistryCopyMemberKeyV1Schema,
  title: name,
  definition: WorkflowDefinitionV1Schema,
}));

const StoreWorkflowPromptV1Schema = lazyZodSchema(() => z.strictObject({
  key: RegistryCopyMemberKeyV1Schema,
  title: PromptDocArtifactHeaderV1Schema.shape.title,
  markdown: PromptDocBodyV1Schema.shape.markdown,
}));

export const STORE_WORKFLOW_PUBLICATION_FORMAT_V1 = 'store-workflow.v1';

/** Legacy generic catalogs continue to read their normal executable documents. */
export const RegistryWorkflowPublicationV1Schema = lazyZodSchema(() => z.strictObject({
  kind: z.literal('workflow'),
  version: name,
  format: z.literal(STORE_WORKFLOW_PUBLICATION_FORMAT_V1),
  definition: WorkflowDefinitionV1Schema,
  members: z.optional(z.array(StoreWorkflowMemberV1Schema)),
  prompts: z.optional(z.array(StoreWorkflowPromptV1Schema)),
  automations: StoreWorkflowAutomationsV1Schema,
}).check(z.superRefine((payload, context) => {
  const members = payload.members ?? [];
  const keys = new Set(members.map(member => member.key));
  const resolveMember = (ref: string) => keys.has(ref) ? ref : undefined;
  const promptKeys = new Set(payload.prompts?.map(prompt => prompt.key));
  const resolvePrompt = (ref: string) => promptKeys.has(ref) ? ref : undefined;
  const isPortable = (definition: WorkflowDefinitionV1) => sameStrictJsonValue(
    projectPortableDefinition(definition, resolveMember, resolvePrompt), definition, { omitUndefinedObjectMembers: true });
  const referencedPrompts = new Set([payload.definition, ...members.map(member => member.definition)]
    .flatMap(definition => [...readStoreWorkflowPromptCandidatesV1(definition)]));
  if (keys.size !== members.length || promptKeys.size !== (payload.prompts?.length ?? 0)
    || [...promptKeys].some(key => !referencedPrompts.has(key))
    || payload.automations.some(item => item.memberKey && !keys.has(item.memberKey))
    || !isPortable(payload.definition) || members.some(member => !isPortable(member.definition))) {
    context.addIssue({ code: 'custom', message: 'Workflow publication contains local bindings or invalid member references' });
  }
})));
export type RegistryWorkflowPublicationV1 = z.infer<typeof RegistryWorkflowPublicationV1Schema>;

/** Older Store versions keep their immutable rows but serve the current portable definition. */
export function projectStoredRegistryWorkflowPublicationV1(publication: RegistryWorkflowPublicationV1): RegistryWorkflowPublicationV1 {
  const promptKeys = new Set(publication.prompts?.map(prompt => prompt.key));
  const projectDefinition = (definition: WorkflowDefinitionV1) =>
    projectPortableDefinition(definition, ref => ref, ref => promptKeys.has(ref) ? ref : undefined)!;
  return {
    ...publication,
    definition: projectDefinition(publication.definition),
    ...(publication.members ? { members: publication.members.map(member => ({
      ...member, definition: projectDefinition(member.definition),
    })) } : {}),
    automations: StoreWorkflowAutomationsV1ReadSchema.parse(publication.automations),
  };
}

/** The key is bundle-local. Source refs are used only during the client freeze. */
export const RegistryWorkflowFreezeInputV1Schema = lazyZodSchema(() => z.strictObject({
  version: name,
  definition: WorkflowDefinitionV1Schema,
  members: z.optional(z.array(z.strictObject({
    ...StoreWorkflowMemberV1Schema.shape,
    sourceRef: WorkflowDefinitionRefV1StringSchema,
  }))),
  prompts: z.optional(z.array(z.strictObject({ ...StoreWorkflowPromptV1Schema.shape, sourceRef: name }))),
  automations: z.optional(StoreWorkflowAutomationsV1Schema),
}));

export function freezeStoreWorkflowAutomationV1(input: Readonly<{
  name: string;
  memberKey?: string;
  triggers: readonly (StoreWorkflowTriggerV1 | Readonly<{
    kind: Exclude<AutomationTriggerDefinition['kind'], 'schedule' | 'pluginEvent'>;
  }>)[];
}>): StoreWorkflowAutomationV1 | null {
  const triggers = input.triggers.flatMap((trigger): StoreWorkflowTriggerV1[] => {
    if (trigger.kind === 'schedule') return [{ kind: 'schedule', schedule: trigger.schedule }];
    if (trigger.kind === 'pluginEvent') return [{
      kind: 'pluginEvent', eventRef: trigger.eventRef, sourceContractVersion: trigger.sourceContractVersion,
    }];
    return [];
  });
  if (triggers.length !== input.triggers.length) return null;
  const frozen = StoreWorkflowAutomationV1Schema.safeParse({ name: input.name, memberKey: input.memberKey, triggers });
  return frozen.success ? frozen.data : null;
}

export function freezeRegistryWorkflowV1(input: z.infer<typeof RegistryWorkflowFreezeInputV1Schema>): RegistryWorkflowPublicationV1 | null {
  const members = input.members ?? [];
  const memberKeys = new Map(members.map(member => [member.sourceRef, member.key]));
  if (memberKeys.size !== members.length || members.some(member => memberKeys.has(member.key))) return null;
  const resolveMember = (ref: string) => memberKeys.get(ref);
  const prompts = input.prompts ?? [];
  const promptKeys = new Map(prompts.map(prompt => [prompt.sourceRef, prompt.key]));
  if (promptKeys.size !== prompts.length || prompts.some(prompt => promptKeys.has(prompt.key))) return null;
  const resolvePrompt = (ref: string) => promptKeys.get(ref);
  const projectDefinition = (definition: WorkflowDefinitionV1) =>
    projectPortableDefinition(omitWorkflowSavedFromV1(definition), resolveMember, resolvePrompt);
  const definition = projectDefinition(input.definition);
  const frozenMembers = members.map(({ sourceRef: _sourceRef, ...member }) =>
    ({ ...member, definition: projectDefinition(member.definition) }));
  const published = RegistryWorkflowPublicationV1Schema.safeParse({
    kind: 'workflow', format: 'store-workflow.v1', version: input.version, definition,
    ...(members.length ? { members: frozenMembers } : {}),
    ...(prompts.length ? { prompts: prompts.map(({ sourceRef: _sourceRef, ...prompt }) => prompt) } : {}),
    automations: input.automations ?? [],
  });
  return published.success ? published.data : null;
}

/** Rebind only graph references. Automation recipes stay inert data until explicitly configured. */
export function materializeRegistryWorkflowV1(
  publication: RegistryWorkflowPublicationV1,
  idsByMember: ReadonlyMap<string, string>,
  idsByPrompt?: ReadonlyMap<string, string>,
) {
  const definition = structuredClone(publication.definition);
  const members = structuredClone(publication.members ?? []);
  const rebind = (current: WorkflowDefinitionV1) => remapWorkflowReferences(current, key => idsByMember.get(key));
  if (!rebind(definition) || members.some(member => !rebind(member.definition))) return null;
  if (idsByPrompt) {
    if (publication.prompts?.some(prompt => !idsByPrompt.has(prompt.key))) return null;
    for (const current of [definition, ...members.map(member => member.definition)]) {
      for (const document of referenceDocuments(walkWorkflowBlocks(workflowDefinitionInvocationBlocksV1(current)))) {
        Object.assign(document, portableDocument(document, key => idsByPrompt.get(key)));
      }
    }
  }
  return { definition, members, automations: publication.automations };
}

/** The accepted content of one bundled child. Its name is part of it, so a rename counts as the person's own change. */
export function hashStoreWorkflowMemberV1(member: Readonly<{ title: string; definition: WorkflowDefinitionV1 }>): string {
  return hashRegistryCopyContentV1({ title: member.title, definition: member.definition });
}

/** What a saved copy remembers of the listing: which version it came from, its accepted content and its inert recipes. */
export function buildStoreWorkflowCopyMetadataV1(input: Readonly<{
  source: RegistryItemPointerV1;
  definition: WorkflowDefinitionV1;
  automations: RegistryWorkflowPublicationV1['automations'];
  member?: Readonly<{ key: string; title: string }>;
}>) {
  const { source, definition, automations, member } = input;
  return {
    lineage: member === undefined ? { source, baseContentHash: hashRegistryCopyContentV1(definition) }
      : { source, baseContentHash: hashStoreWorkflowMemberV1({ title: member.title, definition }), memberKey: member.key },
    automations: automations.filter(recipe => recipe.memberKey === member?.key).map(({ name, triggers }) => ({ name, triggers })),
  };
}

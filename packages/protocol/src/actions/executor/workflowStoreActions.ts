import { WORKFLOW_STORE_SETUP_ROOT_CONFLICT_V1, type WorkflowStoreSetupV1, type WorkflowStoreUpdateCheckResultV1, type WorkflowStoreVersionInputV1 } from '../../workflows/workflowStoreActionsV1.js';
import { classifyStoreCopyReadFailureV1, evaluateStoreCopyUpdateV1, hashRegistryCopyContentV1, readStoreArtifactCopyLineageV1, storeCopyUpdateUpstreamV1 } from '../../registries/registryCopyLineageV1.js';
import type { RegistryCopyLineageV1, StoreCopyUpdateUpstreamV1 } from '../../registries/registryCopyLineageV1.js';
import { isRegistryVersionUpdateV1, type RegistryUpstreamCheckV1 } from '../../registries/registryUpstreamV1.js';
import { buildStoreWorkflowCopyMetadataV1, hashStoreWorkflowMemberV1, materializeRegistryWorkflowV1, readStoreWorkflowPromptCandidatesV1 } from '../../registries/registryWorkflowPublicationV1.js';
import { readRegistryWorkflowSetupV1 } from '../../registries/registryWorkflowSetupV1.js';
import { REGISTRY_ACTION_OUTPUT_SCHEMAS_V1 } from '../../registries/registryActionsV1.js';
import { REGISTRY_ITEMS_READ_ACTION_ID_V1, REGISTRY_UPDATES_CHECK_ACTION_ID_V1 } from '../../registries/registryActionIdsV1.js';
import type { RegistryItemPointerV1 } from '../../registries/registryContentRefV1.js';
import type { RegistryWorkflowPublicationV1 } from '../../registries/registryWorkflowPublicationV1.js';
import type { WorkflowDefinitionEditabilityV1 } from '../../workflows/workflowValidationIssueV1.js';
import type { WorkflowArtifactRevisionV1 } from '../../workflows/workflowDefinitionV1.js';
import { assertRevisionMatches } from './workflowDefinitions.js';
import type { WorkflowDefinitionCreateRequestV1, WorkflowDefinitionCreateResultV1, WorkflowDefinitionUpdateRequestV1, WorkflowStoreApplyResultV1Schema, WorkflowDefinitionUpdateResultV1, WorkflowDefinitionGetResultV1 } from '../../workflows/actionsV1.js';
import { walkWorkflowBlocks, workflowDefinitionInvocationBlocksV1, type WorkflowDefinitionV1, type WorkflowStepSelectionV1 } from '../../workflows/workflowV1.js';
import { validateWorkflowDefinition } from '../../workflows/workflowValidationV1.js';
import { readWorkflowBundleMembers } from './workflowStoreBundle.js';
import { isRecord, readRecord } from '../../inputs/inputRecords.js';
import { createActionExecuteFailureError } from '../actionExecutionResult.js';
import { readActionFailureEnvelope } from './actionFailureEnvelope.js';
import { normalizeActionExecutorThrownError } from './normalizeActionExecutorThrownError.js';
import type { ActionExecuteResult } from './types.js';
import { freezeWave2StoreArtifactContentV1, isUnchangedWave2StoreCopyContentV1 } from '../../artifacts/artifactSharingV1.js';
import { PROMPT_DOC_ARTIFACT_KIND_V2 } from '../../artifacts/artifactKindV1.js';
import type { ArtifactDocumentV1Schema } from '../../artifacts/artifactActionsV1.js';
import type { z } from '../../zodRuntimePolicy.js';
import { PromptDocArtifactHeaderV1Schema, PromptDocBodyV1Schema } from '../../prompts/library/promptDocV2.js';

type StorePromptMember = NonNullable<RegistryWorkflowPublicationV1['prompts']>[number];
type CreateStorePrompt = (prompt: StorePromptMember, artifactId: string, source: RegistryItemPointerV1) => Promise<() => Promise<void>>;

export type WorkflowStorePorts = Readonly<{
  createPrompt: CreateStorePrompt;
  getArtifact: (artifactId: string) => Promise<Pick<z.output<typeof ArtifactDocumentV1Schema>, 'access' | 'header' | 'body'> | null>;
  executeRegistry: (actionId: typeof REGISTRY_ITEMS_READ_ACTION_ID_V1 | typeof REGISTRY_UPDATES_CHECK_ACTION_ID_V1, input: unknown) => Promise<ActionExecuteResult>;
  getWorkflowDefinition: (input: { definitionId: string; signal?: AbortSignal }) => Promise<WorkflowDefinitionGetResultV1>;
  createWorkflowDefinition: (input: Omit<WorkflowDefinitionCreateRequestV1, 'definition'> & { definition: WorkflowDefinitionV1; signal?: AbortSignal }) => Promise<WorkflowDefinitionCreateResultV1>;
  updateWorkflowDefinition: (input: Omit<WorkflowDefinitionUpdateRequestV1, 'definition'> & { definition: WorkflowDefinitionV1; signal?: AbortSignal }) => Promise<WorkflowDefinitionUpdateResultV1>;
  deleteWorkflowDefinition: (input: { definitionId: string }) => Promise<void>;
  newId: () => string;
  allocateLibraryArtifactId?: () => Promise<string>;
}>;
type StoreCopyUpdateCheckResult = WorkflowStoreUpdateCheckResultV1;

type StoreCopyWorkflowUpdateResult = z.infer<typeof WorkflowStoreApplyResultV1Schema>;

type StoreWorkflowCopyWriter<T> = (
  createMember: WorkflowStorePorts['createWorkflowDefinition'],
  writeRoot: <R>(write: () => Promise<R>) => Promise<R>,
  createPrompt: (prompt: StorePromptMember, artifactId: string) => Promise<void>,
) => Promise<T>;

/** Only this invocation's new members can be removed, and only while no root can reference them. */
async function withStoreWorkflowCopyCleanup<T>(
  ports: WorkflowStorePorts, source: RegistryItemPointerV1, copy: StoreWorkflowCopyWriter<T>,
): Promise<T> {
  const pendingCreates: Promise<unknown>[] = [];
  const created: { subject: { definitionId: string } | { artifactId: string }; remove: () => Promise<void> }[] = [];
  let rootWriteStarted = false;
  try {
    return await copy(input => {
      const pending = ports.createWorkflowDefinition(input).then(receipt => {
        const subject = { definitionId: receipt.definitionId };
        created.push({ subject, remove: () => ports.deleteWorkflowDefinition(subject) });
        return receipt;
      });
      pendingCreates.push(pending);
      return pending;
    }, async write => {
      rootWriteStarted = true;
      return write();
    }, (prompt, artifactId) => {
      const pending = ports.createPrompt(prompt, artifactId, source).then(remove => {
        created.push({ subject: { artifactId }, remove });
      });
      pendingCreates.push(pending);
      return pending;
    });
  } catch (error) {
    // Promise.all can reject while another member is still being written.
    await Promise.allSettled(pendingCreates);
    const failure = readActionFailureEnvelope(error);
    // A lost root reply or failed receipt projection may follow a committed root.
    // Transport conflicts may follow a retried, committed write. Only the owner's
    // explicit pre-effect refusal proves that no root can reference these members.
    if (rootWriteStarted && failure?.effectAttempted !== false) throw error;
    const cleanupFailures: ((typeof created)[number]['subject'] & { errorCode: string })[] = [];
    for (const { subject, remove } of created) {
      try {
        await remove();
      } catch (cleanupError) {
        cleanupFailures.push({ ...subject, errorCode: readActionFailureEnvelope(cleanupError)?.errorCode ?? 'action_failed' });
      }
    }
    if (cleanupFailures.length) {
      const primary = failure ?? { ok: false as const, ...normalizeActionExecutorThrownError(error) };
      throw createActionExecuteFailureError({ ...primary,
        details: { ...(isRecord(primary.details) ? primary.details
          : primary.details === undefined ? {} : { primaryDetails: primary.details }), cleanupFailures } });
    }
    throw error;
  }
}

function storeWorkflowUpdateSource(lineage: RegistryCopyLineageV1): RegistryItemPointerV1 | null {
  // Member keys identify content within one publication. The root follows the listing.
  return lineage.memberKey === undefined ? lineage.source : null;
}

function requireStoreWorkflowNextSource(lineage: RegistryCopyLineageV1, latestVersion: string): RegistryItemPointerV1 {
  const source = storeWorkflowUpdateSource(lineage);
  if (!source) throw createActionExecuteFailureError({ ok: false, errorCode: 'listing_unavailable', error: 'Update this Workflow through its bundle root.' });
  return { ...source, version: latestVersion };
}

async function readBundlePrompt(artifactId: string, source: RegistryItemPointerV1, ports: WorkflowStorePorts) {
  const artifact = await ports.getArtifact(artifactId);
  if (!artifact) return undefined;
  if (artifact.header.kind !== PROMPT_DOC_ARTIFACT_KIND_V2) return null;
  const lineage = readStoreArtifactCopyLineageV1(artifact.header);
  const key = lineage?.source.sourceId === source.sourceId && lineage.source.itemId === source.itemId
    ? lineage.memberKey : undefined;
  const content = artifact.access === 'owner' && typeof artifact.body === 'string'
    ? freezeWave2StoreArtifactContentV1('prompt', { artifactId, header: artifact.header, body: artifact.body }) : null;
  return {
    artifactId,
    key,
    locallyModified: !key || lineage?.source.version !== source.version
      || !isUnchangedWave2StoreCopyContentV1(content, lineage.baseContentHash),
    content: content ? {
      title: PromptDocArtifactHeaderV1Schema.parse(content.header).title,
      markdown: PromptDocBodyV1Schema.parse(JSON.parse(content.body)).markdown,
    } : undefined,
  };
}

async function workflowBundleMemberContentChanged(input: Readonly<{
  definition: WorkflowDefinitionV1;
  lineage: RegistryCopyLineageV1;
  ports: WorkflowStorePorts;
  signal?: AbortSignal;
}>): Promise<boolean> {
  const source = input.lineage.source;
  const visited = new Set<string>();
  const promptChanged = async (definition: WorkflowDefinitionV1) => {
    for (const artifactId of readStoreWorkflowPromptCandidatesV1(definition)) {
      if (visited.has(artifactId)) continue;
      visited.add(artifactId);
      const prompt = await readBundlePrompt(artifactId, source, input.ports);
      if (prompt === undefined || prompt?.locallyModified) return true;
    }
    return false;
  };
  try {
    if (await promptChanged(input.definition)) return true;
    for await (const member of readWorkflowBundleMembers(input)) {
      const lineage = member.metadata.storeCopy?.lineage;
      // Adopted bundle members have no description. Adding one edits the saved copy even if its steps are unchanged.
      if (member.metadata.description || !lineage?.memberKey || lineage.source.sourceId !== source.sourceId || lineage.source.itemId !== source.itemId
          || lineage.source.version !== source.version
          || hashStoreWorkflowMemberV1({ title: member.metadata.title, definition: member.definition }) !== lineage.baseContentHash) return true;
      if (await promptChanged(member.definition)) return true;
    }
    return false;
  } catch {
    if (input.signal?.aborted) throw input.signal.reason;
    // An unavailable saved member cannot establish an unedited bundle.
    return true;
  }
}

async function readWorkflowStoreUpdateOffer(
  ports: WorkflowStorePorts,
  source: RegistryItemPointerV1,
): Promise<{ observation?: RegistryUpstreamCheckV1; upstream: StoreCopyUpdateUpstreamV1 }> {
  try {
    const actionId = REGISTRY_UPDATES_CHECK_ACTION_ID_V1;
    const result = await ports.executeRegistry(actionId, { kind: 'workflow', source });
    if (!result.ok) return { upstream: classifyStoreCopyReadFailureV1(result) };
    const { results } = REGISTRY_ACTION_OUTPUT_SCHEMAS_V1[actionId].parse(result.result);
    const observation = results.find(item => item.key === source.itemId && item.kind === 'workflow')?.upstream;
    if (observation) return { observation, upstream: storeCopyUpdateUpstreamV1(observation, source.version) };
    return { upstream: { kind: 'unreachable' } };
  } catch (error) {
    return { upstream: classifyStoreCopyReadFailureV1(error) };
  }
}

/**
 * Open-time Store copy update check (Plan B FB3).
 *
 * Reads source metadata through the canonical `registries.updates.check` Action without mutating the copy,
 * then classifies up-to-date, unedited replace, locally edited compare/copy, or typed source refusal through
 * the single protocol accepted-base evaluator.
 */
export async function checkStoreCopyUpdate(input: Readonly<{
  kind: 'workflow';
  definitionId: string;
  ports: WorkflowStorePorts;
  signal?: AbortSignal;
}>): Promise<StoreCopyUpdateCheckResult | null> {
  const saved = await input.ports.getWorkflowDefinition({ definitionId: input.definitionId,
    ...(input.signal ? { signal: input.signal } : {}) });
  const lineage = saved.metadata.storeCopy?.lineage;
  if (!lineage) return null;
  const source = storeWorkflowUpdateSource(lineage);
  if (!source) return null;
  const currentContentHash = hashRegistryCopyContentV1(saved.definition);
  try {
    const { upstream } = await readWorkflowStoreUpdateOffer(input.ports, source);
    const latestVersion = upstream.kind === 'available' ? upstream.latestVersion : source.version;
    const memberContentChanged = latestVersion !== source.version
      && await workflowBundleMemberContentChanged({ ...input, definition: saved.definition, lineage });
    const status = evaluateStoreCopyUpdateV1({
      lineage,
      currentContentHash,
      memberContentChanged,
      upstream,
    });
    return { ...status, ...(memberContentChanged ? { memberContentChanged: true } : {}) };
  } catch (error) {
    return evaluateStoreCopyUpdateV1({
      lineage,
      currentContentHash,
      upstream: classifyStoreCopyReadFailureV1(error),
    });
  }
}

/** Reads the exact Store Workflow version selected by the update evaluator before a person compares or applies it. */
async function readStoreCopyWorkflowPublication(input: Readonly<{
  source: RegistryItemPointerV1;
  ports: WorkflowStorePorts;
  signal?: AbortSignal;
}>) {
  const { source } = input;
  const actionId = REGISTRY_ITEMS_READ_ACTION_ID_V1;
  const result = await input.ports.executeRegistry(
    actionId,
    { kind: 'workflow', ...source },

  );
  if (!result.ok) throw createActionExecuteFailureError(result);
  const { item } = REGISTRY_ACTION_OUTPUT_SCHEMAS_V1[actionId].parse(result.result);
  const publication = item.payload;
  if (publication.kind !== 'workflow' || !('format' in publication) || publication.version !== source.version) {
    throw createActionExecuteFailureError({ ok: false, errorCode: 'listing_unavailable', error: 'The pinned Store Workflow version is unavailable.' });
  }
  return { title: item.summary.title, description: item.summary.description ?? '', publication };
}

/** Materializes the exact upstream version as a draftable Workflow for the existing comparison presenter. */
export async function readStoreCopyWorkflowVersion(input: WorkflowStoreVersionInputV1 & Readonly<{
  ports: WorkflowStorePorts;
  signal?: AbortSignal;
}>) {
  const saved = 'definitionId' in input
    ? await input.ports.getWorkflowDefinition({ definitionId: input.definitionId,
      ...(input.signal ? { signal: input.signal } : {}) }) : undefined;
  const lineage = saved?.metadata.storeCopy?.lineage ?? ('lineage' in input ? input.lineage : undefined);
  if (!lineage) throw createActionExecuteFailureError({ ok: false, errorCode: 'invalid_parameters', error: 'The saved Workflow is not a Store copy.' });
  const source = requireStoreWorkflowNextSource(lineage, input.latestVersion);
  const readLocalMembers = async () => {
    const members = new Map<string, WorkflowDefinitionGetResultV1>();
    const prompts = new Map<string, NonNullable<Awaited<ReturnType<typeof readBundlePrompt>>>>();
    if (!saved) return { members, prompts };
    const promptIds = new Set(readStoreWorkflowPromptCandidatesV1(saved.definition));
    for await (const member of readWorkflowBundleMembers({ ...input, definition: saved.definition, readAll: true })) {
      const memberLineage = member.metadata.storeCopy?.lineage;
      if (memberLineage?.memberKey && memberLineage.source.sourceId === lineage.source.sourceId
          && memberLineage.source.itemId === lineage.source.itemId) members.set(memberLineage.memberKey, member);
      for (const artifactId of readStoreWorkflowPromptCandidatesV1(member.definition)) promptIds.add(artifactId);
    }
    const reads = await Promise.all([...promptIds].map(artifactId => readBundlePrompt(artifactId, lineage.source, input.ports)));
    for (const prompt of reads) {
      if (prompt?.key) prompts.set(prompt.key, prompt);
    }
    return { members, prompts };
  };
  // Compare consumes both sources. Preserve the pinned Registry refusal if both reads fail.
  const local = readLocalMembers().then(
    bundle => ({ ok: true as const, bundle }),
    (error: unknown) => ({ ok: false as const, error }),
  );
  const { title, description, publication } = await readStoreCopyWorkflowPublication({ ...input, source });
  const localResult = await local;
  if (!localResult.ok) throw localResult.error;
  const { members: localMembers, prompts: localPrompts } = localResult.bundle;
  const idsByMember = new Map(await Promise.all((publication.members ?? []).map(async member => [member.key,
    localMembers.get(member.key)?.definitionId ?? await newLibraryId(input.ports)] as const)));
  const currentPrompts = new Map((publication.prompts ?? []).map(({ key, title, markdown }) => [key, { title, markdown }]));
  const idsByPrompt = new Map(await Promise.all([...currentPrompts.keys()].map(async key =>
    [key, localPrompts.get(key)?.artifactId ?? await newLibraryId(input.ports)] as const)));
  const bundle = materializeRegistryWorkflowV1(publication, idsByMember, idsByPrompt);
  if (!bundle) throw new Error('invalid_payload');
  const currentMembers = new Map(bundle.members.map(member => [member.key, member]));
  const memberKeys = new Set([...localMembers.keys(), ...currentMembers.keys()]);
  const promptKeys = new Set([...localPrompts.keys(), ...currentPrompts.keys()]);
  const prompts = [...promptKeys].flatMap(key => {
    const held = localPrompts.get(key);
    const local = held?.content;
    const current = currentPrompts.get(key);
    if ((!local && !current) || (!held?.locallyModified && local && current
      && local.title === current.title && local.markdown === current.markdown)) return [];
    return [{ key, ...(local ? { local } : {}), ...(current ? { current } : {}),
      ...(held?.locallyModified ? { locallyModified: true as const } : {}) }];
  });
  return { title, description, definition: bundle.definition,
    ...(saved ? { comparison: {
      automations: { local: saved.metadata.storeCopy?.automations ?? [],
        current: bundle.automations.filter(recipe => recipe.memberKey === undefined).map(({ name, triggers }) => ({ name, triggers })) },
      ...(prompts.length > 0 ? { prompts } : {}),
      members: [...memberKeys].map(key => {
        const local = localMembers.get(key);
        const current = currentMembers.get(key);
        return { key, definitionId: local?.definitionId ?? idsByMember.get(key)!,
          ...(local ? { local: { title: local.metadata.title, definition: local.definition,
            ...(local.metadata.description === undefined ? {} : { description: local.metadata.description }),
            automations: local.metadata.storeCopy?.automations ?? [] } } : {}),
          ...(current ? { current: { title: current.title, definition: current.definition,
            automations: bundle.automations.filter(recipe => recipe.memberKey === key).map(({ name, triggers }) => ({ name, triggers })) } } : {}),
        };
      }),
    } } : {}),
  };
}

/** Who runs a step and how, as the person chose it; permissions and placement come with the publication. */
function withRecipientChoice(published: WorkflowStepSelectionV1 | undefined, copy: WorkflowStepSelectionV1): WorkflowStepSelectionV1 {
  const { permissionMode: _permissionMode, executionTarget: _executionTarget, ...own } = copy;
  return { ...own, ...published };
}

/** A publication never carries its author's own Agent, Role or Preset. Where it leaves that open, the person's choice
 *  stays, and stays their own change: the copy remembers the published content, so a later update asks first. */
function keepRecipientAgent(published: WorkflowDefinitionV1, copy: WorkflowDefinitionV1): WorkflowDefinitionV1 {
  const checked = validateWorkflowDefinition(published);
  if (checked.valid) return published;
  const open = new Set(checked.issues.flatMap(issue => issue.code === 'target_unavailable' ? [issue.blockId] : []));
  const kept = { ...structuredClone(published), defaults: withRecipientChoice(published.defaults, copy.defaults) };
  const chosen = new Map(walkWorkflowBlocks(workflowDefinitionInvocationBlocksV1(copy)).flatMap(block =>
    block.kind === 'step' && block.execution ? [[block.id, block.execution] as const] : []));
  for (const block of walkWorkflowBlocks(workflowDefinitionInvocationBlocksV1(kept))) {
    const own = block.kind === 'step' && open.has(block.id) ? chosen.get(block.id) : undefined;
    if (own && block.kind === 'step') block.execution = withRecipientChoice(block.execution, own);
  }
  return kept;
}

function refuseReadOnlyStoreWorkflow({ issue }: WorkflowDefinitionEditabilityV1): never {
  throw createActionExecuteFailureError({
    ok: false, errorCode: issue.code, error: issue.message, details: { issues: [issue] }, effectAttempted: false,
  });
}

/**
 * Applies a Store update to a copied Workflow either by replacing the unedited copy in place (keeping bundled
 * Automation recipes inert with `intendedTriggers: []`) or by creating a separate copy when locally modified.
 */
export async function applyStoreCopyWorkflowUpdate(input: Readonly<{
  definitionId: string;
  expectedRevision: WorkflowArtifactRevisionV1;
  latestVersion: string;
  mode: 'replace_unedited' | 'replace_confirmed' | 'copy_separate';
  setup?: WorkflowStoreSetupV1;
  ports: WorkflowStorePorts;
  signal?: AbortSignal;
}>): Promise<StoreCopyWorkflowUpdateResult> {
  const saved = await input.ports.getWorkflowDefinition({ definitionId: input.definitionId,
    ...(input.signal ? { signal: input.signal } : {}) });
  assertRevisionMatches(saved.revision, input.expectedRevision);
  const lineage = saved.metadata.storeCopy?.lineage;
  if (!lineage) throw createActionExecuteFailureError({ ok: false, errorCode: 'invalid_parameters', error: 'The saved Workflow is not a Store copy.' });
  const nextSource = requireStoreWorkflowNextSource(lineage, input.latestVersion);
  const separate = input.mode === 'copy_separate';
  const { setup, ports, signal } = input;
  const readCopyFacts = async () => ({
    currentContentHash: hashRegistryCopyContentV1(saved.definition),
    memberContentChanged: await workflowBundleMemberContentChanged({ ...input, definition: saved.definition, lineage }),
  });
  if (!separate) {
    const local = input.mode === 'replace_unedited' || input.latestVersion === lineage.source.version ? await readCopyFacts() : null;
    if (local) {
      const status = evaluateStoreCopyUpdateV1({ lineage, ...local, upstream: { kind: 'available', latestVersion: input.latestVersion } });
      if (status.state !== 'update_available') return { kind: 'needs_choice',
        update: { ...status, ...(local.memberContentChanged ? { memberContentChanged: true } : {}) } };
    }
    const { observation, upstream } = await readWorkflowStoreUpdateOffer(input.ports, lineage.source);
    if (!isRegistryVersionUpdateV1(observation, input.latestVersion)) return { kind: 'needs_choice',
      update: evaluateStoreCopyUpdateV1({ lineage, ...(local ?? await readCopyFacts()), upstream }) };
  }

  const { title, publication } = await readStoreCopyWorkflowPublication({ ...input, source: nextSource });
  if (separate && setup?.definitionId === input.definitionId) throw new Error('invalid_payload');
  const retainedDefinitionId = separate ? undefined : input.definitionId;
  const prepared = await prepareStoreWorkflowCopy({ publication, ports, setup, retainedDefinitionId });
  const definition = setup?.definition ?? keepRecipientAgent(prepared.bundle.definition, saved.definition);
  const readiness = readRegistryWorkflowSetupV1(publication, definition);
  if (typeof readiness === 'object') refuseReadOnlyStoreWorkflow(readiness);
  if (readiness === 'unavailable' || (readiness === 'draft' && setup)) throw new Error('invalid_payload');
  const storeCopy = buildStoreWorkflowCopyMetadataV1({
    source: nextSource, definition: prepared.bundle.definition, automations: prepared.bundle.automations,
  });
  const { definitionId } = prepared;
  if (readiness === 'draft') {
    return { kind: 'needs_setup', source: nextSource, storeCopy, setup: {
      definitionId, definition, title: separate ? title : saved.metadata.title,
      ...(!separate && saved.metadata.description !== undefined ? { description: saved.metadata.description } : {}),
      memberIds: Object.fromEntries(prepared.idsByMember), promptIds: Object.fromEntries(prepared.idsByPrompt),
    } };
  }
  const { description: savedDescription, ...savedMetadata } = saved.metadata;
  const description = setup ? setup.description : separate ? undefined : savedDescription;
  const metadata = {
    ...(separate ? { title } : savedMetadata),
    ...(setup ? { title: setup.title } : {}),
    ...(description === undefined ? {} : { description }),
    storeCopy,
  };
  return writePreparedStoreWorkflowCopy<StoreCopyWorkflowUpdateResult>(ports, nextSource, prepared, setup, separate, async writeRoot => {
    const provenance = { definitionId, definition, intendedTriggers: [], metadata, ...(signal ? { signal } : {}) };
    if (separate) {
      const receipt = await writeRoot(() => ports.createWorkflowDefinition(provenance));
      return { kind: 'separate', definitionId, version: input.latestVersion, ...(setup ? { receipt } : {}) };
    }
    const receipt = await writeRoot(() => ports.updateWorkflowDefinition({ ...provenance, expectedRevision: saved.revision }));
    return { kind: 'replaced', definitionId, version: input.latestVersion, receipt };
  }, signal);
}

async function newLibraryId(ports: WorkflowStorePorts): Promise<string> {
  return ports.allocateLibraryArtifactId?.() ?? ports.newId();
}

async function prepareStoreWorkflowCopy(input: Readonly<{
  publication: RegistryWorkflowPublicationV1;
  ports: WorkflowStorePorts;
  setup?: WorkflowStoreSetupV1;
  retainedDefinitionId?: string;
}>) {
  const { publication, ports, setup, retainedDefinitionId } = input;
  const members = publication.members ?? [];
  const prompts = publication.prompts ?? [];
  const idsByMember = setup ? new Map(Object.entries(setup.memberIds)) : new Map(await Promise.all(members.map(async member =>
    [member.key, await newLibraryId(ports)] as const)));
  const idsByPrompt = setup ? new Map(Object.entries(setup.promptIds)) : new Map(await Promise.all(prompts.map(async prompt =>
    [prompt.key, await newLibraryId(ports)] as const)));
  const definitionId = retainedDefinitionId ?? setup?.definitionId ?? await newLibraryId(ports);
  if (setup && (setup.definitionId !== definitionId || idsByMember.size !== members.length || idsByPrompt.size !== prompts.length
      || members.some(member => !idsByMember.has(member.key)) || prompts.some(prompt => !idsByPrompt.has(prompt.key))
      || new Set([definitionId, ...idsByMember.values(), ...idsByPrompt.values()]).size !== 1 + members.length + prompts.length)) {
    throw new Error('invalid_payload');
  }
  const bundle = materializeRegistryWorkflowV1(publication, idsByMember, idsByPrompt);
  if (!bundle) throw new Error('invalid_payload');
  return { definitionId, bundle, prompts, idsByMember, idsByPrompt };
}

function writePreparedStoreWorkflowCopy<T>(
  ports: WorkflowStorePorts, source: RegistryItemPointerV1,
  prepared: Awaited<ReturnType<typeof prepareStoreWorkflowCopy>>,
  setup: WorkflowStoreSetupV1 | undefined,
  createRoot: boolean,
  write: (writeRoot: Parameters<StoreWorkflowCopyWriter<T>>[1]) => Promise<T>,
  signal?: AbortSignal,
): Promise<T> {
  const { bundle, prompts, idsByMember, idsByPrompt } = prepared;
  const copy: StoreWorkflowCopyWriter<T> = async (createMember, writeRoot, createPrompt) => {
    await Promise.all([
      ...prompts.map(prompt => createPrompt(prompt, idsByPrompt.get(prompt.key)!)),
      ...bundle.members.map(member => createMember({
        definitionId: idsByMember.get(member.key)!,
        definition: member.definition,
        intendedTriggers: [],
        metadata: { title: member.title,
          storeCopy: buildStoreWorkflowCopyMetadataV1({ source, definition: member.definition, automations: bundle.automations, member }) },
        ...(signal ? { signal } : {}),
      })),
    ]);
    return write(writeRoot);
  };

  if (!setup) return withStoreWorkflowCopyCleanup(ports, source, copy);
  // The editor retains the supplied setup IDs until it receives a receipt.
  return copy(ports.createWorkflowDefinition, createRoot ? async writeRoot => {
    try {
      return await writeRoot();
    } catch (error) {
      const failure = readActionFailureEnvelope(error);
      if (failure?.errorCode !== 'currentness_conflict') throw error;
      // Only a conflict from writing the root can be recovered as an editor update.
      throw createActionExecuteFailureError({ ...failure,
        details: { ...(isRecord(failure.details) ? failure.details : {}), reason: WORKFLOW_STORE_SETUP_ROOT_CONFLICT_V1 } });
    }
  } : writeRoot => writeRoot(), async (prompt, artifactId) => {
    await ports.createPrompt(prompt, artifactId, source);
  });
}

export async function adoptStoreWorkflow(
  source: RegistryItemPointerV1,
  ports: WorkflowStorePorts,
  setup?: WorkflowStoreSetupV1,
): Promise<WorkflowDefinitionCreateResultV1> {
  const { title, publication } = await readStoreCopyWorkflowPublication({ source, ports });
  const readiness = readRegistryWorkflowSetupV1(publication, setup?.definition);
  if (typeof readiness === 'object') refuseReadOnlyStoreWorkflow(readiness);
  if (readiness !== 'ready') throw new Error('invalid_payload');
  const prepared = await prepareStoreWorkflowCopy({ publication, ports, setup });
  const { bundle, definitionId } = prepared;
  const definition = setup?.definition ?? bundle.definition;

  return writePreparedStoreWorkflowCopy(ports, source, prepared, setup, true, writeRoot => writeRoot(() => ports.createWorkflowDefinition({
    definitionId, definition, intendedTriggers: [],
    metadata: {
      title: setup?.title ?? title,
      ...(setup?.description === undefined ? {} : { description: setup.description }),
      storeCopy: buildStoreWorkflowCopyMetadataV1({ source, definition: bundle.definition, automations: bundle.automations }),
    },
  })));
}

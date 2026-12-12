import {
  classifyStoreCopyReadFailureV1,
  evaluateStoreCopyUpdateV1,
  hashRegistryCopyContentV1,
  materializeRegistryWorkflowV1,
  REGISTRY_ACTION_OUTPUT_SCHEMAS_V1,
  type RegistryCopyLineageV1,
  type RegistryItemPointerV1,
  type StoreCopyUpdateStatusV1,
} from '@happier-dev/protocol/registries';
import { REGISTRY_ITEMS_READ_ACTION_ID_V1 } from '@happier-dev/protocol/registries/registryActionIdsV1';
import type { WorkflowArtifactRevisionV1, WorkflowDefinitionMetadataV1 } from '@happier-dev/protocol/workflows/workflowDefinitionV1';
import type { WorkflowDefinitionUpdateResultV1 } from '@happier-dev/protocol/workflows/actionsV1';
import { parseWorkflowDefinitionRefV1 } from '@happier-dev/protocol/workflows/workflowDefinitionRefV1';
import { walkWorkflowBlocks, workflowDefinitionInvocationBlocksV1, type WorkflowDefinitionV1 } from '@happier-dev/protocol/workflows/workflowV1';

import { randomUUID } from '@/platform/randomUUID';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { createWorkflowDefinition, getWorkflowDefinition, updateWorkflowDefinition } from '@/sync/domains/workflows/workflowDefinitionActions';
import { requireActionSuccess } from '@/sync/ops/actions/actionResult';
import { scopedHomeActionExecutor } from '@/sync/ops/actions/scopedHomeActionExecutor';
import { HappyError } from '@/utils/errors/errors';

import { adoptStoreWorkflow } from './adoptStoreItem';

export type StoreCopyUpdateCheckResult = StoreCopyUpdateStatusV1 & Readonly<{
  latestTitle?: string;
  memberContentChanged?: true;
}>;

type StoreCopyWorkflowUpdateResult =
  | Readonly<{ kind: 'separate'; definitionId: string; version: string }>
  | Readonly<{ kind: 'needs_choice'; update: StoreCopyUpdateCheckResult }>
  | Readonly<{ kind: 'replaced'; definitionId: string; version: string; receipt: WorkflowDefinitionUpdateResultV1 }>;

function storeWorkflowUpdateSource(lineage: RegistryCopyLineageV1): RegistryItemPointerV1 | null {
  // Member keys identify content within one publication. The root follows the listing.
  return lineage.memberKey === undefined ? lineage.source : null;
}

function requireStoreWorkflowNextSource(lineage: RegistryCopyLineageV1, latestVersion: string): RegistryItemPointerV1 {
  const source = storeWorkflowUpdateSource(lineage);
  if (!source) throw new HappyError('Update this Workflow through its bundle root.', false, { code: 'listing_unavailable' });
  return { ...source, version: latestVersion };
}

async function workflowBundleMemberContentChanged(input: Readonly<{
  definition: WorkflowDefinitionV1;
  lineage: RegistryCopyLineageV1;
  recipient: ServerAccountScopeLifetime;
  signal?: AbortSignal;
}>): Promise<boolean> {
  const visited = new Set<string>();
  async function visit(definition: WorkflowDefinitionV1): Promise<boolean> {
    for (const block of walkWorkflowBlocks(workflowDefinitionInvocationBlocksV1(definition))) {
      if (block.kind !== 'workflow') continue;
      const ref = parseWorkflowDefinitionRefV1(block.workflowRef);
      if (ref?.kind !== 'artifact' || visited.has(ref.artifactId)) continue;
      visited.add(ref.artifactId);
      let member;
      try {
        member = await getWorkflowDefinition({ definitionId: ref.artifactId, accountLifetime: input.recipient,
          ...(input.signal ? { signal: input.signal } : {}) });
      } catch {
        if (input.signal?.aborted) throw input.signal.reason;
        // An unavailable saved member cannot establish an unedited bundle.
        return true;
      }
      const lineage = member.metadata.storeCopy?.lineage;
      const source = input.lineage.source;
      if (!lineage?.memberKey || lineage.source.sourceId !== source.sourceId || lineage.source.itemId !== source.itemId
          || lineage.source.version !== source.version || hashRegistryCopyContentV1(member.definition) !== lineage.baseContentHash
          || await visit(member.definition)) return true;
    }
    return false;
  }
  return visit(input.definition);
}

/** A new saved root revision keeps the related-member evidence from the source check. */
export function updateStoreCopyStatusForSavedWorkflow(input: Readonly<{
  checked: StoreCopyUpdateCheckResult;
  lineage: RegistryCopyLineageV1;
  definition: WorkflowDefinitionV1;
}>): StoreCopyUpdateCheckResult {
  const { checked, lineage, definition } = input;
  if (checked.state !== 'update_available' && checked.state !== 'needs_choice') return checked;
  const { latestTitle, memberContentChanged } = checked;
  return { ...evaluateStoreCopyUpdateV1({
    lineage, currentContentHash: hashRegistryCopyContentV1(definition), memberContentChanged: memberContentChanged === true,
    upstream: { kind: 'available', latestVersion: checked.latestVersion },
  }), ...(latestTitle === undefined ? {} : { latestTitle }), ...(memberContentChanged ? { memberContentChanged } : {}) };
}

/**
 * Open-time Store copy update check (Plan B FB3).
 *
 * Reads the source listing through the canonical `registries.items.read` Action without mutating the copy,
 * then classifies up-to-date, unedited replace, locally edited compare/copy, or typed source refusal through
 * the single protocol accepted-base evaluator.
 */
export async function checkStoreCopyUpdate(input: Readonly<{
  kind: 'workflow';
  lineage: RegistryCopyLineageV1;
  definition: WorkflowDefinitionV1;
  recipient: ServerAccountScopeLifetime;
  signal?: AbortSignal;
}>): Promise<StoreCopyUpdateCheckResult | null> {
  const source = storeWorkflowUpdateSource(input.lineage);
  if (!source) return null;
  const actionId = REGISTRY_ITEMS_READ_ACTION_ID_V1;
  const currentContentHash = hashRegistryCopyContentV1(input.definition);
  try {
    const result = await scopedHomeActionExecutor(input.recipient.scope)(
      actionId,
      { kind: input.kind, sourceId: source.sourceId, itemId: source.itemId },
      { surface: 'ui', authority: 'present_user', ...(input.signal ? { signal: input.signal } : {}) },
    );
    if (!result.ok) {
      return evaluateStoreCopyUpdateV1({
        lineage: input.lineage,
        currentContentHash,
        upstream: classifyStoreCopyReadFailureV1(result),
      });
    }
    const { item } = REGISTRY_ACTION_OUTPUT_SCHEMAS_V1[actionId].parse(result.result);
    const latestVersion = item.summary.version ?? ('version' in item.payload ? item.payload.version : source.version);
    const memberContentChanged = latestVersion !== source.version && await workflowBundleMemberContentChanged(input);
    const status = evaluateStoreCopyUpdateV1({
      lineage: input.lineage,
      currentContentHash,
      memberContentChanged,
      upstream: { kind: 'available', latestVersion },
    });
    return { ...status, latestTitle: item.summary.title, ...(memberContentChanged ? { memberContentChanged: true } : {}) };
  } catch (error) {
    return evaluateStoreCopyUpdateV1({
      lineage: input.lineage,
      currentContentHash,
      upstream: classifyStoreCopyReadFailureV1(error),
    });
  }
}

/** Reads the exact Store Workflow version selected by the update evaluator before a person compares or applies it. */
async function readStoreCopyWorkflowPublication(input: Readonly<{
  source: RegistryItemPointerV1;
  recipient: ServerAccountScopeLifetime;
  signal?: AbortSignal;
}>) {
  const { source } = input;
  const actionId = REGISTRY_ITEMS_READ_ACTION_ID_V1;
  const result = await scopedHomeActionExecutor(input.recipient.scope)(
    actionId,
    { kind: 'workflow', ...source },
    { surface: 'ui', authority: 'present_user', ...(input.signal ? { signal: input.signal } : {}) },
  );
  requireActionSuccess(result, actionId);
  const { item } = REGISTRY_ACTION_OUTPUT_SCHEMAS_V1[actionId].parse(result.result);
  const publication = item.payload;
  if (publication.kind !== 'workflow' || !('format' in publication) || publication.version !== source.version) {
    throw new HappyError('The pinned Store Workflow version is unavailable.', false, { code: 'listing_unavailable' });
  }
  return { title: item.summary.title, publication };
}

/** Materializes the exact upstream version as a draftable Workflow for the existing comparison presenter. */
export async function readStoreCopyWorkflowVersion(input: Readonly<{
  lineage: RegistryCopyLineageV1;
  latestVersion: string;
  recipient: ServerAccountScopeLifetime;
  signal?: AbortSignal;
}>) {
  const source = requireStoreWorkflowNextSource(input.lineage, input.latestVersion);
  const { title, publication } = await readStoreCopyWorkflowPublication({ ...input, source });
  const idsByMember = new Map((publication.members ?? []).map(member => [member.key, randomUUID()]));
  const bundle = materializeRegistryWorkflowV1(publication, idsByMember);
  if (!bundle) throw new Error('invalid_payload');
  return { title, definition: bundle.definition };
}

/**
 * Applies a Store update to a copied Workflow either by replacing the unedited copy in place (keeping bundled
 * Automation recipes inert with `intendedTriggers: []`) or by creating a separate copy when locally modified.
 */
export async function applyStoreCopyWorkflowUpdate(input: Readonly<{
  definitionId: string;
  expectedRevision: WorkflowArtifactRevisionV1;
  metadata: WorkflowDefinitionMetadataV1;
  lineage: RegistryCopyLineageV1;
  latestVersion: string;
  recipient: ServerAccountScopeLifetime;
  signal?: AbortSignal;
}> & (Readonly<{ mode: 'replace_unedited'; definition: WorkflowDefinitionV1 }>
      | Readonly<{ mode: 'replace_confirmed' | 'copy_separate' }>)): Promise<StoreCopyWorkflowUpdateResult> {
  const nextSource = requireStoreWorkflowNextSource(input.lineage, input.latestVersion);
  if (input.mode === 'copy_separate') {
    const definitionId = await adoptStoreWorkflow(nextSource, input.recipient);
    return { kind: 'separate', definitionId, version: input.latestVersion };
  }
  if (input.mode === 'replace_unedited') {
    const memberContentChanged = await workflowBundleMemberContentChanged(input);
    const status = evaluateStoreCopyUpdateV1({
      lineage: input.lineage,
      currentContentHash: hashRegistryCopyContentV1(input.definition),
      memberContentChanged,
      upstream: { kind: 'available', latestVersion: input.latestVersion },
    });
    if (status.state === 'needs_choice') return { kind: 'needs_choice',
      update: { ...status, ...(memberContentChanged ? { memberContentChanged: true } : {}) } };
  }

  const read = await readStoreCopyWorkflowPublication({ ...input, source: nextSource });
  const publication = read.publication;
  const idsByMember = new Map((publication.members ?? []).map(member => [member.key, randomUUID()]));
  const bundle = materializeRegistryWorkflowV1(publication, idsByMember);
  if (!bundle) throw new Error('invalid_payload');

  await Promise.all(
    bundle.members.map(member =>
      createWorkflowDefinition({
        definitionId: idsByMember.get(member.key)!,
        definition: member.definition,
        accountLifetime: input.recipient,
        intendedTriggers: [],
        metadata: {
          title: member.title,
          storeCopy: {
            lineage: {
              source: nextSource,
              baseContentHash: hashRegistryCopyContentV1(member.definition),
              memberKey: member.key,
            },
            automations: bundle.automations
              .filter(recipe => recipe.memberKey === member.key)
              .map(({ name, triggers }) => ({ name, triggers })),
          },
        },
        ...(input.signal ? { signal: input.signal } : {}),
      }),
    ),
  );

  const receipt = await updateWorkflowDefinition({
    definitionId: input.definitionId,
    expectedRevision: input.expectedRevision,
    definition: bundle.definition,
    accountLifetime: input.recipient,
    intendedTriggers: [],
    metadata: {
      ...input.metadata,
      storeCopy: {
        lineage: {
          source: nextSource,
          baseContentHash: hashRegistryCopyContentV1(bundle.definition),
        },
        automations: bundle.automations
          .filter(recipe => recipe.memberKey === undefined)
          .map(({ name, triggers }) => ({ name, triggers })),
      },
    },
    ...(input.signal ? { signal: input.signal } : {}),
  });

  return { kind: 'replaced', definitionId: input.definitionId, version: input.latestVersion, receipt };
}

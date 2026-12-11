import {
  evaluateStoreCopyUpdateV1,
  hashRegistryCopyContentV1,
  materializeRegistryWorkflowV1,
  REGISTRY_ACTION_OUTPUT_SCHEMAS_V1,
  type RegistryCopyLineageV1,
  type StoreCopyUpdateStatusV1,
  type StoreCopyUpdateUpstreamV1,
} from '@happier-dev/protocol/registries';
import { REGISTRY_ITEMS_READ_ACTION_ID_V1 } from '@happier-dev/protocol/registries/registryActionIdsV1';
import type { WorkflowArtifactRevisionV1, WorkflowDefinitionMetadataV1 } from '@happier-dev/protocol/workflows/workflowDefinitionV1';
import type { WorkflowDefinitionUpdateResultV1 } from '@happier-dev/protocol/workflows/actionsV1';

import { randomUUID } from '@/platform/randomUUID';
import type { ServerAccountScope, ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { createWorkflowDefinition, updateWorkflowDefinition } from '@/sync/domains/workflows/workflowDefinitionActions';
import { requireActionSuccess } from '@/sync/ops/actions/actionResult';
import { scopedHomeActionExecutor } from '@/sync/ops/actions/scopedHomeActionExecutor';
import { HappyError } from '@/utils/errors/errors';

import { adoptStoreDesign, adoptStoreWorkflow } from './adoptStoreItem';

export type StoreCopyKind = 'workflow' | 'designTemplate' | 'designSystem';

export type StoreCopyUpdateCheckResult = StoreCopyUpdateStatusV1 & Readonly<{
  latestTitle?: string;
}>;

type StoreCopyWorkflowUpdateResult =
  | Readonly<{ kind: 'separate'; definitionId: string; version: string }>
  | Readonly<{ kind: 'replaced'; definitionId: string; version: string; receipt: WorkflowDefinitionUpdateResultV1 }>;

function classifyReadFailure(error: unknown): StoreCopyUpdateUpstreamV1 {
  const code = typeof error === 'object' && error !== null && 'code' in error && typeof error.code === 'string'
    ? error.code
    : typeof error === 'object' && error !== null && 'errorCode' in error && typeof error.errorCode === 'string'
      ? error.errorCode
      : '';
  const reason = typeof error === 'object' && error !== null && 'message' in error && typeof error.message === 'string'
    ? error.message
    : undefined;
  if (code === 'restricted' || code === 'listing_restricted') {
    return { kind: 'restricted', ...(reason ? { reason } : {}) };
  }
  if (code === 'not_found' || code === 'listing_unavailable' || code === 'removed') {
    return { kind: 'removed' };
  }
  return { kind: 'unreachable', ...(reason ? { reason } : {}) };
}

/**
 * Open-time Store copy update check (Plan B FB3).
 *
 * Reads the source listing through the canonical `registries.items.read` Action without mutating the copy,
 * then classifies up-to-date, unedited replace, locally edited compare/copy, or typed source refusal through
 * the single protocol accepted-base evaluator.
 */
export async function checkStoreCopyUpdate(input: Readonly<{
  kind: StoreCopyKind;
  lineage: RegistryCopyLineageV1;
  currentContentHash: string;
  scope: ServerAccountScope;
  signal?: AbortSignal;
}>): Promise<StoreCopyUpdateCheckResult> {
  const actionId = REGISTRY_ITEMS_READ_ACTION_ID_V1;
  try {
    const result = await scopedHomeActionExecutor(input.scope)(
      actionId,
      { kind: input.kind, sourceId: input.lineage.source.sourceId, itemId: input.lineage.source.itemId },
      { surface: 'ui', authority: 'present_user', ...(input.signal ? { signal: input.signal } : {}) },
    );
    if (!result.ok) {
      return evaluateStoreCopyUpdateV1({
        lineage: input.lineage,
        currentContentHash: input.currentContentHash,
        upstream: classifyReadFailure(result),
      });
    }
    const { item } = REGISTRY_ACTION_OUTPUT_SCHEMAS_V1[actionId].parse(result.result);
    const latestVersion = item.summary.version ?? ('version' in item.payload ? item.payload.version : input.lineage.source.version);
    const status = evaluateStoreCopyUpdateV1({
      lineage: input.lineage,
      currentContentHash: input.currentContentHash,
      upstream: { kind: 'available', latestVersion },
    });
    return { ...status, latestTitle: item.summary.title };
  } catch (error) {
    return evaluateStoreCopyUpdateV1({
      lineage: input.lineage,
      currentContentHash: input.currentContentHash,
      upstream: classifyReadFailure(error),
    });
  }
}

/** Reads the exact Store Workflow version selected by the update evaluator before a person compares or applies it. */
async function readStoreCopyWorkflowPublication(input: Readonly<{
  lineage: RegistryCopyLineageV1;
  latestVersion: string;
  recipient: ServerAccountScopeLifetime;
  signal?: AbortSignal;
}>) {
  const nextSource = { ...input.lineage.source, version: input.latestVersion };
  const actionId = REGISTRY_ITEMS_READ_ACTION_ID_V1;
  const result = await scopedHomeActionExecutor(input.recipient.scope)(
    actionId,
    { kind: 'workflow', ...nextSource },
    { surface: 'ui', authority: 'present_user', ...(input.signal ? { signal: input.signal } : {}) },
  );
  requireActionSuccess(result, actionId);
  const { item } = REGISTRY_ACTION_OUTPUT_SCHEMAS_V1[actionId].parse(result.result);
  const publication = item.payload;
  if (publication.kind !== 'workflow' || !('format' in publication) || publication.version !== nextSource.version) {
    throw new HappyError('The pinned Store Workflow version is unavailable.', false, { code: 'listing_unavailable' });
  }
  return { nextSource, title: item.summary.title, publication };
}

/** Materializes the exact upstream version as a draftable Workflow for the existing comparison presenter. */
export async function readStoreCopyWorkflowVersion(input: Readonly<{
  lineage: RegistryCopyLineageV1;
  latestVersion: string;
  recipient: ServerAccountScopeLifetime;
  signal?: AbortSignal;
}>) {
  const { title, publication } = await readStoreCopyWorkflowPublication(input);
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
  mode: 'replace' | 'copy_separate';
  recipient: ServerAccountScopeLifetime;
  signal?: AbortSignal;
}>): Promise<StoreCopyWorkflowUpdateResult> {
  const nextSource = { ...input.lineage.source, version: input.latestVersion };
  if (input.mode === 'copy_separate') {
    const definitionId = await adoptStoreWorkflow(nextSource, input.recipient);
    return { kind: 'separate', definitionId, version: input.latestVersion };
  }

  const read = await readStoreCopyWorkflowPublication(input);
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

/**
 * Applies a Store update to a copied Design Template or Design System as a new copy through the canonical Design
 * adoption Action (preserving any locally edited copy).
 */
export async function applyStoreCopyDesignUpdate(input: Readonly<{
  kind: 'designTemplate' | 'designSystem';
  lineage: RegistryCopyLineageV1;
  latestVersion: string;
  recipient: ServerAccountScopeLifetime;
}>): Promise<Readonly<{ artifactId: string; version: string }>> {
  const nextSource = { ...input.lineage.source, version: input.latestVersion };
  const artifactId = await adoptStoreDesign(input.kind, nextSource, input.recipient);
  return { artifactId, version: input.latestVersion };
}

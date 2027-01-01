import { z } from '../zodRuntimePolicy.js';
import type { DataKeySelfBindingV1 } from '../crypto/keyDerivation.js';
import { createServerHttpRequestBodyItemBudgetV1 } from '../server/http/requestBodyBoundsV1.js';
import { MEMORY_DOC_ARTIFACT_KIND_V1 } from '../prompts/library/memoryDocV1.js';
import { APPROVAL_ARTIFACT_KINDS_V1, ApprovalArtifactQueryHintsV1Schema, deriveApprovalArtifactQueryHintsV1, isApprovalArtifactKindV1,
  isApprovalArtifactSubjectIndexedKindV1, SESSION_APPROVAL_CONSENTS_ARTIFACT_KIND_V1,
  readApprovalArtifactSubjectIndexedKindV1 } from '../approvals/approvalArtifactKindV1.js';

import { ACCOUNT_NOTICE_ARTIFACT_KIND_V1, deploymentNoticeEnvironmentIndexedKindV1,
  readDeploymentNoticeIndexedKindV1 } from '../activity/accountNoticeArtifactKindsV1.js';

/** Plaintext search hint only; access and content admission still open the private header. */
export const ArtifactCoarseKindV1Schema = z.enum(['skill', 'prompt', 'plugin_ui', 'work_board', 'widget_area_layout', 'widget_definition', 'widget_layout_fragment', 'other']);
export type ArtifactCoarseKindV1 = z.infer<typeof ArtifactCoarseKindV1Schema>;

/** Disjoint Team discovery buckets; exact contributed kinds remain on each row. */
export const ArtifactTeamResourceKindV1Schema = z.enum(['projectDocuments', 'prompts', 'workflows', 'reviews', 'otherArtifacts']);
export type ArtifactTeamResourceKindV1 = z.infer<typeof ArtifactTeamResourceKindV1Schema>;
// Lightweight identities also consumed by the existing sharing adapters. Keeping
// their schemas out of this index owner avoids importing the Action policy graph.
export const CREW_ARTIFACT_KIND_V1 = 'crew.v1';
export const LAUNCH_PROFILE_ARTIFACT_KIND_V1 = 'launch-profile.v1';
export const ROLE_ARTIFACT_KIND_V1 = 'role.v1';
export const PROMPT_DOC_ARTIFACT_KIND_V2 = 'prompt_doc.v2';
export const PROMPT_BUNDLE_ARTIFACT_KIND_V2 = 'prompt_bundle.v2';
export const WORKFLOW_DEFINITION_ARTIFACT_KIND_V1 = 'workflow-definition.v1';
export const WORKFLOW_PUBLICATION_INDEXED_KIND_V1 = 'workflow-publication.v1';
export const PLUGIN_UI_ARTIFACT_ARCHIVE_KIND_V1 = 'plugin.ui.archive';
export const PLUGIN_PACKAGE_ASSET_ARCHIVE_KIND_V1 = 'plugin.package-assets.archive';

/** A served copy retains the Workflow viewer's header kind and has its own inventory kind. */
export function isWorkflowPublicationHeaderV1(header: Readonly<Record<string, unknown>>): boolean {
  return header.kind === WORKFLOW_DEFINITION_ARTIFACT_KIND_V1 && header.publication === true;
}

export function isWorkflowPublicShareKindAllowedV1(indexedKind: unknown, openedHeader?: unknown): boolean {
  const header = openedHeader && typeof openedHeader === 'object' && !Array.isArray(openedHeader) && 'kind' in openedHeader
    ? openedHeader : null;
  if (indexedKind === WORKFLOW_PUBLICATION_INDEXED_KIND_V1) {
    return openedHeader === undefined || (header !== null && isWorkflowPublicationHeaderV1(header));
  }
  return indexedKind !== WORKFLOW_DEFINITION_ARTIFACT_KIND_V1 && header?.kind !== WORKFLOW_DEFINITION_ARTIFACT_KIND_V1;
}
export const THEME_PROFILE_ARTIFACT_KIND_V1 = 'theme_profile.v1';
export const ASSET_PACK_ARTIFACT_KIND_V1 = 'asset_pack.v1';
export const APPROVAL_PROFILE_ARTIFACT_KIND_V1 = 'approval-profile.v1';
export { SESSION_APPROVAL_CONSENTS_ARTIFACT_KIND_V1 } from '../approvals/approvalArtifactKindV1.js';
export const REVIEW_ARTIFACT_KIND_V1 = 'review.v1';
export const DEPLOYMENT_ENVIRONMENT_ARTIFACT_KIND_V1 = 'deployment-environment.v1';
export const DEPLOYMENT_TARGET_LINK_ARTIFACT_KIND_V1 = 'deployment-target-link.v1';
export const DEPLOYMENT_DOMAIN_ARTIFACT_KIND_V1 = 'deployment-domain.v1';
export const ANALYTICS_VIEW_ARTIFACT_KIND_V1 = 'analytics-view.v1';
export const DESIGN_WORK_ARTIFACT_KIND_V1 = 'design_work.v1';
export const DESIGN_SYSTEM_ARTIFACT_KIND_V1 = 'design_system.v1';
export const DESIGN_PREVIEW_ARTIFACT_KIND_V1 = 'design_preview.v1';
export const DESIGN_PREVIEW_PHOTO_DELIVERY_V1 = ['embedded', 'linked_unsplash'] as const;
export type DesignPreviewPhotoDeliveryV1 = (typeof DESIGN_PREVIEW_PHOTO_DELIVERY_V1)[number];

/** A frozen preview delivers embedded photo bytes unless the publisher chose linked photos. */
export function readDesignPreviewPhotoDeliveryV1(header: Readonly<Record<string, unknown>>): DesignPreviewPhotoDeliveryV1 | undefined {
    if (header.kind !== DESIGN_PREVIEW_ARTIFACT_KIND_V1) return undefined;
    return header.unsplashPhotoDelivery === 'linked_unsplash' ? 'linked_unsplash' : 'embedded';
}

/** When a frozen preview copy was frozen and, for an Account Work, which Work version it holds, read from the copy itself. */
export function readDesignPreviewFrozenV1(header: Readonly<Record<string, unknown>>): Readonly<{ at: number; version?: number }> | undefined {
    const { kind, frozenAt, sourceVersion } = header;
    if (kind !== DESIGN_PREVIEW_ARTIFACT_KIND_V1 || typeof frozenAt !== 'number' || !Number.isInteger(frozenAt) || frozenAt < 0) return undefined;
    return { at: frozenAt, ...(typeof sourceVersion === 'number' && Number.isInteger(sourceVersion) && sourceVersion > 0 ? { version: sourceVersion } : {}) };
}
export const DESIGN_ARTIFACT_KINDS_V1 = [DESIGN_WORK_ARTIFACT_KIND_V1, DESIGN_SYSTEM_ARTIFACT_KIND_V1, DESIGN_PREVIEW_ARTIFACT_KIND_V1] as const;

export function isDesignArtifactKindV1(kind: unknown): kind is typeof DESIGN_ARTIFACT_KINDS_V1[number] {
  return DESIGN_ARTIFACT_KINDS_V1.some(designKind => kind === designKind);
}

export type ArtifactContentDeliveryPolicyV1 = Readonly<{
  legacySocketPublication: boolean;
  bodyPreviewAllowed: boolean;
}>;

/** Private binary and theme bodies use addressed delivery; approval bodies have no excerpt. */
export function getArtifactContentDeliveryPolicyV1(kind: unknown): ArtifactContentDeliveryPolicyV1 {
  const addressedDelivery = kind === THEME_PROFILE_ARTIFACT_KIND_V1 || kind === REVIEW_ARTIFACT_KIND_V1 || kind === ASSET_PACK_ARTIFACT_KIND_V1;
  return { legacySocketPublication: !addressedDelivery,
    bodyPreviewAllowed: !addressedDelivery && !isApprovalArtifactKindV1(kind) && !isDesignArtifactKindV1(kind)
      && kind !== ANALYTICS_VIEW_ARTIFACT_KIND_V1 };
}

/** Storage selection derives identities from the existing content/sharing owners. */
export function getArtifactTeamResourceStoredKindsV1() {
  const stored = (kindHint: string) => ArtifactCoarseKindV1Schema.options.map(kind => encodeArtifactKindV1({ kind, kindHint }));
  return {
    projectDocument: stored(PROMPT_DOC_ARTIFACT_KIND_V2),
    prompts: [...stored(PROMPT_DOC_ARTIFACT_KIND_V2), ...stored(PROMPT_BUNDLE_ARTIFACT_KIND_V2)],
    workflows: stored(WORKFLOW_DEFINITION_ARTIFACT_KIND_V1),
    reviews: stored(REVIEW_ARTIFACT_KIND_V1),
  } as const;
}

/** A Source context reference specializes an actual document, never memory or setup/widget content. */
export function deriveArtifactTeamResourceKindV1(input: Readonly<{
  storedKind: string | null; sourceContextDocument?: boolean;
}>): ArtifactTeamResourceKindV1 {
  const kinds = getArtifactTeamResourceStoredKindsV1();
  if (input.storedKind !== null && kinds.reviews.includes(input.storedKind)) return 'reviews';
  if (input.storedKind !== null && kinds.workflows.includes(input.storedKind)) return 'workflows';
  if (input.storedKind !== null && kinds.prompts.includes(input.storedKind)) {
    return input.sourceContextDocument && kinds.projectDocument.includes(input.storedKind) ? 'projectDocuments' : 'prompts';
  }
  return 'otherArtifacts';
}

export interface ArtifactKindV1 {
  kind: ArtifactCoarseKindV1;
  kindHint: string | null;
}

/** Derived from the same authorized inventory snapshot as an indexed kind query. */
export const ArtifactKindCoverageV1Schema = z.discriminatedUnion('status', [
  z.strictObject({ status: z.literal('complete'), unclassifiedCount: z.literal(0) }),
  z.strictObject({ status: z.literal('partial'), unclassifiedCount: z.number().check(z.int(), z.minimum(1)),
    reason: z.literal('unclassified_legacy_rows') }),
]);
export type ArtifactKindCoverageV1 = z.infer<typeof ArtifactKindCoverageV1Schema>;

/** Existing MySQL Artifact.kind storage is VARCHAR(191), shared with the other providers. */
function fitsArtifactKindStorage(value: string): boolean {
  return Array.from(value).length <= 191;
}

/**
 * Every writer of these kinds sends the stored kind, and no release stored one before that: a row without a
 * kind is never a Crew or a Session's approval choices. The Home checks who writes those by the stored kind.
 */
export function isArtifactKindAlwaysStoredV1(kind: unknown): boolean {
  return kind === CREW_ARTIFACT_KIND_V1 || kind === SESSION_APPROVAL_CONSENTS_ARTIFACT_KIND_V1;
}

/** Legacy coarse/null values remain unclassified. Exact kinds preserve the complete suffix. */
export function decodeArtifactKindV1(value: unknown): Readonly<{
  kind: ArtifactCoarseKindV1 | null; kindHint: string | null; classified: boolean;
}> {
  if (typeof value === 'string' && value.startsWith('v1:') && fitsArtifactKindStorage(value)) {
    const separator = value.indexOf(':', 3);
    const coarse = ArtifactCoarseKindV1Schema.safeParse(value.slice(3, separator));
    if (separator >= 3 && coarse.success) {
      return { kind: coarse.data, kindHint: value.slice(separator + 1) || null, classified: true };
    }
  }
  return { kind: ArtifactCoarseKindV1Schema.safeParse(value).data ?? null, kindHint: null, classified: false };
}

/** Writer admission accepts retained coarse writers and the current indexed representation. */
export const ArtifactStoredKindV1Schema = z.string().check(z.refine(value =>
  ArtifactCoarseKindV1Schema.safeParse(value).success || decodeArtifactKindV1(value).classified,
{ message: 'Invalid Artifact kind storage hint' }));

export const ArtifactKindWriteBatchInputV1Schema = z.strictObject({ items: z.array(z.strictObject({
  artifactId: z.string(), kind: ArtifactStoredKindV1Schema,
  approvalState: z.optional(ApprovalArtifactQueryHintsV1Schema.shape.approvalState),
  approvalSessionId: z.optional(ApprovalArtifactQueryHintsV1Schema.shape.approvalSessionId),
  expectedHeaderVersion: z.number().check(z.int(), z.minimum(0)),
})) });
export type ArtifactKindWriteBatchInputV1 = z.infer<typeof ArtifactKindWriteBatchInputV1Schema>;
export const ArtifactKindWriteBatchResponseV1Schema = z.strictObject({ items: z.array(z.discriminatedUnion('success', [
  z.strictObject({ artifactId: z.string(), success: z.literal(true) }),
  z.strictObject({ artifactId: z.string(), success: z.literal(false), error: z.string() }),
])) });
export type ArtifactKindWriteBatchResponseV1 = z.infer<typeof ArtifactKindWriteBatchResponseV1Schema>;

/** Frame only against the canonical HTTP byte ceiling; page demand owns item counts. */
export function frameArtifactKindWriteBatchesV1(items: readonly ArtifactKindWriteBatchInputV1['items'][number][]): readonly ArtifactKindWriteBatchInputV1[] {
  const batches: ArtifactKindWriteBatchInputV1[] = [];
  let current: ArtifactKindWriteBatchInputV1 = { items: [] };
  let budget = createServerHttpRequestBodyItemBudgetV1(current);
  for (const item of items) {
    if (!budget.tryAdmit(item)) {
      if (current.items.length > 0) batches.push(current);
      current = { items: [] };
      budget = createServerHttpRequestBodyItemBudgetV1(current);
      if (!budget.tryAdmit(item)) throw new RangeError('Artifact hint exceeds the HTTP request body budget');
    }
    current.items.push(item);
  }
  if (current.items.length > 0) batches.push(current);
  return batches;
}

/**
 * The owner key holder's label for one opened legacy header. `storedKindClassified`
 * (when the reader knows it) skips rows a write would leave unclassified, so a
 * repeated read never rewrites the same row.
 */
export function deriveArtifactKindWriteItemV1(row: Readonly<{ artifactId: string; header: Readonly<Record<string, unknown>>;
  headerVersion: number; storedKindClassified?: boolean }>): ArtifactKindWriteBatchInputV1['items'][number] | undefined {
  if (isArtifactKindAlwaysStoredV1(row.header.kind)) return undefined;
  // The generic legacy repair can classify a notice's family. Only a new notice
  // write publishes its page-association index.
  const kind = row.header.kind === ACCOUNT_NOTICE_ARTIFACT_KIND_V1
    ? encodeArtifactKindV1({ kind: deriveArtifactCoarseKindV1(row.header), kindHint: ACCOUNT_NOTICE_ARTIFACT_KIND_V1 })
    : tryDeriveArtifactStoredKindV1(row.header);
  if (kind === undefined) return undefined;
  const approval = isApprovalArtifactKindV1(row.header.kind) ? deriveApprovalArtifactQueryHintsV1(row.header) : undefined;
  if (row.storedKindClassified && approval?.approvalState == null) return undefined;
  return { artifactId: row.artifactId, kind, expectedHeaderVersion: row.headerVersion, ...approval };
}

/** Posts framed labels through the batch route; any refused or malformed batch stops the pass. */
export async function writeArtifactKindBatchesV1(items: readonly ArtifactKindWriteBatchInputV1['items'][number][],
  post: (input: ArtifactKindWriteBatchInputV1) => Promise<Readonly<{ status: number; data: unknown }>>,
  signal?: AbortSignal): Promise<'written' | 'retired' | 'write_unavailable' | 'write_refused'> {
  for (const input of frameArtifactKindWriteBatchesV1(items)) {
    if (signal?.aborted) return 'retired';
    const response = await post(input);
    if (signal?.aborted) return 'retired';
    const result = ArtifactKindWriteBatchResponseV1Schema.safeParse(response.data);
    if (response.status < 200 || response.status >= 300 || !result.success || result.data.items.length !== input.items.length
      || result.data.items.some((item, index) => item.artifactId !== input.items[index]?.artifactId)) return 'write_unavailable';
    if (result.data.items.some(item => !item.success)) return 'write_refused';
  }
  return 'written';
}

export function encodeArtifactKindV1(value: ArtifactKindV1): string {
  const stored = `v1:${value.kind}:${value.kindHint ?? ''}`;
  if (!fitsArtifactKindStorage(stored)) throw new RangeError('Artifact kind exceeds its storage column');
  return stored;
}

/** The kind and indexed non-content associations leave the private header. */
export function artifactKindHasIndexedChildrenV1(kind: string): boolean {
  return kind === APPROVAL_ARTIFACT_KINDS_V1.builtIn || kind === ACCOUNT_NOTICE_ARTIFACT_KIND_V1
    || deploymentNoticeEnvironmentIndexedKindV1(kind) === kind;
}

export type ArtifactDataKeyPurposeV1 = 'artifact' | 'account-notice' | 'review' | 'plugin-archive' | 'library-item';
export type ArtifactDataKeyOpeningPurposeV1 = ArtifactDataKeyPurposeV1;

export function artifactDataKeyOpeningBindingV1(purpose: ArtifactDataKeyOpeningPurposeV1, artifactId: string):
  DataKeySelfBindingV1<ArtifactDataKeyPurposeV1> {
  return purpose === 'library-item' ? { purpose, artifactId } : { purpose };
}

/** Account library items share an ID-bound own-copy purpose. */
export const ARTIFACT_LIBRARY_ITEM_OWN_KEY_PURPOSE_V1 = 'library-item' satisfies ArtifactDataKeyPurposeV1;

export function resolveArtifactLibraryItemOwnKeyPurposeV1(
  header: Readonly<{ kind?: unknown; bundleSchemaId?: unknown }>,
): typeof ARTIFACT_LIBRARY_ITEM_OWN_KEY_PURPOSE_V1 | undefined {
  if (header.kind === PROMPT_DOC_ARTIFACT_KIND_V2 || header.kind === MEMORY_DOC_ARTIFACT_KIND_V1
    || header.kind === ROLE_ARTIFACT_KIND_V1 || header.kind === CREW_ARTIFACT_KIND_V1
    || header.kind === WORKFLOW_DEFINITION_ARTIFACT_KIND_V1
    || header.kind === APPROVAL_PROFILE_ARTIFACT_KIND_V1 || header.kind === LAUNCH_PROFILE_ARTIFACT_KIND_V1
    || (header.kind === PROMPT_BUNDLE_ARTIFACT_KIND_V2 && deriveArtifactCoarseKindV1(header) === 'skill')) {
    return ARTIFACT_LIBRARY_ITEM_OWN_KEY_PURPOSE_V1;
  }
}

/**
 * What an item's data key is sealed for. Account Notices, Reviews and plugin archives have a purpose of their own; every
 * other kind shares one. An ordinary own copy for an Environment or target link uses the purpose alone.
 * Library item own copies use a separate purpose bound to the item ID.
 */
export function resolveArtifactDataKeyPurposeV1(kind: unknown): Exclude<ArtifactDataKeyPurposeV1, 'library-item'> {
  if (kind === REVIEW_ARTIFACT_KIND_V1) return 'review';
  if (kind === PLUGIN_UI_ARTIFACT_ARCHIVE_KIND_V1 || kind === PLUGIN_PACKAGE_ASSET_ARCHIVE_KIND_V1) return 'plugin-archive';
  return typeof kind === 'string' && (kind === ACCOUNT_NOTICE_ARTIFACT_KIND_V1 || deploymentNoticeEnvironmentIndexedKindV1(kind) !== null)
    ? 'account-notice'
    : 'artifact';
}

/** Which ordinary Artifact kinds receive the Account's own copy when its root is available. */
export function shouldSealArtifactOwnDataKeyCopyV1(header: Readonly<{ kind?: unknown; bundleSchemaId?: unknown }>): boolean {
  return resolveArtifactLibraryItemOwnKeyPurposeV1(header) !== undefined
    || header.kind === REVIEW_ARTIFACT_KIND_V1
    || header.kind === DEPLOYMENT_ENVIRONMENT_ARTIFACT_KIND_V1
    || header.kind === DEPLOYMENT_TARGET_LINK_ARTIFACT_KIND_V1
    || header.kind === DEPLOYMENT_DOMAIN_ARTIFACT_KIND_V1;
}

/**
 * The purposes to try, in order, for an item that isn't open yet. The hint only chooses what to try:
 * `isArtifactAuthoredByOwnKeyCopyV1` reads the kind from the opened header. Reviews and archives saved
 * before they had their own purpose stay readable. An ordinary item can retain a library-item key after a kind change.
 */
export function artifactDataKeyOpeningPurposesV1(kindHint: typeof PLUGIN_UI_ARTIFACT_ARCHIVE_KIND_V1):
  readonly ('plugin-archive' | 'artifact')[];
export function artifactDataKeyOpeningPurposesV1(kindHint: string | null | undefined): readonly ArtifactDataKeyOpeningPurposeV1[];
export function artifactDataKeyOpeningPurposesV1(kindHint: string | null | undefined): readonly ArtifactDataKeyOpeningPurposeV1[] {
  const purpose = resolveArtifactDataKeyPurposeV1(kindHint);
  if (purpose === 'account-notice') return [purpose];
  if (purpose !== 'artifact') return [purpose, 'artifact'];
  if (resolveArtifactLibraryItemOwnKeyPurposeV1({ kind: kindHint }) || kindHint === PROMPT_BUNDLE_ARTIFACT_KIND_V2) return ['library-item', 'artifact'];
  return kindHint == null ? ['artifact', 'library-item', 'review'] : ['artifact', 'library-item'];
}

/** Whether the Account's own copy of the key, opened with this purpose, proves that the Account saved an item with this header. */
export function isArtifactAuthoredByOwnKeyCopyV1(ownCopyPurpose: string | undefined,
  header: Readonly<{ kind?: unknown; bundleSchemaId?: unknown }>): boolean {
  return ownCopyPurpose === (resolveArtifactLibraryItemOwnKeyPurposeV1(header) ?? resolveArtifactDataKeyPurposeV1(header.kind))
    || (header.kind === WORKFLOW_DEFINITION_ARTIFACT_KIND_V1 && ownCopyPurpose === 'artifact');
}

export function doesArtifactIndexedKindMatchV1(selection: string, indexedKind: string): boolean {
  return selection === indexedKind
    || (artifactKindHasIndexedChildrenV1(selection) && indexedKind.startsWith(`${selection}#`));
}

/** Projects membership only. The private header still owns routing and content. */
export function deriveArtifactKindV1(header: Readonly<Record<string, unknown>>): ArtifactKindV1 {
  return { kind: deriveArtifactCoarseKindV1(header),
    kindHint: readApprovalArtifactSubjectIndexedKindV1(header) ?? readDeploymentNoticeIndexedKindV1(header)
      ?? (!isWorkflowPublicationHeaderV1(header)
        ? (typeof header.kind === 'string' && header.kind.length > 0 ? header.kind : null)
        : WORKFLOW_PUBLICATION_INDEXED_KIND_V1) };
}

/**
 * The document's own kind behind the hint its Home stores, for an item without a readable header. The subject stored
 * with an approval request isn't part of its kind; an open item is judged by its header, where such text is ordinary.
 */
export function readArtifactKindFromHintV1(kindHint: string | null | undefined): string | null {
  return kindHint && isApprovalArtifactSubjectIndexedKindV1(kindHint) ? APPROVAL_ARTIFACT_KINDS_V1.builtIn : kindHint ?? null;
}

export function deriveArtifactStoredKindV1(header: Readonly<Record<string, unknown>>): string {
  return encodeArtifactKindV1(deriveArtifactKindV1(header));
}

/** An optional public index hint must not narrow the private header's valid type string. */
export function tryDeriveArtifactStoredKindV1(header: Readonly<Record<string, unknown>>): string | undefined {
  try { return deriveArtifactStoredKindV1(header); }
  catch (error) { if (error instanceof RangeError) return undefined; throw error; }
}

export function deriveArtifactCoarseKindV1(header: Readonly<Record<string, unknown>>): ArtifactCoarseKindV1 {
  // Inventory readers retain malformed skill identities so selected Sessions
  // can report unavailable content and GC cannot mistake them for absence.
  if (header.bundleSchemaId === 'skills.skill_md_v1') return 'skill';
  if (header.kind === PROMPT_DOC_ARTIFACT_KIND_V2 || header.kind === PROMPT_BUNDLE_ARTIFACT_KIND_V2) return 'prompt';
  if (header.kind === PLUGIN_UI_ARTIFACT_ARCHIVE_KIND_V1) return 'plugin_ui';
  if (header.kind === 'work-board.v1') return 'work_board';
  if (header.kind === 'widget-area-layout.v1') return 'widget_area_layout';
  if (header.kind === 'widget-definition.v1') return 'widget_definition';
  if (header.kind === 'widget-layout-fragment.v1') return 'widget_layout_fragment';
  return 'other';
}
/** Shared terminal vocabulary for artifact admission consumers. */
export type InboxArtifactAdmissionDispositionV1 = 'presented' | 'not_presented' | 'unreadable';

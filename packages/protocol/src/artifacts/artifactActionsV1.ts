import { createAnswerReadSchema, exactAnswerPart } from '../json/storedReadSchema.js';
import { lazyZodSchema } from '../lazyZodSchema.js';
import { SharedSavedSecretReferenceSelectionV1Schema } from '../account/settings/savedSecretReferenceV1.js';
import type { ActionExecuteFailure } from '../actions/actionExecutionResult.js';
import { projectConfirmedActionHttpRefusal } from '../actions/executor/actionFailureEnvelope.js';
import { ArtifactProjectFilingV1Schema, type ArtifactProjectFilingV1, type ArtifactReadDetailsV1 } from './artifactRevisionDetailsV1.js';
import { z } from '../zodRuntimePolicy.js';
import { ArtifactCreateIdV1Schema } from './artifactIdV1.js';
import { ARTIFACT_LIST_SORTS_V1 } from './artifactListPageV1.js';
import { bindHomeDomainHttpRequestV1 } from '../actions/homeDomainHttpBinding.js';
import { NonPersonAcceptanceActorV1ProtocolSchema, type NonPersonAcceptanceActorV1 } from '../todos/acceptanceActorV1.js';
import { asProtocolZod, projectZodProtocolSchema } from '../plugins/actions/internalProtocolZodAdapter.js';

import { StrictJsonValueSchema } from '../json/strictJsonValue.js';
import { ArtifactAcceptedVersionsV1Schema, ArtifactBinaryBodyPresenceV1Schema, ArtifactCallerAccessV1Schema, ArtifactHttpReadV1Schema, ArtifactLockedAvailabilityV1Schema, ArtifactReadHeadersBatchInputV1Schema, ArtifactRevisionAcceptanceV1Schema, ArtifactStoredSizeBytesV1Schema, canWriteArtifactRevisionProvenanceV1, type ArtifactAcceptedVersionsV1, type ArtifactCallerAccessV1, type ArtifactRevisionAcceptanceV1 } from './artifactAccessV1.js';
import { ArtifactOwnerV1Schema, type ArtifactOwnerV1 } from './artifactOwnerV1.js';
export { ArtifactLockedAvailabilityV1Schema, type ArtifactLockedAvailabilityV1 } from './artifactAccessV1.js';
import { StoredContentPublicShareAccessLogResponseV1Schema, StoredContentPublicShareCreateRequestV1Schema, StoredContentPublicShareCreateResponseV1Schema, StoredContentPublicShareV1Schema, StoredContentPublicSharesListResponseV1Schema } from '../sharing/storedContentPublicShareV1.js';
import { ArtifactPublicShareUpdateRequestV1Schema, ArtifactPublicShareUpdateResponseV1Schema, CloudDesignPreviewDestinationV1Schema, PublicShareCommentSettingsV1Schema,
  PublicShareReviewOwnerCommentTargetV1Schema, PublicShareReviewOwnerModerationV1Schema,
  PublicShareReviewOwnerReplyV1Schema, PublicShareReviewMutationResultV1Schema, PublicShareReviewCommentResultV1Schema,
  PublicShareReviewOwnerOpenedCommentsV1Schema } from '../sharing/storedContentPublicShareV1.js';
import { ArtifactBlobReferenceV1Schema, ArtifactBodyV1Schema, ArtifactRevisionProvenanceV1Schema, type ArtifactRevisionProvenanceV1 } from './artifactBinaryV1.js';
import { ArtifactReturnedV1Schema, ReturnedCheckV1Schema } from './artifactReturnedV1.js';
import { ArtifactHistoryWritersV1Schema } from './artifactSavedByV1.js';
import { ARTIFACT_ACTION_IDS_V1, ARTIFACT_CREATE_ACTION_ID_V1, ARTIFACT_REVISIONS_ACCEPT_ACTION_ID_V1, ARTIFACT_UPDATE_ACTION_ID_V1, STORAGE_INVENTORY_READ_ACTION_ID_V1 } from './artifactActionIdsV1.js';
export { ARTIFACT_ACTION_IDS_V1, ARTIFACT_REVISIONS_ACCEPT_ACTION_ID_V1, STORAGE_INVENTORY_READ_ACTION_ID_V1 } from './artifactActionIdsV1.js';
import { ArtifactSharedFolderV1Schema } from './artifactSharedFolderV1.js';
import { ArtifactRevisionV1Schema } from './artifactRevisionV1.js';
import { ArtifactWorkspacePublicationSourceV1Schema } from './artifactHtmlV1.js';
import { UiSurfaceCapabilityRequestV1Schema } from '../plugins/contributions/ui/hostedHtmlCapabilitiesV1.js';
import { RoleArtifactV1Schema } from '../prompts/roles/roleArtifactV1.js';
import { LaunchProfileArtifactV1Schema } from '../launchProfiles/launchProfileArtifactV1.js';
import { ApprovalArtifactStateV1Schema } from '../approvals/approvalArtifactKindV1.js';
import { StoredContentPublicShareReadResponseV1Schema } from '../sharing/storedContentPublicShareV1.js';
import { SessionDataKeyRecipientContentKeyV1Schema } from '../sessions/encryption/sessionDataKeyEnvelopes.js';
import { hasResourceAccessLevelV1, ResourceCurrentAccountRecipientV1Schema, ResourceRecipientKeyEnvelopeInputV1Schema, ResourceTeamShareScopeV1Schema } from '../teams/resourceGrantAccessV1.js';
import { ANALYTICS_VIEW_ARTIFACT_KIND_V1, ArtifactTeamResourceKindV1Schema, DESIGN_PREVIEW_PHOTO_DELIVERY_V1, DESIGN_WORK_ARTIFACT_KIND_V1 } from './artifactKindV1.js';
export { ArtifactRevisionV1Schema, type ArtifactRevisionV1 } from './artifactRevisionV1.js';

export const ArtifactActionIdV1Schema = lazyZodSchema(() => z.enum(ARTIFACT_ACTION_IDS_V1));
export type ArtifactActionIdV1 = z.infer<typeof ArtifactActionIdV1Schema>;

/** Authenticated read fact: omitted or unfamiliar values never establish privacy. */
export const ArtifactPublicAudienceV1ReadSchema = lazyZodSchema(() => z.catch(z._default(z.optional(z.enum(['retained', 'none', 'unknown'])), 'unknown'), 'unknown'));
export type ArtifactPublicAudienceV1 = z.output<typeof ArtifactPublicAudienceV1ReadSchema>;
// Headers belong to their content-kind owners. Preserve JSON metadata; it never supplies authority.
export const ArtifactHeaderMetadataV1Schema = lazyZodSchema(() => z.record(z.string(), StrictJsonValueSchema));

const subject = z.strictObject({ artifactId: z.string().check(z.minLength(1)) });
const linkAudience = { audience: z.optional(z.enum(['anonymous', 'signed_in'])) };
const cloudSelection = { cloudDestination: z.optional(z.lazy(() => CloudDesignPreviewDestinationV1Schema)) };
const publicLinkScope = z.strictObject({ ...subject.shape, ...linkAudience, ...cloudSelection });
export const DesignPreviewPublishedVersionV1Schema = lazyZodSchema(() => z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('home'), revision: ArtifactRevisionV1Schema }),
  z.strictObject({ kind: z.literal('cloud'), bodyVersion: ArtifactRevisionV1Schema.shape.bodyVersion }),
]));
export type DesignPreviewPublishedVersionV1 = z.infer<typeof DesignPreviewPublishedVersionV1Schema>;
/** A served preview's freeze time and the Work version that was copied. */
export const DesignPreviewFrozenV1Schema = lazyZodSchema(() => z.strictObject({
  at: z.number().check(z.int(), z.nonnegative()),
  version: z.optional(z.number().check(z.int(), z.positive())),
}));
export type DesignPreviewFrozenV1 = z.infer<typeof DesignPreviewFrozenV1Schema>;
const anonymousCloudLink = z.refine<z.infer<typeof publicLinkScope>>(value =>
  value.audience !== 'signed_in' || value.cloudDestination === undefined, { message: 'Cloud publication requires an anonymous link' });
export const ArtifactPublicLinkListInputV1Schema = z.strictObject({ ...publicLinkScope.shape,
  additionalPreviewArtifactIds: z.optional(z.array(subject.shape.artifactId).check(z.minLength(1))),
  preferredPreviewArtifactId: z.optional(subject.shape.artifactId),
}).check(anonymousCloudLink,
  z.refine(value => value.additionalPreviewArtifactIds === undefined || value.audience !== 'signed_in'),
  z.refine(value => value.preferredPreviewArtifactId === undefined || Boolean(value.cloudDestination
    && value.additionalPreviewArtifactIds
    && (value.artifactId === value.preferredPreviewArtifactId || value.additionalPreviewArtifactIds.includes(value.preferredPreviewArtifactId)))));
const acknowledgement = (<T extends z.ZodMiniObject>(schema: T) => z.core.clone(schema, { ...schema._zod.def, catchall: z.never() }) as z.ZodMiniObject<T['shape'], z.core.$strict>)(z.extend(subject, { revision: ArtifactRevisionV1Schema }));
export const ArtifactPublicLinkCreateInputV1Schema = lazyZodSchema(() => (<T extends z.ZodMiniObject>(schema: T) => z.core.clone(schema, { ...schema._zod.def, catchall: z.never() }) as z.ZodMiniObject<T['shape'], z.core.$strict>)(z.extend(subject, { ...z.pick(StoredContentPublicShareCreateRequestV1Schema, {
  expiresAt: true, maxUses: true, isConsentRequired: true,
}).shape, designSourceArtifactId: z.optional(subject.shape.artifactId), ...PublicShareCommentSettingsV1Schema.shape, networkOff: z.optional(z.boolean()), preserveExisting: z.optional(z.literal(true)), ...linkAudience, ...cloudSelection })).check(
  anonymousCloudLink, z.refine(value => value.designSourceArtifactId === undefined
    || (value.audience !== 'signed_in' && value.cloudDestination === undefined),
  { message: 'A stored Design source requires an anonymous Home link' }),
  z.refine(value => value.preserveExisting === undefined || value.audience === 'signed_in',
    { message: 'Only signed-in links support preserving an existing publication' }), z.refine(value => value.audience !== 'signed_in'
  || value.expiresAt === undefined && value.maxUses === undefined && value.isConsentRequired === undefined && value.networkOff === undefined
    && value.commentMode === undefined && value.commentVisibility === undefined,
  { message: 'Signed-in links do not accept anonymous publication settings' })));
export const ArtifactPublicLinkRevokeInputV1Schema = (<T extends z.ZodMiniObject>(schema: T) => z.core.clone(schema, { ...schema._zod.def, catchall: z.never() }) as z.ZodMiniObject<T['shape'], z.core.$strict>)(z.extend(publicLinkScope, { shareId: z.string().check(z.minLength(1)) })).check(anonymousCloudLink);
export const ArtifactSignedInLinkCreateRequestV1Schema = lazyZodSchema(() => z.strictObject({
  artifactId: z.string().check(z.minLength(1)), lookupId: z.string().check(z.minLength(1)),
  encryptedDataKey: z.optional(z.string().check(z.minLength(1))), preserveExisting: z.optional(z.literal(true)),
}));
export const ArtifactSignedInLinkEnsureResponseV1Schema = lazyZodSchema(() => z.extend(StoredContentPublicShareCreateResponseV1Schema, {
  created: z.boolean(),
}));
export const ArtifactSignedInLinkJoinReadV1Schema = lazyZodSchema(() => z.safeExtend(StoredContentPublicShareReadResponseV1Schema, {
  artifactId: z.string().check(z.minLength(1)), authorAccountId: z.string().check(z.minLength(1)),
  recipientAccountId: z.string().check(z.minLength(1)), recipientContentKey: SessionDataKeyRecipientContentKeyV1Schema,
  signedXWingRecipient: z.optional(ResourceCurrentAccountRecipientV1Schema.shape.signedXWingRecipient),
  recipientEd25519Pk: z.optional(ResourceCurrentAccountRecipientV1Schema.shape.recipientEd25519Pk),
}).check(z.refine(value => value.subject.kind === 'artifact' && value.content.kind === 'artifact'
  && value.subject.id === value.artifactId && value.keyDerivation === 'fragment_v1', { message: 'Signed-in link subject mismatch' })));
export type ArtifactSignedInLinkJoinReadV1 = z.infer<typeof ArtifactSignedInLinkJoinReadV1Schema>;
export const ArtifactSignedInLinkJoinCommitInputV1Schema = lazyZodSchema(() => z.strictObject({ keyEnvelope: z.optional(ResourceRecipientKeyEnvelopeInputV1Schema) }));
export const ArtifactSignedInLinkJoinCommitResultV1Schema = lazyZodSchema(() => z.strictObject({
  artifactId: z.string().check(z.minLength(1)), ownerAccountId: z.string().check(z.minLength(1)), access: ArtifactCallerAccessV1Schema,
}));
export const ArtifactSignedInLinkJoinResultV1Schema = lazyZodSchema(() => z.strictObject({
  artifactId: z.string().check(z.minLength(1)), authorAccountId: z.string().check(z.minLength(1)), follow: z.boolean(),
}));
const upload = { uploadPath: z.string().check(z.minLength(1)), mime: z.optional(z.string().check(z.minLength(1))) };
const visualSnapshotSource = z.strictObject({
  sessionId: subject.shape.artifactId,
  itemId: subject.shape.artifactId,
  revision: subject.shape.artifactId,
  at: z.int().check(z.nonnegative()),
  unavailablePlaces: z.int().check(z.nonnegative()),
});
/** What the caller checked on the version it saves, or on the current one when it saves only the header. */
const filing = z.optional(z.nullable(lazyZodSchema(() => ArtifactProjectFilingV1Schema)));
const makerChecks = z.optional(z.array(ReturnedCheckV1Schema));
export const ArtifactCreateInputV1Schema = lazyZodSchema(() => z.union([
  z.strictObject({ artifactId: z.optional(ArtifactCreateIdV1Schema), owner: z.optional(ArtifactOwnerV1Schema), header: ArtifactHeaderMetadataV1Schema, checks: makerChecks, filing,
    body: z.string(), visualSnapshot: z.optional(visualSnapshotSource) }),
  z.strictObject({ artifactId: z.optional(ArtifactCreateIdV1Schema), owner: z.optional(ArtifactOwnerV1Schema), header: ArtifactHeaderMetadataV1Schema, checks: makerChecks, filing, ...upload }),
  z.strictObject({ artifactId: ArtifactCreateIdV1Schema, owner: z.optional(ArtifactOwnerV1Schema), header: ArtifactHeaderMetadataV1Schema, checks: makerChecks, filing, uploadHandle: z.uuid() }),
]));
export const ArtifactListInputV1Schema = lazyZodSchema(() => z.strictObject({
  /** Exact selected headers; cannot be combined with inventory selectors. */
  artifactIds: z.optional(ArtifactReadHeadersBatchInputV1Schema.shape.artifactIds),
  audience: z.optional(z.literal('received')),
  sharedWithTeamId: z.optional(z.string().check(z.minLength(1))),
  sharedFolderId: z.optional(ArtifactSharedFolderV1Schema.shape.id),
  teamResourceKind: z.optional(ArtifactTeamResourceKindV1Schema),
  search: z.optional(z.string()), kind: z.optional(z.string().check(z.minLength(1))),
  /** Private Project membership evaluated by the keyholding Action host. */
  projectKey: z.optional(z.string().check(z.minLength(1))),
  /** Keyholding host matches the making or receiving Session and the time it was returned. */
  returned: z.optional(z.strictObject({
    sessionIds: z.array(z.string().check(z.minLength(1))).check(z.minLength(1)),
    since: z.optional(z.int().check(z.nonnegative())),
  })),
  kinds: z.optional(z.array(z.string().check(z.minLength(1)))),
  approvalStates: z.optional(z.array(ApprovalArtifactStateV1Schema)),
  includeBinaryBodyPresence: z.optional(z.literal(true)),
  includeFiling: z.optional(z.literal(true).check(
    z.describe('Also return filing: the Project of each document you may edit. An empty filing means no Project; without one it is not known.'))),
  sort: z.optional(z.enum(ARTIFACT_LIST_SORTS_V1)),
  limit: z.optional(z.number().check(z.int(), z.positive())), cursor: z.optional(z.string().check(z.minLength(1))),
}).check(z.refine(input => input.teamResourceKind === undefined || input.sharedWithTeamId !== undefined,
  { message: 'Team resource kind requires a Team scope' }),
  z.refine(input => input.artifactIds === undefined || Object.entries(input).every(([key, value]) => key === 'artifactIds' || value === undefined),
    { message: 'Selected Artifact identities cannot be combined with inventory selectors' })));
const artifactUpdateRestoreSource = { restoredFromBodyVersion: ArtifactRevisionProvenanceV1Schema.shape.restoredFromBodyVersion };
export const ArtifactUpdateInputV1Schema = lazyZodSchema(() => z.union([
  (<T extends z.ZodMiniObject>(schema: T) => z.core.clone(schema, { ...schema._zod.def, catchall: z.never() }) as z.ZodMiniObject<T['shape'], z.core.$strict>)(z.extend(subject, { expectedRevision: ArtifactRevisionV1Schema, header: ArtifactHeaderMetadataV1Schema, checks: makerChecks, filing, body: z.string(), ...artifactUpdateRestoreSource })),
  (<T extends z.ZodMiniObject>(schema: T) => z.core.clone(schema, { ...schema._zod.def, catchall: z.never() }) as z.ZodMiniObject<T['shape'], z.core.$strict>)(z.extend(subject, { expectedRevision: ArtifactRevisionV1Schema, header: ArtifactHeaderMetadataV1Schema, checks: makerChecks, filing, ...upload, ...artifactUpdateRestoreSource })),
  z.strictObject({ ...subject.shape, expectedRevision: ArtifactRevisionV1Schema, header: ArtifactHeaderMetadataV1Schema, checks: makerChecks, filing, uploadHandle: z.uuid(), ...artifactUpdateRestoreSource }),
  z.strictObject({ ...subject.shape, expectedRevision: ArtifactRevisionV1Schema, header: ArtifactHeaderMetadataV1Schema, checks: makerChecks, filing }),
]));
// A Design restore transforms the retained snapshot. Its private restore note travels with that content update.
export function readArtifactUpdateRestoreSourceV1(currentKind: unknown, nextKind: unknown, bodyVersion: number | undefined): number | undefined {
  return currentKind === DESIGN_WORK_ARTIFACT_KIND_V1 && nextKind === DESIGN_WORK_ARTIFACT_KIND_V1 ? bodyVersion : undefined;
}

export function isArtifactHeaderOnlyUpdateV1(value: unknown): boolean {
  const update = ArtifactUpdateInputV1Schema.safeParse(value);
  return update.success && !('body' in update.data || 'uploadPath' in update.data || 'uploadHandle' in update.data);
}
/** Design uploads reference a one-use reader held by the Action host. */
export function isDesignWorkArtifactUploadV1(actionId: string, input: unknown): boolean {
  const parsed = actionId === ARTIFACT_CREATE_ACTION_ID_V1 ? ArtifactCreateInputV1Schema.safeParse(input)
    : actionId === ARTIFACT_UPDATE_ACTION_ID_V1 ? ArtifactUpdateInputV1Schema.safeParse(input) : null;
  return parsed?.success === true && 'uploadHandle' in parsed.data && parsed.data.header.kind === DESIGN_WORK_ARTIFACT_KIND_V1;
}
export const ArtifactDeleteInputV1Schema = (<T extends z.ZodMiniObject>(schema: T) => z.core.clone(schema, { ...schema._zod.def, catchall: z.never() }) as z.ZodMiniObject<T['shape'], z.core.$strict>)(z.extend(subject, { expectedRevision: ArtifactRevisionV1Schema }));
export const ArtifactExportInputV1Schema = lazyZodSchema(() => z.union([
  z.strictObject({ ...subject.shape, path: z.string().check(z.minLength(1)), overwrite: z.optional(z.boolean()),
    bodyVersion: z.optional(ArtifactRevisionV1Schema.shape.bodyVersion) }),
  z.strictObject({ ...subject.shape, destination: z.literal('client'),
    fileName: z.optional(z.string().check(z.minLength(1))), reference: z.optional(ArtifactBlobReferenceV1Schema),
    bodyVersion: z.optional(ArtifactRevisionV1Schema.shape.bodyVersion) }),
  z.strictObject({ portable: z.discriminatedUnion('kind', [
    z.strictObject({ kind: z.literal('role'), document: RoleArtifactV1Schema }),
    z.strictObject({ kind: z.literal('launch-profile'), document: LaunchProfileArtifactV1Schema }),
  ]) }),
]));
export const ArtifactPublishFromFileInputV1Schema = lazyZodSchema(() => (<T extends z.ZodMiniObject>(schema: T) => z.core.clone(schema, { ...schema._zod.def, catchall: z.never() }) as z.ZodMiniObject<T['shape'], z.core.$strict>)(z.extend(ArtifactWorkspacePublicationSourceV1Schema, {
  title: z.optional(z.string()), mime: z.optional(z.string().check(z.minLength(1))), kind: z.optional(z.string().check(z.minLength(1))),
  checks: makerChecks, filing,
  requestedCapabilities: z.optional(UiSurfaceCapabilityRequestV1Schema),
  expectedSha256: z.optional(z.string().check(z.regex(/^[a-f0-9]{64}$/u))),
  previousPictureMayRemain: ArtifactRevisionProvenanceV1Schema.shape.previousPictureMayRemain,
})));
export const ArtifactRestoreInputV1Schema = (<T extends z.ZodMiniObject>(schema: T) => z.core.clone(schema, { ...schema._zod.def, catchall: z.never() }) as z.ZodMiniObject<T['shape'], z.core.$strict>)(z.extend(subject, {
  bodyVersion: z.number().check(z.int(), z.positive()), expectedRevision: ArtifactRevisionV1Schema,
}));

/** Structured content owners settle restores that change domain revisions. */
export function artifactRestoreRequiresContentOwnerV1(kind: string | null | undefined): boolean {
  return kind === DESIGN_WORK_ARTIFACT_KIND_V1 || kind === ANALYTICS_VIEW_ARTIFACT_KIND_V1;
}
export const ArtifactHeaderV1Schema = lazyZodSchema(() => (<T extends z.ZodMiniObject>(schema: T) => z.core.clone(schema, { ...schema._zod.def, catchall: z.never() }) as z.ZodMiniObject<T['shape'], z.core.$strict>)(z.extend(subject, {
  ownerAccountId: z.optional(z.string().check(z.minLength(1))),
  owner: z.optional(ArtifactOwnerV1Schema),
  ownerDisplayName: ArtifactHttpReadV1Schema.shape.ownerDisplayName,
  access: ArtifactCallerAccessV1Schema,
  canManageGrants: z.optional(z.boolean()),
  canDelete: z.optional(z.boolean()),
  publicAudience: ArtifactPublicAudienceV1ReadSchema,
  availability: z.optional(ArtifactLockedAvailabilityV1Schema),
  storedSizeBytes: ArtifactStoredSizeBytesV1Schema,
  hasBinaryBody: ArtifactBinaryBodyPresenceV1Schema,
  sharedWithTeamScope: z.optional(ResourceTeamShareScopeV1Schema),
  header: ArtifactHeaderMetadataV1Schema, headerVersion: z.number().check(z.int(), z.positive()),
  bodyVersion: z.optional(ArtifactRevisionV1Schema.shape.bodyVersion),
  seq: z.number().check(z.int(), z.nonnegative()), createdAt: z.number().check(z.int(), z.nonnegative()), updatedAt: z.number().check(z.int(), z.nonnegative()),
})));

function projectArtifactActionOwner(value: unknown): unknown {
  if (!value || typeof value !== 'object' || !('ownerAccountId' in value) || value.ownerAccountId !== null
    || !('owner' in value) || !value.owner || typeof value.owner !== 'object'
    || !('kind' in value.owner) || value.owner.kind !== 'team') return value;
  const { ownerAccountId: _ownerAccountId, ...projection } = value;
  return projection;
}

const ArtifactInventoryHeaderV1Schema = lazyZodSchema(() => z.omit(ArtifactHeaderV1Schema, { bodyVersion: true }));

/** An addressed read can carry the body revision needed by its mutation caller. */
export function projectArtifactHeaderV1(value: unknown, options?: Readonly<{ includeBodyVersion: true }>): z.output<typeof ArtifactHeaderV1Schema> {
  const schema = options?.includeBodyVersion ? ArtifactHeaderV1Schema : ArtifactInventoryHeaderV1Schema;
  return (<T extends z.ZodMiniObject>(input: T) => z.core.clone(input, { ...input._zod.def, catchall: undefined }) as z.ZodMiniObject<T['shape'], z.core.$strip>)(schema).parse(projectArtifactActionOwner(value));
}
type ArtifactFilingFactsV1 = Readonly<{
  owner?: ArtifactOwnerV1; access?: ArtifactCallerAccessV1; canManageGrants?: boolean; availability?: unknown;
}> & Partial<ArtifactReadDetailsV1>;
type ArtifactListItemDetailsV1 = ArtifactFilingFactsV1 & Readonly<{ artifactId: string; header: unknown }>;
/** Where a document is filed. `{}`: in no Project. Undefined: this reader or this host can't tell. */
function readArtifactFilingV1(item: ArtifactFilingFactsV1): ArtifactProjectFilingV1 | undefined {
  if (item.availability || !item.access || !hasResourceAccessLevelV1(item.access, 'edit')) return undefined;
  const { projectKey, projectSourceId } = item.provenance ?? {};
  if (projectKey !== undefined || projectSourceId !== undefined) {
    return { ...(projectKey === undefined ? {} : { projectKey }), ...(projectSourceId === undefined ? {} : { projectSourceId }) };
  }
  // The Home keeps a private Project from everybody who can't manage access, so only those who can know that there is none.
  return item.detailsOpened && canWriteArtifactRevisionProvenanceV1(item) ? {} : undefined;
}

/** A list row: the inventory header, where the document is filed, and the return an explicit selector matched. */
export function projectArtifactListItemV1(item: ArtifactListItemDetailsV1, options?: Readonly<{ includeBodyVersion?: true; includeReturned?: boolean }>) {
  const header = projectArtifactHeaderV1(item, options?.includeBodyVersion ? { includeBodyVersion: true } : undefined);
  const filing = readArtifactFilingV1(item);
  const returned = options?.includeReturned ? item.provenance?.returned : undefined;
  return { ...header, ...(filing === undefined ? {} : { filing }), ...(returned === undefined ? {} : { returned }) };
}

export const ArtifactDocumentV1Schema = createAnswerReadSchema(lazyZodSchema(() => (<T extends z.ZodMiniObject>(schema: T) => z.core.clone(schema, { ...schema._zod.def, catchall: z.never() }) as z.ZodMiniObject<T['shape'], z.core.$strict>)(z.extend(z.omit(ArtifactHeaderV1Schema, { headerVersion: true, bodyVersion: true }), {
  body: z.nullable(exactAnswerPart(ArtifactBodyV1Schema)), revision: ArtifactRevisionV1Schema,
  storageMode: z.optional(z.enum(['plain', 'e2ee'])),
  provenance: z.optional(ArtifactRevisionProvenanceV1Schema),
  /** The Project of the current version, for somebody who may edit it: empty in no Project, absent when that isn't known. */
  filing: z.optional(ArtifactProjectFilingV1Schema),
  /** Diagnostic projection from an admitted current audience, not caller authority. */
  shared: z.optional(z.boolean()),
}))));
/** Project admitted native document rows onto the ordinary Action's strict document DTO. */
export function projectArtifactDocumentV1<T extends ArtifactFilingFactsV1>(value: T): z.output<typeof ArtifactDocumentV1Schema> {
  const filing = value.detailsOpened && readArtifactFilingV1(value);
  return (<T extends z.ZodMiniObject>(schema: T) => z.core.clone(schema, { ...schema._zod.def, catchall: undefined }) as z.ZodMiniObject<T['shape'], z.core.$strip>)(ArtifactDocumentV1Schema)
    .parse(projectArtifactActionOwner(filing ? { ...value, filing } : value));
}
export const ArtifactQuotaExceededV1Schema = createAnswerReadSchema(lazyZodSchema(() => z.strictObject({
  error: z.literal('quota_exceeded'), budget: z.enum(['document', 'account']),
  limitBytes: z.number().check(z.int(), z.nonnegative()), usedBytes: z.number().check(z.int(), z.nonnegative()),
})));
export type ArtifactQuotaExceededV1 = z.infer<typeof ArtifactQuotaExceededV1Schema>;
export const ArtifactStorageUsageV1Schema = lazyZodSchema(() => z.strictObject({
  usedBytes: z.number().check(z.int(), z.nonnegative()), limitBytes: z.nullable(z.number().check(z.int(), z.nonnegative())),
  documentLimitBytes: z.nullable(z.number().check(z.int(), z.nonnegative())), revisionRetentionCount: z.number().check(z.int(), z.nonnegative()),
}));
export type ArtifactStorageUsageV1 = z.infer<typeof ArtifactStorageUsageV1Schema>;
export const ArtifactRevisionTrimResultV1Schema = createAnswerReadSchema(lazyZodSchema(() => z.strictObject({
  ...subject.shape, freedBytes: ArtifactStoredSizeBytesV1Schema.def.innerType, storageUsage: ArtifactStorageUsageV1Schema,
})));
/** The trim route's typed refusals. Older Homes may still return untyped HTTP errors. */
export function readArtifactRevisionTrimHttpFailureV1(status: number, payload: unknown): ActionExecuteFailure | null {
  const error = payload && typeof payload === 'object' ? Reflect.get(payload, 'error') : undefined;
  if ((status === 403 && error === 'present_user_required')
    || (status === 503 && error === 'artifact_content_unavailable')) {
    return projectConfirmedActionHttpRefusal<ActionExecuteFailure>({ ok: false, errorCode: error, error }, status, payload);
  }
  return null;
}

export const StorageInventoryKindV1Schema = z.enum([
  'artifacts', 'artifactOldVersions', 'pluginArtifacts', 'discussionAttachments', 'accountPets',
  'pluginCollections', 'profilePictures', 'avatars', 'teamLogos',
]);
export type StorageInventoryKindV1 = z.infer<typeof StorageInventoryKindV1Schema>;
export const StorageInventoryInputV1Schema = z.strictObject({
  scope: z.optional(z.discriminatedUnion('kind', [
    z.strictObject({ kind: z.literal('account') }),
    z.strictObject({ kind: z.literal('discussion'), discussionId: z.string().check(z.minLength(1)) }),
  ])),
  kinds: z.optional(z.array(StorageInventoryKindV1Schema)),
  sort: z.optional(z.literal('size_desc')),
  cursor: z.optional(z.string().check(z.minLength(1))),
  rowsOnly: z.optional(z.literal(true)),
});
export type StorageInventoryInputV1 = z.infer<typeof StorageInventoryInputV1Schema>;

export function storageInventoryAcceptV1(input: StorageInventoryInputV1): string | undefined {
  return input.rowsOnly === true ? STORAGE_INVENTORY_PAGE_ACCEPT_V1 : undefined;
}

export function createStorageInventoryQueryV1(input: StorageInventoryInputV1): string {
  const query = new URLSearchParams({ inventory: 'true', paged: 'true' });
  if (input.scope?.kind === 'discussion') query.set('discussionId', input.scope.discussionId);
  if (input.kinds) query.set('kinds', input.kinds.join(','));
  if (input.sort) query.set('sort', input.sort);
  if (input.cursor) query.set('cursor', input.cursor);
  return query.toString();
}

export const StorageInventoryItemV1Schema = lazyZodSchema(() => {
  const id = z.string().check(z.minLength(1));
  const nonnegativeInteger = z.number().check(z.int(), z.nonnegative());
  return z.strictObject({
    id, kind: StorageInventoryKindV1Schema, storedSizeBytes: z.nullable(nonnegativeInteger),
    createdAt: z.nullable(nonnegativeInteger),
    location: z.discriminatedUnion('kind', [
      z.strictObject({ kind: z.literal('artifact'), artifactId: id }),
      z.strictObject({ kind: z.literal('discussion'), discussionId: id, messageId: id, attachmentId: z.optional(id) }),
      z.strictObject({ kind: z.literal('accountPet'), petId: id }),
      z.strictObject({ kind: z.literal('pluginCollection'), pluginId: id, collectionId: id }),
      z.strictObject({ kind: z.literal('profile') }),
      z.strictObject({ kind: z.literal('team'), teamId: id }),
    ]),
    viewerMayRemove: z.optional(z.boolean()),
    viewerMayTrim: z.optional(z.boolean()),
    trimPreviewBytes: z.optional(nonnegativeInteger),
  });
});
export type StorageInventoryItemV1 = z.infer<typeof StorageInventoryItemV1Schema>;

export const STORAGE_INVENTORY_PAGE_ACCEPT_V1 = 'application/vnd.happier.storage-inventory-page+json';

const StorageInventoryPageV1Schema = lazyZodSchema(() => z.strictObject({
  items: z.array(StorageInventoryItemV1Schema),
  nextCursor: z.optional(z.string().check(z.minLength(1))),
}));
export const StorageInventoryContinuationV1Schema = lazyZodSchema(() => z.strictObject({
  page: StorageInventoryPageV1Schema,
}));
export type StorageInventoryContinuationV1 = z.infer<typeof StorageInventoryContinuationV1Schema>;

export const StorageInventoryV1Schema = lazyZodSchema(() => {
  const bytes = z.number().check(z.int(), z.nonnegative());
  return z.strictObject({
    totalBytes: bytes,
    byKind: z.strictObject({
      artifacts: bytes, pluginArtifacts: bytes, discussionAttachments: bytes,
      accountPets: bytes, pluginCollections: bytes,
    }),
    artifactLimitBytes: z.nullable(bytes),
    artifactBilledBytes: z.optional(bytes),
    unmeasuredKinds: z.array(z.enum(['profilePictures', 'avatars', 'teamLogos'])),
    kinds: z.optional(z.partialRecord(StorageInventoryKindV1Schema, z.strictObject({
      storedSizeBytes: z.nullable(bytes),
      itemCount: z.optional(bytes),
    }))),
    page: z.optional(StorageInventoryPageV1Schema),
  });
});
export type StorageInventoryV1 = z.infer<typeof StorageInventoryV1Schema>;
const StorageInventoryResultV1Schema = z.union([StorageInventoryV1Schema, StorageInventoryContinuationV1Schema]);

export function parseStorageInventoryResultV1(payload: unknown, accept: string | undefined) {
  return (accept === STORAGE_INVENTORY_PAGE_ACCEPT_V1 ? StorageInventoryResultV1Schema : StorageInventoryV1Schema).safeParse(payload);
}

export const StorageInventoryHttpRefusalSchemasV1 = Object.freeze({
  400: lazyZodSchema(() => z.strictObject({ error: z.enum(['invalid_storage_inventory_cursor', 'invalid_storage_inventory_kinds']) })),
  404: lazyZodSchema(() => z.strictObject({ error: z.literal('discussion_not_found') })),
  503: lazyZodSchema(() => z.object({ error: z.literal('storage_size_out_of_range') })),
});

/** Preserve the inventory route's own refusals, leaving other errors to the caller's transport. */
export function readStorageInventoryHttpRefusalV1(status: number, payload: unknown) {
  if (status !== 400 && status !== 404 && status !== 503) return null;
  const parsed = StorageInventoryHttpRefusalSchemasV1[status].safeParse(payload);
  return parsed.success ? parsed.data.error : null;
}

export const ARTIFACT_REVISION_ACCEPTANCE_ACCEPT_V1 = 'application/vnd.happier.artifact-revision-acceptance.v1+json';
export const ArtifactRevisionAcceptInputV1Schema = lazyZodSchema(() => z.strictObject({
  ...subject.shape, bodyVersion: ArtifactRevisionV1Schema.shape.bodyVersion,
}));
/** The signed request: the public input and the host's initiating actor. */
const ArtifactRevisionAcceptHttpInputV1Schema = lazyZodSchema(() => z.extend(ArtifactRevisionAcceptInputV1Schema, {
  actor: z.optional(asProtocolZod(NonPersonAcceptanceActorV1ProtocolSchema)),
}));
export const ArtifactRevisionAcceptBodyV1Schema = lazyZodSchema(() => z.partial(ArtifactRevisionAcceptHttpInputV1Schema));
export const ARTIFACT_REVISION_ACCEPT_TRANSPORT_V1 = {
  method: 'POST',
  path: '/v1/artifacts/:artifactId/revisions/:bodyVersion/accept',
  preservePathFieldsInBody: true,
  inputSchema: ArtifactRevisionAcceptHttpInputV1Schema,
} as const;

export function bindArtifactRevisionAcceptHttpRequestV1(input: unknown, actor: NonPersonAcceptanceActorV1 | undefined) {
  return bindHomeDomainHttpRequestV1({
    transport: ARTIFACT_REVISION_ACCEPT_TRANSPORT_V1, inputSchema: ArtifactRevisionAcceptHttpInputV1Schema,
    input: { ...ArtifactRevisionAcceptInputV1Schema.parse(input), ...(actor ? { actor } : {}) },
  });
}

export { ArtifactRevisionAcceptanceV1Schema, ArtifactAcceptedVersionsV1Schema, type ArtifactRevisionAcceptanceV1, type ArtifactAcceptedVersionsV1 } from './artifactAccessV1.js';

export const ArtifactStoredBodyRevisionV1Schema = createAnswerReadSchema(lazyZodSchema(() => z.strictObject({
  bodyVersion: z.number().check(z.int(), z.positive()), body: z.string(), createdAt: z.number().check(z.int(), z.nonnegative()),
  sizeBytes: z.number().check(z.int(), z.nonnegative()),
  provenance: z.optional(z.nullable(z.string())),
  acceptance: z.optional(z.nullable(ArtifactRevisionAcceptanceV1Schema)),
})));
export const ArtifactRevisionListResponseV1Schema = createAnswerReadSchema(lazyZodSchema(() => z.strictObject({
  historyWriters: z.optional(ArtifactHistoryWritersV1Schema),
  revisions: z.array(ArtifactStoredBodyRevisionV1Schema), retentionCount: z.number().check(z.int(), z.nonnegative()),
})));
export const ArtifactRevisionHeadersResponseV1Schema = createAnswerReadSchema(lazyZodSchema(() => z.strictObject({
  historyWriters: z.optional(ArtifactHistoryWritersV1Schema),
  revisions: z.array(z.strictObject({
    bodyVersion: z.number().check(z.int(), z.positive()), createdAt: z.number().check(z.int(), z.nonnegative()),
    sizeBytes: ArtifactStoredSizeBytesV1Schema.def.innerType,
  })),
  retentionCount: z.number().check(z.int(), z.nonnegative()),
})));
export const ArtifactBodyRevisionV1Schema = lazyZodSchema(() => (<T extends z.ZodMiniObject>(schema: T) => z.core.clone(schema, { ...schema._zod.def, catchall: z.never() }) as z.ZodMiniObject<T['shape'], z.core.$strict>)(z.extend(ArtifactStoredBodyRevisionV1Schema, {
  body: z.nullable(ArtifactBodyV1Schema), provenance: z.optional(ArtifactRevisionProvenanceV1Schema),
})));

export const ArtifactActionInputSchemasV1 = {
  'artifact.create': ArtifactCreateInputV1Schema,
  'artifact.get': lazyZodSchema(() => z.strictObject({ ...subject.shape,
    /** Select the existing Source parent audience; grants no access by itself. */
    projectSourceId: z.optional(z.string().check(z.minLength(1))),
    /** Opens the exact body with the current header, which must be at least as new as headerVersion when supplied. */
    revision: z.optional(z.strictObject({
      bodyVersion: ArtifactRevisionV1Schema.shape.bodyVersion,
      headerVersion: z.optional(ArtifactRevisionV1Schema.shape.headerVersion),
    })),
  })),
  'artifact.export': ArtifactExportInputV1Schema,
  'artifact.list': ArtifactListInputV1Schema,
  'artifact.update': ArtifactUpdateInputV1Schema,
  'artifact.delete': ArtifactDeleteInputV1Schema,
  'artifact.publish_from_file': ArtifactPublishFromFileInputV1Schema,
  'artifact.revisions.list': z.strictObject({ ...subject.shape, projection: z.optional(z.literal('headers')) }),
  'artifact.revisions.restore': ArtifactRestoreInputV1Schema,
  'artifact.revisions.trim': subject,
  [ARTIFACT_REVISIONS_ACCEPT_ACTION_ID_V1]: ArtifactRevisionAcceptInputV1Schema,
  [STORAGE_INVENTORY_READ_ACTION_ID_V1]: StorageInventoryInputV1Schema,
  'artifact.public_link.create': ArtifactPublicLinkCreateInputV1Schema,
  'artifact.public_link.update': lazyZodSchema(() => z.union([
    z.strictObject({ ...ArtifactPublicShareUpdateRequestV1Schema.shape, ...cloudSelection,
      shareId: z.string().check(z.minLength(1)),
    }),
    z.strictObject({ ...subject.shape, cloudDestination: z.lazy(() => CloudDesignPreviewDestinationV1Schema),
      shareId: z.string().check(z.minLength(1)), expiresAt: StoredContentPublicShareV1Schema.shape.expiresAt,
    }),
    z.strictObject({ ...subject.shape, ...cloudSelection,
      shareId: z.string().check(z.minLength(1)), refreshContent: z.literal(true),
    }),
  ])),
  'artifact.public_link.list': ArtifactPublicLinkListInputV1Schema,
  'artifact.public_link.join': lazyZodSchema(() => z.strictObject({
    lookupId: z.string().check(z.minLength(1)),
    openingSecret: z.optional(SharedSavedSecretReferenceSelectionV1Schema)
      .check(z.describe('Saved Secret reference and revision for opening the link from CLI or MCP.')),
  })),
  'artifact.public_link.revoke': ArtifactPublicLinkRevokeInputV1Schema,
  'artifact.public_link.comments.list': lazyZodSchema(() => z.extend(PublicShareReviewOwnerCommentTargetV1Schema, {
    ...cloudSelection,
    shareId: z.string().check(z.minLength(1)), beforeSeq: z.optional(z.number().check(z.int(), z.positive())),
    messageSeq: z.optional(z.number().check(z.int(), z.positive())),
  }).check(z.refine(input => input.messageSeq === undefined || input.beforeSeq === undefined))),
  'artifact.public_link.comments.set_hidden': lazyZodSchema(() => z.extend(PublicShareReviewOwnerModerationV1Schema, {
    ...cloudSelection,
    shareId: z.string().check(z.minLength(1)), commentId: z.string().check(z.minLength(1)),
  })),
  'artifact.public_link.comments.delete': lazyZodSchema(() => z.extend(PublicShareReviewOwnerCommentTargetV1Schema, {
    ...cloudSelection,
    shareId: z.string().check(z.minLength(1)), commentId: z.string().check(z.minLength(1)),
  })),
  'artifact.public_link.comments.reply': lazyZodSchema(() => z.extend(PublicShareReviewOwnerReplyV1Schema, {
    ...cloudSelection,
    shareId: z.string().check(z.minLength(1)),
  })),
  'artifact.public_link.audit': z.strictObject({ ...subject.shape, shareId: z.string().check(z.minLength(1)) }),
} as const;
export const ArtifactActionOutputSchemasV1 = {
  'artifact.create': acknowledgement,
  'artifact.get': z.strictObject({ artifact: z.nullable(ArtifactDocumentV1Schema) }),
  'artifact.export': lazyZodSchema(() => z.union([
    z.strictObject({ ...subject.shape, path: z.string().check(z.minLength(1)), sizeBytes: z.number().check(z.int(), z.nonnegative()),
      bodyVersion: z.optional(ArtifactRevisionV1Schema.shape.bodyVersion) }),
    z.strictObject({ ...subject.shape, destination: z.literal('client'), status: z.enum(['saved', 'canceled']),
      fileName: z.string().check(z.minLength(1)), sizeBytes: z.number().check(z.int(), z.nonnegative()),
      bodyVersion: z.optional(ArtifactRevisionV1Schema.shape.bodyVersion) }),
    z.strictObject({ exported: z.literal(true), fileName: z.string().check(z.minLength(1)) }),
  ])),
  // Loading the shared folder contract first reaches this module before that contract exists.
  'artifact.list': lazyZodSchema(() => z.strictObject({
    // A Team bucket list can carry the kind stored by the Home beside the opened header.
    items: z.array(z.strictObject({ ...ArtifactHeaderV1Schema.shape, kindHint: ArtifactHttpReadV1Schema.shape.kindHint,
      filing: z.optional(ArtifactProjectFilingV1Schema), returned: z.optional(ArtifactReturnedV1Schema) })),
    nextCursor: z.optional(z.string().check(z.minLength(1))),
    sharedFolder: z.optional(z.strictObject({ id: ArtifactSharedFolderV1Schema.shape.id, coverage: z.enum(['complete', 'partial']) })) })),
  'artifact.update': acknowledgement,
  'artifact.delete': (<T extends z.ZodMiniObject>(schema: T) => z.core.clone(schema, { ...schema._zod.def, catchall: z.never() }) as z.ZodMiniObject<T['shape'], z.core.$strict>)(z.extend(subject, { deleted: z.literal(true) })),
  'artifact.publish_from_file': acknowledgement,
  'artifact.revisions.list': lazyZodSchema(() => z.union([
    z.strictObject({ ...subject.shape, historyWriters: z.optional(ArtifactHistoryWritersV1Schema), revisions: z.array(ArtifactBodyRevisionV1Schema),
      retentionCount: z.number().check(z.int(), z.nonnegative()) }),
    z.strictObject({ ...subject.shape, ...ArtifactRevisionHeadersResponseV1Schema.shape }),
  ])),
  'artifact.revisions.restore': acknowledgement,
  [STORAGE_INVENTORY_READ_ACTION_ID_V1]: StorageInventoryResultV1Schema,
  'artifact.public_link.create': lazyZodSchema(() => z.strictObject({ publicShare: StoredContentPublicShareV1Schema,
    url: z.optional(z.string().check(z.url())), publishedVersion: z.optional(DesignPreviewPublishedVersionV1Schema),
    frozen: z.optional(DesignPreviewFrozenV1Schema) })),
  'artifact.public_link.update': lazyZodSchema(() => z.strictObject({ ...ArtifactPublicShareUpdateResponseV1Schema.shape,
    publishedVersion: z.optional(DesignPreviewPublishedVersionV1Schema), frozen: z.optional(DesignPreviewFrozenV1Schema) })),
  'artifact.public_link.list': lazyZodSchema(() => z.strictObject({ ...StoredContentPublicSharesListResponseV1Schema.shape,
    selectedShareId: z.optional(StoredContentPublicShareV1Schema.shape.id),
    unsplashPhotoDelivery: z.optional(z.enum(DESIGN_PREVIEW_PHOTO_DELIVERY_V1)),
    frozen: z.optional(DesignPreviewFrozenV1Schema),
    publishedVersion: z.optional(DesignPreviewPublishedVersionV1Schema),
  })),
  'artifact.public_link.join': ArtifactSignedInLinkJoinResultV1Schema,
  'artifact.revisions.trim': ArtifactRevisionTrimResultV1Schema,
  [ARTIFACT_REVISIONS_ACCEPT_ACTION_ID_V1]: ArtifactRevisionAcceptanceV1Schema,
  'artifact.public_link.revoke': (<T extends z.ZodMiniObject>(schema: T) => z.core.clone(schema, { ...schema._zod.def, catchall: z.never() }) as z.ZodMiniObject<T['shape'], z.core.$strict>)(z.extend(subject, { shareId: z.string().check(z.minLength(1)), revoked: z.literal(true) })),
  'artifact.public_link.comments.list': lazyZodSchema(() => PublicShareReviewOwnerOpenedCommentsV1Schema),
  'artifact.public_link.comments.set_hidden': lazyZodSchema(() => PublicShareReviewMutationResultV1Schema),
  'artifact.public_link.comments.delete': lazyZodSchema(() => PublicShareReviewMutationResultV1Schema),
  'artifact.public_link.comments.reply': lazyZodSchema(() => PublicShareReviewCommentResultV1Schema),
  'artifact.public_link.audit': lazyZodSchema(() => StoredContentPublicShareAccessLogResponseV1Schema),
} as const;
export type ArtifactActionInputV1<T extends ArtifactActionIdV1> = z.input<(typeof ArtifactActionInputSchemasV1)[T]>;
export type ArtifactActionResultV1<T extends ArtifactActionIdV1> = z.output<(typeof ArtifactActionOutputSchemasV1)[T]>;

/** Public feature protocols consume the same admitted Artifact read result. */
export const ArtifactGetOutputV1ProtocolSchema = projectZodProtocolSchema(ArtifactActionOutputSchemasV1['artifact.get']);

/** Projects the admitted Saved View inventory without reading Artifact bodies. */
export function projectAnalyticsViewOptionsV1(
  { items }: ArtifactActionResultV1<'artifact.list'>,
  access: 'readable' | 'owner',
) {
  return items.flatMap(({ access: itemAccess, artifactId, header }) => {
    if (header.kind !== ANALYTICS_VIEW_ARTIFACT_KIND_V1 || (access === 'owner' && itemAccess !== 'owner')) return [];
    const label = typeof header.title === 'string' ? header.title.trim() : '';
    return label ? [{ value: artifactId, label }] : [];
  });
}

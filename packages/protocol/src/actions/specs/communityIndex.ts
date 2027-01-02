import { PROFILE_CREATE_ACTION_ID_V1 } from '../../profiles/profileActionIdsV1.js';
import { COMMUNITY_INDEX_ACTION_IDS_V1 as ids, STORE_ADOPT_ACTION_ID_V1 } from '../actionIds.js';
import { ARTIFACT_CREATE_ACTION_ID_V1, ARTIFACT_UPDATE_ACTION_ID_V1 } from '../../artifacts/artifactActionIdsV1.js';
import { StoreAdoptInputV1Schema, StoreAdoptResultV1Schema } from '../../registries/registryStoreCopyV1.js';
import { homeDomainActionRow } from './homeDomainRow.js';
import { lazyActionSpecArray } from '../lazyActionSpecValue.js';
import { lazyZodSchema } from '../../lazyZodSchema.js';
import { z } from '../../zodRuntimePolicy.js';
import {
  COMMUNITY_INDEX_HTTP_PATH_V1,
  COMMUNITY_INDEX_PUBLISHER_PREVIEW_HTTP_PATH_V1,
  CommunityIndexAdoptionReceiptV1Schema,
  CommunityIndexCreatorParamsV1Schema,
  CommunityIndexEngagementV1Schema,
  CommunityIndexFollowInputV1Schema,
  CommunityIndexFollowingV1Schema,
  CommunityIndexLikeInputV1Schema,
  CommunityIndexListingUpdateReceiptV1Schema,
  CommunityIndexMetadataPatchV1Schema,
  CommunityIndexMineV1Schema,
  CommunityIndexModerateInputV1Schema,
  CommunityIndexVerificationGrantInputV1Schema,
  CommunityIndexModerationReceiptV1Schema,
  CommunityIndexPurgeInputV1Schema,
  CommunityIndexPresentUserReportInputV1Schema,
  CommunityIndexReportDetailsInputV1Schema,
  CommunityIndexReportParamsV1Schema,
  CommunityIndexReportReceiptV1Schema,
  CommunityIndexReportsQueryV1Schema,
  CommunityIndexReportsV1Schema,
  CommunityIndexPublishInputV1Schema,
  CommunityIndexPublishReceiptV1Schema,
    CommunityIndexRepublishReceiptV1Schema,
  CommunityIndexMineQueryV1Schema, CommunityIndexPublisherPreviewQueryV1Schema,
  CommunityIndexPublisherPreviewV1Schema,
  CommunityIndexSlugParamsV1Schema,
  CommunityIndexRepublishInputV1Schema,
} from '../../registries/communityIndexV1.js';

import type { PreNormalizedActionSpec } from '../actionSpecs.js';
import type { ActionSurfaces } from '../metadata.js';
import {
  CommunityIndexAppealActionInputV1Schema, CommunityIndexMineActionInputV1Schema, CommunityIndexPublisherReadActionInputV1Schema,
  CommunityIndexMetadataActionInputV1Schema,
  CommunityIndexPublishActionInputV1Schema,
  CommunityIndexRepublishActionInputV1Schema,
  CommunityIndexListingActionInputV1Schema,
  CommunityIndexLikeActionInputV1Schema,
  CommunityIndexFollowActionInputV1Schema,
  CommunityIndexFollowingActionInputV1Schema,
  splitCommunityIndexPublisherRequestV1,
} from '../communityIndexPublisher.js';

const root = COMMUNITY_INDEX_HTTP_PATH_V1;
const listing = `${root}/listings/:slug`;
const operator = `${root}/operator`;
const listingModerationInput = lazyZodSchema(() => z.strictObject({ ...CommunityIndexSlugParamsV1Schema.shape, ...CommunityIndexModerateInputV1Schema.shape }));
const reportModerationInput = lazyZodSchema(() => z.strictObject({ ...CommunityIndexReportParamsV1Schema.shape, ...CommunityIndexModerateInputV1Schema.shape }));
const listingApproval = {
  referenceForField: (path, value, input) => path !== 'slug' || typeof value !== 'string' ? undefined
    : { kind: 'storeListing', id: value, ...(input && typeof input === 'object' && 'destination' in input && input.destination ? { elsewhere: true } : {}) },
} as const satisfies PreNormalizedActionSpec['approvalPresentation'];
/** A first publication names a listing that doesn't exist yet. */
const newListingApproval = {
  referenceForField: (path, value) => path === 'slug' && typeof value === 'string' ? { kind: 'storeListing', id: value, elsewhere: true } : undefined,
} as const satisfies PreNormalizedActionSpec['approvalPresentation'];
const adoption = {
  approvalPresentation: listingApproval,
  approval: { result: 'required' }, safety: 'safe', sideEffectClass: 'write', changesAccount: true, mcp: true,
  outputSchema: CommunityIndexAdoptionReceiptV1Schema,
} as const;
const moderation = {
  approvalPresentation: listingApproval,
  approval: { result: 'required' }, safety: 'danger', sideEffectClass: 'danger', changesAccount: true, agent: false, mcp: true,
  outputSchema: CommunityIndexModerationReceiptV1Schema,
} as const;
const publication = {
  approvalPresentation: listingApproval,
  approval: { result: 'required' },
  approvalPolicy: { uiConfirmation: 'policy' },
  safety: 'danger', sideEffectClass: 'danger', changesAccount: true, mcp: true,
} as const;

const reportSubmission = {
  approvalPresentation: listingApproval,
  approval: { result: 'required' },
  approvalPolicy: { uiConfirmation: 'policy' },
  safety: 'safe', sideEffectClass: 'write', changesAccount: true,
  outputSchema: CommunityIndexReportReceiptV1Schema,
} as const;

function publisherActionRow<T extends PreNormalizedActionSpec>(row: T, inputSchema: z.ZodMiniType) {
  return { ...row, inputSchema, serverTransport: { ...row.serverTransport!, inputSchema: row.inputSchema },
    executionPlacements: ['account', 'machine'] as const,
    executionPlacementForInput: (input: unknown, _caller: unknown, surface: keyof ActionSurfaces) =>
      splitCommunityIndexPublisherRequestV1(input) && surface !== 'ui' && surface !== 'cli' ? 'machine' as const : 'account' as const,
  };
}

const adoptStoreItem = {
  id: STORE_ADOPT_ACTION_ID_V1,
  title: 'Copy Store item',
  executionChildEffects: [ARTIFACT_CREATE_ACTION_ID_V1, ARTIFACT_UPDATE_ACTION_ID_V1, PROFILE_CREATE_ACTION_ID_V1, ids.use],
  description: 'Copy one pinned Store item into the requesting Account, or update an earlier copy of it to that version.',
  safety: 'safe', sideEffectClass: 'write', changesAccount: true, executionPlacement: 'account', returnsContent: 'none',
  approval: { result: 'required' }, approvalPolicy: { uiConfirmation: 'direct' },
  requesterAccountContentDemandForInput: () => true,
  placements: [], surfaces: { ui: true, voice: false, cli: true, rpc: true, mcp: true, agent: true },
  bindings: { rpcMethod: STORE_ADOPT_ACTION_ID_V1, mcpToolName: 'store_adopt' },
  inputSchema: StoreAdoptInputV1Schema, outputSchema: StoreAdoptResultV1Schema,
  cli: { acceptsServerId: true, commands: [{ path: ['store', 'adopt'], visibility: 'canonical' }] },
  inputHints: { description: 'Copy the selected version into your Account.', fields: [
    { path: 'kind', title: 'Item kind', widget: 'text', required: true },
    { path: 'source', title: 'Store source, item ID and version', widget: 'json', required: true },
    { path: 'replaceArtifactId', title: 'Earlier copy to update', widget: 'text' },
    { path: 'discardChanges', title: 'Discard changes made in that copy', widget: 'boolean' },
  ] },
} as const satisfies PreNormalizedActionSpec;

export const COMMUNITY_INDEX_ACTION_SPECS_V1 = lazyActionSpecArray(() => Object.freeze([
  adoptStoreItem,
  { ...publisherActionRow(homeDomainActionRow({ ...publication, approvalPresentation: newListingApproval, id: ids.publish, sessionAllowedOutcome: false, title: 'Publish to Store',
    description: 'Publish the reviewed plaintext payload and public byline to the selected Store.',
    inputHints: { description: 'Publish the reviewed content and public byline to the selected Store. The public copy is not encrypted.', fields: [], },
    cliPath: ['store', 'publish'], path: `${root}/listings`,
    inputSchema: CommunityIndexPublishInputV1Schema, outputSchema: CommunityIndexPublishReceiptV1Schema }), CommunityIndexPublishActionInputV1Schema),
    bindings: { mcpToolName: 'store_publish' } },
  { ...publisherActionRow(homeDomainActionRow({ ...publication, id: ids.publishVersion, title: 'Publish Store listing version',
    description: 'Publish new reviewed plaintext for an existing Community listing.',
    inputHints: { description: 'Publish the reviewed new version of a Community listing in plaintext.', fields: [], },
    cliPath: ['store', 'listing', 'publish-version'], path: `${listing}/versions`,
    inputSchema: lazyZodSchema(() => z.strictObject({
      ...CommunityIndexSlugParamsV1Schema.shape, ...CommunityIndexRepublishInputV1Schema.shape,
    })), outputSchema: CommunityIndexRepublishReceiptV1Schema }), CommunityIndexRepublishActionInputV1Schema),
    bindings: { mcpToolName: 'store_listing_publish_version' } },
  { ...publisherActionRow(homeDomainActionRow({ ...publication, id: ids.updateMetadata, sessionAllowedOutcome: false, title: 'Edit Store listing',
    description: 'Update the public metadata of an existing listing.',
    inputHints: { description: 'Update the public metadata of an existing listing.', fields: [], },
    cliPath: ['store', 'listing', 'update-metadata'], path: listing, method: 'PATCH',
    inputSchema: lazyZodSchema(() => z.strictObject({
      ...CommunityIndexSlugParamsV1Schema.shape, ...CommunityIndexMetadataPatchV1Schema.shape,
    }).check(z.refine(({ slug: _slug, ...patch }) => CommunityIndexMetadataPatchV1Schema.safeParse(patch).success))),
    outputSchema: CommunityIndexListingUpdateReceiptV1Schema }), CommunityIndexMetadataActionInputV1Schema),
    bindings: { mcpToolName: 'store_listing_update_metadata' } },
  { ...publisherActionRow(homeDomainActionRow({ ...publication, id: ids.withdraw, sessionAllowedOutcome: false, title: 'Withdraw Store listing',
    description: 'Withdraw an existing Community listing from discovery.', inputHints: { description: 'Withdraw an existing Community listing from discovery.', fields: [], }, cliPath: ['store', 'withdraw'],
    path: `${listing}/withdraw`, method: 'DELETE', inputSchema: CommunityIndexSlugParamsV1Schema,
    outputSchema: CommunityIndexListingUpdateReceiptV1Schema }), CommunityIndexListingActionInputV1Schema),
    bindings: { mcpToolName: 'store_withdraw' } },
  publisherActionRow(homeDomainActionRow({ ...adoption, id: ids.use, title: 'Record Store use',
    description: 'Record adoption of a Community listing after the copy succeeds.', inputHints: { description: 'Record adoption of a Community listing after the copy succeeds.', fields: [], }, cliPath: ['store', 'use'],
    path: `${listing}/use`, inputSchema: CommunityIndexSlugParamsV1Schema }), CommunityIndexListingActionInputV1Schema),
  publisherActionRow(homeDomainActionRow({ ...adoption, id: ids.like, title: 'Set Store listing like',
    description: 'Like a Community listing or remove your like.', inputHints: { description: 'Like a Community listing or remove your like.', fields: [], }, cliPath: ['store', 'listing', 'like'], path: `${listing}/like`,
    inputSchema: lazyZodSchema(() => z.strictObject({ ...CommunityIndexSlugParamsV1Schema.shape, ...CommunityIndexLikeInputV1Schema.shape })) }), CommunityIndexLikeActionInputV1Schema),
  publisherActionRow(homeDomainActionRow({ ...adoption, id: ids.follow, title: 'Set Store creator follow',
    description: 'Follow or unfollow a Community creator.', inputHints: { description: 'Follow or unfollow a Community creator.', fields: [], }, cliPath: ['store', 'creator', 'follow'], path: `${root}/creators/:accountId/follow`,
    inputSchema: lazyZodSchema(() => z.strictObject({ ...CommunityIndexCreatorParamsV1Schema.shape, ...CommunityIndexFollowInputV1Schema.shape })) }), CommunityIndexFollowActionInputV1Schema),
  publisherActionRow(homeDomainActionRow({ id: ids.engagementRead, title: 'Read Store listing engagement',
    description: 'Read your current like and creator-follow state for one Community listing.', inputHints: { description: 'Read your current like and creator-follow state for one Community listing.', fields: [], }, cliPath: ['store', 'listing', 'engagement'],
    approval: { result: 'none' }, safety: 'safe', sideEffectClass: 'read', mcp: true,
    method: 'GET', path: `${listing}/engagement`, inputSchema: CommunityIndexSlugParamsV1Schema,
    outputSchema: CommunityIndexEngagementV1Schema }), CommunityIndexListingActionInputV1Schema),
  publisherActionRow(homeDomainActionRow({ id: ids.mine, title: 'List my Store listings',
    description: 'Read your published listings, each with its current status and version. Name one slug to read its full version history.',
    cliPath: ['store', 'listing', 'mine'],
    approval: { result: 'none' }, safety: 'safe', sideEffectClass: 'read', mcp: true,
    method: 'GET', path: `${root}/mine`, inputSchema: CommunityIndexMineQueryV1Schema,
    outputSchema: CommunityIndexMineV1Schema }), CommunityIndexMineActionInputV1Schema),
  publisherActionRow(homeDomainActionRow({ id: ids.publisherPreview, title: 'Read Store publisher preview',
    description: 'Read your public byline for a new listing or preview an exact listing you own.',
    cliPath: ['store', 'listing', 'publisher-preview'],
    approval: { result: 'none' }, safety: 'safe', sideEffectClass: 'read', mcp: true,
    method: 'GET', path: COMMUNITY_INDEX_PUBLISHER_PREVIEW_HTTP_PATH_V1,
    inputSchema: CommunityIndexPublisherPreviewQueryV1Schema, outputSchema: CommunityIndexPublisherPreviewV1Schema }),
    CommunityIndexPublisherReadActionInputV1Schema),
  publisherActionRow(homeDomainActionRow({ id: ids.following, title: 'List followed Store creators',
    returnsContent: 'none', description: 'Read live Community listings from creators you follow.', inputHints: { description: 'Read live Community listings from creators you follow.', fields: [], }, cliPath: ['store', 'following', 'list'],
    approval: { result: 'none' }, safety: 'safe', sideEffectClass: 'read', mcp: true,
    method: 'GET', path: `${root}/following`, inputSchema: z.strictObject({}), outputSchema: CommunityIndexFollowingV1Schema }), CommunityIndexFollowingActionInputV1Schema),
  { ...homeDomainActionRow({ ...reportSubmission, id: ids.report, agent: false, title: 'Report Store listing',
    description: 'Send a report or copyright notice to the people who run this Store.',
    cliPath: ['store', 'listing', 'report'], path: `${listing}/reports`,
    inputSchema: lazyZodSchema(() => z.strictObject({
      ...CommunityIndexSlugParamsV1Schema.shape, ...CommunityIndexPresentUserReportInputV1Schema.shape,
    })) }), requiredAuthority: 'present_user' as const },
  publisherActionRow(homeDomainActionRow({ ...reportSubmission, id: ids.appeal, mcp: true, title: 'Appeal Store listing restriction',
    approvalPolicy: { ...reportSubmission.approvalPolicy, requiredSurfaces: ['agent', 'mcp'] },
    description: 'Send the publisher’s appeal or counter-notice to the people who run this Store.',
    inputHints: { description: 'Send the publisher’s appeal or counter-notice to the people who run this Store.', fields: [], },
    cliPath: ['store', 'listing', 'appeal'], path: `${listing}/appeal`,
    inputSchema: lazyZodSchema(() => z.strictObject({
      ...CommunityIndexSlugParamsV1Schema.shape, ...CommunityIndexReportDetailsInputV1Schema.shape,
    })) }), CommunityIndexAppealActionInputV1Schema),
  homeDomainActionRow({ id: ids.reports, title: 'List Store reports',
    description: 'Read open reports about this Home’s Store listings as a Home operator.', inputHints: { description: 'Read open reports about this Home’s Store listings as a Home operator.', fields: [], }, cliPath: ['operator', 'community-index', 'reports', 'list'],
    approval: { result: 'required' }, safety: 'safe', sideEffectClass: 'read', agent: false, mcp: true,
    method: 'GET', path: `${operator}/reports`, inputSchema: CommunityIndexReportsQueryV1Schema, outputSchema: CommunityIndexReportsV1Schema }),
  homeDomainActionRow({ ...moderation, id: ids.restrict, title: 'Restrict Store listing',
    description: 'Remove a Community listing from discovery and direct reads with an audited reason.',
    inputHints: { description: 'Remove a Community listing from discovery and direct reads with an audited reason.', fields: [], },
    cliPath: ['operator', 'community-index', 'listing', 'restrict'], path: `${operator}/listings/:slug/restrict`, inputSchema: listingModerationInput }),
  homeDomainActionRow({ ...moderation, id: ids.restore, title: 'Restore Store listing',
    description: 'Restore a restricted Community listing with an audited reason.',
    inputHints: { description: 'Restore a restricted Community listing with an audited reason.', fields: [], },
    cliPath: ['operator', 'community-index', 'listing', 'restore'], path: `${operator}/listings/:slug/restore`, inputSchema: listingModerationInput }),
  homeDomainActionRow({ ...moderation, agent: true, id: ids.verificationGrant, title: 'Verify Store listing',
    description: 'Grant operator-reviewed verification to a Community listing with an audited reason.',
    approvalPresentation: { ...listingApproval, inputHints: { fields: [
      { path: 'slug', title: 'Listing', widget: 'text' },
      { path: 'reason', title: 'Reason', widget: 'text' },
      { path: 'reviewedPublication.version', title: 'Version', widget: 'text' },
      { path: 'reviewedPublication.publisherByline', title: 'Publisher byline', widget: 'text' },
    ] } },
    cliPath: ['operator', 'community-index', 'listing', 'verification', 'grant'],
    path: `${operator}/listings/:slug/verification/grant`, inputSchema: lazyZodSchema(() => z.strictObject({
      ...CommunityIndexSlugParamsV1Schema.shape, ...CommunityIndexVerificationGrantInputV1Schema.shape,
    })) }),
  homeDomainActionRow({ ...moderation, agent: true, id: ids.verificationRevoke, title: 'Revoke Store listing verification',
    description: 'Withdraw operator-reviewed verification from a Community listing with an audited reason.',
    cliPath: ['operator', 'community-index', 'listing', 'verification', 'revoke'],
    path: `${operator}/listings/:slug/verification/revoke`, inputSchema: listingModerationInput }),
  homeDomainActionRow({ ...moderation, id: ids.purge, agent: true, irreversible: true, confirmVerb: 'Purge',
    title: 'Purge Store listing',
    description: 'Permanently delete a Store listing’s metadata and published files for a legal or abuse removal. An optional version limits deletion to that version. Referencing messages fall back to :label:. Reports and appeals are retained.',
    cliPath: ['operator', 'community-index', 'listing', 'purge'], path: `${operator}/listings/:slug/purge`,
    inputSchema: lazyZodSchema(() => z.strictObject({ ...CommunityIndexSlugParamsV1Schema.shape, ...CommunityIndexPurgeInputV1Schema.shape })) }),
  homeDomainActionRow({ ...moderation, id: ids.dismiss, title: 'Dismiss Store report',
    description: 'Dismiss a Store report with an audited reason.',
    inputHints: { description: 'Dismiss a Store report with an audited reason.', fields: [], },
    cliPath: ['operator', 'community-index', 'report', 'dismiss'], path: `${operator}/reports/:reportId/dismiss`, inputSchema: reportModerationInput }),
] as const));

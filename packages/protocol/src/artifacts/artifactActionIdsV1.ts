/** Ordinary Artifact Action wire epoch V1. Kept independent of schema initialization. */
export const ARTIFACT_CREATE_ACTION_ID_V1 = 'artifact.create';
export const ARTIFACT_GET_ACTION_ID_V1 = 'artifact.get';
export const ARTIFACT_UPDATE_ACTION_ID_V1 = 'artifact.update';
export const ARTIFACT_EXPORT_ACTION_ID_V1 = 'artifact.export';
export const ARTIFACT_PUBLISH_FROM_FILE_ACTION_ID_V1 = 'artifact.publish_from_file';
export const ARTIFACT_DELETE_ACTION_ID_V1 = 'artifact.delete';
export const ARTIFACT_PUBLIC_LINK_CREATE_ACTION_ID_V1 = 'artifact.public_link.create';
export const ARTIFACT_REVISIONS_TRIM_ACTION_ID_V1 = 'artifact.revisions.trim';
export const ARTIFACT_REVISIONS_ACCEPT_ACTION_ID_V1 = 'artifact.revisions.accept';
export const STORAGE_INVENTORY_READ_ACTION_ID_V1 = 'storage.inventory.read';

/** These Actions can open the current Artifact before their own effect. */
export function isArtifactCurrentReadParentActionIdV1(actionId: string): boolean {
  return actionId === ARTIFACT_EXPORT_ACTION_ID_V1 || actionId === ARTIFACT_UPDATE_ACTION_ID_V1
    || actionId === ARTIFACT_DELETE_ACTION_ID_V1 || actionId === 'artifact.revisions.list'
    || actionId === 'artifact.revisions.restore';
}

export function isArtifactLocalBinaryTransferActionIdV1(actionId: string): boolean {
  return actionId === ARTIFACT_CREATE_ACTION_ID_V1 || actionId === 'artifact.get'
    || actionId === ARTIFACT_UPDATE_ACTION_ID_V1 || actionId === 'artifact.revisions.list';
}

export const ARTIFACT_PUBLIC_LINK_REVIEW_ACTION_IDS_V1 = [
  'artifact.public_link.update', 'artifact.public_link.comments.list', 'artifact.public_link.comments.set_hidden',
  'artifact.public_link.comments.delete', 'artifact.public_link.comments.reply',
] as const;
export type ArtifactPublicLinkReviewActionIdV1 = typeof ARTIFACT_PUBLIC_LINK_REVIEW_ACTION_IDS_V1[number];

export function isArtifactPublicLinkReviewActionIdV1(actionId: string): actionId is ArtifactPublicLinkReviewActionIdV1 {
  return ARTIFACT_PUBLIC_LINK_REVIEW_ACTION_IDS_V1.some(id => id === actionId);
}

export type ArtifactPublicLinkOwnerReviewActionIdV1 = Exclude<ArtifactPublicLinkReviewActionIdV1, 'artifact.public_link.update'>;

export type CloudDesignPreviewOwnerActionIdV1 = ArtifactPublicLinkReviewActionIdV1
  | typeof ARTIFACT_PUBLIC_LINK_CREATE_ACTION_ID_V1 | 'artifact.public_link.list' | 'artifact.public_link.revoke';

export function isCloudDesignPreviewOwnerActionIdV1(actionId: string): actionId is CloudDesignPreviewOwnerActionIdV1 {
  return actionId === ARTIFACT_PUBLIC_LINK_CREATE_ACTION_ID_V1 || actionId === 'artifact.public_link.list'
    || actionId === 'artifact.public_link.revoke' || isArtifactPublicLinkReviewActionIdV1(actionId);
}

export const ARTIFACT_ACTION_IDS_V1 = [
  ARTIFACT_CREATE_ACTION_ID_V1, 'artifact.get', ARTIFACT_EXPORT_ACTION_ID_V1, 'artifact.list', ARTIFACT_UPDATE_ACTION_ID_V1, ARTIFACT_DELETE_ACTION_ID_V1,
  ARTIFACT_PUBLISH_FROM_FILE_ACTION_ID_V1, 'artifact.revisions.list', 'artifact.revisions.restore', ARTIFACT_REVISIONS_TRIM_ACTION_ID_V1, ARTIFACT_REVISIONS_ACCEPT_ACTION_ID_V1, STORAGE_INVENTORY_READ_ACTION_ID_V1,
  ARTIFACT_PUBLIC_LINK_CREATE_ACTION_ID_V1, ...ARTIFACT_PUBLIC_LINK_REVIEW_ACTION_IDS_V1, 'artifact.public_link.list', 'artifact.public_link.revoke', 'artifact.public_link.audit', 'artifact.public_link.join',
] as const;

/** The Analytics Views Action owns each structured definition write. */
export const ANALYTICS_VIEWS_PLUGIN_ID = 'happier.analytics-views';
export const ANALYTICS_VIEW_DOCUMENT_ID = 'view-document';
export const ANALYTICS_VIEW_WIDGET_ID = 'saved-view';

export function isAnalyticsViewWidgetV1(surface: Readonly<{ pluginId: string; localId: string }>): boolean {
  return surface.pluginId === ANALYTICS_VIEWS_PLUGIN_ID && surface.localId === ANALYTICS_VIEW_WIDGET_ID;
}

export function isAnalyticsViewDocumentResourceV1(resource: Readonly<{ pluginId: string; localId: string }>): boolean {
  return resource.pluginId === ANALYTICS_VIEWS_PLUGIN_ID && resource.localId === ANALYTICS_VIEW_DOCUMENT_ID;
}
export const ANALYTICS_VIEW_ACTION_IDS = {
  readAdmission: 'read-admission',
  create: 'create',
  list: 'list',
  read: 'read',
  update: 'update',
  hostedConsent: 'hosted-consent',
  place: 'board-place',
} as const;

export function isAnalyticsViewHostedConsentActionV1(action: Readonly<{ pluginId: string; localId: string }>): boolean {
  return action.pluginId === ANALYTICS_VIEWS_PLUGIN_ID && action.localId === ANALYTICS_VIEW_ACTION_IDS.hostedConsent;
}

/**
 * Machine role a signed invocation of each View Action declares. Use admits only the
 * carrier for a permitted reader of a shared View; the View owner and the database
 * owner's P3 admission still decide that requester's read. Undeclared Actions keep Manage.
 */
export const ANALYTICS_VIEW_MACHINE_ADMISSION_V1: Readonly<Record<string, 'use'>> = {
  [ANALYTICS_VIEW_ACTION_IDS.read]: 'use',
};

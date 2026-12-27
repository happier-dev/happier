import type { ActionExecutorContext } from '../actions/executor/types.js';
import { createActionExecuteFailureError } from '../actions/actionExecutionResult.js';
import { ExternalActionHttpErrorSchema, projectExternalActionHttpFailureV1 } from '../actions/externalActionHttpError.js';
import { PLUGIN_COLLECTION_QUERY_DEFAULT_ROWS_V1 } from '../plugins/data/collectionLimitsV1.js';
import { SOCIAL_SCHEDULED_POST_ACTION_V1 } from './actionIdsSocialPostsV1.js';
import { SocialScheduledPostActionInputSchemasV1, SocialScheduledPostDeleteResultWireV1Schema,
  SocialScheduledPostErrorWireV1Schema, SocialScheduledPostListWireV1Schema,
  SocialScheduledPostRowWireV1Schema, SOCIAL_SCHEDULED_POST_BODY_PATH_V1 as basePath,
  type SocialScheduledPostActionIdV1 } from './socialScheduledPostActionsV1.js';

type Transfer = NonNullable<ActionExecutorContext['cloudSocialPost']>;
type Request = Readonly<{ method: 'GET' | 'POST' | 'PUT' | 'DELETE'; path: string; body?: Record<string, unknown> }>;

function refusal(code: string): Error & { code: string } {
  return Object.assign(new Error(code), { code });
}

function requireSuccessfulResponse(response: Readonly<{ status: number; body: unknown }>): void {
  if (response.status >= 200 && response.status < 300) return;
  const refusalWire = ExternalActionHttpErrorSchema.safeParse(response.body);
  if (refusalWire.success) throw createActionExecuteFailureError(projectExternalActionHttpFailureV1(refusalWire.data));
  const error = SocialScheduledPostErrorWireV1Schema.safeParse(response.body);
  if (error.success) throw createActionExecuteFailureError({ ok: false, errorCode: error.data.error, error: error.data.error });
  throw refusal('cloud_social_post_unavailable');
}

function requireValue(value: Transfer['value'], rowId: string): NonNullable<Transfer['value']> {
  if (!value || typeof value !== 'object' || Array.isArray(value) || !('id' in value) || value.id !== rowId) {
    throw refusal('cloud_social_post_payload_unavailable');
  }
  return value;
}

/** Only this in-process adapter sees the plaintext. Action JSON contains metadata. */
export async function executeSocialScheduledPostActionV1(input: Readonly<{
  actionId: SocialScheduledPostActionIdV1;
  input: unknown;
  transfer?: Transfer;
  request: (request: Request) => Promise<Readonly<{ status: number; body: unknown }>>;
}>): Promise<unknown> {
  const actionId = input.actionId;
  let request: Request;
  if (actionId === SOCIAL_SCHEDULED_POST_ACTION_V1.create) {
    const metadata = SocialScheduledPostActionInputSchemasV1[actionId].parse(input.input);
    const value = requireValue(input.transfer?.value, metadata.scheduledPostId);
    if (typeof value !== 'object' || Array.isArray(value) || !('siteId' in value) || value.siteId !== metadata.siteId
      || (('teamId' in value ? value.teamId : null) ?? null) !== metadata.teamId) {
      throw refusal('cloud_social_post_payload_unavailable');
    }
    request = { method: 'POST', path: basePath, body: { value, serverReadableApproved: true } };
  } else if (actionId === SOCIAL_SCHEDULED_POST_ACTION_V1.get) {
    if (!input.transfer?.opened) throw refusal('cloud_social_post_payload_unavailable');
    const metadata = SocialScheduledPostActionInputSchemasV1[actionId].parse(input.input);
    request = { method: 'GET', path: `${basePath}/${encodeURIComponent(metadata.scheduledPostId)}` };
  } else if (actionId === SOCIAL_SCHEDULED_POST_ACTION_V1.list) {
    if (!input.transfer?.openedPage) throw refusal('cloud_social_post_payload_unavailable');
    const metadata = SocialScheduledPostActionInputSchemasV1[actionId].parse(input.input);
    const query = new URLSearchParams({ take: String(metadata.take ?? PLUGIN_COLLECTION_QUERY_DEFAULT_ROWS_V1) });
    if (metadata.afterId !== undefined) query.set('afterId', metadata.afterId);
    request = { method: 'GET', path: `${basePath}?${query}` };
  } else if (actionId === SOCIAL_SCHEDULED_POST_ACTION_V1.put) {
    const metadata = SocialScheduledPostActionInputSchemasV1[actionId].parse(input.input);
    request = { method: 'PUT', path: `${basePath}/${encodeURIComponent(metadata.scheduledPostId)}`,
      body: { value: requireValue(input.transfer?.value, metadata.scheduledPostId), expectedRevision: metadata.expectedRevision } };
  } else {
    const metadata = SocialScheduledPostActionInputSchemasV1[SOCIAL_SCHEDULED_POST_ACTION_V1.delete].parse(input.input);
    request = { method: 'DELETE', path: `${basePath}/${encodeURIComponent(metadata.scheduledPostId)}`,
      body: { expectedRevision: metadata.expectedRevision } };
  }

  const response = await input.request(request);
  if (actionId === SOCIAL_SCHEDULED_POST_ACTION_V1.get && response.status === 404) {
    input.transfer?.opened?.(null);
    return { found: false };
  }
  requireSuccessfulResponse(response);
  if (actionId === SOCIAL_SCHEDULED_POST_ACTION_V1.delete) {
    return SocialScheduledPostDeleteResultWireV1Schema.parse(response.body);
  }
  if (actionId === SOCIAL_SCHEDULED_POST_ACTION_V1.list) {
    const page = SocialScheduledPostListWireV1Schema.parse(response.body);
    input.transfer?.openedPage?.(page);
    return { count: page.rows.length, ...(page.nextAfterId ? { nextAfterId: page.nextAfterId } : {}) };
  }
  const row = SocialScheduledPostRowWireV1Schema.parse(response.body);
  if (!row.value || typeof row.value !== 'object' || Array.isArray(row.value)) throw refusal('cloud_social_post_invalid_response');
  const scheduledPostId = row.value.id;
  if (typeof scheduledPostId !== 'string') throw refusal('cloud_social_post_invalid_response');
  if (actionId === SOCIAL_SCHEDULED_POST_ACTION_V1.get) {
    const metadata = SocialScheduledPostActionInputSchemasV1[actionId].parse(input.input);
    if (scheduledPostId !== metadata.scheduledPostId) throw refusal('cloud_social_post_invalid_response');
    input.transfer?.opened?.(row);
    return { found: true, revision: row.revision };
  }
  const metadata = actionId === SOCIAL_SCHEDULED_POST_ACTION_V1.create
    ? SocialScheduledPostActionInputSchemasV1[actionId].parse(input.input)
    : SocialScheduledPostActionInputSchemasV1[SOCIAL_SCHEDULED_POST_ACTION_V1.put].parse(input.input);
  if (scheduledPostId !== metadata.scheduledPostId) throw refusal('cloud_social_post_invalid_response');
  return { scheduledPostId, revision: row.revision };
}

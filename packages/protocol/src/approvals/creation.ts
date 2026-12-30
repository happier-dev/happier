import { computeCanonicalDomainSeparatedHexDigest } from '../crypto/canonicalDigest.js';
import type { ApprovalRequestConflictFieldV1 } from '../actions/actionExecutionResult.js';
import { ACTION_ID_FAMILIES_V1 } from '../actions/actionIds.js';
import { deriveAccountScopedArtifactIdV1, derivePrivateArtifactSourceIdV1, resolveAccountScopedArtifactIdV1, type ArtifactIdScopeV1 } from '../artifacts/idScope.js';
import { encodeExternalActionResolvedTargetV1 } from '../actions/externalActionExecutionAuthorization.js';
import { sameStrictJsonValue } from '../json/strictJsonValue.js';
import { MANAGED_POWER_SET_ACTION_ID_V1 } from '../machines/managed/actionIdsV1.js';
import { ManagedPowerInputV1Schema } from '../machines/managed/actionsV1.js';
import { approvalArtifactBodyMatchesHeaderV1, buildApprovalRequestArtifactHeaderV1, buildTargetActionApprovalArtifactHeaderV1, readApprovalArtifactHeaderTargetV1, type ApprovalArtifactHeaderCandidateV1, type ApprovalArtifactHeaderV1 } from './approvalArtifactHeaderV1.js';
import { ApprovalRequestSchema, isHistoricalPublishApprovalRequestV2, type ApprovalRequest, type CurrentApprovalRequest, type ApprovalRequestV2, type StoredApprovalRequestV2 } from './approvalRequestV1.js';
import { settleApprovalRequestReplayInputs } from './approvalRequestTransition.js';
import { TargetActionApprovalRequestV1Schema, type TargetActionApprovalRequestV1 } from './targetActionApprovalRequestV1.js';
import { targetActionApprovalSubjectsEqual, settleTargetActionApprovalReplayInputs } from './targetActionApprovalRequestTransition.js';

import { ApprovalRequestConflict, ApprovalRequestInvalid } from './creationErrors.js';

export { ApprovalRequestConflict, ApprovalRequestInvalid } from './creationErrors.js';

type StoredArtifact = Readonly<{ header: Readonly<Record<string, unknown>>; body: unknown; access?: string }>;
type CreationRequest = CurrentApprovalRequest | TargetActionApprovalRequestV1;
type CapturedRequest = ApprovalRequestV2 | TargetActionApprovalRequestV1;

/** An existing private Approval identified by the requesting composition. */
export async function readApprovalRequestContinuationV1(input: Readonly<{
  accountId: string;
  sourceId: string;
  actionId: string;
  read: (artifactId: string) => Promise<StoredArtifact | null>;
}>): Promise<{ sourceId: string; artifactId: string; request: StoredApprovalRequestV2 | null }> {
  const artifactId = deriveAccountScopedArtifactIdV1(input.accountId, input.sourceId);
  const artifact = await readExisting(input.read, artifactId);
  if (!artifact) return { sourceId: input.sourceId, artifactId, request: null };
  const body = typeof artifact.body === 'string' ? approvalArtifactBodyMatchesHeaderV1(artifact.header, artifact.body) : null;
  if (artifact.access !== 'owner' || body?.family !== 'built_in' || body.request.v !== 2
      || body.request.actionId !== input.actionId || body.request.executionOriginV1.accountId !== input.accountId
      || body.request.executionOriginV1.requestId !== input.sourceId) {
    throw new ApprovalRequestConflict();
  }
  return { sourceId: input.sourceId, artifactId, request: body.request };
}

function isTargetActionRequest(request: ApprovalRequest | TargetActionApprovalRequestV1): request is TargetActionApprovalRequestV1 {
  return 'kind' in request && request.kind === 'plugin_target_action';
}

function requestIdentity(request: CreationRequest): CapturedRequest | null {
  if (!isTargetActionRequest(request)) return request.v === 2 ? request : null;
  return request.executionOriginV1 ? request : null;
}

/** Identity of the installed policy's Ask, independent of the Sends that observe it. */
export function deriveManagedStartApprovalRequestIdV1(input: Readonly<{
  homeId: string; managedId: string; expectedRevision: number;
}>): string {
  return computeCanonicalDomainSeparatedHexDigest('happier.managed-machine.start-approval.v1',
    [input.homeId, input.managedId, String(input.expectedRevision)]);
}

function isManagedStartPolicyRequest(request: CreationRequest): boolean {
  if (isTargetActionRequest(request) || request.v !== 2 || request.actionId !== MANAGED_POWER_SET_ACTION_ID_V1
    || request.approval?.flow !== 'blocking') return false;
  const origin = request.executionOriginV1;
  if (origin.authority !== 'account_automation' || origin.caller.kind !== 'host'
    || origin.externalActionExecutionAuthorization || request.requesterConfirmation) return false;
  const input = ManagedPowerInputV1Schema.safeParse(request.actionArgs);
  return input.success && input.data.when === 'now' && (input.data.intent === 'start' || input.data.intent === 'resume')
    && origin.requestId === deriveManagedStartApprovalRequestIdV1(input.data);
}

/** The next Ask, if a fresh Start attempt can follow this recorded refusal. */
export function readManagedStartApprovalSuccessorSourceIdV1(artifactId: string,
  request: Pick<ApprovalRequestV2, 'status' | 'execution'>): string | null {
  return request.status === 'rejected' || request.status === 'canceled'
    || (request.status === 'failed' && request.execution?.effectAttempted === false)
    ? derivePrivateArtifactSourceIdV1(`managed-start-after:${artifactId}`, null) : null;
}

type PluginPublicationApprovalSubject = Readonly<{
  home: string; accountId: string; machineId: string; pluginId: string; contributionLocalId: string;
  actionId: RetainedPluginObligationActionId; localId: string; requestInputDigest: ApprovalRequestV2['requestInputDigest'];
}>;
/** Actions whose plugin caller retries one input-carried obligation (see `readRetainedPluginObligationKey`). */
export const RETAINED_PLUGIN_OBLIGATION_ACTION_IDS = ['discussion.post', 'discussion.reply', 'automation.event.admit'] as const;
type RetainedPluginObligationActionId = typeof RETAINED_PLUGIN_OBLIGATION_ACTION_IDS[number];
function isRetainedPluginObligationActionId(actionId: string): actionId is RetainedPluginObligationActionId {
  return (RETAINED_PLUGIN_OBLIGATION_ACTION_IDS as readonly string[]).includes(actionId);
}

/**
 * The input-carried obligation key of an Action whose plugin caller retries
 * one obligation: a Discussion publication's `localId`, or an Event
 * occurrence (its event and occurrence id). Every other input still binds
 * through the request input digest.
 */
function readRetainedPluginObligationKey(actionId: string, input: unknown): string | null {
  if (!input || typeof input !== 'object') return null;
  if (actionId === 'discussion.post' || actionId === 'discussion.reply') {
    // Attachment paths belong to this attempt's temporary files, not the retained obligation.
    if ('attachmentSources' in input && Array.isArray(input.attachmentSources) && input.attachmentSources.length > 0) return null;
    const localId = 'localId' in input ? input.localId : undefined;
    return typeof localId === 'string' && localId.trim() ? localId : null;
  }
  if (actionId !== 'automation.event.admit') return null;
  const eventRef = 'eventRef' in input ? input.eventRef : undefined;
  const occurrenceId = 'occurrenceId' in input ? input.occurrenceId : undefined;
  if (!eventRef || typeof eventRef !== 'object' || typeof occurrenceId !== 'string' || !occurrenceId) return null;
  const pluginId = 'pluginId' in eventRef ? eventRef.pluginId : undefined;
  const localId = 'localId' in eventRef ? eventRef.localId : undefined;
  return typeof pluginId === 'string' && typeof localId === 'string'
    ? JSON.stringify(['event_occurrence', pluginId, localId, occurrenceId]) : null;
}

/** A retained plugin obligation belongs to its input key, not its executable generation or attempt. */
export function readPluginPublicationApprovalSubject(request: ApprovalRequest | TargetActionApprovalRequestV1): PluginPublicationApprovalSubject | null {
  if (isTargetActionRequest(request) || request.v !== 2 || request.approval?.flow !== 'blocking') return null;
  return readRetainedPluginObligationSubject(request);
}

function readRetainedPluginObligationSubject(request: Pick<Extract<ApprovalRequest, { v: 2 }>,
  'actionId' | 'executionOriginV1' | 'actionArgs' | 'requestInputDigest' | 'settledReceiptV1'>): PluginPublicationApprovalSubject | null {
  const actionId = request.actionId;
  if (!isRetainedPluginObligationActionId(actionId)) return null;
  const origin = request.executionOriginV1;
  if (origin.surface !== 'plugin' || origin.authority !== 'account_automation' || origin.caller.kind !== 'plugin'
    || !origin.accountId || !origin.machineId || !origin.caller.contributionLocalId
    || origin.externalActionExecutionAuthorization || origin.discussionReplyReturn) return null;
  const localId = request.settledReceiptV1
    ? request.settledReceiptV1.pluginObligationKey ?? null
    : readRetainedPluginObligationKey(actionId, request.actionArgs);
  if (localId === null) return null;
  return { home: origin.serverIdentityId ?? origin.serverId, accountId: origin.accountId, machineId: origin.machineId,
    pluginId: origin.caller.pluginId, contributionLocalId: origin.caller.contributionLocalId,
    actionId, localId, requestInputDigest: request.requestInputDigest };
}

/** Identity contains no Action operands, titles, or credential material. */
function deriveApprovalRequestSourceId(request: CapturedRequest, accountId?: string | null): string {
  const origin = request.executionOriginV1;
  if (!origin) throw new ApprovalRequestInvalid([{ code: 'custom', path: ['executionOriginV1'], message: 'Approval request identity requires its execution origin' }]);
  return deriveApprovalRequestSourceIdForSubject(request, origin, readPluginPublicationApprovalSubject(request), accountId);
}

function deriveApprovalRequestSourceIdForSubject(request: CapturedRequest, origin: NonNullable<CapturedRequest['executionOriginV1']>,
  publication: PluginPublicationApprovalSubject | null, accountId?: string | null): string {
  const binding = origin.externalActionExecutionAuthorization?.binding;
  // Home addresses the root's Ask by its admitted target. The origin still
  // carries the resolved effect target, which can be a Session on that Machine.
  const target = !publication && binding?.actionId === origin.actionId && binding.requestId === origin.requestId
    ? binding.target
    : origin.target ?? (origin.machineId ? { kind: 'machine' as const, machineId: origin.machineId }
      : origin.sessionId ? { kind: 'session' as const, sessionId: origin.sessionId } : null);
  return deriveApprovalRequestSourceIdFromIdentityV1({ homeId: origin.serverIdentityId ?? origin.serverId,
    accountId: accountId ?? origin.accountId ?? '',
    requesterId: request.requesterConfirmation?.requesterAccountId ?? origin.principalId ?? origin.accountId ?? '',
    requestId: publication ? JSON.stringify(['plugin_publication', publication.pluginId, publication.contributionLocalId, publication.localId, publication.requestInputDigest]) : origin.requestId,
    // The invocation that awaits this Ask names it: a contributed target Ask
    // belongs to its `action.invoke` origin, as Home's Ask purpose and the
    // original-Account observer derive it. Children carry derived request ids.
    actionId: origin.actionId,
    target });
}

/** Home and the Artifact creation owner share the same non-content identity. */
export function deriveApprovalRequestSourceIdFromIdentityV1(input: Readonly<{
  homeId: string; accountId: string; requesterId: string; requestId: string; actionId: string;
  target: Parameters<typeof encodeExternalActionResolvedTargetV1>[0] | null;
}>): string {
  const digest = computeCanonicalDomainSeparatedHexDigest('happier.approval.request-identity.v1', [
    input.homeId, input.accountId, input.requesterId, input.requestId, input.actionId,
    input.target ? encodeExternalActionResolvedTargetV1(input.target) : '',
  ]);
  return `${digest.slice(0, 8)}-${digest.slice(8, 12)}-5${digest.slice(13, 16)}-a${digest.slice(17, 20)}-${digest.slice(20, 32)}`;
}

export function deriveApprovalRequestArtifactId(request: CapturedRequest, accountId?: string | null): string {
  return deriveAccountScopedArtifactIdV1(accountId ?? request.executionOriginV1?.accountId ?? '',
    deriveApprovalRequestSourceId(request, accountId));
}

/**
 * Match a first-party Ask in an already admitted private Account inventory.
 * The header supplies Home and placement; the caller owns the expected request ID.
 */
export function matchesOwnApprovalRequestArtifactIdV1(
  artifactId: string, header: ApprovalArtifactHeaderCandidateV1, accountId: string, requestId: string,
): boolean {
  const homeId = header.serverIdentityId ?? header.serverId;
  const { actionId, machineId } = header;
  if (typeof homeId !== 'string' || typeof actionId !== 'string') return false;
  const target = readApprovalArtifactHeaderTargetV1(header);
  if (!target) return false;
  const matches = (candidate: typeof target) => artifactId === deriveAccountScopedArtifactIdV1(accountId,
    deriveApprovalRequestSourceIdFromIdentityV1({ homeId, accountId, requesterId: accountId, requestId, actionId, target: candidate }));
  // Without an explicit origin target, creation prefers the Machine while the
  // observation header prefers the requesting Session. The ID disambiguates.
  return matches(target) || (target.kind === 'session' && typeof machineId === 'string' && machineId.length > 0
    && matches({ kind: 'machine', machineId }));
}

function originSubject(executionOrigin: ApprovalRequestV2['executionOriginV1']) {
  // Home admits a repeated request with a new token, and this computer signs that token: neither says what was asked.
  const { serverId, serverIdentityId, externalActionExecutionAuthorization, externalActionInputSignature: _signature, ...origin } = executionOrigin;
  return { ...origin, home: serverIdentityId ?? serverId,
    ...(externalActionExecutionAuthorization ? { authorization: externalActionExecutionAuthorization.binding } : {}) };
}

export function isDeferredSessionBrowserApproval(request: StoredApprovalRequestV2): boolean {
  if (isHistoricalPublishApprovalRequestV2(request)) return false;
  const origin = request.executionOriginV1;
  if (request.approval?.flow !== 'deferred' || origin.authority !== 'account_automation'
    || origin.caller.kind !== 'session' || origin.credentialId || request.requesterConfirmation
    || request.requestInputDigest === undefined
    || !ACTION_ID_FAMILIES_V1.browser_automation.some(id => id === request.actionId)) return false;
  const binding = origin.externalActionExecutionAuthorization?.binding;
  // Only an admitted root from an identified Session requester may span messages.
  return !binding || (binding.actionId === origin.actionId && binding.requestId === origin.requestId
    && origin.sessionInputSource != null && !origin.sessionInputSource.discussionAddressing
    && binding.sessionActionOrigin?.actionRequestAttributionV1?.requester != null);
}

function browserRequesterSubject(attribution: NonNullable<ApprovalRequestV2['executionOriginV1']['actionRequestAttributionV1']>) {
  const { requestRef: _message, origin, ...requester } = attribution;
  return { ...requester, origin: origin?.kind === 'session' ? { kind: origin.kind, session: origin.session } : origin };
}

function creationOriginSubject(request: ApprovalRequestV2, repeatedBrowserRequest: boolean) {
  const origin = originSubject(request.executionOriginV1);
  if (repeatedBrowserRequest && origin.sessionInputSource && !origin.sessionInputSource.discussionAddressing) {
    // The creation binding uses the admitted input digest and stable authority.
    // The original envelope and proof stay on the first approval for execution.
    const { originalActionEnvelope: _envelope, authorization, actionRequestAttributionV1, ...subject } = origin;
    const { sourceTurnId: _turn, sourceInputId: _input, ...sessionInputSource } = origin.sessionInputSource;
    const browserSubject = { ...subject, sessionInputSource,
      ...(actionRequestAttributionV1 ? { actionRequestAttributionV1: browserRequesterSubject(actionRequestAttributionV1) } : {}) };
    if (!authorization?.sessionActionOrigin) return authorization ? { ...browserSubject, authorization } : browserSubject;
    const { requestEnvelopeDigest: _envelopeDigest, sessionActionOrigin, ...binding } = authorization;
    const { sourceTurnId: _signedTurn, sourceInputId: _signedInput, actionRequestAttributionV1: signedRequester, ...session } = sessionActionOrigin;
    return { ...browserSubject, authorization: { ...binding, sessionActionOrigin: { ...session,
      ...(signedRequester ? { actionRequestAttributionV1: browserRequesterSubject(signedRequester) } : {}),
    } } };
  }
  const publication = readPluginPublicationApprovalSubject(request);
  if (!publication || origin.caller.kind !== 'plugin') return origin;
  const { sourceCustody: _sourceCustody, ...caller } = origin.caller;
  // Creation alone may transfer live custody. The stored origin and the later
  // decision remain untouched; every other captured fact still compares exactly.
  return { ...origin, requestId: publication.localId, caller };
}

/** Domain draft/install identity cannot substitute a captured request's operands. */
export function assertApprovalRequestCreationBinding(request: ApprovalRequestV2, proposed: ApprovalRequestV2): void {
  // A terminal receipt no longer retains replay-only operands or its original
  // envelope. Compare the proposal through the same canonical settlement owner.
  const pending = request.status === 'open' || request.status === 'approved' || request.status === 'executing';
  const subject = pending ? proposed : settleApprovalRequestReplayInputs(proposed);
  if (subject.v !== 2) throw new ApprovalRequestConflict(['v']);
  // Report only field names: captured operands, origin proofs and credentials stay private.
  const mismatches: ApprovalRequestConflictFieldV1[] = [];
  if (request.actionId !== proposed.actionId) mismatches.push('actionId');
  const expectedDigest = request.requestInputDigest === undefined ? proposed.requestInputDigest : subject.requestInputDigest;
  if (request.requestInputDigest !== expectedDigest) mismatches.push('requestInputDigest');
  if (request.deciderRequirement !== proposed.deciderRequirement) mismatches.push('deciderRequirement');
  const sameArgs = (args: unknown) => sameStrictJsonValue(request.actionArgs, args, { omitUndefinedObjectMembers: true });
  // The admitted input digest identifies the Browser request. Its first Ask owns the captured page review.
  const repeatedBrowserRequest = isDeferredSessionBrowserApproval(request) && isDeferredSessionBrowserApproval(proposed);
  if (!repeatedBrowserRequest && !sameArgs(subject.actionArgs) && (pending || !sameArgs(proposed.actionArgs)))
    mismatches.push('actionArgs');
  if (!sameStrictJsonValue(creationOriginSubject(request, repeatedBrowserRequest), creationOriginSubject(subject, repeatedBrowserRequest)))
    mismatches.push('executionOriginV1');
  if (!sameStrictJsonValue(request.requesterConfirmation ?? null, proposed.requesterConfirmation ?? null))
    mismatches.push('requesterConfirmation');
  if (!sameStrictJsonValue(request.createdBy, proposed.createdBy)) mismatches.push('createdBy');
  if (mismatches.length > 0) throw new ApprovalRequestConflict(mismatches);
}

function rejoin(stored: StoredArtifact | null, proposed: CreationRequest): CreationRequest {
  const parsed = stored && typeof stored.body === 'string'
    ? approvalArtifactBodyMatchesHeaderV1(stored.header, stored.body) : null;
  if (!parsed || stored?.access !== 'owner') throw new ApprovalRequestInvalid([{ code: 'custom', path: [],
    message: 'Approval creation requires a readable owned Artifact with a matching body and header' }]);
  if (isTargetActionRequest(proposed)) {
    const existing = parsed.family === 'target_action' ? parsed.request : null;
    if (!existing?.executionOriginV1 || !proposed.executionOriginV1) throw new ApprovalRequestConflict();
    const receipt = settleTargetActionApprovalReplayInputs(existing);
    const subject = settleTargetActionApprovalReplayInputs(proposed, existing.status);
    // Settlement preserves each origin's binding, erasing only its original envelope.
    if (!sameStrictJsonValue(originSubject(receipt.executionOriginV1!), originSubject(subject.executionOriginV1!))
      || !targetActionApprovalSubjectsEqual(receipt, { ...subject,
        createdAtMs: existing.createdAtMs, summary: existing.summary, detail: existing.detail,
        inputFields: existing.inputFields,
        // Profile aliases are routing hints, not a second Home identity.
        ...(existing.replayPlacement && proposed.replayPlacement
          && existing.executionOriginV1.serverIdentityId
          && existing.executionOriginV1.serverIdentityId === proposed.executionOriginV1.serverIdentityId
          ? { replayPlacement: { ...proposed.replayPlacement, serverId: existing.replayPlacement.serverId } } : {}),
        executionOriginV1: receipt.executionOriginV1 })) throw new ApprovalRequestConflict();
    return existing;
  }
  const request = parsed?.family === 'built_in' && parsed.request.v === 2
    && !isHistoricalPublishApprovalRequestV2(parsed.request) ? parsed.request : null;
  if (!request || proposed.v !== 2) throw new ApprovalRequestConflict();
  assertApprovalRequestCreationBinding(request, proposed);
  return request;
}

async function readExisting(read: (artifactId: string) => Promise<StoredArtifact | null>, artifactId: string) {
  try { return await read(artifactId); }
  catch (error) {
    if (error && typeof error === 'object') {
      const details = Reflect.get(error, 'details');
      const status = Reflect.get(error, 'status') ?? (details && typeof details === 'object' ? Reflect.get(details, 'httpStatus') : undefined);
      const code = Reflect.get(error, 'code') ?? Reflect.get(error, 'errorCode');
      // Some Artifact transports expose the typed HTTP miss rather than null.
      // This applies only to the exact existence read, never to creation errors.
      if (code === 'not_found' && status === 404) return null;
    }
    throw error;
  }
}

/**
 * One creation owner for UI and CLI. The private Artifact's existing exact-id
 * create is the atomic winner; its opened stored bytes bind every rejoin.
 * There is no inventory scan or process-local deduplication state.
 */
type CreationInput<Request extends ApprovalRequest | TargetActionApprovalRequestV1> = Readonly<{
  request: Request;
  accountId?: string | null;
  serverId?: string | null;
  continuationSourceId?: string;
  newId: () => string;
  prepareNewRequest?: (artifactId: string) => Promise<Request & CreationRequest>;
  read: (artifactId: string) => Promise<StoredArtifact | null>;
  readMany?: (artifactIds: readonly string[]) => Promise<readonly PromiseSettledResult<StoredArtifact | null>[]>;
  create: (artifactId: string, header: ApprovalArtifactHeaderV1, body: string, idScope?: ArtifactIdScopeV1) => Promise<StoredArtifact | void>;
}>;

export function createApprovalRequestArtifact(input: CreationInput<ApprovalRequest>): Promise<Readonly<{ artifactId: string; request: CurrentApprovalRequest }>>;
export function createApprovalRequestArtifact(input: CreationInput<TargetActionApprovalRequestV1>): Promise<Readonly<{ artifactId: string; request: TargetActionApprovalRequestV1 }>>;
export async function createApprovalRequestArtifact(input: CreationInput<ApprovalRequest | TargetActionApprovalRequestV1>): Promise<Readonly<{ artifactId: string; request: CreationRequest }>> {
  const parsed = isTargetActionRequest(input.request)
    ? TargetActionApprovalRequestV1Schema.safeParse(input.request)
    : ApprovalRequestSchema.safeParse(input.request);
  if (!parsed.success) throw new ApprovalRequestInvalid(parsed.error.issues);
  const request = parsed.data;
  const identity = requestIdentity(request);
  const accountId = input.accountId ?? identity?.executionOriginV1?.accountId ?? '';
  const continuationSourceId = input.continuationSourceId;
  if (continuationSourceId && (isTargetActionRequest(request) || request.v !== 2
      || request.executionOriginV1.requestId !== continuationSourceId || request.executionOriginV1.accountId !== accountId)) {
    throw new ApprovalRequestConflict();
  }
  const identityReads = {
    read: (artifactId: string) => readExisting(input.read, artifactId),
    readMany: input.readMany,
  };
  const continuationArtifactId = continuationSourceId ? deriveAccountScopedArtifactIdV1(accountId, continuationSourceId) : undefined;
  let resolved = continuationArtifactId && continuationSourceId ? {
    artifactId: continuationArtifactId, idScope: { v: 1 as const, sourceId: continuationSourceId },
    artifact: await identityReads.read(continuationArtifactId),
  } : identity ? await resolveAccountScopedArtifactIdV1({
    accountId, sourceId: deriveApprovalRequestSourceId(identity, input.accountId), ...identityReads,
  }) : { artifactId: input.newId(), idScope: undefined, artifact: null };
  const managedStart = isManagedStartPolicyRequest(request);
  while (resolved.artifact) {
    const existing = rejoin(resolved.artifact, request);
    // A fresh attempt after refusal can ask again. A Send already waiting
    // on the same attempt consumes that refusal from the captured record.
    const sourceId = managedStart && !isTargetActionRequest(existing) && existing.v === 2
      && existing.updatedAtMs < request.createdAtMs
      ? readManagedStartApprovalSuccessorSourceIdV1(resolved.artifactId, existing) : null;
    if (!sourceId) {
      return { artifactId: resolved.artifactId, request: existing };
    }
    resolved = await resolveAccountScopedArtifactIdV1({ accountId, sourceId, ...identityReads });
  }
  const { artifactId, idScope } = resolved;
  const newRequest = await input.prepareNewRequest?.(artifactId) ?? request;
  let created: StoredArtifact | void = undefined;
  try {
    const header = isTargetActionRequest(newRequest) ? buildTargetActionApprovalArtifactHeaderV1(newRequest)
      : buildApprovalRequestArtifactHeaderV1(newRequest, { legacyServerId: input.serverId });
    created = await input.create(artifactId, header, JSON.stringify(newRequest), idScope);
  } catch (error) {
    // A competing exact-id create can win between the read and the write.
    // Reconcile that one winner; never retry creation or overwrite its body.
    if (!identity || !error || typeof error !== 'object' || !('code' in error) || error.code !== 'conflict') throw error;
  }
  // Home may return its incumbent row with HTTP 200. Reading its authoritative
  // content is required even when create succeeded, especially with fresh E2EE keys.
  return { artifactId, request: identity ? rejoin(created ?? await readExisting(input.read, artifactId), request) : newRequest };
}

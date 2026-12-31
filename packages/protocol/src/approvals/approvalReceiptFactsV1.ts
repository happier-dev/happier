import { z } from '../zodRuntimePolicy.js';
import { lazyZodSchema } from '../lazyZodSchema.js';
import { computeCanonicalDomainSeparatedDigest } from '../crypto/canonicalDigest.js';
import { createCanonicalJsonSigningInput } from '../crypto/canonicalJson.js';
import { projectNativeJsonValueForTransport } from '../json/strictJsonValue.js';
import { FILE_EDITOR_RESOLUTIONS } from '../actions/scopeActionIdsV1.js';
import { SessionBoardUpsertReceiptBindingV1Schema } from '../sessions/board/actions.js';
import { StorageItemRefV1Schema } from '../storage/storageV1.js';
import type { ApprovalRequestV2 } from './approvalRequestV1.js';
import type { PluginChangePendingReviewResult } from '../marketplace/internal.js';

export const ApprovalReceiptDigestV1Schema = lazyZodSchema(() => z.string().check(z.regex(/^[A-Za-z0-9_-]{43}$/u)));
const id = () => z.string().check(z.minLength(1));

/** Private facts with readers after settlement. None grant execution authority. */
export const ApprovalReceiptFactsV1Schema = lazyZodSchema(() => z.strictObject({
  subjectKey: z.optional(id()),
  acquisitionKey: z.optional(id()),
  environmentId: z.optional(id()),
  personSelectsEnvironmentSecret: z.optional(z.literal(true)),
  discussionId: z.optional(id()),
  discussionReply: z.optional(z.strictObject({ localId: id(), messageId: id() })),
  /** The Home of an approved computer that starts an Agent; its asking Session follows that start. */
  managedAgentStartHomeId: z.optional(id()),
  /** Which terminal an approved open or restart was for. Its pane compares; the command and folder are not kept.
   *  Keep it in the body: a Home that reads the header could guess a folder from it. */
  terminalMemberDigest: z.optional(ApprovalReceiptDigestV1Schema),
  /** Which Service was started, to explain a failed start. How it is started is not kept. */
  serviceStart: z.optional(z.strictObject({ machineId: id(), targetId: id(), name: z.optional(id()) })),
  /** Which open file was saved or settled, and whose text won. The edits themselves are not kept. */
  fileEdit: z.optional(z.strictObject({ path: id(), resolution: z.optional(z.enum(FILE_EDITOR_RESOLUTIONS)) })),
  pluginObligationKey: z.optional(id()),
  pluginInstall: z.optional(z.strictObject({
    pendingChangeId: id(),
    reviewDigest: ApprovalReceiptDigestV1Schema,
    developmentIdentityDigest: z.optional(ApprovalReceiptDigestV1Schema),
  })),
  storageRetryRefs: z.optional(z.array(StorageItemRefV1Schema)),
  boardUpsert: z.optional(SessionBoardUpsertReceiptBindingV1Schema),
}));
export type ApprovalReceiptFactsV1 = z.infer<typeof ApprovalReceiptFactsV1Schema>;

export function readApprovalDeploymentEnvironmentIdV1(
  request: Readonly<{ actionArgs?: unknown; settledReceiptV1?: Pick<ApprovalReceiptFactsV1, 'environmentId'> }>,
): string | undefined {
  if (request.settledReceiptV1) return request.settledReceiptV1.environmentId;
  const input = request.actionArgs;
  return input && typeof input === 'object' && 'environmentId' in input && typeof input.environmentId === 'string'
    ? input.environmentId : undefined;
}

/** Match JSON values without retaining their original text or object. */
export function digestApprovalReceiptValueV1(domain: string, value: unknown): string {
  return computeCanonicalDomainSeparatedDigest(domain, [
    createCanonicalJsonSigningInput(projectNativeJsonValueForTransport(value)),
  ]);
}

/** A pane may return at another size, and the Home is bound by the request's origin. */
export function digestMachineTerminalMemberV1(input: Readonly<Record<string, unknown>>): string {
  const { cols: _cols, rows: _rows, serverId: _serverId, ...member } = input;
  return digestApprovalReceiptValueV1('happier.approval.machine-terminal-member.v1', member);
}

export function digestApprovalTranscriptToolInputV1(input: unknown): string | undefined {
  if (input === undefined) return undefined;
  try {
    return digestApprovalReceiptValueV1('happier.approval.transcript-tool-input.v1', input);
  } catch {
    return undefined;
  }
}

type PluginInstallIntent = Omit<Extract<PluginChangePendingReviewResult, { reviewKind: 'installation' }>, 'pendingChangeId'>;
type PluginInstallOrigin = Pick<ApprovalRequestV2['executionOriginV1'], 'machineId' | 'serverIdentityId'>;

/** The current and older development-install source IDs use the same identity projection. */
export function developmentPluginInstallApprovalIdentityV1(
  pending: PluginInstallIntent, origin: PluginInstallOrigin, observationFreshness: 'stale' | 'current' = 'stale',
): string | null {
  const { review, reason, currentVersion, authorityExpansion } = pending;
  if (review.updateChannel.kind !== 'path' || !review.updateChannel.development || !origin.machineId || !origin.serverIdentityId) return null;
  const observation = review.daemonRights?.observation;
  if (observationFreshness === 'current' && !observation) return null;
  // Sample time and transport freshness do not change the observed rights.
  const rights = observation ? {
    freshness: observationFreshness,
    observation: { ...observation, observedAt: undefined },
  } : review.daemonRights;
  return createCanonicalJsonSigningInput(projectNativeJsonValueForTransport([
    'happier:development-install-approval:v1', origin.serverIdentityId, origin.machineId,
    reason, currentVersion, authorityExpansion, { ...review, daemonRights: rights },
  ]));
}

export function digestPluginInstallApprovalReviewV1(value: PluginChangePendingReviewResult): string {
  return digestApprovalReceiptValueV1('happier.approval.plugin-install-review.v1', value);
}

export function digestPluginInstallDevelopmentIdentityV1(value: string): string {
  return digestApprovalReceiptValueV1('happier.approval.plugin-install-development-identity.v1', value);
}

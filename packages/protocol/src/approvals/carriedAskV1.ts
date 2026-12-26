import { ActionIdSchema, type ActionId } from '../actions/actionIds.js';
import type { ActionExecutorContext } from '../actions/executor/types.js';
import type { ArtifactBodyV1 } from '../artifacts/artifactBinaryV1.js';
import { encodeBase64 } from '../crypto/base64.js';
import { approvalArtifactBodyMatchesHeaderV1, type ApprovalArtifactHeaderCandidateV1 } from './approvalArtifactHeaderV1.js';
import { projectTargetActionApprovalInvocationV1, savedDataAskDigestV1 } from './targetActionApprovalRequestV1.js';
import { computeOpenedTargetActionAskBodyDigestV1, type OpenedTargetActionAskV1 } from './openedTargetActionAskV1.js';

/** One encrypted Ask as Home stores it, opened with its own content key. */
export type OpenedAskArtifactV1 = Readonly<{
  header: ApprovalArtifactHeaderCandidateV1;
  body: ArtifactBodyV1 | null | undefined;
  dataKey: Uint8Array;
  dataEncryptionKey: string;
  headerVersion: number;
  bodyVersion: number;
  storedBody: string;
}>;

export type CarriedAskV1 = Readonly<{
  openedAsk: OpenedTargetActionAskV1;
  approvedAsk?: Readonly<{ artifactId: string; actionId: ActionId; surface: NonNullable<ActionExecutorContext['surface']>;
    needsSessionAgentSpawnPolicy?: true }>;
  /** What an approval runs. It stays on this device, which reads from it what that Machine needs beside the decision. */
  approvedAction?: Readonly<{ actionId: string; input: unknown; askedBy: Readonly<Pick<ActionExecutorContext, 'actionCaller' | 'surface' | 'authority'>> }>;
}>;

/**
 * What an encrypted Account sends along when it decides its own Ask on another person's Machine, from the App or
 * its CLI: the key of this one Ask, so that Machine can open it without the Account's root material. An approval
 * also names the Ask's Action, so the decision from this person's Settings goes along. Null for an Ask that this
 * Account didn't request: nothing of it is carried.
 */
export function projectCarriedAskV1(args: Readonly<{
  accountId: string; artifactId: string; decision: string; opened: OpenedAskArtifactV1;
  expectedTargetAskDigest?: string;
}>): CarriedAskV1 | null {
  const { opened } = args;
  const parsed = approvalArtifactBodyMatchesHeaderV1(opened.header, opened.body);
  // A built-in Action's Ask (v2) and a plugin's target Action Ask both record who requested them.
  const origin = parsed?.family === 'target_action' ? parsed.request.executionOriginV1
    : parsed?.family === 'built_in' && parsed.request.v === 2 ? parsed.request.executionOriginV1 : undefined;
  if (!parsed || !origin || origin.accountId !== args.accountId) return null;
  if (args.expectedTargetAskDigest && (parsed.family !== 'target_action'
      || savedDataAskDigestV1(args.artifactId, parsed.request) !== args.expectedTargetAskDigest)) return null;
  // A saved Ask can name a retired Action, which has no setting to send.
  const needsSessionAgentSpawnPolicy = parsed.family === 'target_action' && parsed.request.askedForSavedData === true
    && origin.caller.kind === 'session' && origin.sessionAgentSpawnPolicyV1 !== undefined;
  const approvedAction = args.decision !== 'approve' ? null
    : parsed.family === 'built_in' ? parsed.request : projectTargetActionApprovalInvocationV1(parsed.request);
  const action = approvedAction && (parsed.family === 'built_in' || needsSessionAgentSpawnPolicy)
    ? ActionIdSchema.safeParse(approvedAction.actionId) : null;
  return {
    openedAsk: { dataKey: encodeBase64(opened.dataKey), dataEncryptionKey: opened.dataEncryptionKey,
      headerVersion: opened.headerVersion, bodyVersion: opened.bodyVersion,
      bodySha256: computeOpenedTargetActionAskBodyDigestV1(opened.storedBody) },
    ...(action?.success ? { approvedAsk: { artifactId: args.artifactId,
      actionId: action.data,
      // The approved Action runs again as whoever asked, so that surface's setting decides.
      surface: origin.caller.kind === 'session' ? 'agent' as const : origin.surface,
      ...(needsSessionAgentSpawnPolicy ? { needsSessionAgentSpawnPolicy: true as const } : {}),
    } } : {}),
    ...(approvedAction ? { approvedAction: { actionId: approvedAction.actionId, input: approvedAction.actionArgs,
      askedBy: { actionCaller: origin.caller, surface: origin.surface, authority: origin.authority } } } : {}),
  };
}

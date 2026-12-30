import { randomBytes } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { z } from 'zod/mini';
import type { SocketRpcContent } from '@happier-dev/sync-client';
import { WorkspaceSyncSourceWriterTargetRoutingV1Schema, WorkspaceSyncSourceRoutingV1Schema,
  WorkspaceSyncTargetRoutingV1Schema, type WorkspaceSyncTargetRoutingV1,
  WorkspaceSyncSeedRoutingV1Schema, type WorkspaceSyncSeedRoutingV1,
  type WorkspaceSyncSourceWriterTargetRoutingV1, type WorkspaceSyncSourceRoutingV1 } from '@happier-dev/protocol/socketRpc';
import { SocketRpcWorkflowProjectFilesCopyAdmissionV1Schema, type SocketRpcWorkflowProjectFilesCopyAdmissionV1 } from '@happier-dev/protocol/socketRpc';
import { DeploymentChildExecutionProofV1Schema, type DeploymentChildExecutionProofV1 } from '@happier-dev/protocol/deployments/deploymentChildExecutionProofV1';
import { DeploymentChildRoutingV1Schema, type DeploymentChildRoutingV1 } from '@happier-dev/protocol/deployments/deploymentChildRoutingV1';
import type { MachineInstallationIdentityV1 } from '@happier-dev/protocol/machines/identity/installationIdentity';
import { decodeCanonicalBase64UrlFixedLength } from '@happier-dev/protocol/machines/peer/mediation/strictBase64Url';
import { openInstallationSealedValue, prepareInstallationSealer, type InstallationRecipientV1,
  type InstallationKeyPinV1 } from '@happier-dev/protocol/sessions/creation/sessionRequesterBootstrapV1';
import { decodeBase64, encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { createCanonicalJsonSigningInput } from '@happier-dev/protocol/crypto/canonicalJson';

import { decryptWithDataKeyResult, encryptWithDataKey } from '@/api/encryption';
import { withInstallationXWingIdentity } from '@/daemon/externalActions/openInstalledControllerCodec';

/** A deployment step names its signed step here, and an image copy its step and image; their computers can belong to different people too. */
type InstalledWorkspaceRouting = WorkspaceSyncSourceWriterTargetRoutingV1 | WorkspaceSyncSourceRoutingV1 | WorkspaceSyncSeedRoutingV1 | WorkspaceSyncTargetRoutingV1
  | DeploymentChildExecutionProofV1 | DeploymentChildRoutingV1 | SocketRpcWorkflowProjectFilesCopyAdmissionV1;

const UTF8_ENCODER = new TextEncoder();
const REPLY_KEY_BYTES = 32;
const WORKSPACE_SYNC_REQUEST_KIND = 'workspace_sync_target_request_v1';

let cachedSchemas: ReturnType<typeof buildSchemas> | undefined;

function buildSchemas() {
  const recipient = { v: z.literal(1), machineId: z.string().check(z.minLength(1)), installationId: z.string().check(z.minLength(1)) };
  const installedRouting = z.union([WorkspaceSyncSourceWriterTargetRoutingV1Schema, WorkspaceSyncSourceRoutingV1Schema,
    WorkspaceSyncSeedRoutingV1Schema, WorkspaceSyncTargetRoutingV1Schema, DeploymentChildExecutionProofV1Schema, DeploymentChildRoutingV1Schema,
    SocketRpcWorkflowProjectFilesCopyAdmissionV1Schema]);
  return {
    requestEnvelope: z.strictObject({ ...recipient, kind: z.literal('workspace_sync_target_request_v1'), ciphertext: z.string().check(z.minLength(1)) }),
    responseEnvelope: z.strictObject({ ...recipient, kind: z.literal('workspace_sync_target_response_v1'), ciphertext: z.string().check(z.minLength(1)) }),
    requestContent: z.strictObject({ ...recipient, kind: z.literal('workspace_sync_target_request_v1'), method: z.string().check(z.minLength(1)),
      routing: installedRouting, replyKey: z.string().check(z.minLength(1)), rpc: z.unknown() }),
    responseContent: z.strictObject({ ...recipient, kind: z.literal('workspace_sync_target_response_v1'), method: z.string().check(z.minLength(1)),
      routing: installedRouting, rpc: z.unknown() }),
  };
}

function getSchemas() {
  cachedSchemas ??= buildSchemas();
  return cachedSchemas;
}

const entropy = (length: number) => new Uint8Array(randomBytes(length));

/** Only this new private carrier selects installed-key decoding; ordinary Account RPC is unchanged. */
export function isWorkspaceSyncTargetInstalledContent(value: unknown): boolean {
  if (typeof value !== 'string' || !value.includes(WORKSPACE_SYNC_REQUEST_KIND)) return false;
  try {
    const parsed: unknown = JSON.parse(value);
    return !!parsed && typeof parsed === 'object' && 'kind' in parsed && parsed.kind === WORKSPACE_SYNC_REQUEST_KIND;
  } catch { return false; }
}

function requestBoxContext(destination: Readonly<{ machineId: string; installationId: string }>, method: string): Uint8Array {
  return UTF8_ENCODER.encode(createCanonicalJsonSigningInput({ kind: WORKSPACE_SYNC_REQUEST_KIND, ...destination, method }));
}

/** One symmetric reply key per call, sent privately inside the installation box. */
export function createWorkspaceSyncTargetContent(input: Readonly<{
  destination: Readonly<{ machineId: string; installationId: string }>;
  recipient: InstallationRecipientV1;
  method: string;
  routing: InstalledWorkspaceRouting;
  executorKeyPin?: InstallationKeyPinV1 | null | undefined;
}>): SocketRpcContent {
  const { method, routing } = input;
  const { machineId, installationId } = input.destination;
  const destination = { machineId, installationId };
  const seal = prepareInstallationSealer({ ...destination, ...input.recipient, executorKeyPin: input.executorKeyPin, randomBytes: entropy });
  const replyKey = entropy(REPLY_KEY_BYTES);
  const encodedReplyKey = encodeBase64(replyKey, 'base64url');
  const context = requestBoxContext(destination, method);
  const { requestContent, responseEnvelope, responseContent } = getSchemas();
  return { mode: 'e2ee', cipher: {
    encryptRaw: async rpc => {
      const header = { v: 1, kind: WORKSPACE_SYNC_REQUEST_KIND, ...destination };
      const packet = seal(requestContent.parse({ ...header, method, routing, replyKey: encodedReplyKey, rpc }), context);
      return JSON.stringify({ ...header, ciphertext: packet.ciphertext });
    },
    decryptRaw: async ciphertext => {
      try {
        const outer = responseEnvelope.parse(JSON.parse(ciphertext));
        if (outer.machineId !== destination.machineId || outer.installationId !== destination.installationId) return null;
        const opened = decryptWithDataKeyResult(decodeBase64(outer.ciphertext, 'base64url'), replyKey);
        if (opened.status !== 'authenticated') return null;
        const inner = responseContent.parse(opened.value);
        return inner.machineId === destination.machineId && inner.installationId === destination.installationId
          && inner.method === method && isDeepStrictEqual(inner.routing, routing) ? inner.rpc : null;
      } catch { return null; }
    },
  } };
}

/** Keep the initial open for dispatch and bind each continuation to the same call. */
export async function openWorkspaceSyncTargetContent(input: Readonly<{
  ciphertext: string;
  installation: Pick<MachineInstallationIdentityV1, 'installationId' | 'publicKey'>;
  machineId: string;
  method: string;
  routing: InstalledWorkspaceRouting;
}>): Promise<SocketRpcContent | null> {
  const { machineId, installation, method, routing } = input;
  const destination = { machineId, installationId: installation.installationId };
  const context = requestBoxContext(destination, method);
  const { requestEnvelope, requestContent, responseContent } = getSchemas();
  const open = async (ciphertext: string) => {
    try {
      const outer = requestEnvelope.parse(JSON.parse(ciphertext));
      if (outer.machineId !== machineId || outer.installationId !== installation.installationId) return null;
      const decoded = await withInstallationXWingIdentity(installation, opener => openInstallationSealedValue(outer, context, opener));
      const inner = requestContent.parse(decoded);
      return inner.machineId === machineId && inner.installationId === installation.installationId
        && inner.method === method && isDeepStrictEqual(inner.routing, routing) ? inner : null;
    } catch { return null; }
  };
  const inner = await open(input.ciphertext);
  const replyKey = inner && decodeCanonicalBase64UrlFixedLength(inner.replyKey, REPLY_KEY_BYTES);
  if (!inner || !replyKey) return null;
  return { mode: 'e2ee', cipher: {
    decryptRaw: async ciphertext => {
      if (ciphertext === input.ciphertext) return inner.rpc;
      const continued = await open(ciphertext);
      return continued?.replyKey === inner.replyKey ? continued.rpc : null;
    },
    encryptRaw: async rpc => {
      const header = { v: 1, kind: 'workspace_sync_target_response_v1', ...destination };
      const value = responseContent.parse({ ...header, method, routing, rpc });
      return JSON.stringify({ ...header, ciphertext: encodeBase64(encryptWithDataKey(value, replyKey), 'base64url') });
    },
  } };
}

import { randomUUID } from 'node:crypto';
import nacl from 'tweetnacl';
import { z } from 'zod/mini';

import { CredentialRequestRedirectError, fetchWithCredentialRedirectRefusal } from '@happier-dev/cli-common/homeTarget';
import { createActionExecuteFailureError } from '@happier-dev/protocol/actions/actionExecutionResult';
import { classifyHomeDomainHttpMutationFailureV1 } from '@happier-dev/protocol/actions/homeDomainHttpBinding';
import { ArtifactQuotaExceededV1Schema } from '@happier-dev/protocol/artifacts/artifactActionsV1';
import { ArtifactBodyEnvelopeV1StoredSchema, type ArtifactBodyEnvelopeV1 } from '@happier-dev/protocol/artifacts/artifactBinaryV1';
import { DESIGN_PREVIEW_ARTIFACT_KIND_V1, readDesignPreviewFrozenV1 } from '@happier-dev/protocol/artifacts/artifactKindV1';
import { ACCOUNT_DIRECTORY_ME_HTTP_PATH_V1, AccountDirectoryLinkReadResponseV1Schema, AccountDirectoryMeResponseV1Schema,
  buildAccountDirectoryLinkHttpPathV1, readMatchingDirectoryRequesterSubjectV1 } from '@happier-dev/protocol/auth/accountDirectory';
import { refreshFrozenCloudDesign } from '@happier-dev/protocol/sharing/cloudDesignPreviewRefresh';
import { CLOUD_DESIGN_PREVIEW_PUBLICATIONS_PATH_V1, CloudDesignPreviewPublicationV1Schema,
  type CloudDesignPreviewDestinationV1 } from '@happier-dev/protocol/sharing/storedContentPublicShareV1';

import type { createAccountArtifactStore, ArtifactRequestAuthorizationHeaders } from '@/api/artifacts/accountArtifactStore';
import { decodeBase64, decryptWithDataKeyResult, encodeBase64, encryptWithDataKey } from '@/api/encryption';
import { openResourceDataKeyEnvelope } from '@/api/encryption/resourceDataKey';
import { sealResourceBinaryContent } from '@/api/encryption/resourceBinaryContent';
import { createCliAccountServiceSessionOwner } from '@/auth/accountService/cliAccountServiceSession';
import { renewAccountServiceCredential } from '@/auth/accountService/renewAccountServiceCredential';
import { readAccountIdFromToken } from '@/cloud/decodeJwtPayload';
import { configuration } from '@/configuration';
import { resolveAdmittedServerProfileHomeIdentityId } from '@/server/serverProfiles';
import { HomeClientCertificateUnavailableError } from '@/server/homeClientCertificateFiles';
import { createAccountServiceTransportFetch, fetchWithConfiguredHomeTransport } from '@/utils/proxy/resolveHomeTransportForUrl';
import { InvalidHomeProxyConfigurationError } from '@/utils/proxy/resolveProxyForUrl';

const httpError = z.object({ error: z.string() });

function failure(code: string, details?: z.infer<typeof ArtifactQuotaExceededV1Schema>) {
  return createActionExecuteFailureError({ ok: false, errorCode: code, error: code, ...(details ? { details } : {}) });
}

async function requestJson<T>(params: Readonly<{
  endpoint: string;
  path: string;
  token: string;
  schema: z.ZodMiniType<T>;
  signal?: AbortSignal;
  body?: unknown;
  allowNotFound?: boolean;
  fetchImpl?: typeof fetch;
}>): Promise<T | null> {
  const { endpoint, path, token, schema, signal, body, allowNotFound } = params;
  if (signal?.aborted) throw failure('approval_canceled');
  const headers = { Accept: 'application/json', Authorization: `Bearer ${token}` };
  const mutation = body !== undefined;
  const request = mutation ? { method: 'PATCH', body: JSON.stringify(body) } : {};
  let response: Response;
  let payload: unknown;
  try {
    response = await fetchWithCredentialRedirectRefusal(`${endpoint.replace(/\/+$/u, '')}${path}`, {
      headers: mutation ? { ...headers, 'Content-Type': 'application/json' } : headers,
      ...request, signal,
    }, params.fetchImpl);
    if (allowNotFound && response.status === 404) return null;
    payload = await response.json().catch((error: unknown) => {
      if (error instanceof SyntaxError) return undefined;
      throw error;
    });
  } catch (error) {
    if (error instanceof CredentialRequestRedirectError || error instanceof HomeClientCertificateUnavailableError
      || error instanceof InvalidHomeProxyConfigurationError) throw error;
    const outcome = classifyHomeDomainHttpMutationFailureV1({
      error, issued: mutation, aborted: signal?.aborted === true,
    });
    if (outcome === 'cancelled') throw failure('approval_canceled');
    throw failure(outcome === 'outcome_unknown'
      ? 'cloud_link_destination_outcome_unknown'
      : 'cloud_link_destination_unreachable');
  }
  if (!response.ok) {
    throw failure(httpError.safeParse(payload).data?.error ?? 'public_share_request_failed',
      ArtifactQuotaExceededV1Schema.safeParse(payload).data);
  }
  const parsed = schema.safeParse(payload);
  if (!parsed.success) throw failure('invalid_action_output');
  return parsed.data;
}

function createPublicationCodec(dataKey: Uint8Array) {
  function decrypt(ciphertext: string): unknown {
    const value = decryptWithDataKeyResult(decodeBase64(ciphertext), dataKey);
    return value.status === 'authenticated' ? value.value : null;
  }

  return {
    async decryptHeaderRaw(ciphertext: string) {
      const header = decrypt(ciphertext);
      if (!header || typeof header !== 'object' || Array.isArray(header)) return null;
      return header as Readonly<Record<string, unknown>>;
    },
    async decryptBody(ciphertext: string) {
      return ArtifactBodyEnvelopeV1StoredSchema.safeParse(decrypt(ciphertext)).data ?? null;
    },
    async encryptHeader(header: Readonly<Record<string, unknown>>) {
      return encodeBase64(encryptWithDataKey(header, dataKey));
    },
    async encryptBody(body: ArtifactBodyEnvelopeV1) {
      return encodeBase64(encryptWithDataKey(body, dataKey));
    },
    sealBinary: (bytes: Uint8Array) => sealResourceBinaryContent({ mode: 'e2ee', dataKey }, bytes),
  };
}

export async function refreshCliDesignCloudPublication(params: Readonly<{
  artifactId: string;
  shareId: string;
  destination: CloudDesignPreviewDestinationV1;
  requester: Readonly<{ accountId: string; homeId: string; endpoint: string; token: string }>;
  happyHomeDir?: string;
  store: ReturnType<typeof createAccountArtifactStore>;
  authorizationHeaders?: ArtifactRequestAuthorizationHeaders;
  signal?: AbortSignal;
}>) {
  const { artifactId, shareId, destination, requester, store, signal } = params;
  const session = createCliAccountServiceSessionOwner({ happyHomeDir: params.happyHomeDir ?? configuration.happyHomeDir });
  const selected = await session.readSelection();
  if (!selected) throw failure('cloud_link_sign_in_required');
  if (selected.endpoint !== destination.endpoint || selected.serverIdentityId !== destination.serverIdentityId) {
    throw failure('cloud_link_destination_changed');
  }
  const credential = await session.readCredential(selected);
  if (!credential) throw failure('cloud_link_sign_in_required');
  const { accountContentPrivateKey, accountContentRoot } = credential;
  try {
    const sameService = await resolveAdmittedServerProfileHomeIdentityId(requester.homeId, selected.serverIdentityId) !== null;
    const matched = await readMatchingDirectoryRequesterSubjectV1({
      requesterAccountId: requester.accountId,
      custodySubjectId: readAccountIdFromToken(credential.token),
      sameService,
      readLinkedSubject: async () => (await requestJson({
        endpoint: requester.endpoint, token: requester.token, signal, allowNotFound: true, fetchImpl: fetchWithConfiguredHomeTransport,
        path: buildAccountDirectoryLinkHttpPathV1(selected.serverIdentityId), schema: AccountDirectoryLinkReadResponseV1Schema,
      }))?.issuerSubjectId ?? null,
    });
    if (!matched) throw failure('directory_identity_not_linked');
    if (matched !== destination.accountId) throw failure('cloud_link_destination_changed');
    const renewal = await renewAccountServiceCredential({
      requestOrigin: selected.endpoint, credential, signal,
      fetchImpl: createAccountServiceTransportFetch({ endpoint: selected.endpoint, recheck: true }),
    });
    if (renewal.kind === 'cancelled') throw failure('approval_canceled');
    if (renewal.kind === 'unavailable') throw failure('cloud_link_destination_unavailable');
    if (renewal.kind === 'rejected') {
      await session.settleCredentialRefresh({ service: selected, previous: credential, credential: null });
      throw failure('cloud_link_sign_in_required');
    }
    if (renewal.credential !== credential && !await session.settleCredentialRefresh({
      service: selected, previous: credential, credential: renewal.credential,
    })) throw failure('cloud_link_sign_in_required');
    const transport = { endpoint: selected.endpoint, token: renewal.credential.token, signal, fetchImpl: createAccountServiceTransportFetch({ endpoint: selected.endpoint }) };
    const account = await requestJson({ ...transport, path: ACCOUNT_DIRECTORY_ME_HTTP_PATH_V1, schema: AccountDirectoryMeResponseV1Schema });
    if (account?.accountId !== matched) throw failure('cloud_link_destination_changed');
    if (account.encryptionMode !== 'e2ee' || !accountContentPrivateKey) throw failure('artifact_encryption_material_unavailable');
    const opened = await store.readRevisionContent(artifactId, {
      signal, ownerOnly: true, openBinary: true, authorizationHeaders: params.authorizationHeaders,
      admitBinary: artifact => {
        if (artifact.header.kind !== DESIGN_PREVIEW_ARTIFACT_KIND_V1) throw failure('artifact_content_unavailable');
      },
    });
    if (!opened?.artifact.body) throw failure('artifact_content_unavailable');
    const path = `${CLOUD_DESIGN_PREVIEW_PUBLICATIONS_PATH_V1}/${encodeURIComponent(artifactId)}`;
    const encryption = { type: 'dataKey' as const, publicKey: nacl.box.keyPair.fromSecretKey(accountContentPrivateKey).publicKey,
      machineKey: accountContentPrivateKey, contentRoot: accountContentRoot };
    const { publicShare, bodyVersion } = await refreshFrozenCloudDesign({
      artifactId, shareId, source: { header: opened.artifact.header, body: opened.artifact.body, binary: opened.bytes }, signal,
      read: async () => await requestJson({ ...transport, path: `${path}?includeBody=true`,
        allowNotFound: true, schema: CloudDesignPreviewPublicationV1Schema }),
      openDataKey: async dataEncryptionKey => await openResourceDataKeyEnvelope({ credentials: { encryption }, dataEncryptionKey, purpose: 'artifact' }),
      update: async (target, body) => {
        const updated = await requestJson({ ...transport, path: `${path}/${encodeURIComponent(target.shareId)}`,
          body, schema: CloudDesignPreviewPublicationV1Schema });
        if (!updated) throw failure('invalid_action_output');
        return updated;
      },
      createCodec: createPublicationCodec, randomBlobId: randomUUID, failure,
    });
    const frozen = readDesignPreviewFrozenV1(opened.artifact.header);
    return { publicShare, publishedVersion: { kind: 'cloud' as const, bodyVersion }, ...(frozen ? { frozen } : {}) };
  } finally {
    accountContentPrivateKey?.fill(0);
    accountContentRoot?.fill(0);
  }
}

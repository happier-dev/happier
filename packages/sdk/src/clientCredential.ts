import { API_TOKEN_ENCRYPTED_CONTENT_REFUSAL, API_TOKEN_MAKER_RULES_CHANGED_REFUSAL, API_TOKEN_RULES_CHANGED_REFUSAL, parseAccountApiTokenBearerV1, parseAccountApiTokenCredentialV1 } from '@happier-dev/protocol/auth/accountApiTokenCredentialV1';
import { decodeBase64, encodeBase64 } from '@happier-dev/protocol/crypto/base64';

import type { ApiTokenGrantV1 } from '@happier-dev/protocol/auth/apiTokenGrant';
import { HappierClientClosedError, HappierTransportError } from './errors.js';
import type { ProtectedActionMaterial } from './machines.js';
import type { XWingDraft11Recipient } from '@happier-dev/protocol/crypto/xWingBoxV1';

export const EMBED_ENCRYPTED_ACCOUNT_REFUSAL =
  'An Embed can’t do this on an encrypted Account. Start the Session in Happier, then allow it for the Embed.';

export type EmbedSessionRecipient = Readonly<{
  recipient: XWingDraft11Recipient;
  serverIdentityId: string;
  accountId: string;
  tokenId: string;
}>;

/** What a limited token needs to seal and sign a call: the owner's current statement and its own signing key. */
export type LimitedApiTokenCaller = Readonly<{
  /** Its own statement, or its maker's when another token made it. */
  recipientBinding: string;
  childStatement?: string;
  permissionPublicKey: string;
  proofSecretKey: Uint8Array;
}>;

/** A token made by this one, before the Home knows it. The caller clears `secret` after handing it over. */
export type SignedChildToken = Readonly<{
  secret: Uint8Array;
  statement: string;
  permissionPublicKey: string;
  recipientPublicKey?: string;
}>;
export type SignChildToken = (child: Readonly<{
  tokenId: string;
  grant: ApiTokenGrantV1;
  expiresAt: string;
  /** Without it the maker receives the key of each Session the new token starts, as an Embed does. */
  receivesSessionKeys: boolean;
}>) => Promise<SignedChildToken>;

/** An ordinary encrypted credential opens Account content. An Embed's opens only the Session keys sealed to it. */
type OpenedCredential =
  | Readonly<{ kind: 'account'; material: ProtectedActionMaterial }>
  | Readonly<{ kind: 'embed'; recipient: EmbedSessionRecipient }>;

export type ClientMachineMaterial =
  | Readonly<{ kind: 'plain' }>
  | Readonly<{ kind: 'account'; material: ProtectedActionMaterial; cacheable?: boolean }>
  | Readonly<{ kind: 'runner' | 'machine'; material: ProtectedActionMaterial }>
  /** The owner's own computer, called with a limited token's own proof. */
  | Readonly<{ kind: 'limited' }>;

const hasMaterial = (resolved: ClientMachineMaterial): resolved is Extract<ClientMachineMaterial, { material: unknown }> => 'material' in resolved;

/** One root-client secret lifetime, shared by every derived handle. */
export function createClientCredential(token: string) {
  const parsed = parseAccountApiTokenCredentialV1(token);
  const bearer = parsed?.bearer ?? token;
  const identity = parseAccountApiTokenBearerV1(bearer);
  if (identity === null || (token.startsWith('hapc_') && parsed === null)) {
    throw new TypeError('token must be an exact Happier API Token or encryption-capable credential');
  }
  if (parsed === null) return { bearer, encryption: undefined, dispose: () => undefined };

  const pins = { serverIdentityId: parsed.serverIdentityId, accountId: parsed.accountId,
    contentPublicKey: parsed.contentPublicKey, tokenId: identity.tokenId };
  const wrappingSecret = decodeBase64(parsed.wrappingSecret, 'base64url');
  const { accountXWingPublicKey, permissionPublicKey, childStatement } = parsed;
  let credential: OpenedCredential | undefined;
  let initialization: Promise<OpenedCredential> | undefined;
  /**
   * Per-credential target material cache (scoped strictly to this root client's
   * endpoint and credential identity, cleared on disposal). Retains:
   * - Immutable restricted Runner keys (`kind: 'runner'`), and
   * - Explicit owned active persistent E2EE Machine selections (`kind: 'account'`
   *   with `cacheable: true`), invalidated immediately on envelope/admission or
   *   decryption errors so mode or key changes are re-read cleanly.
   * Unlisted targets and shared Machines (`kind: 'machine'`) are never cached.
   */
  const machineMaterial = new Map<string, Promise<ClientMachineMaterial>>();
  // Shared Machine material lives only while an invocation uses it, so the next
  // invocation sees recipient readiness and rotation from the current projection.
  const activeSharedMaterial = new Map<ProtectedActionMaterial, number>();
  let rotatedContentKeyFingerprintPromise: Promise<string | undefined> | undefined;
  let disposed = false;

  const openCredential = (retrieve: () => Promise<unknown>) => {
    if (disposed) return Promise.reject(new HappierClientClosedError());
    if (credential) return Promise.resolve(credential);
    initialization ??= (async () => {
      try {
        if (childStatement !== undefined) {
          // Its address stands in what its maker signed, so there is nothing to read from the Home.
          const { createApiTokenEmbedSessionRecipientV1: createRecipient } = await import('@happier-dev/protocol/crypto/apiTokenEncryptionAccess');
          if (disposed) throw new HappierClientClosedError();
          const recipient = await createRecipient(wrappingSecret);
          if (disposed) {
            recipient.secretKey.fill(0);
            throw new HappierClientClosedError();
          }
          credential = { kind: 'embed', recipient: { recipient, serverIdentityId: pins.serverIdentityId, accountId: pins.accountId, tokenId: pins.tokenId } };
          return credential;
        }
        const [{ AccountApiTokenEncryptionAccessResponseV1Schema }, { createApiTokenEmbedSessionRecipientV1, openApiTokenEncryptionAccessV1, openApiTokenEncryptionAccessV2 }, rawResponse] = await Promise.all([
          import('@happier-dev/protocol/auth/accountApiTokens'),
          import('@happier-dev/protocol/crypto/apiTokenEncryptionAccess'),
          retrieve(),
        ]);
        const response = AccountApiTokenEncryptionAccessResponseV1Schema.safeParse(rawResponse);
        if (disposed) throw new HappierClientClosedError();
        let opened: { contentPrivateKey: Uint8Array; contentRoot?: Uint8Array } | null = null;
        let embedSessionRecipient: EmbedSessionRecipient | undefined;
        if (response.success && response.data.accountId === pins.accountId && response.data.tokenId === pins.tokenId) {
          const encryptionAccess = response.data.encryptionAccess;
          if (accountXWingPublicKey && encryptionAccess.v === 2) {
            opened = await openApiTokenEncryptionAccessV2({
              context: { ...pins, accountXWingPublicKey }, wrappingSecret, encryptionAccess,
            });
          } else if (!accountXWingPublicKey && encryptionAccess.v === 1) {
            const contentPrivateKey = openApiTokenEncryptionAccessV1({ context: pins, wrappingSecret, encryptionAccess });
            if (contentPrivateKey) opened = { contentPrivateKey };
          } else if (!accountXWingPublicKey && encryptionAccess.v === 3 && encryptionAccess.serverIdentityId === pins.serverIdentityId
            && encryptionAccess.contentPublicKey === pins.contentPublicKey) {
            const recipient = await createApiTokenEmbedSessionRecipientV1(wrappingSecret);
            if (encodeBase64(recipient.publicKey, 'base64url') !== encryptionAccess.embedSessionRecipientPublicKey) {
              recipient.secretKey.fill(0);
              throw new HappierTransportError('The Embed recipient does not match this credential.', { code: 'invalid_encrypted_envelope' });
            }
            embedSessionRecipient = { recipient, serverIdentityId: pins.serverIdentityId, accountId: pins.accountId, tokenId: pins.tokenId };
          }
        }
        if (disposed) {
          opened?.contentPrivateKey.fill(0);
          opened?.contentRoot?.fill(0);
          embedSessionRecipient?.recipient.secretKey.fill(0);
          throw new HappierClientClosedError();
        }
        if (embedSessionRecipient) {
          credential = { kind: 'embed', recipient: embedSessionRecipient };
          return credential;
        }
        if (!opened) throw new HappierTransportError('The API credential encryption material could not be opened.', {
          code: 'invalid_encrypted_envelope',
        });
        credential = { kind: 'account', material: { type: 'dataKey', machineKey: opened.contentPrivateKey,
          ...(opened.contentRoot ? { contentRoot: opened.contentRoot } : {}) } };
        return credential;
      } catch (error) {
        initialization = undefined;
        throw error;
      }
    })();
    return initialization;
  };
  /** Account content and calls made in the owner's name need an Account key, which an Embed never has. */
  const getMaterial = async (retrieve: () => Promise<unknown>): Promise<ProtectedActionMaterial> => {
    const opened = await openCredential(retrieve);
    if (opened.kind === 'embed') throw new HappierTransportError(permissionPublicKey === undefined
      ? EMBED_ENCRYPTED_ACCOUNT_REFUSAL : API_TOKEN_ENCRYPTED_CONTENT_REFUSAL, { code: 'client_required' });
    return opened.material;
  };
  const getEmbedSessionRecipient = async (retrieve: () => Promise<unknown>): Promise<EmbedSessionRecipient | null> => {
    const opened = await openCredential(retrieve);
    return opened.kind === 'embed' ? opened.recipient : null;
  };
  /** Read for each call: the owner can change the rules or add a computer while this client lives. */
  const getLimitedTokenCaller = permissionPublicKey === undefined ? undefined
    : async (retrieve: () => Promise<unknown>): Promise<LimitedApiTokenCaller> => {
      const [{ AccountApiTokenEncryptionAccessResponseV1Schema }, { deriveApiTokenProofKeyPairV1 }, rawResponse] = await Promise.all([
        import('@happier-dev/protocol/auth/accountApiTokens'),
        import('@happier-dev/protocol/crypto/apiTokenEncryptionAccess'),
        retrieve(),
      ]);
      if (disposed) throw new HappierClientClosedError();
      const response = AccountApiTokenEncryptionAccessResponseV1Schema.safeParse(rawResponse);
      const access = response.success ? response.data.encryptionAccess : undefined;
      const recipientBinding = access?.v === 3 ? access.embedSessionRecipientBinding : undefined;
      if (recipientBinding === undefined) throw new HappierTransportError(childStatement === undefined ? API_TOKEN_RULES_CHANGED_REFUSAL : API_TOKEN_MAKER_RULES_CHANGED_REFUSAL, { code: 'client_required' });
      return { recipientBinding, ...(childStatement === undefined ? {} : { childStatement }), permissionPublicKey,
        proofSecretKey: deriveApiTokenProofKeyPairV1(wrappingSecret).secretKey };
    };
  /** Only a token its owner made can sign for another one. */
  const signChildToken: SignChildToken | undefined = permissionPublicKey === undefined || childStatement !== undefined ? undefined
    : async ({ tokenId, grant, expiresAt, receivesSessionKeys }) => {
      const [{ createApiTokenEmbedSessionRecipientV1, deriveApiTokenProofKeyPairV1 }, { signApiTokenChildStatementV1 }] = await Promise.all([
        import('@happier-dev/protocol/crypto/apiTokenEncryptionAccess'),
        import('@happier-dev/protocol/auth/apiTokenChildStatementV1'),
      ]);
      if (disposed) throw new HappierClientClosedError();
      const secret = globalThis.crypto.getRandomValues(new Uint8Array(32));
      const own = deriveApiTokenProofKeyPairV1(wrappingSecret);
      const child = deriveApiTokenProofKeyPairV1(secret);
      try {
        let recipientPublicKey: string | undefined;
        if (receivesSessionKeys) {
          const recipient = await createApiTokenEmbedSessionRecipientV1(secret);
          recipient.secretKey.fill(0);
          recipientPublicKey = encodeBase64(recipient.publicKey, 'base64url');
        }
        const statement = signApiTokenChildStatementV1({ parentProofSecretKey: own.secretKey, payload: {
          v: 1, homeId: pins.serverIdentityId, accountId: pins.accountId, parentTokenId: pins.tokenId, tokenId, grant, expiresAt,
          proofPublicKey: encodeBase64(child.publicKey, 'base64url'), ...(recipientPublicKey ? { recipientPublicKey } : {}),
        } });
        return { secret, statement, permissionPublicKey, ...(recipientPublicKey ? { recipientPublicKey } : {}) };
      } catch (error) {
        secret.fill(0);
        throw error;
      } finally {
        own.secretKey.fill(0);
        child.secretKey.fill(0);
      }
    };
  const getMachineMaterial = (
    machineId: string,
    resolve: () => Promise<ClientMachineMaterial>,
  ) => {
    if (disposed) return Promise.reject(new HappierClientClosedError());
    const resolved = machineMaterial.get(machineId);
    const pending = resolved ?? resolve().then((result) => {
      const shouldRetain = result.kind === 'runner' || (result.kind === 'account' && result.cacheable === true);
      if (!shouldRetain) machineMaterial.delete(machineId);
      if (disposed) {
        if (hasMaterial(result)) result.material.machineKey.fill(0);
        throw new HappierClientClosedError();
      }
      return result;
    }).catch((error: unknown) => {
      machineMaterial.delete(machineId);
      throw error;
    });
    if (!resolved) machineMaterial.set(machineId, pending);
    return pending.then((result) => {
      if (disposed) throw new HappierClientClosedError();
      if (result.kind === 'machine') {
        activeSharedMaterial.set(result.material, (activeSharedMaterial.get(result.material) ?? 0) + 1);
      }
      return result;
    });
  };
  const invalidateMachineMaterial = (machineId: string) => {
    machineMaterial.delete(machineId);
  };
  const releaseMachineMaterial = (resolved: ClientMachineMaterial) => {
    if (resolved.kind !== 'machine') return;
    const remaining = (activeSharedMaterial.get(resolved.material) ?? 1) - 1;
    if (remaining > 0) activeSharedMaterial.set(resolved.material, remaining);
    else {
      activeSharedMaterial.delete(resolved.material);
      resolved.material.machineKey.fill(0);
    }
  };
  const rotatedContentKeyFingerprint = (): Promise<string | undefined> => {
    if (!accountXWingPublicKey) return Promise.resolve(undefined);
    rotatedContentKeyFingerprintPromise ??= import('@happier-dev/protocol/account/encryptionKeyFingerprintV1')
      .then(({ computeAccountEncryptionMigrateKeyFingerprintV1 }) => (
        computeAccountEncryptionMigrateKeyFingerprintV1(decodeBase64(accountXWingPublicKey, 'base64url'))
      ))
      .catch((error: unknown) => {
        rotatedContentKeyFingerprintPromise = undefined;
        throw error;
      });
    return rotatedContentKeyFingerprintPromise;
  };
  return {
    bearer,
    encryption: { pins, getMaterial, getEmbedSessionRecipient, getLimitedTokenCaller, signChildToken, getMachineMaterial, invalidateMachineMaterial, releaseMachineMaterial, rotatedContentKeyFingerprint,
      /** The v2 wrapping secret is eligible only inside a request sealed under this Account's current root. */
      apiTokenContentAccess: (usesCurrentAccountFrame: boolean) => {
        if (disposed) throw new HappierClientClosedError();
        if (accountXWingPublicKey && !usesCurrentAccountFrame) return null;
        return { contentPublicKey: pins.contentPublicKey, wrappingSecret: encodeBase64(wrappingSecret, 'base64url') };
      },
    },
    dispose: () => {
      disposed = true;
      wrappingSecret.fill(0);
      if (credential?.kind === 'account') {
        credential.material.machineKey.fill(0);
        credential.material.contentRoot?.fill(0);
      } else credential?.recipient.recipient.secretKey.fill(0);
      for (const pending of machineMaterial.values()) {
        void pending.then((resolved) => {
          if (hasMaterial(resolved)) resolved.material.machineKey.fill(0);
        }, () => undefined);
      }
      for (const resolved of activeSharedMaterial.keys()) resolved.machineKey.fill(0);
      activeSharedMaterial.clear();
      machineMaterial.clear();
      credential = undefined;
      initialization = undefined;
      rotatedContentKeyFingerprintPromise = undefined;
    },
  };
}

export type ClientCredential = ReturnType<typeof createClientCredential>;

/** Cancels only this waiter; the shared bootstrap retains its root lifetime. */
export function waitForClientMaterial<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const abort = () => reject(signal.reason);
    if (signal.aborted) reject(signal.reason);
    else signal.addEventListener('abort', abort, { once: true });
    promise.then(resolve, reject).finally(() => signal.removeEventListener('abort', abort));
  });
}

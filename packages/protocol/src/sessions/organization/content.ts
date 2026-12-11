import type { RecoverySelectedResealHistory } from '../../auth/recoveryHistoryV1.js';
import { AccountScopedContentRootRequiredError, createAccountScopedBlobHistoryReader, openAccountScopedBlobCiphertext, sealAccountScopedBlobCiphertext, type AccountScopedContentCryptoMaterial, type AdmittedAccountWritePolicy } from '../../crypto/accountScopedCipher.js';

import { SessionOrganizationContentEnvelopeSchema, type SessionOrganizationContentEnvelope } from './contentSchemas.js';
export {
  SessionOrganizationContentEnvelopeSchema,
  SessionOrganizationContentEnvelopeStoredSchema,
  SessionOrganizationDisplayStateSchema,
  type SessionOrganizationContentEnvelope,
  type SessionOrganizationDisplayState,
} from './contentSchemas.js';

export class SessionOrganizationContentUnavailableError extends Error {
  readonly code = 'account_key_unavailable';
  constructor() { super('account_key_unavailable'); }
}

/** Shared display owner; hosts resolve persisted Account mode and key custody. */
export function prepareSessionOrganizationDisplayEnvelopeForAccountModeV1(params: Readonly<{
  envelope: SessionOrganizationContentEnvelope | null | undefined;
  accountMode: 'plain' | 'e2ee';
  writePolicy: AdmittedAccountWritePolicy;
  material?: AccountScopedContentCryptoMaterial | null;
  randomBytes: (length: number) => Uint8Array;
}>): SessionOrganizationContentEnvelope | null {
  if (!params.envelope) return null;
  if (params.envelope.t === 'encrypted' || params.accountMode === 'plain') return params.envelope;
  if (!params.material) throw new SessionOrganizationContentUnavailableError();
  return { t: 'encrypted', c: sealAccountScopedBlobCiphertext({ writePolicy: params.writePolicy, kind: 'session_organization_display',
    material: params.material, payload: params.envelope.v, randomBytes: params.randomBytes }) };
}

export type SessionOrganizationDisplayOpenResult = Readonly<{ status: 'available'; value: unknown | null } | {
  status: 'locked'; reason: 'account_key_unavailable' | 'content_unreadable';
}>;

export function openSessionOrganizationDisplayEnvelopeV1(params: Readonly<{
  envelope: SessionOrganizationContentEnvelope | null | undefined;
  material?: AccountScopedContentCryptoMaterial | null;
  predecessorHistory?: RecoverySelectedResealHistory | null;
}>): SessionOrganizationDisplayOpenResult {
  if (!params.envelope) return { status: 'available', value: null };
  if (params.envelope.t === 'plain') return { status: 'available', value: params.envelope.v };
  if (!params.material) return { status: 'locked', reason: 'account_key_unavailable' };
  const opened = openAccountScopedBlobCiphertext({ kind: 'session_organization_display',
    material: params.material, ciphertext: params.envelope.c, predecessorHistory: params.predecessorHistory });
  return opened ? { status: 'available', value: opened.value }
    : { status: 'locked', reason: 'content_unreadable' };
}

/** Open one selected display group at the same admitted Account material. */
export function createSessionOrganizationDisplayReaderV1(input: Readonly<{
  material?: AccountScopedContentCryptoMaterial | null;
  readPredecessorHistory?: () => Promise<RecoverySelectedResealHistory | null>;
}>) {
  const reader = createAccountScopedBlobHistoryReader(input.readPredecessorHistory);
  const open = async (envelope: SessionOrganizationContentEnvelope | null | undefined): Promise<SessionOrganizationDisplayOpenResult> => {
    if (envelope?.t !== 'encrypted' || !input.material) {
      return openSessionOrganizationDisplayEnvelopeV1({ envelope, material: input.material });
    }
    try {
      const opened = await reader.open({ kind: 'session_organization_display', material: input.material, ciphertext: envelope.c });
      return opened ? { status: 'available', value: opened.value }
        : { status: 'locked', reason: 'content_unreadable' };
    } catch (error) {
      if (!(error instanceof AccountScopedContentRootRequiredError)) throw error;
      return { status: 'locked', reason: 'account_key_unavailable' };
    }
  };
  return {
    open,
    async project(envelope: SessionOrganizationContentEnvelope | null): Promise<SessionOrganizationContentEnvelope | null> {
      return projectOpenedDisplay(envelope, await open(envelope));
    },
    dispose: reader.dispose,
  };
}

/** Action responses may disclose opened labels, never local key material. */
export function projectSessionOrganizationDisplayEnvelopeForReadV1(params: Parameters<typeof openSessionOrganizationDisplayEnvelopeV1>[0]): SessionOrganizationContentEnvelope | null {
  return projectOpenedDisplay(params.envelope, openSessionOrganizationDisplayEnvelopeV1(params));
}

function projectOpenedDisplay(envelope: SessionOrganizationContentEnvelope | null | undefined,
  opened: SessionOrganizationDisplayOpenResult): SessionOrganizationContentEnvelope | null {
  if (!envelope || opened.status !== 'available') return envelope ?? null;
  return SessionOrganizationContentEnvelopeSchema.parse({ t: 'plain', v: opened.value });
}

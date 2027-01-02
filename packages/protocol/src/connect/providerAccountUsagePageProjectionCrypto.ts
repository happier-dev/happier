import type { RecoverySelectedResealHistory } from '../auth/recoveryHistoryV1.js';
import type { z } from '../zodRuntimePolicy.js';
import { isAccountScopedBlobCiphertextForKind, openAccountScopedBlobCiphertext, sealAccountScopedBlobCiphertext, type AccountScopedContentCryptoMaterial, type AdmittedAccountWritePolicy } from '../crypto/accountScopedCipher.js';
import {
  PackedProviderAccountUsagePageProjectionStoredReadV1Schema, ProviderAccountUsagePageProjectionContentStoredReadV1Schema,
  type ProviderAccountUsagePageProjectionContentV1Schema,
  ProviderAccountUsagePageProjectionReadV1Schema,
  packProviderAccountUsagePageProjectionV1, unpackAdmittedProjection,
  type ProviderAccountUsagePageProjectionV1,
} from './providerAccountUsagePageProjection.js';
import { ProviderAccountUsageReadErrorV1 } from './providerAccountUsagePrimitives.js';

export function sealProviderAccountUsagePageProjectionV1(input: Readonly<{ projection: ProviderAccountUsagePageProjectionV1 }> & (
  | Readonly<{ accountMode: 'plain' }>
  | Readonly<{ accountMode: 'e2ee'; material: AccountScopedContentCryptoMaterial; writePolicy: AdmittedAccountWritePolicy;
      randomBytes: (length: number) => Uint8Array }>
)): z.infer<typeof ProviderAccountUsagePageProjectionContentV1Schema> {
  const projection = packProviderAccountUsagePageProjectionV1(input.projection);
  if (input.accountMode === 'plain') return { t: 'plain', v: projection };
  return { t: 'encrypted', c: sealAccountScopedBlobCiphertext({ writePolicy: input.writePolicy, kind: 'provider_account_usage_page_projection',
    material: input.material, randomBytes: input.randomBytes, payload: projection }) };
}

export function openProviderAccountUsagePageProjectionV1(input: Readonly<{ recordId: string; accountMode: 'plain' | 'e2ee';
  material?: AccountScopedContentCryptoMaterial; predecessorHistory?: RecoverySelectedResealHistory | null; content: z.infer<typeof ProviderAccountUsagePageProjectionContentV1Schema> }>): ProviderAccountUsagePageProjectionV1 {
  const content = ProviderAccountUsagePageProjectionContentStoredReadV1Schema.parse(input.content);
  return openAdmittedProjectionContent({ ...input, content });
}

/** HTTP read admission and E2EE opening share one packed-body validation. */
export function openProviderAccountUsagePageProjectionReadV1(input: Readonly<{ recordId: string; accountMode: 'plain' | 'e2ee';
  material?: AccountScopedContentCryptoMaterial; predecessorHistory?: RecoverySelectedResealHistory | null; value: unknown; completeOnly?: boolean }>): z.infer<typeof ProviderAccountUsagePageProjectionReadV1Schema> & {
    opened?: ProviderAccountUsagePageProjectionV1;
  } {
  const read = ProviderAccountUsagePageProjectionReadV1Schema.parse(input.value);
  if (!read.projection || (input.completeOnly && !read.complete)) return read;
  return { ...read, opened: openAdmittedProjectionContent({ ...input, content: read.projection.content }) };
}

function openAdmittedProjectionContent(input: Readonly<{ recordId: string; accountMode: 'plain' | 'e2ee';
  material?: AccountScopedContentCryptoMaterial; predecessorHistory?: RecoverySelectedResealHistory | null; content: z.infer<typeof ProviderAccountUsagePageProjectionContentV1Schema> }>): ProviderAccountUsagePageProjectionV1 {
  const { content } = input;
  if ((input.accountMode === 'plain') !== (content.t === 'plain')) throw new ProviderAccountUsageReadErrorV1('provider_account_usage_content_mode_mismatch');
  const value = content.t === 'plain' ? content.v : input.material ? openAccountScopedBlobCiphertext({
    kind: 'provider_account_usage_page_projection', material: input.material, predecessorHistory: input.predecessorHistory, ciphertext: content.c })?.value : null;
  if (!value) throw new ProviderAccountUsageReadErrorV1('provider_account_usage_content_unavailable',
      content.t === 'encrypted' && isAccountScopedBlobCiphertextForKind({ kind: 'provider_account_usage_page_projection', ciphertext: content.c }));
  // The plain envelope already admitted its packed body. An authenticated
  // encrypted payload still needs that same admission before reconstruction.
  const packed = content.t === 'plain' ? content.v : PackedProviderAccountUsagePageProjectionStoredReadV1Schema.parse(value);
  const projection = unpackAdmittedProjection(packed);
  if (projection.recordId !== input.recordId) throw new ProviderAccountUsageReadErrorV1('provider_account_usage_identity_mismatch');
  return projection;
}

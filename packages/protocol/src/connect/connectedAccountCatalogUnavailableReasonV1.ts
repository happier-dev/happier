import { lazyZodSchema } from '../lazyZodSchema.js';
import { z } from '../zodRuntimePolicy.js';

/** Shared by catalog reads and portable diagnostics, which must not load Account settings or crypto. */
export const ConnectedAccountCatalogUnavailableReasonV1Schema = lazyZodSchema(() => z.enum([
  'account-not-found', 'account-inconsistent', 'account-mode-mismatch',
  'encryption-material-unavailable', 'invalid-stored-content', 'invalid-reference', 'unauthorized', 'forbidden', 'unsupported',
  'unreachable', 'failed', 'database_transaction_conflict_exhausted', 'scope-retired', 'cancelled', 'source-version-conflict', 'authority-not-confirmed',
]));
export type ConnectedAccountCatalogUnavailableReasonV1 = z.infer<typeof ConnectedAccountCatalogUnavailableReasonV1Schema>;

import { z } from '../../zodRuntimePolicy.js';
import { lazyZodSchema } from '../../lazyZodSchema.js';

export const PromptLibraryCatalogUnavailableReasonV1Schema = lazyZodSchema(() => z.enum([
  'account-not-found', 'account-inconsistent', 'account-mode-mismatch', 'encryption-material-unavailable',
  'invalid-stored-content', 'unauthorized', 'forbidden', 'unsupported', 'unreachable', 'failed',
  'database_transaction_conflict_exhausted', 'scope-retired', 'cancelled', 'source-version-conflict',
  'authority-not-confirmed',
]));
export type PromptLibraryCatalogUnavailableReasonV1 = z.infer<typeof PromptLibraryCatalogUnavailableReasonV1Schema>;

import { createAnswerReadSchema } from '../json/storedReadSchema.js';
import { z } from '../zodRuntimePolicy.js';

export const ACCOUNT_REFRESH_CREDENTIAL_HTTP_PATH_V1 = '/v1/auth/refresh-credential' as const;
export const ACCOUNT_REFRESH_BOOTSTRAP_HTTP_PATH_V1 = '/v1/auth/refresh/bootstrap' as const;
export const ACCOUNT_MACHINE_REFRESH_BOOTSTRAP_HTTP_PATH_V1 = '/v1/auth/refresh/bootstrap-machine' as const;
export const AccountMachineRefreshBootstrapRequestV1Schema = z.strictObject({
  legacyCredentialDigest: z.string().check(z.regex(/^[A-Za-z0-9_-]{43}$/u)),
});
export const AccountMachineRefreshBootstrapResponseV1Schema = z.strictObject({ token: z.string() });
export const PredecessorMachineCredentialScopeV1Schema = z.strictObject({
  machineId: z.string().check(z.minLength(1)),
  installationId: z.string().check(z.minLength(1)),
});
export type PredecessorMachineCredentialScopeV1 = z.infer<typeof PredecessorMachineCredentialScopeV1Schema>;
export const ACCOUNT_REFRESH_CREDENTIAL_V1_SOURCE = String.raw`hpr1\.([A-Za-z0-9_-]{1,191})\.([A-Za-z0-9_-]{43})`;
export const AccountRefreshCredentialRequestV1Schema = z.strictObject({
  refreshCredential: z.string().check(z.minLength(1), z.maxLength(256)),
});
export const AccountRefreshCredentialResponseV1Schema = createAnswerReadSchema(z.strictObject({
  token: z.string(),
  refreshCredential: z.string(),
}));
export const AccountRefreshCredentialErrorV1Schema = z.strictObject({
  error: z.literal('invalid_refresh_credential'),
});

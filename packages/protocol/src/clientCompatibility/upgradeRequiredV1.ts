import { createAnswerReadSchema } from '../json/storedReadSchema.js';
import { lazyZodSchema } from '../lazyZodSchema.js';
import { z } from '../zodRuntimePolicy.js';

import { AccountStoredContentProtocolVersionSchema } from './accountStoredContentCompatibilityV1.js';
import { SESSION_ORGANIZATION_CURRENT_PROJECTION_VERSION } from '../sessions/organization/constants.js';

export const CLIENT_UPGRADE_REQUIRED_ERROR_CODE = 'client-upgrade-required' as const;
export const CLIENT_UPGRADE_REQUIRED_HTTP_STATUS = 426 as const;

export const AccountStoredContentUpgradeRequiredRequirementV1Schema = lazyZodSchema(() => z.strictObject({
    v: z.literal(1),
    kind: z.literal('account-stored-content'),
    minimumProtocolVersion: AccountStoredContentProtocolVersionSchema,
  }));

export const AccountStoredContentUpgradeRequiredV1Schema = lazyZodSchema(() => z.strictObject({
    error: z.literal(CLIENT_UPGRADE_REQUIRED_ERROR_CODE),
    requirement: AccountStoredContentUpgradeRequiredRequirementV1Schema,
  }));

export type AccountStoredContentUpgradeRequiredV1 = z.infer<
  typeof AccountStoredContentUpgradeRequiredV1Schema
>;

export const SessionOrganizationUpgradeRequiredV1Schema = lazyZodSchema(() => z.strictObject({
  error: z.literal(CLIENT_UPGRADE_REQUIRED_ERROR_CODE),
  requirement: z.strictObject({
    v: z.literal(1),
    kind: z.literal('session-organization'),
    minimumProtocolVersion: z.literal(SESSION_ORGANIZATION_CURRENT_PROJECTION_VERSION),
  }),
}));

export const AnyClientUpgradeRequiredV1Schema = createAnswerReadSchema(lazyZodSchema(() => z.union([
  AccountStoredContentUpgradeRequiredV1Schema,
  SessionOrganizationUpgradeRequiredV1Schema,
])));

export type AnyClientUpgradeRequiredV1 = z.infer<
  typeof AnyClientUpgradeRequiredV1Schema
>;

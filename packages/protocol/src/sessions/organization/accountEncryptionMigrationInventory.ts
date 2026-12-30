import { z } from '../../zodRuntimePolicy.js';

import {
  SESSION_ORGANIZATION_MAX_ID_LENGTH,
  SESSION_ORGANIZATION_MAX_KEY_LENGTH,
} from './constants.js';
import { SessionOrganizationContentEnvelopeSchema } from './contentSchemas.js';
import { ListSessionFollowRulesResponseV1Schema } from '../follow/sessionFollowRuleV1.js';
import { SessionOrganizationLabelKindSchema } from './ordering.js';

const SessionOrganizationMigrationInventoryVersionSchema = z
  .number().check(z.int(), z.nonnegative(), z.maximum(Number.MAX_SAFE_INTEGER));

export const SessionOrganizationAccountEncryptionMigrationInventorySchema = z.strictObject({
    version: SessionOrganizationMigrationInventoryVersionSchema,
    followRules: z.optional(ListSessionFollowRulesResponseV1Schema),
    // Include all retained rows, even when archived ones put them beyond the visible write quota.
    sessionAppearances: z.optional(z.array(z.strictObject({
      sessionId: z.string().check(z.minLength(1), z.maxLength(SESSION_ORGANIZATION_MAX_ID_LENGTH)),
      display: SessionOrganizationContentEnvelopeSchema,
    }))),
    folders: z.array(z.strictObject({
      folderId: z.string().check(z.minLength(1), z.maxLength(SESSION_ORGANIZATION_MAX_ID_LENGTH)),
      display: SessionOrganizationContentEnvelopeSchema,
    })),
    tags: z.array(z.strictObject({
      tagId: z.string().check(z.minLength(1), z.maxLength(SESSION_ORGANIZATION_MAX_ID_LENGTH)),
      display: SessionOrganizationContentEnvelopeSchema,
    })),
    labels: z.array(z.strictObject({
      labelKind: SessionOrganizationLabelKindSchema,
      scopeKey: z.string().check(z.minLength(1), z.maxLength(SESSION_ORGANIZATION_MAX_KEY_LENGTH)),
      display: SessionOrganizationContentEnvelopeSchema,
    })),
  });

export type SessionOrganizationAccountEncryptionMigrationInventory = z.infer<
  typeof SessionOrganizationAccountEncryptionMigrationInventorySchema
>;

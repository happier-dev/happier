import { lazyZodSchema } from '../../lazyZodSchema.js';
import { z } from '../../zodRuntimePolicy.js';
import { SESSION_ORGANIZATION_MAX_ID_LENGTH } from './constants.js';

export const SessionOrganizationIdSchema = lazyZodSchema(() => z.string().check(z.trim(), z.minLength(1), z.maxLength(SESSION_ORGANIZATION_MAX_ID_LENGTH)));
export const OrganizationFolderEntityKindV1Schema = lazyZodSchema(() => z.enum(['session', 'workflow']));

export const SetSessionFolderAssignmentRequestSchema = lazyZodSchema(() => z.strictObject({
    folderId: z.nullable(SessionOrganizationIdSchema),
    entityKind: z.optional(OrganizationFolderEntityKindV1Schema),
  }));

import { createAnswerReadSchema } from '../../json/storedReadSchema.js';
import { lazyZodSchema } from '../../lazyZodSchema.js';
import { z } from '../../zodRuntimePolicy.js';

import {
  SESSION_ORGANIZATION_FOLDER_DELETE_ASSIGNMENT_BEHAVIORS,
  SESSION_ORGANIZATION_FOLDER_DELETE_ASSIGNMENTS_DEFAULT,
  SESSION_ORGANIZATION_MAX_ASSIGNMENTS_PER_MUTATION,
  SESSION_ORGANIZATION_MAX_FOLDERS,
  SESSION_ORGANIZATION_MAX_KEY_LENGTH,
  SESSION_ORGANIZATION_MAX_LABELS,
  SESSION_ORGANIZATION_MAX_ORDER_ENTRIES_PER_SCOPE,
  SESSION_ORGANIZATION_MAX_PINNED_SESSIONS,
  SESSION_ORGANIZATION_MAX_SORT_KEY_LENGTH,
  SESSION_ORGANIZATION_MAX_TAGS,
  SESSION_ORGANIZATION_TAG_DELETE_ASSIGNMENT_BEHAVIORS,
  SESSION_ORGANIZATION_TAG_DELETE_ASSIGNMENTS_DEFAULT,
} from './constants.js';
import { SessionOrganizationIdSchema, SetSessionFolderAssignmentRequestSchema } from './folderAssignmentInputV1.js';
export { SetSessionFolderAssignmentRequestSchema } from './folderAssignmentInputV1.js';
import { SessionOrganizationContentEnvelopeSchema } from './contentSchemas.js';
import {
  SessionFolderAssignmentMutationResultSchema,
  SessionFolderAssignmentSchema,
  SessionOrganizationFolderSchema,
} from './folders.js';
import { SessionOrganizationOrderEntrySchema, SessionOrganizationOrderItemKindSchema, SessionOrganizationOrderScopeKindSchema } from './ordering.js';
import { SessionOrganizationLabelKindSchema, SessionOrganizationLabelSchema } from './ordering.js';
import { SessionOrganizationPinSchema, SessionOrganizationPinSurfaceSchema } from './pins.js';
import { SessionOrganizationTagSchema, SessionTagAssignmentSchema, type SessionOrganizationTag } from './tags.js';

const SessionOrganizationKeySchema = lazyZodSchema(() => z.string().check(z.trim(), z.minLength(1), z.maxLength(SESSION_ORGANIZATION_MAX_KEY_LENGTH)));
const SessionOrganizationSortKeySchema = lazyZodSchema(() => z.string().check(z.trim(), z.minLength(1), z.maxLength(SESSION_ORGANIZATION_MAX_SORT_KEY_LENGTH)));

export const SetSessionPinRequestSchema = lazyZodSchema(() => z.strictObject({
    pinned: z.boolean(),
    surface: z.optional(SessionOrganizationPinSurfaceSchema),
    sortKey: z.optional(z.nullable(SessionOrganizationSortKeySchema)),
  }));
export type SetSessionPinRequest = z.infer<typeof SetSessionPinRequestSchema>;

export const SetSessionPinResponseSchema = lazyZodSchema(() => z.strictObject({
    pin: z.nullable(SessionOrganizationPinSchema),
  }));
export type SetSessionPinResponse = z.infer<typeof SetSessionPinResponseSchema>;

const ReorderSessionOrganizationEntrySchema = lazyZodSchema(() => z.strictObject({
    itemKind: SessionOrganizationOrderItemKindSchema,
    itemKey: SessionOrganizationKeySchema,
    sortKey: SessionOrganizationSortKeySchema,
  }));

export const ReorderSessionOrganizationRequestSchema = lazyZodSchema(() => z.strictObject({
    scopeKind: SessionOrganizationOrderScopeKindSchema,
    scopeKey: SessionOrganizationKeySchema,
    entries: z.array(ReorderSessionOrganizationEntrySchema).check(z.maxLength(SESSION_ORGANIZATION_MAX_ORDER_ENTRIES_PER_SCOPE)),
  }));
export type ReorderSessionOrganizationRequest = z.infer<typeof ReorderSessionOrganizationRequestSchema>;

export const ReorderSessionOrganizationResponseSchema = createAnswerReadSchema(lazyZodSchema(() => z.strictObject({
    orderEntries: z.array(SessionOrganizationOrderEntrySchema),
  })));
export type ReorderSessionOrganizationResponse = z.infer<typeof ReorderSessionOrganizationResponseSchema>;

export const CreateOrUpdateSessionOrganizationFolderRequestSchema = lazyZodSchema(() => z.strictObject({
    folderId: z.optional(SessionOrganizationIdSchema),
    folderKey: SessionOrganizationKeySchema,
    parentFolderId: z.nullable(SessionOrganizationIdSchema),
    parentFolderKey: z.nullable(SessionOrganizationKeySchema),
    sortKey: z.nullable(SessionOrganizationSortKeySchema),
    display: z.nullable(SessionOrganizationContentEnvelopeSchema),
  }));
export type CreateOrUpdateSessionOrganizationFolderRequest = z.infer<typeof CreateOrUpdateSessionOrganizationFolderRequestSchema>;

// The Folder order owner supplies final keys only when it has to repair retained siblings.
export const SessionOrganizationFolderWriteRequestSchema = lazyZodSchema(() => z.strictObject({
    ...CreateOrUpdateSessionOrganizationFolderRequestSchema.shape,
    sortKeyRepairs: z.optional(z.array(z.strictObject({
        folderId: SessionOrganizationIdSchema,
        sortKey: SessionOrganizationSortKeySchema,
    })).check(z.minLength(1), z.maxLength(SESSION_ORGANIZATION_MAX_FOLDERS - 1))),
}).check(z.refine(request => {
    if (!request.sortKeyRepairs) return true;
    const ids = new Set(request.sortKeyRepairs.map(row => row.folderId));
    return request.folderId !== undefined && request.sortKey !== null
        && ids.size === request.sortKeyRepairs.length && !ids.has(request.folderId);
}, 'Folder order repair requires a moved Folder and distinct siblings')));
export type SessionOrganizationFolderWriteRequest = z.infer<typeof SessionOrganizationFolderWriteRequestSchema>;

export const CreateOrUpdateSessionOrganizationFolderResponseSchema = createAnswerReadSchema(lazyZodSchema(() => z.strictObject({
    folder: SessionOrganizationFolderSchema,
  })));
export type CreateOrUpdateSessionOrganizationFolderResponse = z.infer<typeof CreateOrUpdateSessionOrganizationFolderResponseSchema>;

export const DeleteSessionOrganizationFolderRequestSchema = lazyZodSchema(() => z.strictObject({
    folderId: SessionOrganizationIdSchema,
    assignmentBehavior: z._default(z.enum(SESSION_ORGANIZATION_FOLDER_DELETE_ASSIGNMENT_BEHAVIORS), SESSION_ORGANIZATION_FOLDER_DELETE_ASSIGNMENTS_DEFAULT),
  }));
export type DeleteSessionOrganizationFolderRequest = z.infer<typeof DeleteSessionOrganizationFolderRequestSchema>;

export const DeleteSessionOrganizationFolderResponseSchema = createAnswerReadSchema(lazyZodSchema(() => z.strictObject({
    deletedFolderIds: z.array(SessionOrganizationIdSchema),
    assignmentTargetFolderId: z.nullable(SessionOrganizationIdSchema),
    affectedAssignmentCount: z.number().check(z.int(), z.nonnegative()),
  })));
export type DeleteSessionOrganizationFolderResponse = z.infer<typeof DeleteSessionOrganizationFolderResponseSchema>;

export type SetSessionFolderAssignmentRequest = z.infer<typeof SetSessionFolderAssignmentRequestSchema>;

export const SetSessionFolderAssignmentResponseSchema = SessionFolderAssignmentMutationResultSchema;
export type SetSessionFolderAssignmentResponse = z.infer<typeof SetSessionFolderAssignmentResponseSchema>;

export const SetWorkflowFolderAssignmentResponseV1Schema = lazyZodSchema(() => z.strictObject({
  entityKind: z.literal('workflow'),
  entityId: SessionOrganizationIdSchema,
  folderId: z.nullable(SessionOrganizationIdSchema),
  previousFolderId: z.nullable(SessionOrganizationIdSchema),
}));

export const MoveSessionFolderAssignmentsRequestSchema = lazyZodSchema(() => z.strictObject({
    fromFolderIds: z.array(SessionOrganizationIdSchema).check(z.minLength(1), z.maxLength(SESSION_ORGANIZATION_MAX_ASSIGNMENTS_PER_MUTATION)),
    toFolderId: z.nullable(SessionOrganizationIdSchema),
  }));
export type MoveSessionFolderAssignmentsRequest = z.infer<typeof MoveSessionFolderAssignmentsRequestSchema>;

export const MoveSessionFolderAssignmentsResponseSchema = createAnswerReadSchema(lazyZodSchema(() => z.strictObject({
    assignments: z.array(SessionFolderAssignmentMutationResultSchema),
    affectedCount: z.number().check(z.int(), z.nonnegative()),
    toFolderId: z.nullable(SessionOrganizationIdSchema),
  })));
export type MoveSessionFolderAssignmentsResponse = z.infer<typeof MoveSessionFolderAssignmentsResponseSchema>;

export const SessionFolderAssignmentListRequestSchema = lazyZodSchema(() => z.strictObject({
    sessionIds: z.array(SessionOrganizationIdSchema).check(z.minLength(1), z.maxLength(SESSION_ORGANIZATION_MAX_ASSIGNMENTS_PER_MUTATION)),
  }));
export type SessionFolderAssignmentListRequest = z.infer<typeof SessionFolderAssignmentListRequestSchema>;

export const SessionFolderAssignmentListResponseSchema = lazyZodSchema(() => z.strictObject({
    assignments: z.array(SessionFolderAssignmentSchema),
  }));
export type SessionFolderAssignmentListResponse = z.infer<typeof SessionFolderAssignmentListResponseSchema>;

export const CreateOrUpdateSessionOrganizationTagRequestSchema = lazyZodSchema(() => z.strictObject({
    tagId: z.optional(SessionOrganizationIdSchema),
    tagKey: SessionOrganizationKeySchema,
    sortKey: z.nullable(SessionOrganizationSortKeySchema),
    display: z.nullable(SessionOrganizationContentEnvelopeSchema),
  }));
export type CreateOrUpdateSessionOrganizationTagRequest = z.infer<typeof CreateOrUpdateSessionOrganizationTagRequestSchema>;

/** Logical create input; the Home still receives the upsert wire contract. */
export const SessionOrganizationTagCreateActionInputSchema = lazyZodSchema(() => z.partial(z.extend(
    CreateOrUpdateSessionOrganizationTagRequestSchema, { name: z.string().check(z.trim(), z.minLength(1)) },
)).check(z.refine(input => input.name === undefined
    ? input.display !== undefined && input.tagKey !== undefined && input.sortKey !== undefined
    : input.display === undefined, { message: 'Supply a name or the complete tag display input' })));

export function formatSessionOrganizationOpaqueIdV1(prefix: 'tag' | 'folder', uuid: string): string {
    return `${prefix}_${uuid.replace(/[^a-zA-Z0-9]/g, '')}`;
}

export async function prepareSessionOrganizationTagCreateV1<T extends Pick<SessionOrganizationTag, 'tagId' | 'tagKey'>>(params: Readonly<{
    input: unknown;
    mode: 'plain' | 'e2ee';
    allocateTagId(): string;
    readTags(): Promise<readonly T[]>;
}>): Promise<{ kind: 'existing'; tag: T } | { kind: 'write'; request: CreateOrUpdateSessionOrganizationTagRequest }> {
    const { name, tagId, tagKey, sortKey, display } = SessionOrganizationTagCreateActionInputSchema.parse(params.input);
    if (params.mode === 'e2ee' && (tagKey !== undefined || tagId !== undefined)) {
        const tags = await params.readTags();
        const existing = tags.find(tag => tag.tagKey === tagKey) ?? tags.find(tag => tag.tagId === tagId);
        if (existing) return { kind: 'existing', tag: existing };
    }
    const displayEnvelope = name === undefined ? display ?? null : { t: 'plain' as const, v: { label: name } };
    if (params.mode === 'plain' && tagKey !== undefined) {
        return { kind: 'write', request: { ...(tagId ? { tagId } : {}), tagKey, sortKey: sortKey ?? null, display: displayEnvelope } };
    }
    const opaqueId = params.allocateTagId();
    return { kind: 'write', request: { tagId: opaqueId, tagKey: opaqueId, sortKey: null, display: displayEnvelope } };
}

export const CreateOrUpdateSessionOrganizationTagResponseSchema = createAnswerReadSchema(lazyZodSchema(() => z.strictObject({
    tag: SessionOrganizationTagSchema,
  })));
export type CreateOrUpdateSessionOrganizationTagResponse = z.infer<typeof CreateOrUpdateSessionOrganizationTagResponseSchema>;

export const DeleteSessionOrganizationTagRequestSchema = lazyZodSchema(() => z.strictObject({
    tagId: SessionOrganizationIdSchema,
    assignmentBehavior: z._default(z.enum(SESSION_ORGANIZATION_TAG_DELETE_ASSIGNMENT_BEHAVIORS), SESSION_ORGANIZATION_TAG_DELETE_ASSIGNMENTS_DEFAULT),
  }));
export type DeleteSessionOrganizationTagRequest = z.infer<typeof DeleteSessionOrganizationTagRequestSchema>;

export const DeleteSessionOrganizationTagResponseSchema = createAnswerReadSchema(lazyZodSchema(() => z.strictObject({
    tagId: SessionOrganizationIdSchema,
    removedAssignmentCount: z.number().check(z.int(), z.nonnegative()),
  })));
export type DeleteSessionOrganizationTagResponse = z.infer<typeof DeleteSessionOrganizationTagResponseSchema>;

export const SetSessionTagAssignmentsRequestSchema = lazyZodSchema(() => z.strictObject({
    tagIds: z.array(SessionOrganizationIdSchema).check(z.maxLength(SESSION_ORGANIZATION_MAX_ASSIGNMENTS_PER_MUTATION)),
  }));
export type SetSessionTagAssignmentsRequest = z.infer<typeof SetSessionTagAssignmentsRequestSchema>;

/** Delta writes preserve assignments the caller did not edit, including private memberships. */
export const PatchSessionTagAssignmentsRequestSchema = lazyZodSchema(() => z.strictObject({
    addTagIds: z.array(SessionOrganizationIdSchema).check(z.maxLength(SESSION_ORGANIZATION_MAX_ASSIGNMENTS_PER_MUTATION)),
    removeTagIds: z.array(SessionOrganizationIdSchema).check(z.maxLength(SESSION_ORGANIZATION_MAX_ASSIGNMENTS_PER_MUTATION)),
}));
export const MutateSessionTagAssignmentsRequestSchema = lazyZodSchema(() => z.union([
    SetSessionTagAssignmentsRequestSchema, PatchSessionTagAssignmentsRequestSchema,
]));
export type MutateSessionTagAssignmentsRequest = z.infer<typeof MutateSessionTagAssignmentsRequestSchema>;

export { SessionTagAssignmentSchema as SetSessionTagAssignmentsResponseSchema };
export type SetSessionTagAssignmentsResponse = z.infer<typeof SessionTagAssignmentSchema>;

export const UpsertSessionOrganizationLabelRequestSchema = lazyZodSchema(() => z.strictObject({
    labelKind: SessionOrganizationLabelKindSchema,
    scopeKey: SessionOrganizationKeySchema,
    display: z.nullable(SessionOrganizationContentEnvelopeSchema),
  }));
export type UpsertSessionOrganizationLabelRequest = z.infer<typeof UpsertSessionOrganizationLabelRequestSchema>;

export const UpsertSessionOrganizationLabelResponseSchema = createAnswerReadSchema(lazyZodSchema(() => z.strictObject({
    label: SessionOrganizationLabelSchema,
  })));
export type UpsertSessionOrganizationLabelResponse = z.infer<typeof UpsertSessionOrganizationLabelResponseSchema>;

export const DeleteSessionOrganizationLabelRequestSchema = lazyZodSchema(() => z.strictObject({
    labelKind: SessionOrganizationLabelKindSchema,
    scopeKey: SessionOrganizationKeySchema,
  }));
export type DeleteSessionOrganizationLabelRequest = z.infer<typeof DeleteSessionOrganizationLabelRequestSchema>;

export const DeleteSessionOrganizationLabelResponseSchema = createAnswerReadSchema(lazyZodSchema(() => z.strictObject({
    labelKind: SessionOrganizationLabelKindSchema,
    scopeKey: SessionOrganizationKeySchema,
    archived: z.boolean(),
  })));
export type DeleteSessionOrganizationLabelResponse = z.infer<typeof DeleteSessionOrganizationLabelResponseSchema>;

const ImportLegacySessionOrganizationPinSchema = lazyZodSchema(() => z.strictObject({
    sessionId: SessionOrganizationIdSchema,
    sortKey: z.optional(z.nullable(SessionOrganizationSortKeySchema)),
  }));

export const ImportLegacySessionOrganizationRequestSchema = lazyZodSchema(() => z.strictObject({
    pins: z._default(z.array(ImportLegacySessionOrganizationPinSchema).check(z.maxLength(SESSION_ORGANIZATION_MAX_PINNED_SESSIONS)), []),
    folders: z._default(z.array(CreateOrUpdateSessionOrganizationFolderRequestSchema).check(z.maxLength(SESSION_ORGANIZATION_MAX_FOLDERS)), []),
    tags: z._default(z.array(CreateOrUpdateSessionOrganizationTagRequestSchema).check(z.maxLength(SESSION_ORGANIZATION_MAX_TAGS)), []),
    tagAssignments: z._default(z.array(SessionTagAssignmentSchema).check(z.maxLength(SESSION_ORGANIZATION_MAX_ASSIGNMENTS_PER_MUTATION)), []),
    orderEntries: z._default(z.array(SessionOrganizationOrderEntrySchema).check(z.maxLength(SESSION_ORGANIZATION_MAX_ORDER_ENTRIES_PER_SCOPE)), []),
    labels: z._default(z.array(UpsertSessionOrganizationLabelRequestSchema).check(z.maxLength(SESSION_ORGANIZATION_MAX_LABELS)), []),
  }));
export type ImportLegacySessionOrganizationRequest = z.infer<typeof ImportLegacySessionOrganizationRequestSchema>;

export const ImportLegacySessionOrganizationResponseSchema = createAnswerReadSchema(lazyZodSchema(() => z.strictObject({
    imported: z.strictObject({
        pins: z.number().check(z.int(), z.nonnegative()),
        folders: z.number().check(z.int(), z.nonnegative()),
        tags: z.number().check(z.int(), z.nonnegative()),
        orderEntries: z.number().check(z.int(), z.nonnegative()),
        labels: z.number().check(z.int(), z.nonnegative()),
      }),
  })));
export type ImportLegacySessionOrganizationResponse = z.infer<typeof ImportLegacySessionOrganizationResponseSchema>;

import { z } from "zod/mini";

export const WORKOS_DIRECTORY_PAGE_SIZE = 100;
export const WORKOS_DIRECTORY_EVENT_TYPES = [
    "dsync.activated",
    "dsync.deleted",
    "dsync.group.created",
    "dsync.group.deleted",
    "dsync.group.updated",
    "dsync.group.user_added",
    "dsync.group.user_removed",
    "dsync.user.created",
    "dsync.user.deleted",
    "dsync.user.updated",
] as const;
export type WorkosDirectoryEventName = typeof WORKOS_DIRECTORY_EVENT_TYPES[number];

const NonEmptyStringSchema = z.string().check(z.minLength(1));
const ExternalIdSchema = NonEmptyStringSchema.check(z.maxLength(256));
const ExternalSubjectSchema = z.string().check(z.maxLength(512));
const ExternalEmailSchema = z.string().check(z.maxLength(320));
const ExternalLabelSchema = z.string().check(z.maxLength(256));
export const WorkosUserSchema = z.object({
    id: ExternalIdSchema,
    directoryId: ExternalIdSchema,
    organizationId: z.nullable(NonEmptyStringSchema.check(z.maxLength(512))),
    idpId: ExternalSubjectSchema,
    firstName: z.nullable(ExternalLabelSchema),
    lastName: z.nullable(ExternalLabelSchema),
    email: z.nullable(ExternalEmailSchema),
    state: z.enum(["active", "inactive"]),
    updatedAt: NonEmptyStringSchema,
});
export const WorkosGroupSchema = z.object({
    id: ExternalIdSchema,
    directoryId: ExternalIdSchema,
    organizationId: z.nullable(NonEmptyStringSchema.check(z.maxLength(512))),
    name: ExternalLabelSchema.check(z.minLength(1)),
    updatedAt: NonEmptyStringSchema,
});
export const WorkosGroupMembershipEventDataSchema = z.object({
    directoryId: NonEmptyStringSchema,
    user: WorkosUserSchema,
    group: WorkosGroupSchema,
});
export const WorkosDirectorySchema = z.object({
    id: ExternalIdSchema,
    organizationId: z.optional(NonEmptyStringSchema.check(z.maxLength(512))),
});
export const WorkosEventEnvelopeSchema = z.object({
    id: ExternalIdSchema,
    event: NonEmptyStringSchema,
    data: z.unknown(),
});
export const WorkosPageMetadataSchema = z.object({
    after: z.optional(z.nullable(NonEmptyStringSchema)),
});

type DirectoryBinding = Readonly<{ organizationId: string; directoryId: string }>;

export function isWorkosDirectoryMember(
    value: Readonly<{ directoryId: string; organizationId: string | null }>, binding: DirectoryBinding,
): boolean {
    return value.directoryId === binding.directoryId && value.organizationId === binding.organizationId;
}

export function projectWorkosDirectoryEvent(value: unknown, binding: DirectoryBinding) {
    const envelope = WorkosEventEnvelopeSchema.safeParse(value);
    if (!envelope.success) return null;
    const { id, event, data } = envelope.data;
    // The existing scanner must advance across every provider cursor in its ordered page.
    const cursor = { id, event: 'directory.cursor', data: null };
    switch (event) {
        case 'dsync.activated':
        case 'dsync.deleted': {
            const directory = WorkosDirectorySchema.safeParse(data);
            if (!directory.success) return { id, event, data: null };
            return directory.data.id === binding.directoryId && directory.data.organizationId === binding.organizationId
                ? { id, event, data: directory.data } : cursor;
        }
        case 'dsync.user.created':
        case 'dsync.user.deleted':
        case 'dsync.user.updated':
        case 'dsync.group.created':
        case 'dsync.group.deleted':
        case 'dsync.group.updated': {
            const schema = event.startsWith('dsync.user.') ? WorkosUserSchema : WorkosGroupSchema;
            const member = schema.safeParse(data);
            if (!member.success) return { id, event, data: null };
            return isWorkosDirectoryMember(member.data, binding) ? { id, event, data: member.data } : cursor;
        }
        case 'dsync.group.user_added':
        case 'dsync.group.user_removed': {
            const membership = WorkosGroupMembershipEventDataSchema.safeParse(data);
            if (!membership.success) return { id, event, data: null };
            return membership.data.directoryId === binding.directoryId
                && isWorkosDirectoryMember(membership.data.user, binding)
                && isWorkosDirectoryMember(membership.data.group, binding)
                ? { id, event, data: membership.data } : cursor;
        }
        default:
            return cursor;
    }
}

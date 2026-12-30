import type { WorkOS } from '@workos-inc/node';
import { z } from 'zod/mini';

import { PrivateBrokerStandingReadSchema } from '@/app/deployments/privateBroker/privateBrokerStandingRead';
import { mapWorkosDirectoryRequestError } from './workosDirectoryReadOutcome';

import {
    isWorkosDirectoryMember,
    projectWorkosDirectoryEvent,
    WORKOS_DIRECTORY_EVENT_TYPES,
    WORKOS_DIRECTORY_PAGE_SIZE,
    WorkosGroupSchema,
    WorkosUserSchema,
} from './workosDirectoryDocuments';

const identifier = z.string().check(z.minLength(1));
const after = z.optional(identifier);
export const WorkosDirectoryBrokerBindingSchema = z.strictObject({
    link: z.strictObject({
        bindOperationId: z.uuid(),
        organizationId: identifier,
        directoryId: identifier,
    }),
    permission: z.omit(PrivateBrokerStandingReadSchema.shape.scopedRead, { v: true, actionId: true }),
});
export type WorkosDirectoryBrokerBinding = z.output<typeof WorkosDirectoryBrokerBindingSchema>;

export const WorkosDirectoryPageRequestSchema = z.discriminatedUnion('kind', [
    z.strictObject({ kind: z.literal('users'), after, groupId: z.optional(identifier) }),
    z.strictObject({ kind: z.literal('groups'), after }),
    z.strictObject({ kind: z.literal('events'), after, rangeStart: z.optional(z.iso.datetime()) }),
]);

export async function organizationOwnsWorkosDirectory(client: WorkOS, organizationId: string, directoryId: string) {
    let after: string | undefined;
    const visited = new Set<string>();
    do {
        const page = await client.directorySync.listDirectories({ organizationId, limit: WORKOS_DIRECTORY_PAGE_SIZE, after });
        if (page.data.some(directory => directory.id === directoryId && directory.organizationId === organizationId)) return true;
        after = page.listMetadata.after ?? undefined;
        if (after && visited.has(after)) throw new Error('workos_invalid_response');
        if (after) visited.add(after);
    } while (after);
    return false;
}

export async function readWorkosDirectoryPage(
    client: WorkOS, binding: { organizationId: string; directoryId: string },
    input: z.output<typeof WorkosDirectoryPageRequestSchema>,
) {
    try {
        const { organizationId, directoryId } = binding;
        const pageOptions = { limit: WORKOS_DIRECTORY_PAGE_SIZE, after: input.after };
        if (input.kind === 'events') {
            const page = await client.events.listEvents({
                ...pageOptions, organizationId, order: 'asc', events: [...WORKOS_DIRECTORY_EVENT_TYPES], rangeStart: input.rangeStart,
            });
            return { data: page.data.map(event => projectWorkosDirectoryEvent(event, binding)),
                listMetadata: { after: page.listMetadata.after ?? null } };
        }

        const page = input.kind === 'users'
            ? await client.directorySync.listUsers({ ...pageOptions, ...(input.groupId ? { group: input.groupId } : { directory: directoryId }) })
            : await client.directorySync.listGroups({ ...pageOptions, directory: directoryId });
        const schema = input.kind === 'users' ? WorkosUserSchema : WorkosGroupSchema;
        const data = page.data.map(record => {
            const projected = schema.safeParse(record);
            // Keep the scanner's existing scope-mismatch failure without disclosing the row.
            return projected.success && isWorkosDirectoryMember(projected.data, binding) ? projected.data : null;
        });
        return { data, listMetadata: { after: page.listMetadata.after ?? null } };
    } catch (error) {
        const scope = input.kind === 'events' ? 'events' : input.kind === 'users' && input.groupId ? 'group' : 'directory';
        return mapWorkosDirectoryRequestError(error, scope);
    }
}

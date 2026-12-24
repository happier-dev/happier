import { lazyZodSchema } from '../lazyZodSchema.js';
import { z } from '../zodRuntimePolicy.js';

export const DatabaseAccessRefusalV1Schema = lazyZodSchema(() => z.enum([
    'database_editing_off', 'database_not_an_editor', 'database_agent_access_none', 'database_agent_access_read_only',
    'database_statistics_manage_required',
]));
export type DatabaseAccessRefusalV1 = z.infer<typeof DatabaseAccessRefusalV1Schema>;

const refusalMessages: Readonly<Record<DatabaseAccessRefusalV1, string>> = {
    database_editing_off: 'Editing is off for this database, so nothing was changed.',
    database_not_an_editor: 'Only this database’s editors can make changes, so nothing was changed.',
    database_agent_access_none: 'Agents can’t use this database. A person can allow it with the database’s Agents setting.',
    database_agent_access_read_only: 'Agents can only read this database, so nothing was changed. A person can allow changes with the database’s Agents setting.',
    database_statistics_manage_required: 'Only someone who manages this Environment can turn on database statistics.',
};

/** What a refused requester reads, Agent or person, beside the refusal code. */
export function databaseAccessRefusalMessageV1(refusal: DatabaseAccessRefusalV1): string {
    return refusalMessages[refusal];
}

/** The access decision for one requester. Database Actions and their presenters carry the same result. */
export const DatabaseAccessSummaryV1Schema = lazyZodSchema(() => z.strictObject({
    canRead: z.boolean(), canWrite: z.boolean(), reason: z.optional(DatabaseAccessRefusalV1Schema),
}));
export type DatabaseAccessSummaryV1 = z.infer<typeof DatabaseAccessSummaryV1Schema>;

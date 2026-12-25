import { z } from 'zod/mini';
import { projectZodProtocolSchema } from '@happier-dev/protocol/plugins/actions/internalProtocolZodAdapter';
import type { ProtocolComposableSchema, ProtocolSchemaInput } from '../protocol/protocolFacade.js';
import { DatabaseAccessSummaryV1Schema, DatabaseAgentAccessV1Schema } from './schemas/databaseAccess.js';

/** The result names the policy owner and carries the access summary for the current requester. */
const accessReadResult = z.discriminatedUnion('setBy', [
    z.strictObject({
        setBy: z.literal('machine'),
        agentAccess: DatabaseAgentAccessV1Schema,
        /** Nobody has chosen a level for this database, so the person's own Action approvals apply. */
        agentAccessIsDefault: z.optional(z.literal(true)),
        access: DatabaseAccessSummaryV1Schema,
    }),
    z.strictObject({
        setBy: z.literal('connectionOwner'),
        agentAccess: DatabaseAgentAccessV1Schema,
        access: DatabaseAccessSummaryV1Schema,
    }),
    z.strictObject({
        setBy: z.literal('environment'),
        serverId: z.string(),
        environmentId: z.string(),
        expectedRevision: z.number(),
        access: DatabaseAccessSummaryV1Schema,
    }),
]);
const readResult = projectZodProtocolSchema(accessReadResult);
export type DatabaseAccessReadResultV1 = ProtocolSchemaInput<typeof readResult>;
export const DatabaseAccessReadResultV1Schema: ProtocolComposableSchema<DatabaseAccessReadResultV1> =
    readResult;

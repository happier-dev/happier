import { z } from 'zod/mini';
import { AnalyticsViewSeriesMappingV1Schema } from '@happier-dev/database-protocol/v1';
import { DatabaseConnectionRefV1Schema, DatabaseStatementV1Schema, DatabaseValueV1Schema } from '@happier-dev/plugin-sdk/database';
import { asProtocolZod } from '@happier-dev/protocol/plugins/actions/internalProtocolZodAdapter';

export const HostedDatabaseViewDefinitionSchema = z.strictObject({
    statement: asProtocolZod(DatabaseStatementV1Schema),
    connectionRef: asProtocolZod(DatabaseConnectionRefV1Schema),
    parameters: z.array(z.strictObject({ name: z.string().check(z.minLength(1)),
        defaultValue: z.optional(asProtocolZod(DatabaseValueV1Schema)) })),
    series: z.optional(asProtocolZod(AnalyticsViewSeriesMappingV1Schema)),
    reportTable: z.optional(z.literal(true)),
});
export type HostedDatabaseViewDefinition = z.output<typeof HostedDatabaseViewDefinitionSchema>;

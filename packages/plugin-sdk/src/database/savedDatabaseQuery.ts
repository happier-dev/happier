import { projectZodProtocolSchema } from '@happier-dev/protocol/plugins/actions/internalProtocolZodAdapter';
import type { ProtocolSchemaOutput } from '../protocol/protocolFacade.js';
import * as schemas from './schemas/savedDatabaseQuery.js';
import { DatabaseStatementReadSavedQueryInputV1Schema as savedInput } from './schemas/databaseOperands.js';

export const DatabaseMaximumBytesBilledV1Schema = projectZodProtocolSchema(schemas.DatabaseMaximumBytesBilledV1Schema);
export const SavedDatabaseQueryRefV1Schema = projectZodProtocolSchema(schemas.SavedDatabaseQueryRefV1Schema);
export type SavedDatabaseQueryRefV1 = ProtocolSchemaOutput<typeof SavedDatabaseQueryRefV1Schema>;
export const SavedDatabaseQueryTrustStatusV1Schema = projectZodProtocolSchema(schemas.SavedDatabaseQueryTrustStatusV1Schema);
export type SavedDatabaseQueryTrustStatusV1 = ProtocolSchemaOutput<typeof SavedDatabaseQueryTrustStatusV1Schema>;
export const SavedDatabaseQueryRevisionContentV1Schema = projectZodProtocolSchema(schemas.SavedDatabaseQueryRevisionContentV1Schema);
export const SavedDatabaseQueryV1Schema = projectZodProtocolSchema(schemas.SavedDatabaseQueryV1Schema);
export type SavedDatabaseQueryV1 = ProtocolSchemaOutput<typeof SavedDatabaseQueryV1Schema>;
export const SavedDatabaseQueryReadResultV1Schema = projectZodProtocolSchema(schemas.SavedDatabaseQueryReadResultV1Schema);
export type SavedDatabaseQueryReadResultV1 = ProtocolSchemaOutput<typeof SavedDatabaseQueryReadResultV1Schema>;
export const SavedDatabaseQueryStatementOperandV1Schema = projectZodProtocolSchema(schemas.SavedDatabaseQueryStatementOperandV1Schema);
export type SavedDatabaseQueryStatementOperandV1 = ProtocolSchemaOutput<typeof SavedDatabaseQueryStatementOperandV1Schema>;
export const DatabaseStatementReadSavedQueryInputV1Schema = projectZodProtocolSchema(savedInput);
export type DatabaseStatementReadSavedQueryInputV1 = ProtocolSchemaOutput<typeof DatabaseStatementReadSavedQueryInputV1Schema>;

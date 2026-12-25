import { projectZodProtocolSchema } from '@happier-dev/protocol/plugins/actions/internalProtocolZodAdapter';

import type { ProtocolComposableSchema } from '../protocol/protocolFacade.js';
import type { SchemaOutput } from './schemaTypes.js';
import * as databaseValues from './schemas/databaseValues.js';

/** One database value, apart from the other database contracts so a form can load it alone. */
export const DatabaseValueV1Schema: ProtocolComposableSchema<SchemaOutput<'databaseValueV1'>> =
    projectZodProtocolSchema(databaseValues.DatabaseValueV1Schema);

import { defineProtocolLiteral, defineProtocolObject, defineProtocolString, defineProtocolUnion } from '@happier-dev/plugin-sdk/protocol';

const id = defineProtocolString({ minLength: 1 });

/** An exact execution placement, or no fixed placement for the caller's source. */
export const DatabaseSourcePlacementResultV1Schema = defineProtocolUnion([
    defineProtocolObject({ machineId: id, installationId: id }, { policy: 'closed' }),
    defineProtocolLiteral(null),
]);

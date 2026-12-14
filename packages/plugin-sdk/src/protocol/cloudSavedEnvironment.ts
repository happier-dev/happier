import { defineProtocolArray, defineProtocolLiteral, defineProtocolObject, defineProtocolString, defineProtocolUnion } from './protocolFacade.js';

const text = defineProtocolString({ minLength: 1 });
const boolean = defineProtocolUnion([defineProtocolLiteral(true), defineProtocolLiteral(false)]);
const closed = { policy: 'closed' } as const;

/** Value of an option returned by an Agent's saved Cloud environment Action. */
export const CloudSavedEnvironmentV1Schema = defineProtocolObject({
    id: text,
    name: text,
    repository: text.optional(),
    updatedAt: text.optional(),
    pinned: boolean.optional(),
    shared: boolean.optional(),
}, closed);

export type CloudSavedEnvironmentV1 = ReturnType<typeof CloudSavedEnvironmentV1Schema.parse>;

export const CloudSavedEnvironmentListV1Schema = defineProtocolObject({
    items: defineProtocolArray(CloudSavedEnvironmentV1Schema),
    nextCursor: text.optional(),
}, closed);

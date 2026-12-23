import { z } from 'zod/v4';
import type { PluginJsonSchema } from '@happier-dev/plugin-sdk/protocol';

export function designActionJsonSchema(input: z.core.$ZodType): PluginJsonSchema {
    return JSON.parse(JSON.stringify(z.toJSONSchema(input, { target: 'draft-07', io: 'input' }),
        (_, value: unknown) => {
            if (typeof value !== 'object' || value === null || !('type' in value) || !Array.isArray(value.type)) return value;
            const { type: variants, ...schema } = value;
            return { ...schema, anyOf: variants.map(type => ({ type })) };
        }));
}

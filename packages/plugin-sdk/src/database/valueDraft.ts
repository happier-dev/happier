import type { DatabaseValueV1 } from './schemaTypes.js';
import { DatabaseValueV1Schema } from './valueSchema.js';

/** An editable value can contain an incomplete number or other unbound text. */
export type DatabaseValueDraft = Readonly<{ type: DatabaseValueV1['type']; text: string; nativeType?: string }>;

export function readDatabaseValueDraft(input: DatabaseValueDraft): DatabaseValueV1 | undefined {
    const value = input.type === 'null' ? { type: input.type }
        : input.type === 'boolean' ? { type: input.type, value: input.text === 'true' ? true : input.text === 'false' ? false : undefined }
        : input.type === 'float' ? { type: input.type, value: ['NaN', 'Infinity', '-Infinity'].includes(input.text) ? input.text : input.text.trim() ? Number(input.text) : undefined }
        : input.type === 'binary' ? { type: input.type, encoding: 'base64', value: input.text }
        : input.type === 'temporal' ? { type: input.type, nativeType: input.nativeType, value: input.text }
        : { type: input.type, value: input.text };
    if (input.type === 'json') {
        try { JSON.parse(input.text); } catch { return undefined; }
    }
    const parsed = DatabaseValueV1Schema.safeParse(value);
    return parsed.success ? parsed.data : undefined;
}

export function toDatabaseValueDraft(value: DatabaseValueV1): DatabaseValueDraft {
    return { type: value.type, text: value.type === 'null' ? '' : String(value.value),
        ...(value.type === 'temporal' ? { nativeType: value.nativeType } : {}) };
}

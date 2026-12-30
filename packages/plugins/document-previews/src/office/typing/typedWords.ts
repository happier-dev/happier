import {
    defineProtocolArray as array,
    defineProtocolLiteral as literal,
    defineProtocolNumber as number,
    defineProtocolObject as object,
    defineProtocolString as string,
    defineProtocolUnion as union,
} from '@happier-dev/plugin-sdk/protocol';
import type { PluginUiHostApi } from '@happier-dev/plugin-sdk/ui';

import { OfficePlaceSchema, type OfficeSource } from '../address.js';

const closed = { policy: 'closed' } as const;
const boolean = union([literal(true), literal(false)]);
const TypedWordsSchema = object({
    /** The version these words were typed on. They never go over a later one without a question. */
    revision: string({ minLength: 1 }),
    words: array(object({
        place: OfficePlaceSchema, label: string(), typed: string(), shown: string(),
        base: object({
            ok: literal(true), input: union([literal('number'), literal('text'), literal('lines')]), typed: string(), shown: string(),
            name: string().optional(), numberFormat: string().optional(), date1904: boolean.optional(),
            slideShape: object({ part: string(), sourceId: number() }, closed).optional(),
            cellValue: union([string(), number(), boolean, literal(null)]).optional(),
        }, closed),
    }, closed), { minItems: 1 }),
}, closed);
export type TypedWords = ReturnType<typeof TypedWordsSchema.parse>;

/** Typing goes on without a host request for each letter; the words follow when the hand rests. */
const RESTS_MS = 400;

/** Typed words that aren't saved yet, on this device only: a page built anew, or reloaded, gives them back. */
export function typedWordsOnDevice(host: Partial<Pick<PluginUiHostApi, 'deviceState'>>, source: OfficeSource) {
    const key = `typed:${JSON.stringify(source.kind === 'artifact' ? [source.artifactId] : [source.workspaceId, source.machineId, source.path])}`;
    let next: TypedWords | null | undefined;
    let answered: ((stored: boolean) => void) | undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let stands = false;

    function flush() {
        clearTimeout(timer);
        if (next === undefined || !host.deviceState) return;
        const words = next;
        const answer = answered;
        next = undefined;
        if (!words && !stands) return;
        stands = words !== null;
        // JSON leaves out what a place doesn't have; the host's message takes no undefined.
        void host.deviceState(words ? { operation: 'write', key, value: JSON.parse(JSON.stringify(words)) } : { operation: 'remove', key })
            .then(result => result.status === 'ready', () => false).then(stored => answer?.(stored));
    }

    return {
        async read(): Promise<TypedWords | null> {
            try {
                const result = await host.deviceState?.({ operation: 'read', key });
                if (result?.status !== 'ready' || result.value === null) return null;
                stands = true;
                return TypedWordsSchema.parse(result.value);
            } catch {
                return null;
            }
        },
        /** `null`: saved, cancelled or left for the other version. That is written at once. */
        keep(words: TypedWords | null, whenAnswered?: (stored: boolean) => void) {
            next = words;
            answered = whenAnswered;
            clearTimeout(timer);
            if (words) timer = setTimeout(flush, RESTS_MS);
            else flush();
        },
        flush,
    };
}

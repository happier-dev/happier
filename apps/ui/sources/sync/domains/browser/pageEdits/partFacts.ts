import { z } from 'zod';

import { pageEditorStyleProperties } from './types';

const target = z.object({ kind: z.literal('selector'), selector: z.string().min(1), matchCount: z.number().int().positive() });
const reference = z.object({
    kind: z.enum(['heading', 'text', 'link', 'image', 'button', 'box', 'form']),
    tag: z.string().min(1),
    partName: z.string().nullable(),
    target,
});

export const listedPagePartsSchema = z.object({
    kind: z.literal('parts'),
    parts: z.array(z.object({ kind: reference.shape.kind, name: z.string(), under: z.string().nullable() })),
});

export const pageEditorRectSchema = z.object({
    x: z.number(), y: z.number(), width: z.number().nonnegative(), height: z.number().nonnegative(),
});

export const pickedPagePartSchema = z.object({
    kind: z.literal('picked'),
    part: reference.extend({
        words: z.string().nullable(),
        styles: z.partialRecord(z.enum(pageEditorStyleProperties), z.string()),
        rect: pageEditorRectSchema,
        fallback: z.object({ ordinal: z.number().int().positive(), within: z.string().nullable() }).nullable(),
        matchCount: z.number().int().positive(),
        parents: z.array(reference),
        previous: reference.nullable(),
        next: reference.nullable(),
        pageColors: z.array(z.string()),
        linkAddress: z.string().nullable(),
        imageAddress: z.string().nullable(),
        sameParts: z.number().int().positive(),
        allTarget: target.optional(),
    }),
});

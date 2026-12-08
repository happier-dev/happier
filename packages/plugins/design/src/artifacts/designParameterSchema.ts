import { z } from 'zod/v4';
import { designId, isDesignCssProperty, isDesignCssValue } from './designMarkup.js';

const parameterKey = z.string().regex(/^[a-zA-Z][a-zA-Z0-9_-]*$/u);
const parameterLabel = { key: parameterKey, label: z.string().min(1), section: z.string().optional(), description: z.string().optional() };
const parameterField = { ...parameterLabel, required: z.boolean().optional() };
const cssParameterValue = z.string().trim().min(1).refine(isDesignCssValue);
const parameterToken = z.string().refine(token => token.startsWith('--') && isDesignCssProperty(token)).optional();

export function isDesignParameterRangeValue(range: { min: number; max: number; step?: number }, value: number): boolean {
    if (!Number.isFinite(value) || value < range.min || value > range.max) return false;
    if (range.step === undefined) return true;
    const steps = (value - range.min) / range.step;
    return Number.isFinite(steps) && Math.abs(steps - Math.round(steps)) <= Number.EPSILON * Math.max(1, steps) * 4;
}

export const DesignParameterV1Schema = z.discriminatedUnion('kind', [
    z.strictObject({ ...parameterField, kind: z.literal('text'), defaultValue: z.string().optional(), multiline: z.boolean().optional() }),
    z.strictObject({ ...parameterField, kind: z.literal('image'), defaultAssetId: z.optional(designId) }),
    z.strictObject({ ...parameterField, kind: z.literal('color'), token: parameterToken, swatches: z.array(cssParameterValue).optional(),
        defaultValue: cssParameterValue.optional() }),
    z.strictObject({ ...parameterField, kind: z.literal('range'), token: parameterToken, min: z.number(), max: z.number(),
        step: z.number().positive().optional(), unit: z.string().regex(/^(?:[a-zA-Z]+|%)$/u).optional(), defaultValue: z.number().optional() })
        .refine(range => range.min <= range.max && (range.defaultValue === undefined || isDesignParameterRangeValue(range, range.defaultValue))),
    z.strictObject({ ...parameterField, kind: z.literal('enum'), options: z.array(z.string().min(1)).min(1), token: parameterToken,
        defaultValue: z.string().optional() })
        .refine(parameter => new Set(parameter.options).size === parameter.options.length
            && (parameter.defaultValue === undefined || parameter.options.includes(parameter.defaultValue))),
    z.strictObject({ ...parameterLabel, kind: z.literal('boolean'), defaultValue: z.boolean().optional() }),
    z.strictObject({ ...parameterField, kind: z.literal('mode'), defaultModeId: z.optional(designId) }),
]);

export type DesignParameterV1 = z.infer<typeof DesignParameterV1Schema>;
export const DesignParametersV1Schema = z.array(DesignParameterV1Schema)
    .refine(parameters => new Set(parameters.map(parameter => parameter.key)).size === parameters.length, {
        message: 'Design parameter keys must be unique.',
    });

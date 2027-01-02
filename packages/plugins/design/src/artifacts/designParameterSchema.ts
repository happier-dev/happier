import { z } from 'zod';
import { designId, isDesignCssProperty, isDesignCssValue } from './designMarkup.js';

export const DesignParameterKeyV1Schema = z.string().regex(/^[a-zA-Z][a-zA-Z0-9_-]*$/u);
const parameterLabel = { key: DesignParameterKeyV1Schema, label: z.string().min(1), section: z.string().optional(), description: z.string().optional(), showWhen: DesignParameterKeyV1Schema.optional() };
const parameterField = { ...parameterLabel, required: z.boolean().optional() };

const CSS_NAMED_COLORS = new Set([
    'transparent', 'currentcolor',
    'aliceblue', 'antiquewhite', 'aqua', 'aquamarine', 'azure', 'beige', 'bisque', 'black', 'blanchedalmond',
    'blue', 'blueviolet', 'brown', 'burlywood', 'cadetblue', 'chartreuse', 'chocolate', 'coral', 'cornflowerblue',
    'cornsilk', 'crimson', 'cyan', 'darkblue', 'darkcyan', 'darkgoldenrod', 'darkgray', 'darkgreen', 'darkgrey',
    'darkkhaki', 'darkmagenta', 'darkolivegreen', 'darkorange', 'darkorchid', 'darkred', 'darksalmon', 'darkseagreen',
    'darkslateblue', 'darkslategray', 'darkslategrey', 'darkturquoise', 'darkviolet', 'deeppink', 'deepskyblue',
    'dimgray', 'dimgrey', 'dodgerblue', 'firebrick', 'floralwhite', 'forestgreen', 'fuchsia', 'gainsboro', 'ghostwhite',
    'gold', 'goldenrod', 'gray', 'green', 'greenyellow', 'grey', 'honeydew', 'hotpink', 'indianred', 'indigo', 'ivory',
    'khaki', 'lavender', 'lavenderblush', 'lawngreen', 'lemonchiffon', 'lightblue', 'lightcoral', 'lightcyan',
    'lightgoldenrodyellow', 'lightgray', 'lightgreen', 'lightgrey', 'lightpink', 'lightsalmon', 'lightseagreen',
    'lightskyblue', 'lightslategray', 'lightslategrey', 'lightsteelblue', 'lightyellow', 'lime', 'limegreen', 'linen',
    'magenta', 'maroon', 'mediumaquamarine', 'mediumblue', 'mediumorchid', 'mediumpurple', 'mediumseagreen',
    'mediumslateblue', 'mediumspringgreen', 'mediumturquoise', 'mediumvioletred', 'midnightblue', 'mintcream',
    'mistyrose', 'moccasin', 'navajowhite', 'navy', 'oldlace', 'olive', 'olivedrab', 'orange', 'orangered', 'orchid',
    'palegoldenrod', 'palegreen', 'paleturquoise', 'palevioletred', 'papayawhip', 'peachpuff', 'peru', 'pink', 'plum',
    'powderblue', 'purple', 'rebeccapurple', 'red', 'rosybrown', 'royalblue', 'saddlebrown', 'salmon', 'sandybrown',
    'seagreen', 'seashell', 'sienna', 'silver', 'skyblue', 'slateblue', 'slategray', 'slategrey', 'snow', 'springgreen',
    'steelblue', 'tan', 'teal', 'thistle', 'tomato', 'turquoise', 'violet', 'wheat', 'white', 'whitesmoke', 'yellow',
    'yellowgreen',
]);

const HEX_COLOR_RE = /^#(?:[0-9a-fA-F]{3,4}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})$/u;
const COLOR_FUNC_RE = /^(?:rgba?|hsla?|hwb|lab|lch|oklab|oklch|color|color-mix|light-dark)\([^;{}]+\)$/iu;
const VAR_TOKEN_RE = /^var\(\s*--[a-zA-Z0-9_-]+(?:\s*,[^;{}]+)?\s*\)$/u;

/** Validates CSS color literals, color functions, and custom-property token references (rejecting arbitrary identifiers and url()). */
export function isDesignColorValue(value: string): boolean {
    const trimmed = value.trim();
    if (!trimmed || !isDesignCssValue(trimmed)) return false;
    if (/\burl\s*\(/iu.test(trimmed)) return false;
    if (HEX_COLOR_RE.test(trimmed)) return true;
    if (CSS_NAMED_COLORS.has(trimmed.toLowerCase())) return true;
    if (VAR_TOKEN_RE.test(trimmed)) return true;
    if (COLOR_FUNC_RE.test(trimmed)) {
        let depth = 0;
        for (const ch of trimmed) {
            if (ch === '(') depth += 1;
            else if (ch === ')') {
                depth -= 1;
                if (depth < 0) return false;
            }
        }
        return depth === 0;
    }
    return false;
}

const colorParameterValue = z.string().trim().min(1).refine(isDesignColorValue, { message: 'Use a supported CSS color or color token.' });
const parameterToken = z.string().refine(token => token.startsWith('--') && isDesignCssProperty(token), { message: 'Use a CSS custom property name.' }).optional();

export function isDesignParameterRangeValue(range: { min: number; max: number; step?: number }, value: number): boolean {
    if (!Number.isFinite(value) || value < range.min || value > range.max) return false;
    if (range.step === undefined) return true;
    const steps = (value - range.min) / range.step;
    return Number.isFinite(steps) && Math.abs(steps - Math.round(steps)) <= Number.EPSILON * Math.max(1, steps) * 4;
}

export const DesignParameterV1Schema = z.discriminatedUnion('kind', [
    z.strictObject({ ...parameterField, kind: z.literal('text'), defaultValue: z.string().optional(), multiline: z.boolean().optional() }),
    z.strictObject({ ...parameterField, kind: z.literal('image'), defaultAssetId: z.optional(designId) }),
    z.strictObject({ ...parameterField, kind: z.literal('color'), token: parameterToken, swatches: z.array(colorParameterValue).optional(),
        defaultValue: colorParameterValue.optional() }),
    z.strictObject({ ...parameterField, kind: z.literal('range'), token: parameterToken, min: z.number(), max: z.number(),
        step: z.number().positive().optional(), unit: z.string().regex(/^(?:[a-zA-Z]+|%)$/u).optional(), defaultValue: z.number().optional() })
        .refine(range => range.min <= range.max && (range.defaultValue === undefined || isDesignParameterRangeValue(range, range.defaultValue)),
            { message: 'The minimum must be at most the maximum, and the default must fit the range and step.' }),
    z.strictObject({ ...parameterField, kind: z.literal('enum'), options: z.array(z.string().min(1)).min(1), token: parameterToken,
        defaultValue: z.string().optional() })
        .refine(parameter => new Set(parameter.options).size === parameter.options.length
            && (parameter.defaultValue === undefined || parameter.options.includes(parameter.defaultValue)),
        { message: 'Options must be unique and include the default when one is given.' }),
    z.strictObject({ ...parameterLabel, kind: z.literal('boolean'), defaultValue: z.boolean().optional() }),
    z.strictObject({ ...parameterField, kind: z.literal('mode'), defaultModeId: z.optional(designId) }),
]);

export type DesignParameterV1 = z.infer<typeof DesignParameterV1Schema>;
export const DesignParametersV1Schema = z.array(DesignParameterV1Schema)
    .refine(parameters => new Set(parameters.map(parameter => parameter.key)).size === parameters.length, {
        message: 'Design parameter keys must be unique.',
    });

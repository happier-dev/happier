import { createAnswerReadSchema } from '../json/storedReadSchema.js';
import { lazyZodSchema } from '../lazyZodSchema.js';
import { type core, z } from '../zodRuntimePolicy.js';

const nonempty = () => z.string().check(z.minLength(1));
const matchCount = () => z.number().check(z.int(), z.positive());

export const DeploymentPageTargetV1Schema = lazyZodSchema(() => z.discriminatedUnion('kind', [
    z.strictObject({ kind: z.literal('id'), id: nonempty(), matchCount: matchCount() }),
    z.strictObject({ kind: z.literal('data'), attribute: z.string().check(z.regex(/^data-[a-z0-9_.:-]+$/u)), value: z.string(), matchCount: matchCount() }),
    z.strictObject({ kind: z.literal('selector'), selector: nonempty(), matchCount: matchCount() }),
]));
export type DeploymentPageTargetV1 = z.infer<typeof DeploymentPageTargetV1Schema>;

export const DeploymentPagePartV1Schema = lazyZodSchema(() => z.discriminatedUnion('kind', [
    z.strictObject({ kind: z.literal('text'), text: z.string() }),
    z.strictObject({ kind: z.literal('button'), text: z.string() }),
    z.strictObject({ kind: z.literal('link'), text: z.string(), href: nonempty() }),
    z.strictObject({ kind: z.literal('image'), src: nonempty(), alt: z.string() }),
    z.strictObject({ kind: z.literal('box'), text: z.optional(z.string()) }),
]));
export type DeploymentPagePartV1 = z.infer<typeof DeploymentPagePartV1Schema>;

function deploymentPageEditSchema<T extends Record<string, core.$ZodType>>(fields: T) {
    const base = { ...fields, target: DeploymentPageTargetV1Schema };
    return z.discriminatedUnion('kind', [
        z.strictObject({ ...base, kind: z.literal('text'), text: z.string() }),
        z.strictObject({ ...base, kind: z.literal('style'), property: z.string().check(z.regex(/^(?:--[\w-]+|[a-z][a-z-]*)$/u)), value: z.string() }),
        z.strictObject({ ...base, kind: z.literal('image'), src: nonempty(), alt: z.optional(z.string()) }),
        z.strictObject({ ...base, kind: z.literal('link'), href: nonempty() }),
        z.strictObject({ ...base, kind: z.literal('hidden'), hidden: z.boolean() }),
        z.strictObject({ ...base, kind: z.literal('move'), relativeTo: DeploymentPageTargetV1Schema, position: z.enum(['before', 'after']) }),
        z.strictObject({ ...base, kind: z.literal('insert'), position: z.enum(['before', 'after', 'prepend', 'append']), part: DeploymentPagePartV1Schema }),
    ]);
}
export const DeploymentPageEditPayloadV1Schema = lazyZodSchema(() => deploymentPageEditSchema({}));
export const DeploymentPageEditV1Schema = lazyZodSchema(() => deploymentPageEditSchema({ id: nonempty() }));
export type DeploymentPageEditV1 = z.infer<typeof DeploymentPageEditV1Schema>;

function deploymentPageEventRuleSchema<T extends Record<string, core.$ZodType>>(fields: T) {
    const base = { ...fields, name: nonempty() };
    const targets = z.array(DeploymentPageTargetV1Schema).check(z.minLength(1));
    return z.discriminatedUnion('kind', [
        z.strictObject({ ...base, kind: z.literal('pageOpen') }),
        z.strictObject({ ...base, kind: z.literal('press'), targets }),
        z.strictObject({ ...base, kind: z.literal('visible'), targets }),
        z.strictObject({ ...base, kind: z.literal('submitConfirmed'), targets, confirmation: DeploymentPageTargetV1Schema }),
    ]);
}
export const DeploymentPageEventRulePayloadV1Schema = lazyZodSchema(() => deploymentPageEventRuleSchema({}));
export const DeploymentPageEventRuleV1Schema = lazyZodSchema(() => deploymentPageEventRuleSchema({ id: nonempty() }));
export type DeploymentPageEventRuleV1 = z.infer<typeof DeploymentPageEventRuleV1Schema>;

export const DeploymentPageEditRevisionV1Schema = lazyZodSchema(() => z.strictObject({
    v: z.literal(1),
    paths: z.array(z.string().check(z.regex(/^\/[^?#]*$/u))).check(z.minLength(1)),
    edits: z.array(DeploymentPageEditV1Schema),
    events: z.array(DeploymentPageEventRuleV1Schema),
    css: z.optional(nonempty()),
    /** The site owner is responsible for module initialization effects. Put managed effects in start and release them in cleanup. */
    script: z.optional(nonempty()),
}));
export const DeploymentPageEditRevisionV1AnswerSchema: typeof DeploymentPageEditRevisionV1Schema =
  createAnswerReadSchema(DeploymentPageEditRevisionV1Schema);
export type DeploymentPageEditRevisionV1 = z.infer<typeof DeploymentPageEditRevisionV1Schema>;

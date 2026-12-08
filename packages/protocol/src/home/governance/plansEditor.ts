import { lazyZodSchema } from '../../lazyZodSchema.js';
import { z } from '../../zodRuntimePolicy.js';
import { PlansConfigV1Schema } from '../../plans/accountPlanV1.js';

const PlanEditorFieldV1Schema = lazyZodSchema(() => z.strictObject({
  path: z.string().check(z.minLength(1)),
  protocolDefault: z.nullable(z.int()),
  effectiveValue: z.nullable(z.int()),
  overrideValue: z.optional(z.nullable(z.int())),
  isOverridden: z.boolean(),
}));

export const HomePlansEditorReadInputV1Schema = lazyZodSchema(() => z.strictObject({}));
export const HomePlansEditorReadV1Schema = lazyZodSchema(() => z.strictObject({
  revision: z.int().check(z.minimum(0)),
  catalog: PlansConfigV1Schema,
  effective: PlansConfigV1Schema,
  fields: z.array(PlanEditorFieldV1Schema),
  scheduled: z.nullable(z.strictObject({
    effectiveAt: z.iso.datetime(),
    fields: z.array(PlanEditorFieldV1Schema),
  })),
}));

const PlanEditorChangeV1Schema = lazyZodSchema(() => z.union([
  z.strictObject({ path: z.string().check(z.minLength(1)), value: z.nullable(z.int().check(z.minimum(0))) }),
  z.strictObject({ path: z.string().check(z.minLength(1)), reset: z.literal(true) }),
]));
export const HomePlansEditorPreviewInputV1Schema = lazyZodSchema(() => z.strictObject({
  changes: z.array(PlanEditorChangeV1Schema),
  resetAll: z.optional(z.literal(true)),
  effectiveAt: z.optional(z.iso.datetime()),
}));
export const HomePlansEditorApplyInputV1Schema = lazyZodSchema(() => z.strictObject({
  expectedRevision: z.int().check(z.minimum(0)),
  changes: z.array(PlanEditorChangeV1Schema),
  resetAll: z.optional(z.literal(true)),
  effectiveAt: z.optional(z.iso.datetime()),
}));

export const HomePlansEditorPreviewV1Schema = lazyZodSchema(() => z.strictObject({
  candidate: PlansConfigV1Schema,
  impact: z.union([
    z.strictObject({ status: z.enum(['invalid', 'unavailable']) }),
    z.strictObject({
      status: z.literal('ok'), affectedAccounts: z.int().check(z.minimum(0)), graceChanged: z.boolean(),
      plans: z.array(z.strictObject({ planId: z.string(), changedLimits: z.array(z.string()),
        affectedAccounts: z.int(), affectedTeams: z.int() })),
      alwaysOn: z.strictObject({
        managedServers: z.strictObject({ enrolled: z.int(), overLimit: z.int() }),
        serverMonitors: z.strictObject({ configured: z.int(), overLimit: z.int() }),
      }),
    }),
  ]),
}));

export type HomePlansEditorReadV1 = z.infer<typeof HomePlansEditorReadV1Schema>;
export type HomePlansEditorPreviewInputV1 = z.infer<typeof HomePlansEditorPreviewInputV1Schema>;
export type HomePlansEditorApplyInputV1 = z.infer<typeof HomePlansEditorApplyInputV1Schema>;

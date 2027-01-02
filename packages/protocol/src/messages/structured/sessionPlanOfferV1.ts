import { lazyZodSchema } from '../../lazyZodSchema.js';
import { z } from '../../zodRuntimePolicy.js';
import { AuthoredPlanV1Schema, PlanOutputSectionV1Schema, PlanOutputTasksV1Schema, PlanStepAgentV1Schema } from './planOutputV1.js';

export const SESSION_PLAN_OFFER_META_KIND_V1 = 'session_plan_offer.v1';

const responseIdentity = () => z.optional(z.string().check(z.uuid()));

const begunParts = () => z.array(z.strictObject({
  title: z.string().check(z.trim(), z.minLength(1)),
  taskId: z.optional(z.string().check(z.minLength(1))),
}));

export const SessionPlanOfferInputV1Schema = lazyZodSchema(() => z.strictObject({
  sessionId: z.optional(z.string().check(z.minLength(1))),
  mode: z.enum(['wait', 'continue']),
  plan: AuthoredPlanV1Schema,
  begunParts: z.optional(begunParts()),
}).check(z.refine(({ plan, begunParts }) => {
  if (!begunParts?.length) return true;
  const taskIds = new Set(plan.tasks?.map(task => task.id));
  return begunParts.every(part => part.taskId === undefined || taskIds.has(part.taskId));
}, { path: ['begunParts'], message: 'A begun part’s taskId must name a Task in the plan' })));
export type SessionPlanOfferInputV1 = z.infer<typeof SessionPlanOfferInputV1Schema>;

export const SessionPlanOfferToolInputV1Schema = lazyZodSchema(() => {
  const { summary } = AuthoredPlanV1Schema.shape;
  const { title: sectionTitle, items } = PlanOutputSectionV1Schema.shape;
  const { id, title, blockedBy } = PlanOutputTasksV1Schema.def.element.shape;
  const [lead, atStart] = PlanStepAgentV1Schema.def.options;

  // Allow fields discovered on demand through action_spec_get.
  return z.looseObject({
    mode: SessionPlanOfferInputV1Schema.shape.mode,
    plan: z.looseObject({
      summary,
      sections: z.array(z.looseObject({ title: sectionTitle, items: z.array(items.def.element) })),
      tasks: z.optional(z.array(z.looseObject({
        id,
        title,
        agent: z.optional(z.union([lead, atStart, z.looseObject({})])),
        blockedBy,
      }))),
    }),
  });
});

export const SessionPlanOfferResponseV1Schema = lazyZodSchema(() => z.strictObject({
  offerId: z.string().check(z.minLength(1)),
  responseId: responseIdentity(),
  decision: z.enum(['start', 'change', 'decline', 'wait', 'check_start']),
}));

export type SessionPlanOfferResponseV1 = z.infer<typeof SessionPlanOfferResponseV1Schema>;

export const SessionPlanOfferOutputV1Schema = lazyZodSchema(() => z.strictObject({
  offerId: z.string().check(z.minLength(1)),
}));

// Shared transcript projection. Private response targets stay in the Session request store.
export const SessionPlanOfferV1Schema = lazyZodSchema(() => z.strictObject({
  mode: SessionPlanOfferInputV1Schema.shape.mode,
  plan: AuthoredPlanV1Schema,
  offerId: z.string().check(z.minLength(1)),
  responseId: responseIdentity(),
  held: z.boolean(),
  status: z.enum(['continuing', 'waiting', 'changed', 'started', 'replaced', 'declined']),
  begunParts: z.optional(begunParts()),
  revisesOfferId: z.optional(z.string().check(z.minLength(1))),
  replacedByOfferId: z.optional(z.string().check(z.minLength(1))),
}));
export type SessionPlanOfferV1 = z.infer<typeof SessionPlanOfferV1Schema>;

export const WaitingSessionPlanOfferV1Schema = lazyZodSchema(() => z.strictObject({
  offer: SessionPlanOfferV1Schema,
  createdAt: z.number().check(z.int(), z.nonnegative()),
  hold: z.optional(z.strictObject({
    modeId: z.string().check(z.minLength(1)),
    updatedAt: z.number().check(z.int(), z.nonnegative()),
    personOwned: z.optional(z.literal(true)),
  })),
  responseTarget: z.optional(z.strictObject({
    sourceTurnId: z.string().check(z.minLength(1)),
    sourceInputId: z.optional(z.string().check(z.minLength(1))),
  })),
}));
export type WaitingSessionPlanOfferV1 = z.infer<typeof WaitingSessionPlanOfferV1Schema>;

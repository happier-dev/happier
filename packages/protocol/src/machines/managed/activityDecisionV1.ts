import * as z from '../../zodRuntimePolicy.js';
import { lazyDefinition } from '../../lazyZodSchema.js';

const maintenanceReasons = ['session', 'finite', 'terminal', 'service', 'transfer',
  'handoff', 'sync', 'setup', 'input', 'execution_run', 'workflow_run', 'agents', 'attention', 'coverage_unknown'] as const;

export const MachineMaintenanceReasonV1Schema = lazyDefinition(() => z.enum(maintenanceReasons));
export type MachineMaintenanceReasonV1 = z.infer<typeof MachineMaintenanceReasonV1Schema>;

/** Content-free projection; live inventory and owner references stay host-internal. */
export const ManagedActivityReasonV1Schema = lazyDefinition(() => z.enum([...maintenanceReasons, 'automation_assignment']));
export type ManagedActivityReasonV1 = z.infer<typeof ManagedActivityReasonV1Schema>;
export const ActivityDecisionV1Schema = lazyDefinition(() => {
  const reasons = z.array(ManagedActivityReasonV1Schema);
  return z.discriminatedUnion('kind', [
    z.strictObject({ kind: z.literal('busy'), reasons }),
    z.strictObject({ kind: z.literal('unknown'), reasons }),
    z.strictObject({ kind: z.literal('idle'), since: z.number().check(z.gte(0)) }),
  ]);
});
export type ActivityDecisionV1 = Readonly<z.infer<typeof ActivityDecisionV1Schema>>;

/** Content-free heartbeat projection; the Machine's presence timestamp anchors freshness. */
export const ManagedActivityPresenceV1Schema = lazyDefinition(() => z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('busy') }),
  z.strictObject({ kind: z.literal('unknown') }),
  z.strictObject({ kind: z.literal('idle'), since: z.number().check(z.gte(0)) }),
]));
export type ManagedActivityPresenceV1 = Readonly<z.infer<typeof ManagedActivityPresenceV1Schema>>;

export function projectManagedActivityPresenceV1(decision: ActivityDecisionV1): ManagedActivityPresenceV1 {
  return decision.kind === 'idle' ? { kind: 'idle', since: decision.since } : { kind: decision.kind };
}

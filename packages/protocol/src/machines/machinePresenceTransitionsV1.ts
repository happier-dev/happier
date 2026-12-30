import { z } from '../zodRuntimePolicy.js';
import { lazyZodSchema } from '../lazyZodSchema.js';
import { AutomationEventAdmitDefinitionSelectorV1Schema } from '../automations/automationEventAdmissionSelectorV1.js';

export const MachinePresenceTransitionKindV1Schema = lazyZodSchema(() => z.enum(['offline', 'online']));
export type MachinePresenceTransitionKindV1 = z.infer<typeof MachinePresenceTransitionKindV1Schema>;

const occurrence = lazyZodSchema(() => z.strictObject({
  revision: z.number().check(z.int(), z.minimum(1)),
  occurredAt: z.number().check(z.int(), z.minimum(0)),
}));
/** Latest occurrence of each polarity, not a historical transition journal. */
export const MachinePresenceTransitionsV1Schema = lazyZodSchema(() => z.strictObject({
  v: z.literal(1), revision: z.number().check(z.int(), z.minimum(1)),
  offline: z.nullable(occurrence), online: z.nullable(occurrence),
}));
export type MachinePresenceTransitionsV1 = z.infer<typeof MachinePresenceTransitionsV1Schema>;
export const MACHINE_PRESENCE_EVENTS_PROJECTION_V1 = 'application/json;happier-machine-projection=presence-events-v1';

export const MACHINE_CARETAKING_OBSERVATION_PROJECTION_V1 = 'application/json;happier-machine-projection=caretaking-observation-v1';

const observationTime = lazyZodSchema(() => z.number().check(z.int(), z.nonnegative()));
/** Owner-scoped status carried only on an explicit Machine detail read. Times are Unix milliseconds. */
export const MachineCaretakingObservationV1Schema = lazyZodSchema(() => z.object({
  /** This Home currently has a live caretaking enrollment for the Machine. */
  watching: z.literal(true),
  /** Beginning of the current outage after the Home has reached its existing outage deadline. */
  downSince: z.nullable(observationTime),
  /** When the Home stored the current outage notice in the Account Inbox. */
  toldAt: z.nullable(observationTime),
  /** Latest observation retained by the Home, whether from the Machine or the outage check. */
  lastLookedAt: z.nullable(observationTime),
}));
export type MachineCaretakingObservationV1 = z.infer<typeof MachineCaretakingObservationV1Schema>;

/** Recipient-specific structural candidates; authored definitions stay private.
 * This travels on the existing Account change feed, not a transition journal. */
export const MachinePresenceAutomationOccurrenceV1Schema = lazyZodSchema(() => z.strictObject({
  v: z.literal(1), serverId: z.string().check(z.minLength(1)),
  machineId: z.string().check(z.minLength(1)),
  transition: MachinePresenceTransitionKindV1Schema,
  ...occurrence.shape,
  definitions: z.array(AutomationEventAdmitDefinitionSelectorV1Schema),
}));
export type MachinePresenceAutomationOccurrenceV1 = z.infer<typeof MachinePresenceAutomationOccurrenceV1Schema>;
export function readMachinePresenceAutomationOccurrenceV1(hint: unknown): MachinePresenceAutomationOccurrenceV1 | null {
  if (hint === null || typeof hint !== 'object' || !('machinePresence' in hint)) return null;
  const parsed = MachinePresenceAutomationOccurrenceV1Schema.safeParse(hint.machinePresence);
  return parsed.success ? parsed.data : null;
}
export const MachinePresenceReadInputV1Schema = lazyZodSchema(() => z.strictObject({
  serverId: z.string().check(z.minLength(1)), machineId: z.string().check(z.minLength(1)),
}));

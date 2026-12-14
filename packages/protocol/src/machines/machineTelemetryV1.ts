import { z } from 'zod';

import { lazySchema } from '../lazySchema.js';

export const MACHINE_SLEEP_INHIBITION_PROVIDERS = [
  'caffeinate',
  'windows_execution_state',
  'powertoys_awake',
  'none',
] as const;

export type MachineSleepInhibitionProvider = (typeof MACHINE_SLEEP_INHIBITION_PROVIDERS)[number];

export const MachineSleepInhibitionStatusV1Schema = lazySchema(() => z.object({
  v: z.literal(1).default(1),
  active: z.boolean(),
  provider: z.enum(MACHINE_SLEEP_INHIBITION_PROVIDERS).default('none').catch('none'),
  startedAtMs: z.number().int().nonnegative().nullable().default(null),
  expiresAtMs: z.number().int().nonnegative().nullable().default(null),
}).passthrough());

export type MachineSleepInhibitionStatusV1 = z.infer<typeof MachineSleepInhibitionStatusV1Schema>;

/**
 * Daemon heartbeat facts shown as badges in the machine list. All fields are
 * best-effort snapshots: a platform that cannot observe a value reports null
 * rather than inventing one.
 */
export const MachineTelemetryV1Schema = lazySchema(() => z.object({
  v: z.literal(1).default(1),
  sampledAtMs: z.number().int().nonnegative(),
  cpuPercent: z.number().min(0).max(100).nullable().default(null),
  lastInteractionAtMs: z.number().int().nonnegative().nullable().default(null),
  sleepInhibition: MachineSleepInhibitionStatusV1Schema,
}).passthrough());

export type MachineTelemetryV1 = z.infer<typeof MachineTelemetryV1Schema>;

export const MachineSleepInhibitionExtendRequestV1Schema = lazySchema(() => z.object({
  minutes: z.number().int().min(1).max(720),
}).passthrough());

export type MachineSleepInhibitionExtendRequestV1 = z.infer<typeof MachineSleepInhibitionExtendRequestV1Schema>;

export const MachineSleepInhibitionExtendResponseV1Schema = lazySchema(() => z.object({
  sleepInhibition: MachineSleepInhibitionStatusV1Schema,
}).passthrough());

export type MachineSleepInhibitionExtendResponseV1 = z.infer<typeof MachineSleepInhibitionExtendResponseV1Schema>;

/**
 * Read telemetry from an arbitrary synced daemon state without trusting its
 * shape. Older daemons simply return null.
 */
export function readMachineTelemetryV1(daemonState: unknown): MachineTelemetryV1 | null {
  if (!daemonState || typeof daemonState !== 'object' || Array.isArray(daemonState)) return null;
  const candidate = (daemonState as Record<string, unknown>).telemetryV1;
  if (!candidate || typeof candidate !== 'object' || Array.isArray(candidate)) return null;
  const parsed = MachineTelemetryV1Schema.safeParse(candidate);
  return parsed.success ? parsed.data : null;
}

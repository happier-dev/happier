import { createAnswerReadSchema } from '../../json/storedReadSchema.js';
import { z } from '../../zodRuntimePolicy.js';
import { lazyZodSchema } from '../../lazyZodSchema.js';
import { MachineResourceAttentionV1Schema } from '../resources/machineResourceSummaryV1.js';
import { MachineVitalsSampleV1Schema } from './machineVitalsSampleV1.js';

// Machine RPC inputs and protected stream updates use closed shapes.
const target = () => ({ serverId: z.optional(z.string().check(z.minLength(1))), machineId: z.string().check(z.minLength(1)) });
export const MachineVitalsGetInputV1Schema = lazyZodSchema(() => z.strictObject({
    ...target(), view: z.optional(z.enum(['summary', 'overview'])),
}));
export type MachineVitalsGetInputV1 = z.infer<typeof MachineVitalsGetInputV1Schema>;
export const MachineVitalsHistoryGetInputV1Schema = lazyZodSchema(() => z.strictObject({
    ...target(), range: z.enum(['1h', '24h', '7d']), serviceId: z.optional(z.string().check(z.minLength(1))),
    replica: z.optional(z.number().check(z.int(), z.positive())),
}).check(z.superRefine((request, ctx) => {
    if (request.replica !== undefined && request.serviceId === undefined) {
        ctx.addIssue({ code: 'custom', path: ['replica'], message: 'A replica must belong to a service.' });
    }
})));
export type MachineVitalsHistoryGetInputV1 = z.infer<typeof MachineVitalsHistoryGetInputV1Schema>;
export const MACHINE_VITALS_WATCH_VIEWS = ['summary', 'overview', 'overview_details'] as const;
export type MachineVitalsWatchView = typeof MACHINE_VITALS_WATCH_VIEWS[number];
export const MachineVitalsWatchInputV1Schema = lazyZodSchema(() => z.strictObject({
    ...target(), view: z.enum(MACHINE_VITALS_WATCH_VIEWS), sinceSampledAt: z.optional(z.number().check(z.minimum(0))),
}));
export type MachineVitalsWatchInputV1 = z.infer<typeof MachineVitalsWatchInputV1Schema>;

const series = () => z.array(z.strictObject({ t: z.number().check(z.minimum(0)), y: z.nullable(z.number().check(z.minimum(0))) }));
export const MachineVitalsSnapshotV1Schema = lazyZodSchema(() => z.strictObject({
    state: z.enum(['reporting', 'unavailable']),
    reason: z.optional(z.enum(['helper_missing', 'reader_failed', 'helper_failing', 'monitoring_off'])),
    sample: z.nullable(MachineVitalsSampleV1Schema),
    series5m: z.strictObject({ cpu: series(), memory: series(), networkRx: series(), networkTx: series() }),
    attention: z.optional(MachineResourceAttentionV1Schema),
}));
export type MachineVitalsSnapshotV1 = z.infer<typeof MachineVitalsSnapshotV1Schema>;
export const MachineVitalsSnapshotV1AnswerSchema = createAnswerReadSchema(MachineVitalsSnapshotV1Schema);

export const MachineVitalsWatchResultV1Schema = createAnswerReadSchema(lazyZodSchema(() => z.discriminatedUnion('changed', [
    z.strictObject({ changed: z.literal(true), samples: z.array(MachineVitalsSampleV1Schema) }),
    z.strictObject({ changed: z.literal(false), reason: z.optional(z.literal('monitoring_off')) }),
])));
export type MachineVitalsWatchResultV1 = z.infer<typeof MachineVitalsWatchResultV1Schema>;

export const MACHINE_VITALS_STREAM_FAMILY = 'machine.vitals';
export const MACHINE_VITALS_STREAM_SOURCES = {
    summary: 'vitals.summary', overview: 'vitals.overview', overview_details: 'vitals.overview_details',
} as const satisfies Record<MachineVitalsWatchView, string>;

/** Versioned content of a protected live-stream metadata frame. */
export const MachineVitalsStreamUpdateV1Schema = lazyZodSchema(() => z.discriminatedUnion('kind', [
    z.strictObject({ v: z.literal(1), kind: z.literal('snapshot'), snapshot: MachineVitalsSnapshotV1Schema }),
    z.strictObject({ v: z.literal(1), kind: z.literal('sample'), sample: MachineVitalsSampleV1Schema }),
]));
export type MachineVitalsStreamUpdateV1 = z.infer<typeof MachineVitalsStreamUpdateV1Schema>;

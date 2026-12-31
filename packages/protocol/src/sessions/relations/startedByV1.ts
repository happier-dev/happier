import { lazyZodSchema } from '../../lazyZodSchema.js';
import { asProtocolZod } from '../../plugins/actions/internalProtocolZodAdapter.js';
import { z } from '../../zodRuntimePolicy.js';
import { ExecutionRunIdSchema, SessionIdSchema } from '../idsV1.js';
import { PendingLocalIdSchema } from '../pending/pendingLocalId.js';

/** Local request identity in a producer record that already carries its starter identity. */
export const StartedByRequestV1Schema = lazyZodSchema(() => z.strictObject({
  requestLocalId: z.optional(PendingLocalIdSchema),
}));

const ExecutionRunStartedByShape = {
  kind: z.literal('execution_run'),
  runId: ExecutionRunIdSchema,
};

export const HostedRunStartedByV1Schema = lazyZodSchema(() => z.extend(StartedByRequestV1Schema, {
  ...ExecutionRunStartedByShape, sessionId: asProtocolZod(SessionIdSchema),
}));
export type HostedRunStartedByV1 = z.infer<typeof HostedRunStartedByV1Schema>;

export const StartedByV1Schema = lazyZodSchema(() => z.discriminatedUnion('kind', [
  z.extend(StartedByRequestV1Schema, { kind: z.literal('session'), sessionId: asProtocolZod(SessionIdSchema) }),
  z.extend(StartedByRequestV1Schema, {
    ...ExecutionRunStartedByShape, sessionId: z.optional(asProtocolZod(SessionIdSchema)),
  }),
]));
export type StartedByV1 = z.infer<typeof StartedByV1Schema>;

export type WorkerReturnStarterState =
    | Readonly<{ kind: 'stopped' }>
    | Readonly<{ kind: 'unavailable' }>
    | Readonly<{ kind: 'ended'; startedBy?: StartedByV1 }>;

type AcceptingStarter<Delivery> = Readonly<{ kind: 'accepts_return'; delivery?: Delivery }>;

type DisclosureDecision<Reason extends string> = Readonly<{ ok: true }> | Readonly<{ ok: false; reason: Reason }>;

type WorkerReturnRoute<Reason extends string, Delivery> =
    | Readonly<{ kind: 'deliver'; recipient: StartedByV1; meantFor?: StartedByV1; delivery?: Delivery }>
    | Readonly<{ kind: 'openable'; reason: Reason | 'starter_stopped' | 'starter_unavailable' | 'no_surviving_starter'; meantFor: StartedByV1 }>;

/** Resolve an admitted return using the existing lifecycle and disclosure owners. */
export async function resolveWorkerReturnRecipient<Reason extends string, Delivery = never>(input: Readonly<{
    starter: StartedByV1;
    readStarter: (starter: StartedByV1) => Promise<WorkerReturnStarterState | AcceptingStarter<Delivery>>;
    authorizeReturn: (recipient: StartedByV1) => Promise<DisclosureDecision<Reason>>;
}>): Promise<WorkerReturnRoute<Reason, Delivery>> {
    const meantFor = input.starter;
    let recipient: StartedByV1 | undefined = meantFor;
    while (recipient) {
        const state = await input.readStarter(recipient);
        if (state.kind === 'ended') {
            recipient = state.startedBy;
            continue;
        }
        if (state.kind === 'stopped') return { kind: 'openable', reason: 'starter_stopped', meantFor };
        if (state.kind === 'unavailable') return { kind: 'openable', reason: 'starter_unavailable', meantFor };
        const delivery = state.delivery === undefined ? {} : { delivery: state.delivery };
        if (recipient === meantFor) return { kind: 'deliver', recipient, ...delivery };
        const decision = await input.authorizeReturn(recipient);
        return decision.ok
            ? { kind: 'deliver', recipient, meantFor, ...delivery }
            : { kind: 'openable', reason: decision.reason, meantFor };
    }
    return { kind: 'openable', reason: 'no_surviving_starter', meantFor };
}

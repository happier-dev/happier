import { z } from '../../zodRuntimePolicy.js';
import { lazyZodSchema } from '../../lazyZodSchema.js';
import { UsageQuerySchema } from '../../inputs/usageQuery.js';
import { createActionExecuteFailureError } from '../../actions/actionExecutionResult.js';
import { SettingsDeclarationMutationReversalV1Schema, SettingsDeclarationValueV1Schema } from '../../actions/settingsDeclarationActionFamily.js';
import { SessionModelMutationReversalV1Schema } from '../../sessions/control/modelTransitionV1.js';
import { McpRulesSetItemResultV1Schema } from '../../actions/specs/capabilityRules.js';
import { UsageCoachRemedySchema } from './coachRemedy.js';
import { sameStrictJsonValue } from '../../json/strictJsonValue.js';

const evidenceKey = lazyZodSchema(() => z.string().check(z.trim(), z.minLength(1)));
/** Evidence-scoped interaction state owned by the Coach KV record. */
export const UsageCoachSuppressionV1Schema = lazyZodSchema(() => z.discriminatedUnion('kind', [
    z.strictObject({ kind: z.literal('dismissed'), evidenceKey }),
    z.strictObject({ kind: z.literal('snoozed'), evidenceKey, untilMs: z.number().check(z.int(), z.nonnegative(), z.int()) }),
]));

export const USAGE_COACH_SUPPRESSIONS_KV_KEY = 'workspace:usage-coach:suppressions';
export const UsageCoachSuppressionStateV1Schema = lazyZodSchema(() => z.strictObject({
    v: z.literal(1), suppressions: z.array(UsageCoachSuppressionV1Schema),
}));
export type UsageCoachSuppressionStateV1 = z.infer<typeof UsageCoachSuppressionStateV1Schema>;
export type UsageCoachSuppressionEdit = Readonly<{ evidenceKey: string } & ({ dismissed: boolean } | { untilMs: number | null })>;
export type UsageCoachSuppressionPort = Readonly<{
    read(): Promise<UsageCoachSuppressionStateV1>;
    edit(request: UsageCoachSuppressionEdit): Promise<void>;
}>;

export class UsageCoachSuppressionInvalidResponse extends Error {
    readonly code = 'invalid_response';
    constructor() {
        super('Invalid Coach suppression record');
        this.name = 'UsageCoachSuppressionInvalidResponse';
    }
}

/** Reuse Account JSON KV's mode-aware CAS transport; the Coach owns suppression edits. */
export function createUsageCoachSuppressionPort(input: Readonly<{
    transport: {
        read(): Promise<Readonly<{ value: unknown | null; version: number }>>;
        compareAndSet(value: unknown, version: number): Promise<Readonly<{ success: true; version: number }>
            | Readonly<{ success: false; value: unknown | null; version: number }>>;
    };
    onEdited?(state: UsageCoachSuppressionStateV1): void;
}>): UsageCoachSuppressionPort {
    const read = async () => {
        const row = await input.transport.read();
        const state = UsageCoachSuppressionStateV1Schema.safeParse(row.value ?? { v: 1, suppressions: [] });
        if (!state.success) throw new UsageCoachSuppressionInvalidResponse();
        return { version: row.version, state: state.data };
    };
    const write = async (state: UsageCoachSuppressionStateV1, version: number) => {
        const result = await input.transport.compareAndSet(state, version);
        if (!result.success) throw createActionExecuteFailureError({
            ok: false, errorCode: 'version_mismatch', error: 'Coach suppressions changed; retry the edit',
        });
    };
    return {
        async read() {
            const row = await read();
            return row.state;
        },
        async edit(request) {
            const row = await read();
            const { evidenceKey } = request;
            const disposition: UsageCoachSuppressionStateV1['suppressions'][number] | undefined = 'dismissed' in request
                ? request.dismissed ? { kind: 'dismissed', evidenceKey } : undefined
                : request.untilMs === null ? undefined : { kind: 'snoozed', evidenceKey, untilMs: request.untilMs };
            const existing = row.state.suppressions.filter(item => item.evidenceKey === evidenceKey);
            if (existing.length <= 1 && sameStrictJsonValue(existing[0], disposition)) return;

            const suppressions = row.state.suppressions.filter(item => item.evidenceKey !== evidenceKey);
            if (disposition) suppressions.push(disposition);
            const state: UsageCoachSuppressionStateV1 = { v: 1, suppressions };
            await write(state, row.version);
            input.onEdited?.(state);
        },
    };
}

const identity = lazyZodSchema(() => z.string().check(z.trim(), z.minLength(1)));
const reference = lazyZodSchema(() => z.strictObject({ query: UsageQuerySchema, evidenceKey: identity }));
/** Stateless owner results; each owner validates its own atomic restore contract. */
export const UsageCoachReversalSchema = lazyZodSchema(() => z.discriminatedUnion('kind', [
    z.strictObject({ kind: z.literal('setting'), anchor: identity, appliedValue: SettingsDeclarationValueV1Schema,
        owner: SettingsDeclarationMutationReversalV1Schema }),
    z.strictObject({ kind: z.literal('model'), sessionId: identity, owner: SessionModelMutationReversalV1Schema }),
    z.strictObject({ kind: z.literal('mcp_binding'), owner: McpRulesSetItemResultV1Schema,
        appliedRevision: z.number().check(z.int(), z.nonnegative(), z.int()) }),
]));
export type UsageCoachReversal = z.infer<typeof UsageCoachReversalSchema>;
export const UsageCoachApplyInputSchema = reference;
export const UsageCoachUndoInputSchema = lazyZodSchema(() => (<T extends z.ZodMiniObject>(schema: T) => z.core.clone(schema, { ...schema._zod.def, catchall: z.never() }) as z.ZodMiniObject<T['shape'], z.core.$strict>)(z.extend(reference, { reversal: UsageCoachReversalSchema })));
export const UsageCoachDismissInputSchema = lazyZodSchema(() => (<T extends z.ZodMiniObject>(schema: T) => z.core.clone(schema, { ...schema._zod.def, catchall: z.never() }) as z.ZodMiniObject<T['shape'], z.core.$strict>)(z.extend(reference, { dismissed: z.boolean() })));
export const UsageCoachSnoozeInputSchema = lazyZodSchema(() => (<T extends z.ZodMiniObject>(schema: T) => z.core.clone(schema, { ...schema._zod.def, catchall: z.never() }) as z.ZodMiniObject<T['shape'], z.core.$strict>)(z.extend(reference, { untilMs: z.nullable(z.number().check(z.int(), z.nonnegative(), z.int())) })));
export const UsageCoachApplyResultSchema = lazyZodSchema(() => z.strictObject({
    kind: z.literal('applied'), evidenceKey: identity, remedy: UsageCoachRemedySchema,
    reversal: z.optional(UsageCoachReversalSchema),
    spawnedSessionId: z.optional(identity),
    reversalUnavailableReason: z.optional(z.enum(['not_reversible', 'no_change'])),
}));
export const UsageCoachUndoResultSchema = lazyZodSchema(() => z.strictObject({ kind: z.literal('undone'), evidenceKey: identity }));
export const UsageCoachPreferenceResultSchema = lazyZodSchema(() => z.strictObject({
    kind: z.literal('preference_updated'), evidenceKey: identity,
    dismissed: z.optional(z.boolean()), untilMs: z.optional(z.nullable(z.number().check(z.int(), z.nonnegative(), z.int()))),
}));

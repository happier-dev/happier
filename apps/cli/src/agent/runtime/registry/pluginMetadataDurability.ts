import { createHash } from 'node:crypto';

import { SessionStateUsageLimitRecoveryValueSchema } from '@happier-dev/protocol/sessions/state/valueSchemas/usageLimitRecovery';
import { SessionWorkStateV1Schema as SessionStateWorkStateValueSchema, type SessionWorkStateV1 } from '@happier-dev/protocol/sessions/work/state/sessionWorkStateV1';

import {
    createRegisteredSessionStateFieldMutation,
    type RegisteredSessionStateFieldMutationV1,
} from '@/api/session/client/transport/mutations/sessionClientDurableMutationTypes';
import { resolveRegisteredSessionStateFieldDeliveryClass } from '@/agent/runtime/state/registeredFieldDurability';
import { deterministicStringify } from '@/utils/deterministicJson';

export function fingerprintGoalConditionFields(workState: SessionWorkStateV1 | null): string | undefined {
    const goals = (workState?.items ?? [])
        .filter(item => item.kind === 'goal'
            && (item.conditions !== undefined || item.conditionAnswers !== undefined || item.conditionHistory !== undefined))
        .map(({ id, revision, conditions, conditionAnswers, conditionHistory }) =>
            ({ id, revision, conditions, conditionAnswers, conditionHistory }));
    if (goals.length === 0) return undefined;
    return createHash('sha256').update(deterministicStringify(goals)).digest('hex');
}

type DurableRegisteredMetadataSpec = Readonly<{
    metadataKey: string;
    fieldId: RegisteredSessionStateFieldMutationV1['fieldId'];
    parse: (value: unknown) => unknown | null;
}>;

const DURABLE_REGISTERED_METADATA_SPECS: readonly DurableRegisteredMetadataSpec[] = Object.freeze([
    {
        metadataKey: 'sessionWorkStateV1',
        fieldId: 'runtime.workState',
        parse: (value) => {
            const parsed = SessionStateWorkStateValueSchema.safeParse(value);
            return parsed.success ? parsed.data : null;
        },
    },
    {
        metadataKey: 'sessionUsageLimitRecoveryV1',
        fieldId: 'runtime.usageLimitRecovery',
        parse: (value) => {
            const parsed = SessionStateUsageLimitRecoveryValueSchema.safeParse(value);
            return parsed.success ? parsed.data : null;
        },
    },
]);

function isRecord(value: unknown): value is Record<string, unknown> {
    return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function hasOwn(record: Record<string, unknown>, key: string): boolean {
    return Object.prototype.hasOwnProperty.call(record, key);
}

function areJsonEquivalent(left: unknown, right: unknown): boolean {
    return JSON.stringify(left) === JSON.stringify(right);
}

function restoreCurrentRegisteredMetadataKey(params: Readonly<{
    metadata: Record<string, unknown>;
    current: Record<string, unknown>;
    metadataKey: string;
}>): void {
    if (hasOwn(params.current, params.metadataKey)) {
        params.metadata[params.metadataKey] = params.current[params.metadataKey];
    } else {
        delete params.metadata[params.metadataKey];
    }
}

export function splitDurableRegisteredSessionStateMetadata(params: Readonly<{
    sessionId: string;
    current: unknown;
    candidate: unknown;
    source: RegisteredSessionStateFieldMutationV1['source'];
}>): Readonly<{
    metadata: Record<string, unknown>;
    mutations: readonly RegisteredSessionStateFieldMutationV1[];
}> {
    const currentRecord = isRecord(params.current) ? params.current : {};
    const candidateRecord = isRecord(params.candidate) ? params.candidate : {};
    const metadata: Record<string, unknown> = { ...candidateRecord };
    const mutations: RegisteredSessionStateFieldMutationV1[] = [];

    for (const spec of DURABLE_REGISTERED_METADATA_SPECS) {
        if (!hasOwn(candidateRecord, spec.metadataKey)) continue;

        const candidateValue = candidateRecord[spec.metadataKey];
        const currentValue = currentRecord[spec.metadataKey];
        const deliveryClass = resolveRegisteredSessionStateFieldDeliveryClass(spec.fieldId);
        if (deliveryClass) {
            if (candidateValue === null) {
                mutations.push(createRegisteredSessionStateFieldMutation({
                    sessionId: params.sessionId,
                    fieldId: spec.fieldId,
                    deliveryClass,
                    source: params.source,
                    op: {
                        kind: 'clear',
                        previousFingerprint: deterministicStringify(currentValue),
                    },
                }));
            } else {
                const parsedCandidate = spec.parse(candidateValue);
                if (parsedCandidate !== null) {
                    const parsedCurrent = currentValue === null || currentValue === undefined
                        ? null
                        : spec.parse(currentValue);
                    if (!areJsonEquivalent(parsedCandidate, parsedCurrent)) {
                        const previousFingerprint = spec.fieldId === 'runtime.workState' && params.source === 'daemon'
                            ? fingerprintGoalConditionFields(SessionStateWorkStateValueSchema.safeParse(parsedCurrent).data ?? null)
                            : undefined;
                        mutations.push(createRegisteredSessionStateFieldMutation({
                            sessionId: params.sessionId,
                            fieldId: spec.fieldId,
                            deliveryClass,
                            source: params.source,
                            op: {
                                kind: 'set',
                                value: parsedCandidate,
                                ...(previousFingerprint === undefined ? {} : { previousFingerprint }),
                            },
                        }));
                    }
                }
            }
        }

        restoreCurrentRegisteredMetadataKey({
            metadata,
            current: currentRecord,
            metadataKey: spec.metadataKey,
        });
    }

    return { metadata, mutations };
}

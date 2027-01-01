import { sameStrictJsonValue } from '@happier-dev/protocol/json/strictJsonValue';
import { readNonBlankOpaqueIdentifier } from '@happier-dev/protocol/strings/opaqueIdentifier';
import { AcpConfigOptionOverridesV1Schema, type AcpConfigOptionOverridesV1 } from '@happier-dev/protocol/sessions/metadata/overrides';
import { buildBackendTargetKeyV2, BackendTargetKeyV2Schema, parseBackendTargetKeyV2, readBackendTargetRefV2, type BackendTargetRefV2Input, type BackendTargetKeyV2, type PersistedBackendTargetRefV2 } from '@happier-dev/protocol/backends/targets/backendTargetRefV2';
import { isReleasedGeminiAutomaticModelId } from '@happier-dev/protocol/providers/model-selection';
import { SessionModelSelectionSchema, type SessionModelSelection } from '@happier-dev/protocol/providers/selection/v2';
import { createStoredReadSchema } from '@happier-dev/protocol/json/storedReadSchema';
import { z } from 'zod/mini';
import * as zMini from 'zod/mini';

const RememberedEngineSelectionV1Schema = z.strictObject({
    v: z.literal(1),
    modelSelection: zMini.nullable(SessionModelSelectionSchema),
    acpSessionModeId: z.optional(z.nullable(z.string().check(z.trim(), z.minLength(1)))),
    sessionConfigOptionOverrides: zMini.optional(zMini.nullable(AcpConfigOptionOverridesV1Schema)),
    updatedAt: z.number().check(z.nonnegative()),
});
const StoredRememberedEngineSelectionV1Schema = createStoredReadSchema(RememberedEngineSelectionV1Schema);
const StoredSessionModelSelectionSchema = createStoredReadSchema(SessionModelSelectionSchema);

export type RememberedEngineSelectionV1 = z.infer<typeof RememberedEngineSelectionV1Schema>;

function normalizeTargetKey(rawTargetKey: string): BackendTargetKeyV2 | null {
    const parsedV2 = BackendTargetKeyV2Schema.safeParse(rawTargetKey);
    try {
        // One Agent, one key: a V2 key is re-derived through the key owner so a
        // bundled Agent's `backend:` spelling reads as its canonical Agent key.
        if (parsedV2.success) return buildBackendTargetKeyV2(parseBackendTargetKeyV2(parsedV2.data));
        const target = readBackendTargetRefV2(rawTargetKey as BackendTargetRefV2Input);
        return buildBackendTargetKeyV2(target);
    } catch {
        return null;
    }
}

function readTargetKeyFromScopeKey(scopeKey: string): BackendTargetKeyV2 | null {
    const markerIndex = Math.max(
        scopeKey.lastIndexOf(':backend:'),
        scopeKey.lastIndexOf(':agent:'),
    );
    if (markerIndex < 0) return null;
    return normalizeTargetKey(scopeKey.slice(markerIndex + 1));
}

/** Canonical identity owner for persisted remembered-selection scope keys. */
export function normalizeRememberedEngineSelectionScopeKey(scopeKey: string): string | null {
    const markerIndex = Math.max(
        scopeKey.lastIndexOf(':backend:'),
        scopeKey.lastIndexOf(':agent:'),
    );
    if (markerIndex < 0) return null;
    const targetKey = readTargetKeyFromScopeKey(scopeKey);
    if (!targetKey) return null;
    return `${scopeKey.slice(0, markerIndex)}:${targetKey}`;
}

function normalizeRememberedSelectionForScope(scopeKey: string, raw: unknown): unknown {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return raw;
    const record = raw as Record<string, unknown>;
    if (record.modelSelection !== undefined) {
        const parsed = StoredSessionModelSelectionSchema.safeParse(record.modelSelection);
        if (!parsed.success) return raw;
        const targetKey = readTargetKeyFromScopeKey(scopeKey);
        if (!targetKey) return raw;
        const canonicalSelectionTargetKey = normalizeTargetKey(parsed.data.ref.agentTargetKey);
        if (!canonicalSelectionTargetKey) return raw;
        return {
            ...record,
            modelSelection: {
                ...parsed.data,
                ref: {
                    ...parsed.data.ref,
                    agentTargetKey: canonicalSelectionTargetKey,
                },
            },
        };
    }
    if (record.modelId !== null && typeof record.modelId !== 'string') return raw;
    if (record.v !== undefined && record.v !== 1) return raw;
    const targetKey = readTargetKeyFromScopeKey(scopeKey);
    if (!targetKey) return null;
    const modelId = typeof record.modelId === 'string' ? record.modelId.trim() : '';
    const updatedAt = typeof record.updatedAt === 'number' && Number.isFinite(record.updatedAt)
        ? Math.max(0, record.updatedAt)
        : 0;
    return {
        v: 1,
        modelSelection: !modelId || modelId === 'default' || isReleasedGeminiAutomaticModelId(modelId, targetKey)
            ? null
            : {
                v: 1,
                updatedAt,
                ref: {
                    agentTargetKey: targetKey,
                    providerConnectionId: null,
                    modelId,
                },
            },
        ...(record.acpSessionModeId !== undefined
            ? { acpSessionModeId: record.acpSessionModeId }
            : {}),
        ...(record.sessionConfigOptionOverrides !== undefined
            ? { sessionConfigOptionOverrides: record.sessionConfigOptionOverrides }
            : {}),
        updatedAt,
    };
}

export const RememberedEngineSelectionsByScopeV1Schema = (<I extends z.core.$ZodType, O extends z.core.$ZodType>(input: I, output: O) => new z.ZodMiniPipe({ type: 'pipe', in: input, out: output }) as z.ZodMiniPipe<I, O>)(z.transform((value) => {
    const record = value && typeof value === 'object' && !Array.isArray(value)
        ? value as Record<string, unknown>
        : {};

    return Object.fromEntries(
        Object.entries(record).flatMap(([scopeKey, raw]) => {
            const normalizedScopeKey = normalizeRememberedEngineSelectionScopeKey(scopeKey.trim());
            if (!normalizedScopeKey) return [];
            const normalized = normalizeRememberedSelectionForScope(normalizedScopeKey, raw);
            if (normalized === null) return [];
            const parsed = StoredRememberedEngineSelectionV1Schema.safeParse(normalized);
            const scopedTargetKey = readTargetKeyFromScopeKey(normalizedScopeKey);
            if (!scopedTargetKey) return [];
            if (parsed.success
                && parsed.data.modelSelection !== null
                && parsed.data.modelSelection.ref.agentTargetKey !== scopedTargetKey) return [];
            return parsed.success ? [[normalizedScopeKey, parsed.data]] : [];
        }),
    );
}), z._default(z.record(z.string().check(z.minLength(1)), RememberedEngineSelectionV1Schema), {}));

export type RememberedEngineSelectionsByScopeV1 = z.infer<typeof RememberedEngineSelectionsByScopeV1Schema>;

function normalizeServerScopeId(serverId: string | null | undefined): string {
    const normalized = typeof serverId === 'string' ? serverId.trim() : '';
    return normalized || 'default';
}

export function buildRememberedEngineSelectionScopeKeyForTargetKey(params: Readonly<{
    serverId: string | null | undefined;
    targetKey: BackendTargetKeyV2 | string;
}>): string {
    return `${normalizeServerScopeId(params.serverId)}:${params.targetKey}`;
}

export function buildRememberedEngineSelectionScopeKey(params: Readonly<{
    serverId: string | null | undefined;
    backendTarget: PersistedBackendTargetRefV2;
}>): string {
    return buildRememberedEngineSelectionScopeKeyForTargetKey({
        serverId: params.serverId,
        targetKey: buildBackendTargetKeyV2(params.backendTarget),
    });
}

export function readRememberedEngineSelection(params: Readonly<{
    enabled: boolean;
    selectionsByScope: RememberedEngineSelectionsByScopeV1 | null | undefined;
    serverId: string | null | undefined;
    backendTarget: PersistedBackendTargetRefV2;
}>): RememberedEngineSelectionV1 | null {
    if (!params.enabled) return null;
    const scopeKey = buildRememberedEngineSelectionScopeKey({
        serverId: params.serverId,
        backendTarget: params.backendTarget,
    });
    return params.selectionsByScope?.[scopeKey] ?? null;
}

export function readRememberedEngineSelectionForTargetKey(params: Readonly<{
    enabled: boolean;
    selectionsByScope: RememberedEngineSelectionsByScopeV1 | null | undefined;
    serverId: string | null | undefined;
    targetKey: BackendTargetKeyV2 | string;
}>): RememberedEngineSelectionV1 | null {
    if (!params.enabled) return null;
    const scopeKey = buildRememberedEngineSelectionScopeKeyForTargetKey({
        serverId: params.serverId,
        targetKey: params.targetKey,
    });
    return params.selectionsByScope?.[scopeKey] ?? null;
}

export function upsertRememberedEngineSelection(params: Readonly<{
    selectionsByScope: RememberedEngineSelectionsByScopeV1 | null | undefined;
    serverId: string | null | undefined;
    backendTarget: PersistedBackendTargetRefV2;
    selection: Readonly<{
        modelSelection: SessionModelSelection | null;
        acpSessionModeId?: string | null;
        sessionConfigOptionOverrides?: AcpConfigOptionOverridesV1 | null;
    }>;
    updatedAt: number;
}>): RememberedEngineSelectionsByScopeV1 {
    const scopeKey = buildRememberedEngineSelectionScopeKey({
        serverId: params.serverId,
        backendTarget: params.backendTarget,
    });
    const acpSessionModeId = readNonBlankOpaqueIdentifier(params.selection.acpSessionModeId);
    const agentTargetKey = buildBackendTargetKeyV2(params.backendTarget);
    const modelSelection = params.selection.modelSelection === null
        ? null
        : SessionModelSelectionSchema.parse(params.selection.modelSelection);
    if (modelSelection && modelSelection.ref.agentTargetKey !== agentTargetKey) {
        throw new Error('Remembered engine model selection target mismatch');
    }
    return {
        ...(params.selectionsByScope ?? {}),
        [scopeKey]: {
            v: 1,
            modelSelection,
            acpSessionModeId,
            sessionConfigOptionOverrides: params.selection.sessionConfigOptionOverrides ?? null,
            updatedAt: params.updatedAt,
        },
    };
}

export function areRememberedEngineSelectionsEquivalent(
    left: RememberedEngineSelectionV1 | null | undefined,
    right: RememberedEngineSelectionV1 | null | undefined,
): boolean {
    if (!left || !right) return left === right;
    return sameStrictJsonValue(left.modelSelection, right.modelSelection, { omitUndefinedObjectMembers: true })
        && (left.acpSessionModeId ?? null) === (right.acpSessionModeId ?? null)
        && sameStrictJsonValue(left.sessionConfigOptionOverrides ?? null, right.sessionConfigOptionOverrides ?? null, { omitUndefinedObjectMembers: true });
}

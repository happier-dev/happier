import {
    SessionWorkStateStatusReasonV1Schema,
    SessionWorkStateStatusV1Schema,
    readDisplayableSessionWorkStateV1,
    type SessionWorkStateItemV1,
    type SessionWorkStateV1,
} from '@happier-dev/protocol/sessions/work/state/sessionWorkStateV1';

import type {
    SessionWorkStateGoalCapabilities,
    SessionWorkStateItem,
    SessionWorkStateSnapshot,
    SessionWorkStateStatus,
    SessionWorkStateStatusReason,
} from './sessionWorkStateTypes';
import { recordSessionPayloadConsumptionTelemetry } from '../sessionPayloadConsumptionTelemetry';

const VALID_STATUSES: ReadonlySet<string> = new Set(SessionWorkStateStatusV1Schema.options);

function readString(value: unknown): string | null {
    return typeof value === 'string' && value.trim().length > 0 ? value.trim() : null;
}

function readNumber(value: unknown): number | null {
    return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

function readNonNegativeNumber(value: unknown): number | null {
    const number = readNumber(value);
    return number !== null && number >= 0 ? number : null;
}

function readGoalCapabilities(value: unknown): SessionWorkStateGoalCapabilities | null {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
    const record = value as Record<string, unknown>;
    const capabilities: { canEdit?: boolean; canStop?: boolean; canClear?: boolean } = {};
    if (typeof record.canEdit === 'boolean') capabilities.canEdit = record.canEdit;
    if (typeof record.canStop === 'boolean') capabilities.canStop = record.canStop;
    if (typeof record.canClear === 'boolean') capabilities.canClear = record.canClear;
    return Object.keys(capabilities).length > 0 ? capabilities : null;
}

function readStatusReason(value: unknown): SessionWorkStateStatusReason | null {
    const parsed = SessionWorkStateStatusReasonV1Schema.safeParse(value);
    return parsed.success ? parsed.data : null;
}

function toUiWorkStateItem(item: SessionWorkStateItemV1): SessionWorkStateItem {
    return {
        id: item.id,
        kind: item.kind,
        origin: item.origin,
        status: item.status,
        title: item.title,
        updatedAt: item.updatedAt,
        ...(item.revision === undefined ? {} : { revision: item.revision }),
        ...(item.conditions === undefined ? {} : { conditions: item.conditions }),
        ...(item.conditionAnswers === undefined ? {} : { conditionAnswers: item.conditionAnswers }),
        ...(item.conditionHistory === undefined ? {} : { conditionHistory: item.conditionHistory }),
        ...(item.goalApplication === undefined ? {} : { goalApplication: item.goalApplication }),
        ...(item.providerStatus === undefined ? {} : { providerStatus: item.providerStatus }),
        ...(item.statusReason ? { statusReason: item.statusReason } : {}),
        ...(typeof item.summary === 'string' ? { summary: item.summary } : {}),
        ...(typeof item.backendId === 'string' ? { backendId: item.backendId } : {}),
        ...(typeof item.agentId === 'string' ? { agentId: item.agentId } : {}),
        ...(typeof item.vendorRef === 'string' ? { vendorRef: item.vendorRef } : {}),
        ...(typeof item.order === 'number' ? { order: item.order } : {}),
        ...(typeof item.priority === 'string' ? { priority: item.priority } : {}),
        ...((): Readonly<{ goalCapabilities?: SessionWorkStateGoalCapabilities }> => {
            const capabilities = readGoalCapabilities(item.goalCapabilities);
            return capabilities ? { goalCapabilities: capabilities } : {};
        })(),
        ...(typeof item.tokenBudget === 'number' || item.tokenBudget === null ? { tokenBudget: item.tokenBudget } : {}),
        ...(typeof item.tokensUsed === 'number' ? { tokensUsed: item.tokensUsed } : {}),
        ...(typeof item.timeUsedSeconds === 'number' ? { timeUsedSeconds: item.timeUsedSeconds } : {}),
        ...(typeof item.createdAt === 'number' ? { createdAt: item.createdAt } : {}),
        ...(typeof item.startedAt === 'number' ? { startedAt: item.startedAt } : {}),
        ...(typeof item.completedAt === 'number' ? { completedAt: item.completedAt } : {}),
        ...(typeof item.startedSeq === 'number' ? { startedSeq: item.startedSeq } : {}),
        ...(typeof item.completedSeq === 'number' ? { completedSeq: item.completedSeq } : {}),
    };
}

function toUiWorkStateSnapshot(snapshot: SessionWorkStateV1): SessionWorkStateSnapshot | null {
    if (snapshot.items.length === 0) return null;
    return {
        v: 1,
        backendId: snapshot.backendId,
        updatedAt: snapshot.updatedAt,
        items: snapshot.items.map(toUiWorkStateItem),
        ...(typeof snapshot.agentId === 'string' ? { agentId: snapshot.agentId } : {}),
        ...(typeof snapshot.primaryItemId === 'string' || snapshot.primaryItemId === null ? { primaryItemId: snapshot.primaryItemId } : {}),
        ...(snapshot.truncated ? { truncated: snapshot.truncated } : {}),
    };
}

function readLegacyGoalSnapshot(metadata: Record<string, unknown>): SessionWorkStateSnapshot | null {
    const rawGoal = metadata.sessionGoalV1 ?? metadata.codexGoalV1;
    if (!rawGoal || typeof rawGoal !== 'object' || Array.isArray(rawGoal)) return null;
    const raw = rawGoal as Record<string, unknown>;
    const title = readString(raw.objective) ?? readString(raw.title);
    if (!title) return null;
    const rawStatus = readString(raw.status);
    const status: SessionWorkStateStatus = rawStatus && VALID_STATUSES.has(rawStatus) ? rawStatus as SessionWorkStateStatus : 'active';
    const updatedAt = readNumber(raw.updatedAt) ?? Date.now();
    const backendId = readString(metadata.flavor) ?? 'codex';
    const statusReason = readStatusReason(raw.statusReason);
    return {
        v: 1,
        backendId,
        updatedAt,
        primaryItemId: 'goal:legacy',
        items: [{
            id: 'goal:legacy',
            kind: 'goal',
            origin: 'vendor',
            status,
            title,
            updatedAt,
            ...(statusReason ? { statusReason } : {}),
            ...(typeof raw.tokenBudget === 'number' && Number.isFinite(raw.tokenBudget) ? { tokenBudget: raw.tokenBudget } : {}),
            ...(typeof raw.tokensUsed === 'number' && Number.isFinite(raw.tokensUsed) ? { tokensUsed: raw.tokensUsed } : {}),
            ...(typeof raw.timeUsedSeconds === 'number' && Number.isFinite(raw.timeUsedSeconds) ? { timeUsedSeconds: raw.timeUsedSeconds } : {}),
            ...(readNonNegativeNumber(raw.createdAt) !== null ? { createdAt: readNonNegativeNumber(raw.createdAt) as number } : {}),
            ...(readNonNegativeNumber(raw.startedAt) !== null ? { startedAt: readNonNegativeNumber(raw.startedAt) as number } : {}),
            ...(readNonNegativeNumber(raw.completedAt) !== null ? { completedAt: readNonNegativeNumber(raw.completedAt) as number } : {}),
        }],
    };
}

/** The current work-state leaf, for consumers that need no legacy Goal fields. */
export function readSessionWorkStateSource(metadata: unknown): unknown {
    if (!metadata || typeof metadata !== 'object' || Array.isArray(metadata)) return undefined;
    return Reflect.get(metadata, 'sessionWorkStateV1');
}

export function readSessionWorkStateSourceForDisplay(source: unknown): SessionWorkStateSnapshot | null {
    const canonical = readDisplayableSessionWorkStateV1(source);
    return canonical ? projectSessionWorkStateForDisplay(canonical) : null;
}

function projectSessionWorkStateForDisplay(canonical: SessionWorkStateV1): SessionWorkStateSnapshot | null {
    recordSessionPayloadConsumptionTelemetry({
        family: 'work-state',
        payload: canonical,
        itemCount: canonical.items.length,
    });
    return toUiWorkStateSnapshot(canonical);
}

export function readSessionWorkStateFromMetadata(metadata: unknown): SessionWorkStateSnapshot | null {
    if (!metadata || typeof metadata !== 'object' || Array.isArray(metadata)) return null;
    const source = readSessionWorkStateSource(metadata);
    if (source !== undefined) {
        const canonical = readDisplayableSessionWorkStateV1(source);
        if (canonical) return projectSessionWorkStateForDisplay(canonical);
    }
    return readLegacyGoalSnapshot(metadata as Record<string, unknown>);
}

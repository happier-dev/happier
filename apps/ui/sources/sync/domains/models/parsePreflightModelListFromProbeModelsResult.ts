import type { AcpConfigOption } from '@/sync/domains/sessionControl/configOptionsControl';
import type { PreflightModelList } from '@/sync/domains/models/modelOptions';
import { answerReader } from '@happier-dev/protocol/json/storedReadSchema';
import { AgentModelsProbeObservationSchema, AgentProbeModelSchema } from '@happier-dev/protocol/capabilities';

const failureCauseAnswer = answerReader(AgentModelsProbeObservationSchema.shape.failureCause);

export function parsePreflightModelListFromProbeModelsResult(raw: unknown): PreflightModelList | null {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
    const rec = raw as Record<string, unknown>;
    const modelsRaw = rec.availableModels;
    const supportsFreeformRaw = rec.supportsFreeform;
    const source = AgentModelsProbeObservationSchema.shape.source.safeParse(rec.source);
    const failureCause = failureCauseAnswer.safeParse(rec.failureCause);
    if (!Array.isArray(modelsRaw)) return null;

    const parsed: PreflightModelList = {
        availableModels: modelsRaw
            .filter((m): m is Record<string, unknown> => Boolean(m) && typeof m === 'object' && typeof m.id === 'string' && typeof m.name === 'string')
            .flatMap((m) => {
                const descriptor = AgentProbeModelSchema.safeParse({ id: m.id, name: m.name, capabilities: m.capabilities, costTier: m.costTier, upstreamRef: m.upstreamRef });
                if (!descriptor.success) return [];
                const rank = AgentProbeModelSchema.shape.searchRank.safeParse(m.searchRank);
                return [{
                id: String(m.id),
                name: String(m.name),
                ...(typeof m.description === 'string' ? { description: m.description } : {}),
                ...(rank.success && rank.data !== undefined ? { searchRank: rank.data } : {}),
                ...(typeof m.extendedContextModelId === 'string' && m.extendedContextModelId.trim().length > 0
                    ? { extendedContextModelId: m.extendedContextModelId }
                    : {}),
                ...(Array.isArray(m.modelOptions) && m.modelOptions.length > 0
                    ? { modelOptions: m.modelOptions as readonly AcpConfigOption[] }
                    : {}),
                ...(m.preflightOnly === true ? { preflightOnly: true as const } : {}),
                ...(descriptor.data.capabilities ? { capabilities: descriptor.data.capabilities } : {}),
                ...(descriptor.data.costTier ? { costTier: descriptor.data.costTier } : {}),
                ...(descriptor.data.upstreamRef ? { upstreamRef: descriptor.data.upstreamRef } : {}),
                }];
            }),
        supportsFreeform: Boolean(supportsFreeformRaw),
        ...(source.success && source.data !== undefined ? { source: source.data } : {}),
        ...(failureCause.success && failureCause.data ? { failureCause: failureCause.data } : {}),
        ...(source.success && source.data === 'unavailable' ? { unavailable: true } : {}),
    };

    if (
        modelsRaw.length > 0
        && parsed.availableModels.length === 0
        && parsed.supportsFreeform !== true
        && parsed.unavailable !== true
    ) {
        return null;
    }
    return parsed;
}

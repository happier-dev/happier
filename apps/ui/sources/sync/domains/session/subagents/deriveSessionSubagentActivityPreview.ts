import { readNonBlankOpaqueIdentifier } from '@happier-dev/protocol/strings/opaqueIdentifier';
import type { SessionSubagent } from './types';
import { shouldIgnoreProviderSessionSubagentActivityPreviewText } from '@/sync/domains/session/providers/sessionProviderBehaviorRegistry';
import type { Session } from '@/sync/domains/state/storageTypes';
import { readSessionOwnerMetadataView } from '@/sync/domains/session/readSessionOwnerMetadataView';

type SidechainMessageLike = Readonly<{
    role?: 'user' | 'agent';
    isThinking?: boolean;
    text?: string | null;
    tool?: Readonly<{
        name?: string | null;
        description?: string | null;
    }> | null;
}>;

type SidechainStateLike = Readonly<{
    sidechains?: ReadonlyMap<string, readonly SidechainMessageLike[]> | null;
}> | null;

function normalizePreviewText(value: string | null | undefined): string | null {
    if (typeof value !== 'string') return null;
    const normalized = value.replace(/\s+/g, ' ').trim();
    return normalized.length > 0 ? normalized : null;
}

export function deriveSessionSubagentActivityPreview(params: Readonly<{
    accountScope?: import('@/sync/domains/scope/serverAccountScope').ServerAccountScope | null;
    subagent: SessionSubagent;
    reducerState: SidechainStateLike;
    session?: Session | null;
}>): string | null {
    const sidechainId = readNonBlankOpaqueIdentifier(params.subagent.transcript.sidechainId);
    if (!sidechainId) return null;

    const sidechainMessages = params.reducerState?.sidechains?.get(sidechainId);
    if (!Array.isArray(sidechainMessages) || sidechainMessages.length === 0) return null;

    for (let index = sidechainMessages.length - 1; index >= 0; index -= 1) {
        const message = sidechainMessages[index];
        if (params.subagent.outputLimit && (message?.role !== 'agent' || message.isThinking || message.tool)) continue;
        const textPreview = normalizePreviewText(message?.text);
        if (textPreview) {
            if (!shouldIgnoreProviderSessionSubagentActivityPreviewText({
                accountScope: params.accountScope,
                subagent: params.subagent,
                text: textPreview,
                metadata: params.session ? readSessionOwnerMetadataView(params.session) : null,
            })) {
                return textPreview;
            }
        }

        if (params.subagent.outputLimit) continue;
        const descriptionPreview = normalizePreviewText(message?.tool?.description);
        if (descriptionPreview) return descriptionPreview;

        const toolName = normalizePreviewText(message?.tool?.name);
        if (toolName) return toolName;
    }

    return null;
}

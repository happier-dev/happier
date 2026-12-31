import React from 'react';
import type { reviewRunCommentsTargetFromFindings } from '@/sync/domains/reviews/comments/reviewRunComments';

import type { MessageStructuredPresentationV1 } from '@happier-dev/protocol/sessions/messages/messageStructuredPresentationV1';
import { readSessionInputForgeEvidenceV1 } from '@happier-dev/protocol/sessions/messages/sessionInputPromptContextV1';
import { ForgeEvidenceInputCard, projectForgeEvidenceFindText } from '../forgeEvidence/ForgeEvidenceInputCard';

import type { Message } from "@happier-dev/session-core/messages";
import { PluginSurfaceFallback, projectPluginSurfaceFallbackFindText } from '@/components/sessions/panes/PluginSurfaceFallback';
import { PluginUiBoundary } from '@/components/plugins/reactNative/PluginUiBoundary';
import { openPluginContributedActionReference } from '@/components/plugins/actions/openPluginContributedAction';
import {
    createPluginPersistedStructuredMessageActionController,
    usePluginMessageActionHost,
} from '@/components/sessions/transcript/messageActions/PluginMessageActions';
import { readUnsupportedContentMeta } from "@happier-dev/session-core/messages";
import { resolveUnsupportedContentPresentation } from "@happier-dev/session-core/messages";
import { fireAndForget } from '@/utils/system/fireAndForget';
import {
    deriveTranscriptInteraction,
    type TranscriptInteraction,
} from '@/utils/sessions/deriveTranscriptInteraction';

import {
    DeclarativeStructuredMessageRenderer,
    type StructuredMessageActionSelection,
} from './DeclarativeStructuredMessageRenderer';
import { WORKER_UPDATE_META_KIND_V1 } from '@happier-dev/protocol/messages/structured/HappierMetaEnvelope';
import { readWorkerUpdateInput } from '@/sync/domains/session/input/workerUpdateInput';
import { readMessageHappierMetaEnvelope } from './happierMetaEnvelope';
import { projectReviewToolMessage } from '@/components/sessions/reviews/messages/projectReviewToolMessage';
import type { StructuredMessageRendererParams } from './structuredMessageRegistry';
import {
    findBuiltInStructuredMessageEntry,
} from './descriptorRegistry';
import { StructuredFindMessageProvider, useStructuredFindState, type StructuredFindTextContext, type StructuredFindTextBlock } from './structuredFindText';
import { FindHighlightedText } from '@/components/ui/text/FindHighlightedText';
import { projectDeclarativeStructuredFindText } from '@/components/plugins/shared/declarativeNodes';
import { readInvestigationSources } from '@/components/inbox/investigation/investigation';
import { carriesFinding, readInvestigationText } from '@/components/inbox/investigation/investigationText';
import { InvestigationFinding } from '@/components/inbox/investigation/InvestigationFinding';
import { InvestigationSessionRequest } from '@/components/inbox/investigation/InvestigationRequest';

const NON_STRUCTURED_HAPPIER_META_KINDS = new Set([
    'attachments.v1',
    'session_media.v1',
]);
const FAIL_CLOSED_STRUCTURED_MESSAGE_INTERACTION = deriveTranscriptInteraction({ kind: 'public' });

type MessageWithStructuredPresentation = (
    | Extract<Message, { kind: 'user-text' }>
    | Extract<Message, { kind: 'agent-text' }>
) & Readonly<{
    structuredPresentation: MessageStructuredPresentationV1;
}>;

function hasStructuredPresentation(
    message: Message,
): message is MessageWithStructuredPresentation {
    return (message.kind === 'user-text' || message.kind === 'agent-text')
        && message.structuredPresentation !== undefined;
}

function isUnavailableStructuredTranscriptRecord(
    message: Message,
    debugInformationEnabled: boolean,
): boolean {
    const kind = readUnsupportedContentMeta(message.meta);
    return kind === 'unsupported-transcript-record'
        && resolveUnsupportedContentPresentation({ kind, debugInformationEnabled }) === 'label';
}

/** One admission/selection owner for both the rendered card and pre-mount Find. */
function resolveStructuredMessagePresentation(message: Message, debugInformationEnabled = false, ownerAccountId?: string) {
    if (message.kind === 'user-text') {
        const evidence = readSessionInputForgeEvidenceV1(message.meta);
        if (evidence) return { kind: 'forge-evidence' as const, evidence };
        const sources = readInvestigationSources(message.text);
        if (sources) return { kind: 'investigation-request' as const, sources, message };
    }
    if (message.kind === 'agent-text' && !message.isThinking && !message.peer && carriesFinding(message.text)) return { kind: 'investigation-finding' as const, message };
    if (message.kind === 'tool-call') message = projectReviewToolMessage(message);
    if (hasStructuredPresentation(message)) return { kind: 'persisted' as const, message };
    if (isUnavailableStructuredTranscriptRecord(message, debugInformationEnabled)) return { kind: 'unavailable' as const };
    const envelope = readMessageHappierMetaEnvelope(message);
    if (!envelope || NON_STRUCTURED_HAPPIER_META_KINDS.has(envelope.kind)) return null;
    // Only the host's own input is a worker's return; a message that merely says so stays its sender's.
    if (envelope.kind === WORKER_UPDATE_META_KIND_V1 && (message.kind !== 'user-text' || !readWorkerUpdateInput(message, ownerAccountId))) return null;
    const entry = findBuiltInStructuredMessageEntry(envelope.kind);
    if (!entry) return { kind: 'unavailable' as const };
    const parsed = entry.schema.safeParse(envelope.payload);
    return parsed.success ? { kind: 'builtin' as const, entry, payload: parsed.data } : { kind: 'unavailable' as const };
}

function StructuredUnavailableMessage() {
    const find = useStructuredFindState();
    return <PluginSurfaceFallback testID="structured-message-unavailable" renderText={(field, text) => {
        const ranges = find.ranges(`structured-unavailable-${field}`);
        return ranges?.length ? <FindHighlightedText text={text} ranges={ranges} /> : text;
    }} />;
}

/** null follows the incumbent ordinary-Markdown fallback; [] is a replacing card with no text. */
export function projectStructuredMessageFindText(message: Message, context: StructuredFindTextContext = {}): readonly StructuredFindTextBlock[] | null {
    const presentation = resolveStructuredMessagePresentation(message, context.debugInformationEnabled, context.ownerAccountId);
    if (!presentation) return null;
    if (presentation.kind === 'persisted') return projectDeclarativeStructuredFindText(presentation.message.structuredPresentation.snapshot);
    if (presentation.kind === 'unavailable') return projectPluginSurfaceFallbackFindText();
    if (presentation.kind === 'forge-evidence') return projectForgeEvidenceFindText(presentation.evidence);
    if (presentation.kind === 'investigation-request' || presentation.kind === 'investigation-finding') {
        return [{ id: 'investigation', text: readInvestigationText(presentation.message.text) ?? '' }];
    }
    return presentation.entry.projectFindText(presentation.payload, { ...context, message });
}

/** Full-mode review cards use only these validated descriptor-owned comment targets. */
export function collectStructuredMessageReviewRunTargets(messages: readonly Message[], context: Pick<StructuredFindTextContext, 'canNavigate' | 'debugInformationEnabled'> = {}): readonly ReturnType<typeof reviewRunCommentsTargetFromFindings>[] {
    if (context.canNavigate !== false) return [];
    const targets = new Map<string, ReturnType<typeof reviewRunCommentsTargetFromFindings>>();
    for (const message of messages) {
        const presentation = resolveStructuredMessagePresentation(message, context.debugInformationEnabled);
        if (presentation?.kind !== 'builtin') continue;
        for (const target of presentation.entry.reviewRunTargets?.(presentation.payload) ?? []) targets.set(target.runId, target);
    }
    return [...targets.values()];
}

/** Only review-findings descriptors derive displayed rows from later transcript follow-ups. */
export function structuredMessageFindUsesSessionMessages(message: Message, debugInformationEnabled = false): boolean {
    const presentation = resolveStructuredMessagePresentation(message, debugInformationEnabled);
    return presentation?.kind === 'builtin' && presentation.entry.usesSessionMessages === true;
}

function PersistedPluginStructuredMessage(props: Readonly<{
    message: MessageWithStructuredPresentation;
    interaction: TranscriptInteraction;
}>): React.ReactElement {
    const structuredPresentation = props.message.structuredPresentation!;
    const messageActionHost = usePluginMessageActionHost();
    const [actionPending, setActionPending] = React.useState(false);
    const actionPendingRef = React.useRef(false);
    const controller = React.useMemo(() => (
        createPluginPersistedStructuredMessageActionController({
            host: messageActionHost,
            messageActionReference: props.message.messageActionReference,
        })
    ), [messageActionHost, props.message.messageActionReference]);
    const canDispatchActions = props.interaction.canSendMessages === true && controller !== null;
    const isActionAvailable = React.useCallback((action: StructuredMessageActionSelection) => (
        canDispatchActions && controller!.isReferenceAvailable(action.identity)
    ), [canDispatchActions, controller]);
    const handleAction = React.useCallback((action: StructuredMessageActionSelection) => {
        if (
            !canDispatchActions
            || actionPendingRef.current
            || !controller!.isReferenceAvailable(action.identity)
        ) {
            return;
        }
        actionPendingRef.current = true;
        setActionPending(true);
        fireAndForget(openPluginContributedActionReference({
            controller: controller!,
            action: action.identity,
            // An immutable snapshot carries the input deliberately. Omitted
            // input follows the existing Action default; explicit null remains
            // an admitted author value through the canonical dispatcher.
            ...(action.input === undefined ? {} : { input: action.input }),
            ...(messageActionHost?.signal ? { signal: messageActionHost.signal } : {}),
        }).finally(() => {
            actionPendingRef.current = false;
            setActionPending(false);
        }), { tag: 'PersistedPluginStructuredMessage.openAction' });
    }, [canDispatchActions, controller, messageActionHost?.signal]);
    return (
        <PluginUiBoundary
            surfaceId={`persisted-structured-message:${structuredPresentation.owner.pluginId}/${structuredPresentation.owner.contributionLocalId}`}
            resetKey={props.message.id}
            fallback={<StructuredUnavailableMessage />}
        >
            <DeclarativeStructuredMessageRenderer
                root={structuredPresentation.snapshot}
                onAction={canDispatchActions ? handleAction : undefined}
                isActionAvailable={isActionAvailable}
                actionPending={actionPending}
                showUnavailableActions
            />
        </PluginUiBoundary>
    );
}

export function renderStructuredMessage(params: {
    message: Message;
    sessionId: string;
    serverId?: string | null;
    interaction: TranscriptInteraction;
    onJumpToAnchor: StructuredMessageRendererParams['onJumpToAnchor'];
    debugInformationEnabled?: boolean;
    ownerAccountId?: string;
}): React.ReactElement | null {
    const presentation = resolveStructuredMessagePresentation(params.message, params.debugInformationEnabled, params.ownerAccountId);
    if (!presentation) return null;
    const rendered = presentation.kind === 'persisted'
        ? <PersistedPluginStructuredMessage message={presentation.message} interaction={params.interaction} />
        : presentation.kind === 'unavailable'
            ? <StructuredUnavailableMessage />
            : presentation.kind === 'forge-evidence'
                ? <ForgeEvidenceInputCard evidence={presentation.evidence} testID={`transcript-forge-evidence:${params.message.id}`}
                    sessionId={params.sessionId} serverId={params.serverId} />
            : presentation.kind === 'investigation-request'
                ? <InvestigationSessionRequest sources={presentation.sources} serverId={params.serverId ?? null} />
            : presentation.kind === 'investigation-finding'
                ? <InvestigationFinding message={presentation.message} sessionId={params.sessionId} serverId={params.serverId ?? null}
                    canSend={params.interaction.canSendMessages === true} />
                : presentation.entry.render(presentation.payload, params);
    return rendered ? <StructuredFindMessageProvider messageId={params.message.id}>{rendered}</StructuredFindMessageProvider> : null;
}

export const StructuredMessageBlock = React.memo(function StructuredMessageBlock(props: {
    message: Message;
    sessionId: string;
    serverId?: string | null;
    interaction?: TranscriptInteraction;
    onJumpToAnchor: StructuredMessageRendererParams['onJumpToAnchor'];
    debugInformationEnabled?: boolean;
    ownerAccountId?: string;
}): React.ReactElement | null {
    return renderStructuredMessage({
        ...props,
        interaction: props.interaction ?? FAIL_CLOSED_STRUCTURED_MESSAGE_INTERACTION,
    });
});

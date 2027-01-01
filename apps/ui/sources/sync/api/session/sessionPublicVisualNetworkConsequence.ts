import { answerReader } from '@happier-dev/protocol/json/storedReadSchema';
import { fetchSessionMessagesPage, openSessionStoredContent, type SessionStoredContentContext } from '@happier-dev/sync-client';
import { readPublishedSessionVisualMessages, type PublishedSessionVisualMessage } from '@happier-dev/session-core/transcript';
import { SessionExternalShareableMessagesPageV1Schema, SessionMessagesPageV1Schema } from '@happier-dev/protocol/sessions/messages/sessionMessagesPageV1';
import { readSessionTranscriptSurfaceItemReferencesV1 } from '@happier-dev/protocol/sessions/messages/transcriptObservationV1';
import type { UiSurfaceNetworkPolicyV1 } from '@happier-dev/protocol/plugins/contributions/ui/hostedHtmlCapabilitiesV1';
import { isWidgetDefinitionPubliclyRenderableV1 } from '@happier-dev/protocol/widgets/widgetDefinitionV1';
import type { SessionSurfaceItemV1 } from '@happier-dev/protocol/sessions/board/item';
import { SESSION_BOARD_GET_MAX_LIMIT_V1 } from '@happier-dev/protocol/sessions/board/actions';
import { readSessionVisualCapabilitiesV1 } from '@happier-dev/protocol/sessions/board';
import { isSessionSystemRecordRevisionAtLeastAcknowledged, parseSessionSystemRecordRevision } from '@happier-dev/protocol/sessions/system/records/sessionSystemRecordRevision';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { openSessionSurfaceItemRecord } from '@/sync/domains/sessionSystemRecords/codec';
import { createSessionSystemRecordTransport } from '@/sync/domains/sessionSystemRecords/transport';
import { runWithServerRequestAuthorityForServerAccountScope } from '@/sync/runtime/orchestration/serverScopedRpc/createServerRequestWithServerScope';
import { runWithServerAccountScopeRequestGuard } from '@/sync/runtime/orchestration/serverScopedRpc/serverAccountScopeRequestGuard';
import { captureEncryptionGenerationCurrentness } from '@/sync/encryption/encryption';

import { readPublicLinkPreparationSnapshot } from './sessionAccessApi';
import type { HistoricalSessionSharingError } from './sessionAccessHttpFailure';

const sessionMessagesPageAnswer = answerReader(SessionMessagesPageV1Schema);

export type SessionPublicVisualNetworkConsequence = Readonly<{ status: 'ready'; visualCount: number; networkVisualCount: number;
    policies: readonly UiSurfaceNetworkPolicyV1[] }> | Readonly<{ status: 'unavailable'; failure?: HistoricalSessionSharingError }>;

function publicItemNetwork(item: SessionSurfaceItemV1): UiSurfaceNetworkPolicyV1 | null {
    if (item.source.kind === 'widget' && item.source.instance.definition.kind === 'inline') {
        const definition = item.source.instance.definition.definition;
        if (!isWidgetDefinitionPubliclyRenderableV1(definition) || definition.body.kind !== 'html') return null;
    } else if (item.source.kind !== 'hostedHtml') return null;
    const normalized = readSessionVisualCapabilitiesV1(item);
    return normalized ? { network: normalized.network, networkOrigins: [...normalized.networkOrigins] } : null;
}

/** Lazy, explicit Share preparation: full published transcript, never the loaded UI window or Board inventory. */
export async function readSessionPublicVisualNetworkConsequence(options: Readonly<{
    scope: ServerAccountScope; sessionId: string; isCurrent?: () => boolean; signal?: AbortSignal;
}>): Promise<SessionPublicVisualNetworkConsequence> {
    try {
        return await runWithServerAccountScopeRequestGuard({ ...options,
            staleError: () => new Error('Public visual scope retired'),
        }, async ({ check, signal }) => runWithServerRequestAuthorityForServerAccountScope({ scope: options.scope,
            activeRequest: async () => { throw new Error('Public visual request requires exact Account authority'); },
        }, async authority => {
            const encryptionCurrentness = captureEncryptionGenerationCurrentness(authority.context.encryption, { serverId: options.scope.serverId });
            const assertCurrent = () => { check(); if (!encryptionCurrentness.isCurrent()) throw new Error('Public visual encryption scope retired'); };
            assertCurrent();
            const { session, failure } = await readPublicLinkPreparationSnapshot({ authority, sessionId: options.sessionId, check: assertCurrent, signal });
            assertCurrent();
            if (session.access?.capabilities.readTranscript !== true) return { status: 'unavailable' as const };
            if (failure) return { status: 'unavailable' as const, failure };
            const encryption = authority.context.encryption?.getSessionEncryption(options.sessionId) ?? null;
            const contentContext: SessionStoredContentContext = session.encryptionMode === 'plain'
                ? { mode: 'plain' } : { mode: 'e2ee', encryption };
            const transcriptPages: Awaited<ReturnType<typeof fetchSessionMessagesPage>>['messages'][] = [];
            let hasVisualReference = false;
            let beforeSeq: number | undefined;
            for (;;) {
                let rawPage: unknown;
                const page = await fetchSessionMessagesPage({ sessionId: options.sessionId, scope: 'main', projection: 'externalShareableV1',
                    ...(beforeSeq !== undefined ? { beforeSeq } : {}), signal,
                    requestJson: async (path, pageSignal) => {
                        assertCurrent();
                        const response = await authority.request(path, { signal: pageSignal });
                        assertCurrent();
                        if (!response.ok) throw new Error('Public transcript unavailable');
                        rawPage = await response.json();
                        assertCurrent();
                        return rawPage;
                    }, onParse: () => {
                        const published = SessionExternalShareableMessagesPageV1Schema.parse(rawPage);
                        if (published.publicationBlocked) throw new Error('Public transcript publication incomplete');
                        return sessionMessagesPageAnswer.parse(published);
                    } });
                for (const message of page.messages) {
                    // Omission means the producer did not prove reference availability;
                    // explicit null means it proved this row has no admitted visual.
                    if (message.surfaceItemReference === undefined) return { status: 'unavailable' as const };
                    hasVisualReference ||= message.surfaceItemReference !== null;
                }
                transcriptPages.push(page.messages);
                if (page.hasMore === false) break;
                if (page.hasMore !== true || page.nextBeforeSeq == null || (beforeSeq !== undefined && page.nextBeforeSeq >= beforeSeq)) {
                    return { status: 'unavailable' as const };
                }
                beforeSeq = page.nextBeforeSeq;
            }
            if (!hasVisualReference) return { status: 'ready' as const, visualCount: 0, networkVisualCount: 0, policies: [] };
            if (contentContext.mode === 'e2ee' && !encryption) return { status: 'unavailable' as const };
            const messages: PublishedSessionVisualMessage[] = [];
            for (const page of transcriptPages) {
                const openedMessages = await Promise.all(page.map(message => openSessionStoredContent(contentContext, message.content)));
                assertCurrent();
                for (const [index, message] of page.entries()) {
                    const opened = openedMessages[index]!;
                    if (opened.status !== 'ready') return { status: 'unavailable' as const };
                    messages.push({ id: message.id, seq: message.seq, localId: message.localId ?? null, createdAt: message.createdAt,
                        publishedSessionId: options.sessionId, raw: opened.value, reference: message.surfaceItemReference ?? null,
                        ...(message.messageRole ? { messageRole: message.messageRole } : {}), visualReadable: true });
                }
            }
            const projection = readPublishedSessionVisualMessages(messages);
            // Every acknowledgement of an item; one published again after its removal has a new record identity.
            const items = new Map<string, unknown[]>();
            for (const message of messages) {
                const references = readSessionTranscriptSurfaceItemReferencesV1(message.reference) ?? [];
                for (const visual of projection.get(message.id) ?? []) if (visual.status === 'available') {
                    const reference = references[visual.referenceIndex];
                    if (!reference) return { status: 'unavailable' as const };
                    const revisions = items.get(reference.itemId);
                    if (revisions) revisions.push(reference.itemRevision);
                    else items.set(reference.itemId, [reference.itemRevision]);
                }
            }
            const records = createSessionSystemRecordTransport({ scope: authority.scope, request: authority.request });
            const address = { serverId: authority.scope.serverId, sessionId: options.sessionId };
            const policies: UiSurfaceNetworkPolicyV1[] = [];
            let visualCount = 0;
            let networkVisualCount = 0;
            const referencedItems = [...items];
            // Keep the existing parallel read batch size for addressed Board items.
            for (let offset = 0; offset < referencedItems.length; offset += SESSION_BOARD_GET_MAX_LIMIT_V1) {
                const batch = referencedItems.slice(offset, offset + SESSION_BOARD_GET_MAX_LIMIT_V1);
                assertCurrent();
                const reads = await Promise.all(batch.map(([itemId]) => records.read(address,
                    { owner: 'host', namespace: 'surface', kind: 'item.v1', localId: itemId }, signal)));
                assertCurrent();
                const opened = await Promise.all(reads.map(read => read.status === 'ok'
                    ? openSessionSurfaceItemRecord(read.value, contentContext) : null));
                assertCurrent();
                for (const [index, [, revisions]] of batch.entries()) {
                    const read = reads[index]!;
                    if (read.status === 'not_found' && read.recordAbsent) continue;
                    const item = opened[index];
                    if (read.status !== 'ok' || item?.status !== 'ready') return { status: 'unavailable' as const };
                    // The public page shows this record only where the acknowledgement names it.
                    const record = parseSessionSystemRecordRevision(read.value.revision);
                    if (!record) return { status: 'unavailable' as const };
                    let occurrences = 0;
                    for (const revision of revisions) {
                        const acknowledged = parseSessionSystemRecordRevision(revision);
                        if (!acknowledged) return { status: 'unavailable' as const };
                        if (acknowledged.id !== record.id) continue;
                        if (!isSessionSystemRecordRevisionAtLeastAcknowledged(read.value.revision, revision)) {
                            return { status: 'unavailable' as const };
                        }
                        occurrences += 1;
                    }
                    if (occurrences === 0) continue;
                    if (item.value.destination !== 'transcript' && item.value.destination !== 'both') return { status: 'unavailable' as const };
                    visualCount += occurrences;
                    const policy = publicItemNetwork(item.value);
                    if (policy && policy.network !== 'none') {
                        networkVisualCount += occurrences;
                        if (!policies.some(existing => JSON.stringify(existing) === JSON.stringify(policy))) policies.push(policy);
                    }
                }
            }
            return { status: 'ready' as const, visualCount, networkVisualCount, policies };
        }));
    } catch { return { status: 'unavailable' }; }
}

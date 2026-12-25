import { decodeSessionStoredContent, withSessionContentSelect } from '@/storage/sessionMachineStoredContent';
import { decodeStoredSessionMessages } from "@/storage/sessionMessageContent";
import { DiscussionAnchorV1Schema } from '@happier-dev/protocol/discussions/replyTargets';
import { SessionStoredMessageContentSchema } from '@happier-dev/protocol/sessions/messages/sessionStoredMessageContent';
import { resolveEffectiveSessionAccessForSessionsInTx } from '@/app/session/access/sessionAccess';
import type { SessionAccessAuthentication } from '@/app/session/access/sessionAccessAuthentication';
import { createSessionDataKeyEnvelopeViewerSelect, resolveViewerSessionContentReadAvailability } from '@/app/session/encryption/sessionDataKeyEnvelopePersistence';
import { RECIPIENT_READINESS_SELECT } from '@/app/session/encryption/sessionDataKeyRecipientProjection';
import { readArtifactContentAvailabilityForCallerInTx } from '@/app/artifacts/artifactAccessService';
import { artifactContextStorageAdapter } from '@/app/artifacts/artifactContextInjection';
import {
    mayInjectResourceContextForSourcesInTx,
    mayInjectResourceContextInTx,
    mayInjectSessionContextForSourcesInTx,
} from '@/app/session/access/sessionContextInjection';
import { portableQueryChunks } from '@/storage/portableQueryChunks';
import type { Tx } from '@/storage/inTx';
import { resolveDiscussionDocSourcesBatchInTx, type DiscussionArtifactSource } from './docPassages';
import type { AdmittedDiscussionMessageRow, DiscussionRow } from './projection';
import { discussionFailure, discussionSuccess, type DiscussionFailureCode, type DiscussionResult } from './serviceTypes';

export type DiscussionQuoteSource = Readonly<{ kind: 'doc'; doc: DiscussionArtifactSource }>
    | Readonly<{ kind: 'session'; sessionId: string; messageId: string }>;

export function discussionQuoteSourceKey(source: DiscussionQuoteSource): string {
    return source.kind === 'doc' ? `doc:${source.doc.ref.artifactId}` : `session:${source.sessionId}:${source.messageId}`;
}

type QuoteTarget = Pick<AdmittedDiscussionMessageRow, 'id' | 'replyTargetV1'>;
type QuoteGroup = Readonly<{
    discussionId: string;
    discussion?: Pick<DiscussionRow, 'anchorV1'>;
}> & (
    | Readonly<{ rows: readonly QuoteTarget[]; storedTargets?: never }>
    | Readonly<{ storedTargets: readonly Readonly<{ id: string; replyTargetV1: unknown }>[]; rows?: never }>
);

/** One ancestry owner classifies quoted roots and inherited replies; unquoted chat stays independent. */
export async function resolveDiscussionQuoteSourcesInTx(tx: Tx, groups: readonly QuoteGroup[]):
    Promise<DiscussionResult<ReadonlyMap<string, ReadonlyMap<string, DiscussionQuoteSource | null>>>> {
    const anchors = new Map<string, { source: Extract<DiscussionQuoteSource, { kind: 'session' }>; rootId: string }>();
    // List, history, attention and Follow already hold the parent. Only quoted
    // Session anchors need their first-message identity; Docs use reply ancestry.
    const knownDiscussionIds = new Set<string>();
    const knownSessionAnchors = new Map<string, Extract<DiscussionQuoteSource, { kind: 'session' }>>();
    const unknownAnchorDiscussionIds = new Set<string>();
    for (const group of groups) {
        if (!(group.rows ?? group.storedTargets).length) continue;
        if (!group.discussion) {
            if (!knownDiscussionIds.has(group.discussionId)) unknownAnchorDiscussionIds.add(group.discussionId);
            continue;
        }
        knownDiscussionIds.add(group.discussionId);
        unknownAnchorDiscussionIds.delete(group.discussionId);
        const anchor = DiscussionAnchorV1Schema.safeParse(group.discussion.anchorV1);
        if (anchor.success && anchor.data.kind === 'session' && anchor.data.messageId) {
            knownSessionAnchors.set(group.discussionId, {
                kind: 'session',
                sessionId: anchor.data.sessionId,
                messageId: anchor.data.messageId,
            });
        }
    }
    for (const ids of portableQueryChunks({ values: [...knownSessionAnchors.keys()], bindingsPerValue: 1, fixedBindings: 2 })) {
        const roots = await tx.discussionMessage.findMany({
            where: { discussionId: { in: [...ids] }, seq: 1 },
            select: { discussionId: true, id: true },
        });
        for (const root of roots) {
            const source = knownSessionAnchors.get(root.discussionId);
            if (source) anchors.set(root.discussionId, { source, rootId: root.id });
        }
    }
    for (const ids of portableQueryChunks({ values: [...unknownAnchorDiscussionIds], bindingsPerValue: 1, fixedBindings: 1 })) {
        const discussions = await tx.discussion.findMany({ where: { id: { in: [...ids] } }, select: {
            id: true, anchorV1: true, messages: { where: { seq: 1 }, select: { id: true } },
        } });
        for (const discussion of discussions) {
            const anchor = DiscussionAnchorV1Schema.safeParse(discussion.anchorV1);
            const root = discussion.messages[0];
            if (root && anchor.success && anchor.data.kind === 'session' && anchor.data.messageId) {
                anchors.set(discussion.id, { source: { kind: 'session', sessionId: anchor.data.sessionId, messageId: anchor.data.messageId }, rootId: root.id });
            }
        }
    }
    const rootsByGroup = groups.map(() => new Map<string, string>());
    const batchedDocs = await resolveDiscussionDocSourcesBatchInTx(tx, groups.map((group, index) => ({
        discussionId: group.discussionId,
        rootMessageIds: rootsByGroup[index]!,
        ...(group.rows ? { admittedMessages: group.rows } : { messages: group.storedTargets }),
    })));
    if (!batchedDocs.ok) return batchedDocs;
    const result = new Map<string, ReadonlyMap<string, DiscussionQuoteSource | null>>();
    for (let index = 0; index < groups.length; index += 1) {
        const group = groups[index]!;
        const roots = rootsByGroup[index]!;
        const docs = batchedDocs.value.get(group.discussionId) ?? new Map<string, DiscussionArtifactSource | null>();
        const anchor = anchors.get(group.discussionId);
        result.set(group.discussionId, new Map<string, DiscussionQuoteSource | null>([...docs].map(([id, doc]) => [id, doc ? { kind: 'doc', doc }
            : anchor && roots.get(id) === anchor.rootId ? anchor.source : null])));
    }
    return discussionSuccess(result);
}

/** Snapshot-local admission is batched by source identity, never by Discussion row.
 * Content/key owners decide readability. Executable reads additionally admit the current destination. */
export async function admitDiscussionQuoteSourcesInTx(tx: Tx, input: Readonly<{
    actorAccountId: string; authentication: SessionAccessAuthentication;
    sources: Iterable<DiscussionQuoteSource | null>; admissions: Map<string, DiscussionResult<void>>;
}>): Promise<void> {
    const sources = new Map<string, DiscussionQuoteSource>();
    for (const source of input.sources) if (source && !input.admissions.has(discussionQuoteSourceKey(source))) sources.set(discussionQuoteSourceKey(source), source);
    if (sources.size === 0) return;

    const sessions = [...sources.values()].filter((source): source is Extract<DiscussionQuoteSource, { kind: 'session' }> => source.kind === 'session');
    const sessionIds = [...new Set(sessions.map(source => source.sessionId))];
    const readySessions = new Map<string, 'plain' | 'encrypted'>();
    if (sessionIds.length > 0) {
        const access = await resolveEffectiveSessionAccessForSessionsInTx(tx, {
            accountId: input.actorAccountId,
            sessionIds,
            authentication: input.authentication,
        });
        const readableSessionIds = sessionIds.filter(id => access.get(id)?.capabilities.readTranscript === true);
        for (const ids of portableQueryChunks({ values: readableSessionIds, bindingsPerValue: 1, fixedBindings: 2 })) {
            const rows = await tx.session.findMany({ where: { id: { in: [...ids] } }, select: withSessionContentSelect({
                id: true, ...createSessionDataKeyEnvelopeViewerSelect({ viewerAccountId: input.actorAccountId }),
                accountId: true, account: { select: RECIPIENT_READINESS_SELECT },
            }) }).then(decodeSessionStoredContent);
            for (const row of rows) if (resolveViewerSessionContentReadAvailability(row, input.actorAccountId)) {
                readySessions.set(row.id, row.encryptionMode === 'plain' ? 'plain' : 'encrypted');
            }
        }
    }

    const readableMessages = new Set<string>();
    const readySources = sessions.filter(source => readySessions.has(source.sessionId));
    if (readySources.length > 0) {
        const requestedKeys = new Set(readySources.map(source => discussionQuoteSourceKey(source)));
        const messageIds = [...new Set(readySources.map(source => source.messageId))];
        for (const ids of portableQueryChunks({ values: messageIds, bindingsPerValue: 1, fixedBindings: 1 })) {
            const rows = await tx.sessionMessage.findMany({
                where: { id: { in: [...ids] } },
                select: { contentBytes: true, id: true, sessionId: true, content: true },
            }).then(row => decodeStoredSessionMessages(row));
            for (const row of rows) {
                const key = `session:${row.sessionId}:${row.id}`;
                if (!requestedKeys.has(key)) continue;
                const envelope = SessionStoredMessageContentSchema.safeParse(row.content);
                if (envelope.success && envelope.data.t === readySessions.get(row.sessionId)) readableMessages.add(key);
            }
        }
    }

    const docArtifactIds = [...new Set([...sources.values()].flatMap(source => source.kind === 'doc' ? [source.doc.ref.artifactId] : []))];
    const readableDocs = docArtifactIds.length > 0
        ? await readArtifactContentAvailabilityForCallerInTx(tx, { actorAccountId: input.actorAccountId,
            authentication: input.authentication, artifactIds: docArtifactIds })
        : new Set<string>();

    const preliminary = new Map<string, Readonly<{ source: DiscussionQuoteSource; admission: DiscussionResult<void> }>>();
    for (const [key, source] of sources) {
        const admission: DiscussionResult<void> = (source.kind === 'doc' ? readableDocs.has(source.doc.ref.artifactId) : readableMessages.has(key))
            ? discussionSuccess(undefined) : discussionFailure('discussion_content_unavailable');
        preliminary.set(key, { source, admission });
    }

    const destinationSessionId = input.authentication.contentDisclosureSessionId;
    if (!destinationSessionId) {
        for (const [key, entry] of preliminary) input.admissions.set(key, entry.admission);
        return;
    }

    const otherSessionIds = new Set<string>();
    let needsSelfSessionDisclosure = false;
    const admittedDocArtifactIds = new Set<string>();
    for (const { source, admission } of preliminary.values()) {
        if (!admission.ok) continue;
        if (source.kind === 'session') {
            if (source.sessionId === destinationSessionId) needsSelfSessionDisclosure = true;
            else otherSessionIds.add(source.sessionId);
        } else {
            admittedDocArtifactIds.add(source.doc.ref.artifactId);
        }
    }
    const sessionDisclosures = otherSessionIds.size > 0
        ? await mayInjectSessionContextForSourcesInTx(tx, {
            purpose: 'read',
            configuringAccountId: input.actorAccountId,
            authentication: input.authentication,
            sourceSessionIds: [...otherSessionIds],
            destinationSessionId,
        })
        : null;
    const selfSessionDisclosure = needsSelfSessionDisclosure
        ? await mayInjectResourceContextInTx(tx, {
            purpose: 'read',
            configuringAccountId: input.actorAccountId,
            authentication: input.authentication,
            source: { kind: 'session', sessionId: destinationSessionId },
            destination: { kind: 'session', sessionId: destinationSessionId },
        })
        : null;
    const docDisclosures = admittedDocArtifactIds.size > 0
        ? await mayInjectResourceContextForSourcesInTx(tx, {
            purpose: 'read',
            configuringAccountId: input.actorAccountId,
            authentication: input.authentication,
            source: { resourceIds: [...admittedDocArtifactIds], adapter: artifactContextStorageAdapter },
            destinationSessionId,
        })
        : null;
    for (const [key, entry] of preliminary) {
        let admission = entry.admission;
        if (admission.ok) {
            const allowed = entry.source.kind === 'doc'
                ? docDisclosures?.get(entry.source.doc.ref.artifactId)?.ok === true
                : entry.source.sessionId === destinationSessionId
                    ? selfSessionDisclosure?.ok === true
                    : sessionDisclosures?.get(entry.source.sessionId)?.ok === true;
            if (!allowed) admission = discussionFailure('discussion_access_forbidden');
        }
        input.admissions.set(key, admission);
    }
}

/** Resolve the same quote-read failures for history and its attachment inventory. */
export async function resolveDiscussionQuoteReadabilityInTx(tx: Tx, input: Readonly<{
    actorAccountId: string;
    authentication: SessionAccessAuthentication;
    groups: readonly QuoteGroup[];
    admissions?: Map<string, DiscussionResult<void>>;
}>) {
    const quotes = await resolveDiscussionQuoteSourcesInTx(tx, input.groups);
    if (!quotes.ok) return quotes;
    const admissions = input.admissions ?? new Map();
    const groups = [...quotes.value.values()];
    await admitDiscussionQuoteSourcesInTx(tx, { ...input, sources: groups.flatMap(group => [...group.values()]), admissions });
    const failures = new Map<string, DiscussionFailureCode>();
    for (const group of groups) {
        for (const [id, source] of group) {
            if (!source) continue;
            const admission = admissions.get(discussionQuoteSourceKey(source))!;
            if (!admission.ok) failures.set(id, admission.error);
        }
    }
    return discussionSuccess({ sources: quotes.value, failures });
}

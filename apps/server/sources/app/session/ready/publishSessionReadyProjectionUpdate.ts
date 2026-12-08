import {
    buildUpdateSessionUpdate,
    type ClientConnection,
    eventRouter,
} from "@/app/events/eventRouter";
import { scheduleSessionActivityRemoteAlerts } from "@/app/activity/remoteAlerts/submitSessionActivityRemoteAlerts";
import { markSessionProjectionRecipientsChanged, type SessionRecipientCursor } from "@/app/session/changeTracking/markSessionProjectionRecipientsChanged";
import type { SessionReadyProjectionUpdate } from "@/app/session/sessionWriteService";
import {
    SESSION_TRANSCRIPT_PUBLICATION_RECIPIENT_PROJECTION_SELECT,
    projectSessionTranscriptPublicationRealtimeProjection,
} from "@/app/session/sessionTranscriptPublicationPolicy";
import { inTx } from "@/storage/inTx";
import { decodeSessionStoredContent, withSessionContentSelect } from "@/storage/sessionMachineStoredContent";
import { resolveCurrentSessionRecipientAccountIdsInTx } from "@/app/session/access/sessionRecipients";
import { readSessionDeliveryAccessInTx } from "@/app/session/access/sessionAccess";
import { resolveSessionAccountChangePublications } from "@/app/session/changeTracking/markAccountChangesForSessionAccounts";
import { acquireSessionAccountCursorLocksInTx } from "@/app/session/changeTracking/acquireSessionAccountCursorLocksInTx";
import { randomKeyNaked } from "@/utils/keys/randomKeyNaked";
import type { CurrentSessionPublisherAuthority } from "@/app/presence/sessionPublisherPresence";
import { readSessionFinishedTurnInTx, SESSION_FINISHED_TURN_SELECT } from "@/app/session/awareness/sessionManagerProjection";

export async function publishSessionReadyProjectionUpdate(params: Readonly<{
    sessionId: string;
    readyProjection?: SessionReadyProjectionUpdate;
    skipSenderAccountId?: string;
    skipSenderConnection?: ClientConnection;
    runtimeComposition?: Readonly<{
        publisherAuthority: CurrentSessionPublisherAuthority;
        ownerActivityDelivery: "rich_sender" | "home_required";
    }>;
}>): Promise<SessionRecipientCursor[]> {
    const readyProjection = params.readyProjection;
    if (!readyProjection) return [];

    const committed = await inTx(async (tx) => {
        await acquireSessionAccountCursorLocksInTx(tx, [params.sessionId]);
        const source = await tx.session.findUnique({
            where: { id: params.sessionId },
            select: withSessionContentSelect({
                ...SESSION_FINISHED_TURN_SELECT,
                ...SESSION_TRANSCRIPT_PUBLICATION_RECIPIENT_PROJECTION_SELECT,
                account: { select: { status: true } },
            }),
        }).then(decodeSessionStoredContent);
        if (!source) return null;
        const finished = source.latestTurnId ? await readSessionFinishedTurnInTx(tx, source, Date.now()) : undefined;
        const recipientAccountIds = await resolveCurrentSessionRecipientAccountIdsInTx(tx, {
            sessionId: params.sessionId,
            session: source,
        });
        const publications = await markSessionProjectionRecipientsChanged({
            tx,
            sessionId: params.sessionId,
            recipientAccountIds,
            publication: source,
            usageAccountingChanged: false,
            memoryInputsChanged: false,
            // Pushed below as `update-session` to each recipient.
            sessionAudienceReceivesUpdate: true,
            hint: {
                latestReadyEventSeq: readyProjection.latestReadyEventSeq,
                latestReadyEventAt: readyProjection.latestReadyEventAt,
            },
        });
        const deliveryAccess = await readSessionDeliveryAccessInTx(tx, {
            sessionId: params.sessionId,
            recipientAccountIds: publications.map(publication => publication.accountId),
            known: new Map(),
        });
        return { publications, finished, source, deliveryAccess };
    });
    if (!committed) return [];
    const { publications, finished, source, deliveryAccess } = committed;
    const recipientCursors = resolveSessionAccountChangePublications(publications);

    await Promise.all(recipientCursors.map(async ({ accountId, cursor }) => {
        const projection = projectSessionTranscriptPublicationRealtimeProjection(
            {
                latestReadyEventSeq: readyProjection.latestReadyEventSeq,
                latestReadyEventAt: readyProjection.latestReadyEventAt,
                ...(readyProjection.latestReadyEventLocalId
                    ? { latestReadyEventLocalId: readyProjection.latestReadyEventLocalId }
                    : {}),
            },
            source,
            accountId,
        );
        if (projection.kind === "suppress") return;
        const payload = buildUpdateSessionUpdate(
            params.sessionId,
            cursor,
            randomKeyNaked(12),
            undefined,
            undefined,
            projection.value,
        );
        await eventRouter.emitUpdate({
            userId: accountId,
            payload,
            recipientFilter: { type: "all-interested-in-session", sessionId: params.sessionId },
            deliveryAccess,
            ...(params.skipSenderConnection && accountId === params.skipSenderAccountId
                ? { skipSenderConnection: params.skipSenderConnection }
                : {}),
        });
    }));

    // The Activity owner derives owner responsibility from the authenticated
    // exact current publisher authority and its actual sender composition. A
    // Runner, superseded publisher, or runtime without the rich sender stays
    // on this leg.
    if (finished !== null) scheduleSessionActivityRemoteAlerts({
        sessionId: params.sessionId,
        event: "ready",
        committedMessage: { domain: "session_transcript", seq: readyProjection.latestReadyEventSeq },
        ...(finished === undefined ? {} : { settledFinished: true, committedTurnId: finished,
            finishedOccurrence: { messageSeq: readyProjection.latestReadyEventSeq,
                ...(readyProjection.latestReadyEventLocalId ? { localId: readyProjection.latestReadyEventLocalId } : {}) } }),
        ...(params.runtimeComposition ? { runtimeComposition: params.runtimeComposition } : {}),
    });

    return recipientCursors;
}

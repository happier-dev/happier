import { decodeSessionStoredContent, withSessionContentSelect } from '@/storage/sessionMachineStoredContent';
import { markAccountChanged } from "@/app/changes/markAccountChanged";
import { buildNewSessionUpdate, eventRouter } from "@/app/events/eventRouter";
import { projectSessionMetadataForRecipient } from "@/app/session/metadata/sessionMetadataRecipientProjection";
import { QUIET_SESSION_PERSONAL_DISCUSSION_FACTS } from "@/app/session/personal/discussionFacts";
import { createSessionPersonalProjectionSelect, projectSessionViewer, type SessionPersonalProjectionRow } from "@/app/session/personal/projection";
import {
    createSessionDataKeyEnvelopeViewerSelect,
    projectViewerSessionDataKey,
} from "@/app/session/encryption/sessionDataKeyEnvelopePersistence";
import { afterTx, type Tx } from "@/storage/inTx";
import { randomKeyNaked } from "@/utils/keys/randomKeyNaked";

import type { SessionCreatorOwnerAccountRow } from "./layout1SessionCreateInvariants";
import type { CreatedSessionRow } from "./layout1SessionRowWrite";

function buildNewbornSessionPersonalRow(
    session: CreatedSessionRow,
    newborn: Readonly<{
        ownerAccount: SessionCreatorOwnerAccountRow;
        ownerDataEncryptionKeyBytes: Uint8Array | null;
    }>,
): SessionPersonalProjectionRow {
    return {
        id: session.id,
        accountId: session.accountId,
        primaryTeamId: session.primaryTeamId,
        seq: session.seq,
        currentStorageState: session.currentStorageState,
        acceptedThroughServerSeq: session.acceptedThroughServerSeq,
        materializationPublicationId: session.materializationPublicationId,
        materializedThroughSourceAt: session.materializedThroughSourceAt,
        publishedThroughServerSeq: session.publishedThroughServerSeq,
        encryptionMode: session.encryptionMode,
        active: session.active,
        archivedAt: session.archivedAt,
        responsibleAccountId: session.responsibleAccountId,
        latestReadyEventSeq: session.latestReadyEventSeq,
        latestTurnId: session.latestTurnId,
        latestTurnStatus: session.latestTurnStatus,
        runtimeActivityScheduledWake: session.runtimeActivityScheduledWake,
        lastRuntimeIssue: session.lastRuntimeIssue,
        pendingBlockedCount: session.pendingBlockedCount,
        pendingActivationRequestId: session.pendingActivationRequestId,
        pendingActivationRequestedAt: session.pendingActivationRequestedAt,
        pendingActivationStatus: session.pendingActivationStatus,
        pendingActivationFailureCode: session.pendingActivationFailureCode,
        pendingPermissionRequestCount: session.pendingPermissionRequestCount,
        pendingSharedActionConfirmationCount: session.pendingSharedActionConfirmationCount,
        pendingUserActionRequestCount: session.pendingUserActionRequestCount,
        account: { status: newborn.ownerAccount.status },
        grants: [],
        messages: [],
        // `initializeSessionOwnerReadStateInTx` just inserted this exact owner cursor row in this transaction.
        accountReadStates: [{ accountId: session.accountId, lastViewedSessionSeq: 0, unreadSince: null }],
        accountFollows: [],
        sessionPins: [],
        sessionAttentionStandings: [],
        dataKeyEnvelopes: session.encryptionMode === "e2ee" && newborn.ownerDataEncryptionKeyBytes
            ? [{ encryptedDataKey: new Uint8Array(newborn.ownerDataEncryptionKeyBytes), recipientAccount: newborn.ownerAccount }]
            : [],
    };
}

/** Commit discovery with the Session; only transport wakes run after commit. */
export async function publishSessionCreationInTx(
    tx: Tx,
    params: Readonly<{
        session: CreatedSessionRow;
        ownerAccountMode: "e2ee" | "plain";
        /** Newborn row facts already written in this transaction; avoids re-reading 8 empty relations. */
        newborn?: Readonly<{
            ownerAccount: SessionCreatorOwnerAccountRow;
            ownerDataEncryptionKeyBytes: Uint8Array | null;
        }>;
    }>,
): Promise<string | null> {
    const { session, ownerAccountMode } = params;
    const projection = projectSessionMetadataForRecipient({
        session,
        recipient: { type: "owner", accountId: session.accountId, accountMode: ownerAccountMode },
    });
    const personalRow = params.newborn
        ? buildNewbornSessionPersonalRow(session, params.newborn)
        : await tx.session.findUniqueOrThrow({
            where: { id: session.id },
            select: withSessionContentSelect({
                ...createSessionPersonalProjectionSelect(session.accountId),
                ...createSessionDataKeyEnvelopeViewerSelect({ viewerAccountId: session.accountId }),
            }),
        }).then(decodeSessionStoredContent);
    const viewer = projectSessionViewer({
        row: personalRow,
        latestFailureSeq: null,
        viewerAccountId: session.accountId,
        // A Session that is being created in this transaction has no
        // conversation yet, so there is nothing to load or to claim.
        discussion: QUIET_SESSION_PERSONAL_DISCUSSION_FACTS,
    });
    // The owner tuple was written earlier in this same transaction, so the
    // creating client receives its key with the Session rather than needing a
    // follow-up fetch.
    const dataEncryptionKey = projectViewerSessionDataKey(personalRow);
    const publication = await markAccountChanged(tx, {
        accountId: session.accountId,
        kind: "session",
        entityId: session.id,
        hint: { transcriptSeq: session.seq },
    });
    afterTx(tx, () => {
        eventRouter.emitUpdate({
            userId: session.accountId,
            payload: buildNewSessionUpdate(
                { ...session, dataEncryptionKey },
                publication.resolveCursor(),
                randomKeyNaked(12),
                projection,
                viewer,
                session.recordAssociationKey,
            ),
            recipientFilter: { type: "user-scoped-only" },
        });
    });
    return dataEncryptionKey;
}

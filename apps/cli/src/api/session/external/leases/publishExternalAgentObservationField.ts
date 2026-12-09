import {
    readExternalAgentObservationSessionState,
    writeExternalAgentObservationSessionState,
} from '@happier-dev/agents';
import { readNonAuthoritativeLinkedExternalSessionV1FromMetadata } from '@happier-dev/protocol/sessions/external/linked-metadata';
import { reserveExternalSessionCompletedBoundaryV1 } from '@happier-dev/protocol/sessions/external/followLifecycleV1';
import type { ExternalAgentObservationSnapshotV1, SessionMetadata } from '@happier-dev/protocol';
import type { AgentExternalSessionHookCompletedReply } from '@happier-dev/plugin-sdk/sessions/external';

import { getSessionNotificationTitle } from '@/agent/runtime/notifications/sessionNotificationContext';
import { resolveReadyNotificationAssistantText } from '@/agent/runtime/notifications/resolveReadyNotificationAssistantText';
import { dispatchActivityNotificationAsync } from '@/notifications/activity/dispatchActivityNotification';
import { PushNotificationClient } from '@/api/pushNotifications';
import { configuration } from '@/configuration';
import { readAccountSessionDeliveryMutedScopes } from '@/api/sessionDeliveryMuteTransport';
import { readAccountIdFromToken } from '@/cloud/decodeJwtPayload';
import { readStoredCredentials, type StoredCredentials } from '@/persistence';
import { updateSessionMetadataForTarget } from '@/session/services/updateSessionMetadataForTarget';
import {
    getActiveAccountSettingsSnapshot,
} from '@/settings/accountSettings/activeAccountSettingsSnapshot';
import { deepEqual } from '@/utils/deterministicJson';
import { fetchSessionById } from '@/session/transport/http/sessionsHttp';
import { resolveServerHttpBaseUrl } from '@/session/transport/http/serverHttpBaseUrl';
import { runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { resolveAccountSettingsScopeKeyForToken } from '@/settings/accountSettings/accountSettingsScopeKey';

export type PublishExternalAgentObservationFieldInput = Readonly<{
    sessionId: string;
    fieldId: 'runtime.externalAgent';
    value: ExternalAgentObservationSnapshotV1;
    completedReply?: AgentExternalSessionHookCompletedReply;
}>;

type ReadyNotificationInput = Readonly<{
    sessionId: string;
    sessionTitle: string | null;
    boundaryId: string;
    assistantPreviewText?: string;
}>;

type ExternalAgentObservationFieldPublisherParams = Readonly<{
    shouldSendReadyNotification(sessionId: string): boolean;
    readCredentials?: typeof readStoredCredentials;
    updateMetadataForTarget?: typeof updateSessionMetadataForTarget;
    dispatchReadyNotification?: (input: ReadyNotificationInput) => Promise<void>;
}>;

class StaleExternalAgentObservationPublicationError extends Error {}

function hasSameObservationTarget(
    current: ExternalAgentObservationSnapshotV1,
    candidate: ExternalAgentObservationSnapshotV1,
): boolean {
    return (
        current.linkGeneration === candidate.linkGeneration
        && deepEqual(
            current.qualifiedLinkIdentity,
            candidate.qualifiedLinkIdentity,
        )
    );
}

function hasSameDurableObservationLink(
    metadata: SessionMetadata,
    candidate: ExternalAgentObservationSnapshotV1,
): boolean {
    const currentLink = readNonAuthoritativeLinkedExternalSessionV1FromMetadata(metadata);
    if (
        !currentLink
        || currentLink.linkedAtMs === undefined
        || String(currentLink.linkedAtMs) !== candidate.linkGeneration
    ) {
        return false;
    }
    return (
        !currentLink.qualifiedIdentity
        || deepEqual(
            currentLink.qualifiedIdentity,
            candidate.qualifiedLinkIdentity,
        )
    );
}

async function dispatchExternalSessionReadyNotification(
    input: ReadyNotificationInput,
    home: Pick<StoredCredentials, 'token' | 'encryption'> & Readonly<{ serverUrl: string }>,
): Promise<void> {
    const settings = getActiveAccountSettingsSnapshot();
    const scopeKey = runWithServerHttpBaseUrl(home.serverUrl, () => resolveAccountSettingsScopeKeyForToken(home.token));
    if (!settings || settings.source === 'none' || settings.scopeKey !== scopeKey) {
        return;
    }
    const push = new PushNotificationClient(
        home.token, { encryption: home.encryption }, home.serverUrl, undefined, configuration.serverUrl,
    );
    await dispatchActivityNotificationAsync({
        settings: settings.settings,
        settingsSecretsReadKeys: settings.settingsSecretsReadKeys,
        expoPushSender: push,
        readAccountSessionDeliveryMutedScopes: () => readAccountSessionDeliveryMutedScopes({
            token: home.token, serverHttpBaseUrl: home.serverUrl, accountId: readAccountIdFromToken(home.token) ?? '',
        }),
        fetchSessionNotificationContext: (sessionId) => fetchSessionById({
            reason: 'session-notification',
            ...home, sessionId, accessProjectionVersion: 1,
        }),
        settledFinished: true,
        event: {
            topic: 'ready',
            sessionId: input.sessionId,
            sessionTitle: input.sessionTitle,
            waitingForCommandLabel: input.sessionTitle ?? input.sessionId,
            assistantPreviewText: resolveReadyNotificationAssistantText({
                includeAssistantPreviewText: settings.settings.notificationsSettingsV1?.readyIncludeMessageText !== false,
                explicitAssistantText: input.assistantPreviewText,
            }),
        },
    });
}

/**
 * Publishes the canonical External Agent snapshot and uses its durable completed
 * boundary as the one best-effort ready-notification reservation.
 *
 * The boundary commits before dispatch. A crash before dispatch may lose that
 * notification, while a crash after dispatch cannot replay it after restart.
 */
export function createExternalAgentObservationFieldPublisher(
    params: ExternalAgentObservationFieldPublisherParams,
) {
    const readCurrentCredentials =
        params.readCredentials ?? readStoredCredentials;
    const updateMetadata = params.updateMetadataForTarget
        ?? updateSessionMetadataForTarget;

    return async (
        input: PublishExternalAgentObservationFieldInput,
    ): Promise<void> => {
        const serverUrl = resolveServerHttpBaseUrl();
        const credentials = await readCurrentCredentials();
        if (!credentials) {
            throw new Error(
                'External Agent observation publication requires authentication',
            );
        }
        const dispatchReadyNotification = params.dispatchReadyNotification
            ?? ((notification: ReadyNotificationInput) => dispatchExternalSessionReadyNotification(
                notification, { token: credentials.token, encryption: credentials.encryption, serverUrl },
            ));

        let reservedBoundaryId: string | null = null;
        const result = await updateMetadata({
            credentials,
            idOrPrefix: input.sessionId,
            updater: (metadata) => {
                reservedBoundaryId = null;
                if (
                    !hasSameDurableObservationLink(
                        metadata as SessionMetadata,
                        input.value,
                    )
                ) {
                    throw new StaleExternalAgentObservationPublicationError();
                }
                const current = readExternalAgentObservationSessionState(
                    metadata as SessionMetadata,
                ).value;
                const currentForTarget = (
                    current
                    && hasSameObservationTarget(current, input.value)
                )
                    ? current
                    : null;
                let next = input.value;

                if (input.value.boundary) {
                    const reservation = reserveExternalSessionCompletedBoundaryV1(
                        currentForTarget?.boundary ?? null,
                        input.value.boundary,
                    );
                    next = {
                        ...input.value,
                        boundary: reservation.boundary,
                    };
                    if (reservation.outcome === 'reserved') {
                        reservedBoundaryId = reservation.boundary.id;
                    }
                } else if (currentForTarget?.boundary) {
                    next = {
                        ...input.value,
                        boundary: currentForTarget.boundary,
                    };
                }

                return writeExternalAgentObservationSessionState(
                    metadata,
                    next,
                );
            },
        })
            .catch((error: unknown) => {
                if (
                    error
                    instanceof StaleExternalAgentObservationPublicationError
                ) {
                    return null;
                }
                throw error;
            });
        if (!result) {
            return;
        }
        if (!result.ok) {
            throw new Error(
                `External Agent observation metadata update failed: ${result.code}`,
            );
        }

        const boundaryId = reservedBoundaryId as string | null;
        if (
            !boundaryId
            || !params.shouldSendReadyNotification(input.sessionId)
        ) {
            return;
        }

        const sessionTitle = getSessionNotificationTitle(
            () => result.metadata,
        );
        await dispatchReadyNotification({
            sessionId: input.sessionId,
            sessionTitle,
            boundaryId,
            ...(input.completedReply?.boundaryId === boundaryId
                ? { assistantPreviewText: input.completedReply.assistantPreviewText }
                : {}),
        }).catch(() => undefined);
    };
}

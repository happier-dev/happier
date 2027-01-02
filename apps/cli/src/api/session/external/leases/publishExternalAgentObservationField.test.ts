import { admitAccountWritePolicy } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { afterEach, describe, expect, it, vi } from 'vitest';
import axios from 'axios';
import { Expo } from 'expo-server-sdk';
import {
    buildLinkedExternalSessionMetadataV1,
    accountSettingsParse,
    V2SessionByIdResponseSchema,
    type ExternalAgentObservationSnapshotV1,
    type LinkedExternalSessionQualifiedIdentityV1,
    type SessionMetadata,
} from '@happier-dev/protocol';

import {
    createExternalAgentObservationFieldPublisher,
} from './publishExternalAgentObservationField';
import { createReadyNotificationDispatcher } from '@/agent/runtime/notifications/createReadyNotificationDispatcher';
import type { StoredCredentials } from '@/persistence';
import { createSessionNotificationContextFixture, createAccountEncryptionCurrentnessFixture } from '@/testkit/backends/sessionFixtures';
import { setActiveAccountSettingsSnapshot, resetActiveAccountSettingsSnapshotForTests,
  getActiveAccountSettingsSnapshot } from '@/settings/accountSettings/activeAccountSettingsSnapshot';
import { resolveAccountSettingsScopeKey } from '@/settings/accountSettings/accountSettingsScopeKey';
import { NotificationChannelRecordV1Schema } from '@happier-dev/protocol/account/settings/notificationChannelRecordV1';
import { resolveGenericPushTextV1 } from '@happier-dev/protocol/push/encryptedPushContentV1';
import { runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import * as pinnedHttp from '@/network/pinnedHttp';
import { buildSessionMetadataEnvelopeFields } from '@/session/metadata/buildSessionMetadataEnvelopeCreateFields';
import type { patchSessionMetadataEnvelopeTuple } from '@/session/transport/http/sessionsHttp';

// The Account delivery-mute read is bound to the bearer's own Account id.
const externalToken = `e30.${Buffer.from(JSON.stringify({ sub: 'external-account' })).toString('base64url')}.signature`;

function snapshot(
    boundary?: Readonly<{ id: string; observedAtMs: number }>,
): ExternalAgentObservationSnapshotV1 {
    return {
        v: 1,
        qualifiedLinkIdentity: {
            v: 1,
            agent: {
                pluginId: 'happier.agent.opencode',
                localId: 'opencode',
            },
            source: {
                kind: 'opencodeServer',
                contractVersion: 1,
            },
        },
        linkGeneration: '1000',
        status: 'idle',
        observedAtMs: 2_000,
        expiresAtMs: 3_000,
        ...(boundary ? { boundary } : {}),
    };
}

const QUALIFIED_LINK_IDENTITY = snapshot().qualifiedLinkIdentity;

function linkedMetadata(input?: Readonly<{
    linkedAtMs?: number;
    qualifiedIdentity?: LinkedExternalSessionQualifiedIdentityV1;
}>): SessionMetadata {
    const qualifiedIdentity =
        input?.qualifiedIdentity ?? QUALIFIED_LINK_IDENTITY;
    const isClaude =
        qualifiedIdentity.source.kind === 'claudeConfig';
    return buildLinkedExternalSessionMetadataV1(
        {
            summary: { text: 'External review', updatedAt: 1_000 },
            preservedMetadata: 'preserved',
        },
        {
            v: 1,
            agentId: isClaude ? 'claude' : 'opencode',
            machineId: 'machine-1',
            remoteSessionId: 'remote-1',
            source: isClaude
                ? {
                    kind: 'claudeConfig',
                    configDir: '/tmp/claude',
                }
                : {
                    kind: 'opencodeServer',
                    directory: null,
                },
            qualifiedIdentity,
            linkedAtMs: input?.linkedAtMs ?? 1_000,
        },
    ) as SessionMetadata;
}

function setup(params?: Readonly<{
    shouldSendReadyNotification?: () => boolean;
    dispatchReadyNotification?: (input: Readonly<{
        sessionId: string;
        sessionTitle: string | null;
        boundaryId: string;
    }>) => Promise<void>;
    relinkedMetadataOnRetry?: SessionMetadata;
}>) {
    let metadata = linkedMetadata();
    let metadataWriteCount = 0;
    const dispatchReadyNotification = vi.fn(
        params?.dispatchReadyNotification ?? (async () => {}),
    );
    const updateMetadataForTarget = vi.fn(async (input: Readonly<{
        idOrPrefix: string;
        updater(metadata: SessionMetadata): SessionMetadata | Promise<SessionMetadata>;
    }>) => {
        const firstAttempt = await input.updater(metadata);
        if (params?.relinkedMetadataOnRetry) {
            metadata = params.relinkedMetadataOnRetry;
            metadata = await input.updater(metadata);
        } else {
            metadata = firstAttempt;
        }
        metadataWriteCount += 1;
        return {
            ok: true as const,
            sessionId: input.idOrPrefix,
            metadata,
            version: 1,
        };
    });
    const createPublisher = () => createExternalAgentObservationFieldPublisher({
        shouldSendReadyNotification:
            params?.shouldSendReadyNotification ?? (() => true),
        readCredentials: async () => ({ token: 'token' } as never),
        updateMetadataForTarget: updateMetadataForTarget as never,
        dispatchReadyNotification,
    });
    return {
        createPublisher,
        dispatchReadyNotification,
        readMetadataWriteCount: () => metadataWriteCount,
        readMetadata: () => metadata,
        replaceMetadata: (next: SessionMetadata) => {
            metadata = next;
        },
    };
}

describe('publishExternalAgentObservationField', () => {
    afterEach(() => {
        vi.restoreAllMocks();
        resetActiveAccountSettingsSnapshotForTests();
    });

    it.each([
        ['plain', 'include_preview', true, true, false],
        ['e2ee', 'include_preview', true, true, false],
        ['e2ee', 'include_preview', true, true, true],
        ['e2ee', 'include_preview', false, true, false],
        ['plain', 'include_preview', true, false, false],
        ['plain', 'title_only', true, true, false],
        ['e2ee', 'status_only', true, true, false],
    ] as const)(
      'uses hosted ready delivery for %s Accounts with %s privacy, channel preview %s, Account preview %s and default Follow %s',
      async (accountMode, previewBehavior, readyIncludeMessageText, accountIncludesReply, defaultFollow) => {
        const sessionId = 'c123456789012345678901234';
        const hostedSessionId = 'c123456789012345678901235';
        const reply = 'The review is complete.';
        let suppressed = true;
        const { preservedMetadata: _preserved, ...metadata } = linkedMetadata();
        const key = new Uint8Array(32).fill(7);
        const credentials: StoredCredentials = {
            token: externalToken,
            encryption: accountMode === 'e2ee' ? { type: 'legacy', secret: key } : null,
        };
        const fields = buildSessionMetadataEnvelopeFields({
            writePolicy: admitAccountWritePolicy({ mode: accountMode, accountScopedWriteV2At: null }),
            credentials,
            accountEncryptionMode: accountMode,
            ...(accountMode === 'plain' ? { storedContentMode: 'plain' as const }
                : { storedContentMode: 'e2ee' as const, encryptionKey: key, encryptionVariant: 'legacy' as const }),
            metadata, agentState: null,
        });
        const rawSession = {
            ...createSessionNotificationContextFixture(sessionId),
            encryptionMode: accountMode,
            share: null,
            metadataLayoutVersion: fields.metadataLayoutVersion,
            metadata: fields.sharedMetadata.ciphertext,
            ownerMetadata: fields.ownerMetadata,
        };
        vi.spyOn(axios, 'get').mockImplementation(async (url) => {
            if (String(url).endsWith('/v1/account/encryption/currentness')) {
                return { status: 200, data: createAccountEncryptionCurrentnessFixture({ mode: accountMode }) };
            }
            // The sending Account's delivery mutes are read from Home before any channel is selected.
            if (String(url).endsWith('/v2/account/session-delivery-mutes')) return { status: 200, data: { scopes: [] } };
            if (new URL(String(url)).pathname === '/v1/push-tokens') {
                return { status: 200, data: { tokens: [{ token: 'ExpoPushToken[external-ready-fixture]' }] } };
            }
            const viewer = rawSession.viewer!;
            const requestedId = String(url).includes(hostedSessionId) ? hostedSessionId : sessionId;
            return { status: 200, data: V2SessionByIdResponseSchema.parse({ session: { ...rawSession, id: requestedId, viewer: {
                ...viewer, follow: suppressed
                    ? { ...viewer.follow, policy: { preset: 'custom' as const, events: {} } }
                    : defaultFollow ? viewer.follow : { ...viewer.follow, policy: { preset: 'everything' as const } },
            } } }) };
        });
        vi.spyOn(axios, 'patch').mockImplementation(async (_url, body: unknown) => {
            const patch = body as Extract<Parameters<typeof patchSessionMetadataEnvelopeTuple>[0]['patch'], { mode: 'owner' }>;
            rawSession.metadata = patch.sharedMetadata.ciphertext;
            rawSession.ownerMetadata = patch.ownerMetadata;
            rawSession.metadataVersion = patch.sharedMetadata.expectedVersion + 1;
            rawSession.agentState = patch.agentState.ciphertext;
            rawSession.agentStateVersion = patch.agentState.expectedVersion + 1;
            return { status: 200, data: { success: true, metadataLayoutVersion: 1,
                sharedMetadata: { version: rawSession.metadataVersion }, agentState: { version: rawSession.agentStateVersion },
            } };
        });
        const requests: pinnedHttp.PinnedHttpStreamRequest[] = [];
        const expoSend = vi.spyOn(Expo.prototype, 'sendPushNotificationsAsync')
            .mockResolvedValue([{ status: 'ok', id: 'ready-receipt' }]);
        vi.spyOn(Expo.prototype, 'getPushNotificationReceiptsAsync').mockResolvedValue({});
        vi.spyOn(pinnedHttp, 'openPinnedHttpStream').mockImplementation(async (request) => {
            requests.push(request);
            return { status: 202, headers: {}, contentLength: 0, read: async () => null, cancel: () => {} };
        });
        setActiveAccountSettingsSnapshot({
            source: 'network', settingsVersion: 1, loadedAtMs: 1, settingsSecretsReadKeys: [],
            scopeKey: runWithServerHttpBaseUrl('https://external-home.example.test', () => resolveAccountSettingsScopeKey({ token: externalToken })),
            settings: accountSettingsParse({
                attentionDeliveryPolicyV1: { v: 1, privacy: { defaultPreviewBehavior: previewBehavior } },
                notificationsSettingsV1: { readyIncludeMessageText: accountIncludesReply },
            }), notificationChannelCatalog: { status: 'ready', revision: 1, diagnostics: [], channels: [NotificationChannelRecordV1Schema.parse({
                v: 1, id: 'external-ready', kind: 'webhook', enabled: true,
                url: 'https://93.184.216.34/happier', topics: { ready: true }, signingSecretRef: null, readyIncludeMessageText,
            }), NotificationChannelRecordV1Schema.parse({
                v: 1, id: 'external-ready-push', kind: 'expo_push', enabled: true,
                topics: { ready: true }, readyIncludeMessageText,
            })] },
        });
        const publish = createExternalAgentObservationFieldPublisher({
            shouldSendReadyNotification: () => true,
            readCredentials: async () => credentials,
        });
        const send = (id: string, observedAtMs = suppressed ? 2_000 : 3_000, replyBoundaryId = id) => {
            const publication = {
                sessionId, fieldId: 'runtime.externalAgent' as const, value: snapshot({ id, observedAtMs }),
                completedReply: { boundaryId: replyBoundaryId, assistantPreviewText: reply },
            };
            return runWithServerHttpBaseUrl('https://external-home.example.test', () => publish(publication));
        };
        await send('boundary-muted');
        expect(requests).toHaveLength(0);
        expect(expoSend).not.toHaveBeenCalled();
        suppressed = false;
        const rawHostedSession = {
            ...createSessionNotificationContextFixture(hostedSessionId), encryptionMode: accountMode,
        };
        const hostedReady = createReadyNotificationDispatcher({
            session: { sessionId: hostedSessionId, getMetadataSnapshot: () => metadata,
                enqueueSessionEventCommitted: async () => ({ persisted: true, delivered: true }) },
            pushSender: {
                readAccountSessionDeliveryMutedScopes: async () => [],
                fetchSessionNotificationContext: async () => ({ ...rawHostedSession,
                    viewer: { ...rawHostedSession.viewer!, follow: defaultFollow
                        ? rawHostedSession.viewer!.follow
                        : { follows: true, notificationLevel: 'all_messages', policy: { preset: 'everything' } } } }),
            },
            waitingForCommandLabel: 'External review',
            logPrefix: '[ready-parity-fixture]',
            includeAssistantPreviewText: accountIncludesReply,
        });
        await hostedReady({ assistantPreviewText: reply, completedTurn: { turnId: 'hosted-turn' } });
        await vi.waitFor(() => expect(requests).toHaveLength(1));
        const hostedPayload = JSON.parse(Buffer.from(requests[0]!.body!).toString('utf8'));
        expect(hostedPayload.content.body.includes(reply))
            .toBe(previewBehavior === 'include_preview' && readyIncludeMessageText && accountIncludesReply);
        await send('boundary-enabled');
        expect(requests).toHaveLength(2);
        const payload = JSON.parse(Buffer.from(requests[1]!.body!).toString('utf8'));
        expect(payload.content).toEqual(hostedPayload.content);
        expect(expoSend).toHaveBeenCalledTimes(1);
        expect(expoSend.mock.calls[0]?.[0][0]).toMatchObject({
            // An encrypted Account's push shows neutral words; its text travels sealed.
            body: accountMode === 'e2ee' ? resolveGenericPushTextV1('ready').body : hostedPayload.content.body,
            data: { sessionId },
        });
        expect(JSON.stringify(payload).includes('External review')).toBe(previewBehavior !== 'status_only');
        if (previewBehavior === 'status_only') {
            expect(payload.content).toEqual({ title: 'Session', body: 'Session is waiting for your command' });
        }
        await send('boundary-next', 4_000, 'boundary-enabled');
        expect(expoSend).toHaveBeenCalledTimes(2);
        expect(expoSend.mock.calls[1]?.[0][0]?.body).not.toContain(reply);
        expect(rawSession.metadata).not.toContain(reply);
        expect(axios.get).toHaveBeenCalledWith(
            `https://external-home.example.test/v2/sessions/${sessionId}?accessProjectionVersion=1&finishedPerson=1`,
            expect.objectContaining({ headers: expect.objectContaining({ Authorization: `Bearer ${externalToken}`,
                'X-Happier-Request-Purpose': 'session-detail:session-notification' }) }),
        );
        const incumbent = getActiveAccountSettingsSnapshot();
        if (!incumbent) throw new Error('Notification Account fixture retired');
        setActiveAccountSettingsSnapshot({ ...incumbent,
            scopeKey: runWithServerHttpBaseUrl('https://external-home.example.test', () => resolveAccountSettingsScopeKey({ token: 'different-account-token' })) });
        await send('boundary-foreign-account', 5_000);
        expect(requests).toHaveLength(3);
        expect(expoSend).toHaveBeenCalledTimes(2);
    });

    it('uses the canonical boundary advancement to suppress replay after restart', async () => {
        const owner = setup();

        await owner.createPublisher()({
            sessionId: 'session-1',
            fieldId: 'runtime.externalAgent',
            value: snapshot({ id: 'boundary-1', observedAtMs: 2_000 }),
        });
        await owner.createPublisher()({
            sessionId: 'session-1',
            fieldId: 'runtime.externalAgent',
            value: snapshot({ id: 'boundary-1', observedAtMs: 2_500 }),
        });

        expect(owner.dispatchReadyNotification).toHaveBeenCalledTimes(1);
        expect(owner.dispatchReadyNotification).toHaveBeenCalledWith({
            sessionId: 'session-1',
            sessionTitle: 'External review',
            boundaryId: 'boundary-1',
        });
        expect(owner.readMetadata()).toMatchObject({
            externalAgentObservationV1: {
                boundary: {
                    id: 'boundary-1',
                    observedAtMs: 2_000,
                },
            },
        });
    });

    it('does not retry an attempted boundary after dispatch failure and restart', async () => {
        const owner = setup({
            dispatchReadyNotification: async () => {
                throw new Error('notification transport failed');
            },
        });

        await expect(owner.createPublisher()({
            sessionId: 'session-1',
            fieldId: 'runtime.externalAgent',
            value: snapshot({ id: 'boundary-1', observedAtMs: 2_000 }),
        })).resolves.toBeUndefined();
        await expect(owner.createPublisher()({
            sessionId: 'session-1',
            fieldId: 'runtime.externalAgent',
            value: snapshot({ id: 'boundary-1', observedAtMs: 2_000 }),
        })).resolves.toBeUndefined();

        expect(owner.dispatchReadyNotification).toHaveBeenCalledTimes(1);
    });

    it('publishes markerless mid-turn activity without notification', async () => {
        const owner = setup();

        await owner.createPublisher()({
            sessionId: 'session-1',
            fieldId: 'runtime.externalAgent',
            value: {
                ...snapshot(),
                status: 'working',
            },
        });

        expect(owner.readMetadata()).toMatchObject({
            externalAgentObservationV1: {
                status: 'working',
            },
        });
        expect(owner.dispatchReadyNotification).not.toHaveBeenCalled();
    });

    it('does not let a markerless update erase replay protection', async () => {
        const owner = setup();

        await owner.createPublisher()({
            sessionId: 'session-1',
            fieldId: 'runtime.externalAgent',
            value: snapshot({ id: 'boundary-1', observedAtMs: 2_000 }),
        });
        await owner.createPublisher()({
            sessionId: 'session-1',
            fieldId: 'runtime.externalAgent',
            value: {
                ...snapshot(),
                status: 'working',
            },
        });
        await owner.createPublisher()({
            sessionId: 'session-1',
            fieldId: 'runtime.externalAgent',
            value: snapshot({ id: 'boundary-1', observedAtMs: 2_500 }),
        });

        expect(owner.dispatchReadyNotification).toHaveBeenCalledTimes(1);
        expect(owner.readMetadata()).toMatchObject({
            externalAgentObservationV1: {
                status: 'idle',
                boundary: {
                    id: 'boundary-1',
                    observedAtMs: 2_000,
                },
            },
        });
    });

    it('advances a viewed boundary without notifying and does not notify its later replay', async () => {
        let viewerAttached = true;
        const owner = setup({
            shouldSendReadyNotification: () => !viewerAttached,
        });
        const publisher = owner.createPublisher();

        await publisher({
            sessionId: 'session-1',
            fieldId: 'runtime.externalAgent',
            value: snapshot({ id: 'boundary-viewed', observedAtMs: 2_000 }),
        });
        viewerAttached = false;
        await publisher({
            sessionId: 'session-1',
            fieldId: 'runtime.externalAgent',
            value: snapshot({ id: 'boundary-viewed', observedAtMs: 2_000 }),
        });

        expect(owner.dispatchReadyNotification).not.toHaveBeenCalled();
    });

    it('scopes boundary replay suppression to the qualified link generation', async () => {
        const owner = setup();
        const publisher = owner.createPublisher();

        await publisher({
            sessionId: 'session-1',
            fieldId: 'runtime.externalAgent',
            value: snapshot({ id: 'boundary-1', observedAtMs: 2_000 }),
        });
        owner.replaceMetadata({
            ...linkedMetadata({ linkedAtMs: 2_000 }),
            externalAgentObservationV1:
                owner.readMetadata().externalAgentObservationV1,
        });
        await publisher({
            sessionId: 'session-1',
            fieldId: 'runtime.externalAgent',
            value: {
                ...snapshot({ id: 'boundary-1', observedAtMs: 2_000 }),
                linkGeneration: '2000',
            },
        });

        expect(owner.dispatchReadyNotification).toHaveBeenCalledTimes(2);
        expect(owner.readMetadata()).toMatchObject({
            externalAgentObservationV1: {
                linkGeneration: '2000',
                boundary: {
                    id: 'boundary-1',
                    observedAtMs: 2_000,
                },
            },
        });
    });

    it('drops a stale observation when a metadata retry sees a concurrent relink', async () => {
        const relinkedMetadata = linkedMetadata({
            linkedAtMs: 2_000,
        });
        const owner = setup({ relinkedMetadataOnRetry: relinkedMetadata });

        await owner.createPublisher()({
            sessionId: 'session-1',
            fieldId: 'runtime.externalAgent',
            value: snapshot({ id: 'boundary-stale', observedAtMs: 2_000 }),
        });

        expect(owner.readMetadata()).toEqual(relinkedMetadata);
        expect(owner.readMetadata()).not.toHaveProperty(
            'externalAgentObservationV1',
        );
        expect(owner.readMetadata()).toMatchObject({
            preservedMetadata: 'preserved',
            externalSessionV1: {
                linkedAtMs: 2_000,
                qualifiedIdentity: QUALIFIED_LINK_IDENTITY,
            },
        });
        expect(owner.dispatchReadyNotification).not.toHaveBeenCalled();
        expect(owner.readMetadataWriteCount()).toBe(0);
    });

    it('drops a stale observation when durable qualified identity no longer matches', async () => {
        const relinkedMetadata = linkedMetadata({
            linkedAtMs: 1_000,
            qualifiedIdentity: {
                ...QUALIFIED_LINK_IDENTITY,
                agent: {
                    pluginId: 'happier.agent.claude',
                    localId: 'claude',
                },
                source: {
                    kind: 'claudeConfig',
                    contractVersion: 1,
                },
            },
        });
        const owner = setup({ relinkedMetadataOnRetry: relinkedMetadata });

        await owner.createPublisher()({
            sessionId: 'session-1',
            fieldId: 'runtime.externalAgent',
            value: snapshot(),
        });

        expect(owner.readMetadata()).toEqual(relinkedMetadata);
        expect(owner.readMetadata()).not.toHaveProperty(
            'externalAgentObservationV1',
        );
        expect(owner.readMetadata()).toMatchObject({
            preservedMetadata: 'preserved',
            externalSessionV1: {
                linkedAtMs: 1_000,
                qualifiedIdentity: {
                    agent: {
                        pluginId: 'happier.agent.claude',
                        localId: 'claude',
                    },
                    source: {
                        kind: 'claudeConfig',
                    },
                },
            },
        });
        expect(owner.dispatchReadyNotification).not.toHaveBeenCalled();
        expect(owner.readMetadataWriteCount()).toBe(0);
    });

    it('preserves a newer canonical boundary against stale publication', async () => {
        const owner = setup();
        const publisher = owner.createPublisher();

        await publisher({
            sessionId: 'session-1',
            fieldId: 'runtime.externalAgent',
            value: snapshot({ id: 'boundary-new', observedAtMs: 3_000 }),
        });
        await publisher({
            sessionId: 'session-1',
            fieldId: 'runtime.externalAgent',
            value: snapshot({ id: 'boundary-old', observedAtMs: 2_000 }),
        });

        expect(owner.dispatchReadyNotification).toHaveBeenCalledTimes(1);
        expect(owner.readMetadata()).toMatchObject({
            externalAgentObservationV1: {
                boundary: {
                    id: 'boundary-new',
                    observedAtMs: 3_000,
                },
            },
        });
    });
});

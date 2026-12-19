import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createMachineFixture } from '@/dev/testkit';
import {
    createSessionFixture,
    createSessionListRenderableSessionFixture,
} from '@/dev/testkit/fixtures/sessionFixtures';
import { seedPersistedHomeProfilesForTests } from '@/dev/testkit/fixtures/persistedHomeProfiles';
import { buildSystemSessionMetadataV1 } from '@happier-dev/protocol/sessions/control/contract';
import { VOICE_CONVERSATION_SYSTEM_SESSION_KEY } from '@happier-dev/protocol/voice/sessionBinding';

const readVoiceOwnerMetadataSpy = vi.hoisted(() => vi.fn());

vi.mock('@/voice/shared/readVoiceSessionOwnerMetadata', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@/voice/shared/readVoiceSessionOwnerMetadata')>();
    readVoiceOwnerMetadataSpy.mockImplementation(actual.readVoiceSessionOwnerMetadataFromState);
    return {
        ...actual,
        readVoiceSessionOwnerMetadataFromState: readVoiceOwnerMetadataSpy,
    };
});

import { storage } from '@/sync/domains/state/storage';
import { setActiveServer } from '@/sync/domains/server/serverRuntime';
import { writeVoiceConversationBindingMetadata } from './voiceConversationBindingMetadata';
import { voiceSessionBindingStore } from './voiceConversationBindingStore';

const initialStorageState = storage.getState();

function buildVoiceCarrier(id: string, serverId: string, controlSessionId: string, updatedAt: number) {
    return createSessionFixture({
        id,
        serverId,
        metadata: writeVoiceConversationBindingMetadata(
            {
                path: '/voice',
                host: 'test',
                ...buildSystemSessionMetadataV1({ key: VOICE_CONVERSATION_SYSTEM_SESSION_KEY, hidden: true }),
            },
            {
                adapterId: 'local_conversation',
                controlSessionId,
                conversationSessionId: id,
                conversationSessionAddress: { serverId, sessionId: id },
                transcriptMode: 'synthetic',
                targetSessionAddress: null,
                updatedAt,
            },
        ),
    });
}

describe('voiceSessionBindingStore scoped storage listener 4-control cost contracts', () => {
    beforeEach(async () => {
        readVoiceOwnerMetadataSpy.mockClear();
        storage.setState(initialStorageState, true);
        await seedPersistedHomeProfilesForTests({
            profiles: [
                {
                    id: 'home-1',
                    name: 'Home 1',
                    serverUrl: 'https://voice-home-1.example.test',
                    createdAt: 1,
                    updatedAt: 1,
                    lastUsedAt: 1,
                },
                {
                    id: 'home-2',
                    name: 'Home 2',
                    serverUrl: 'https://voice-home-2.example.test',
                    createdAt: 1,
                    updatedAt: 1,
                    lastUsedAt: 1,
                },
            ],
            activeServerId: 'home-1',
        });
    });

    afterEach(() => {
        readVoiceOwnerMetadataSpy.mockClear();
        storage.setState(initialStorageState, true);
    });

    it('keeps unrelated mutations at 0 rescans/notifications while passing changed-row, Home/Account switch, and removal/re-seed controls', async () => {
        const home1Sessions = Object.fromEntries(
            Array.from({ length: 200 }, (_, index) => {
                const id = `session-${index}`;
                return [
                    id,
                    index === 0
                        ? buildVoiceCarrier(id, 'home-1', 'control-0', 1)
                        : createSessionFixture({ id, serverId: 'home-1' }),
                ];
            }),
        );

        storage.setState({
            sessions: home1Sessions,
            sessionListRowsByServerId: {},
            profileScope: { serverId: 'home-1', accountId: 'acct-1' },
        });
        expect(voiceSessionBindingStore.getState().getByControlSessionId('control-0')?.conversationSessionId).toBe('session-0');
        expect(voiceSessionBindingStore.getState().getByControlSessionId('control-0')?.updatedAt).toBe(1);

        let bindingNotifications = 0;
        const unsubscribe = voiceSessionBindingStore.subscribe(() => {
            bindingNotifications += 1;
        });

        try {
            // Control 1: Unrelated store mutations -> 0 owner-metadata rescans & 0 binding notifications.
            // 1a. Non-delta sessions map replacement changing a non-metadata field on 1 of 200 sessions.
            readVoiceOwnerMetadataSpy.mockClear();
            bindingNotifications = 0;
            storage.setState((state) => ({
                sessions: {
                    ...state.sessions,
                    'session-199': {
                        ...state.sessions['session-199']!,
                        permissionMode: 'plan',
                    },
                },
            }));
            expect(readVoiceOwnerMetadataSpy).toHaveBeenCalledTimes(0);
            expect(bindingNotifications).toBe(0);

            // 1b. 20 incremental non-metadata activity updates via store actions.
            readVoiceOwnerMetadataSpy.mockClear();
            bindingNotifications = 0;
            for (let tick = 0; tick < 10; tick += 1) {
                storage.getState().markSessionOptimisticThinking('session-199');
                storage.getState().clearSessionOptimisticThinking('session-199');
            }
            expect(readVoiceOwnerMetadataSpy).toHaveBeenCalledTimes(0);
            expect(bindingNotifications).toBe(0);

            // 1c. 10 foreign-Home sessionListRowsByServerId writes + unrelated machines/artifacts churn.
            readVoiceOwnerMetadataSpy.mockClear();
            bindingNotifications = 0;
            for (let i = 0; i < 10; i += 1) {
                const foreignRow = createSessionListRenderableSessionFixture({
                    id: `foreign-${i}`,
                    serverId: 'home-2',
                    updatedAt: 1_000 + i,
                });
                storage.setState((state) => ({
                    sessionListRowsByServerId: {
                        ...state.sessionListRowsByServerId,
                        'home-2': {
                            ...state.sessionListRowsByServerId['home-2'],
                            [foreignRow.id]: foreignRow,
                        },
                    },
                }));
            }
            storage.setState((state) => ({
                machines: {
                    ...state.machines,
                    'machine-unrelated': createMachineFixture({ id: 'machine-unrelated', active: true, activeAt: Date.now() }),
                },
                artifacts: { ...state.artifacts },
            }));
            expect(readVoiceOwnerMetadataSpy).toHaveBeenCalledTimes(0);
            expect(bindingNotifications).toBe(0);

            // Control 2: Changed-row / relevant-mutation positive control -> immediate update with O(1) read.
            readVoiceOwnerMetadataSpy.mockClear();
            bindingNotifications = 0;
            storage.setState((state) => ({
                sessions: {
                    ...state.sessions,
                    'session-0': buildVoiceCarrier('session-0', 'home-1', 'control-0', 2),
                },
            }));
            expect(readVoiceOwnerMetadataSpy).toHaveBeenCalledTimes(1);
            expect(bindingNotifications).toBe(1);
            expect(voiceSessionBindingStore.getState().getByControlSessionId('control-0')?.updatedAt).toBe(2);

            storage.getState().applySessions([buildVoiceCarrier('session-0', 'home-1', 'control-0', 3)], 'full');
            expect(bindingNotifications).toBe(2);
            expect(voiceSessionBindingStore.getState().getByControlSessionId('control-0')?.updatedAt).toBe(3);

            // Control 3: Scope / Home / Account switch control -> clean switch, zero stale bindings, 0 wakes on retired scope.
            const home2Sessions = Object.fromEntries(
                Array.from({ length: 50 }, (_, index) => {
                    const id = `h2-session-${index}`;
                    return [
                        id,
                        index === 0
                            ? buildVoiceCarrier(id, 'home-2', 'control-h2', 10)
                            : createSessionFixture({ id, serverId: 'home-2' }),
                    ];
                }),
            );
            await setActiveServer({ serverId: 'home-2' });
            storage.setState({
                sessions: home2Sessions,
                sessionListRowsByServerId: {},
                profileScope: { serverId: 'home-2', accountId: 'acct-2' },
            });
            expect(voiceSessionBindingStore.getState().getByControlSessionId('control-0')).toBeNull();
            expect(voiceSessionBindingStore.getState().getByControlSessionId('control-h2')).toEqual(
                expect.objectContaining({
                    conversationSessionId: 'h2-session-0',
                    conversationSessionAddress: { serverId: 'home-2', sessionId: 'h2-session-0' },
                    updatedAt: 10,
                }),
            );

            readVoiceOwnerMetadataSpy.mockClear();
            bindingNotifications = 0;
            for (let i = 0; i < 10; i += 1) {
                const retiredRow = createSessionListRenderableSessionFixture({
                    id: `retired-${i}`,
                    serverId: 'home-1',
                    updatedAt: 2_000 + i,
                });
                storage.setState((state) => ({
                    sessionListRowsByServerId: {
                        ...state.sessionListRowsByServerId,
                        'home-1': {
                            ...state.sessionListRowsByServerId['home-1'],
                            [retiredRow.id]: retiredRow,
                        },
                    },
                }));
            }
            storage.setState((state) => ({
                sessions: {
                    ...state.sessions,
                    'h2-session-49': {
                        ...state.sessions['h2-session-49']!,
                        permissionMode: 'acceptEdits',
                    },
                },
            }));
            for (let tick = 0; tick < 5; tick += 1) {
                storage.getState().markSessionOptimisticThinking('h2-session-49');
                storage.getState().clearSessionOptimisticThinking('h2-session-49');
            }
            expect(readVoiceOwnerMetadataSpy).toHaveBeenCalledTimes(0);
            expect(bindingNotifications).toBe(0);

            // Control 4: Removal / re-seed recovery control -> falls back cleanly, recovers on re-seed, returns to 0 wakes.
            bindingNotifications = 0;
            storage.setState((state) => {
                const nextSessions = { ...state.sessions };
                delete nextSessions['h2-session-0'];
                return { sessions: nextSessions };
            });
            expect(voiceSessionBindingStore.getState().getByControlSessionId('control-h2')).toBeNull();
            expect(bindingNotifications).toBe(1);

            storage.setState((state) => ({
                sessions: {
                    ...state.sessions,
                    'h2-session-0': buildVoiceCarrier('h2-session-0', 'home-2', 'control-h2', 20),
                },
            }));
            expect(voiceSessionBindingStore.getState().getByControlSessionId('control-h2')).toEqual(
                expect.objectContaining({
                    conversationSessionId: 'h2-session-0',
                    conversationSessionAddress: { serverId: 'home-2', sessionId: 'h2-session-0' },
                    updatedAt: 20,
                }),
            );
            expect(bindingNotifications).toBe(2);

            readVoiceOwnerMetadataSpy.mockClear();
            bindingNotifications = 0;
            for (let i = 0; i < 5; i += 1) {
                storage.setState((state) => ({
                    sessions: {
                        ...state.sessions,
                        'h2-session-49': {
                            ...state.sessions['h2-session-49']!,
                            updatedAt: 3_000 + i,
                        },
                    },
                }));
                storage.getState().markSessionOptimisticThinking('h2-session-49');
                storage.getState().clearSessionOptimisticThinking('h2-session-49');
                const retiredRow = createSessionListRenderableSessionFixture({
                    id: `retired-post-${i}`,
                    serverId: 'home-1',
                    updatedAt: 4_000 + i,
                });
                storage.setState((state) => ({
                    sessionListRowsByServerId: {
                        ...state.sessionListRowsByServerId,
                        'home-1': {
                            ...state.sessionListRowsByServerId['home-1'],
                            [retiredRow.id]: retiredRow,
                        },
                    },
                }));
            }
            expect(readVoiceOwnerMetadataSpy).toHaveBeenCalledTimes(0);
            expect(bindingNotifications).toBe(0);
        } finally {
            unsubscribe();
        }
    });
});

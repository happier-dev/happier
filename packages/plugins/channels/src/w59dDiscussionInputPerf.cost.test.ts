import { afterEach, describe, expect, it, vi } from 'vitest';
import type { PluginInvocationContext } from '@happier-dev/plugin-sdk';
import {
    CONVERSATION_PROVIDERS_CONTRIBUTION_POINT_REF_V1,
    type ConversationObservationV1,
} from '@happier-dev/channels-protocol/v1';

let inFlightWrites = 0;
let maxInFlightWrites = 0;

vi.mock('@happier-dev/plugin-sdk/fs', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@happier-dev/plugin-sdk/fs')>();
    return {
        ...actual,
        async writeAtomicFile(input: Parameters<typeof actual.writeAtomicFile>[0]) {
            inFlightWrites += 1;
            if (inFlightWrites > maxInFlightWrites) maxInFlightWrites = inFlightWrites;
            try {
                await new Promise<void>((resolve) => setImmediate(resolve));
                return await actual.writeAtomicFile(input);
            } finally {
                inFlightWrites -= 1;
            }
        },
    };
});

import { channelFileSessionAttachments } from './channelAttachment.js';
import { postConversationDiscussionInput } from './discussionInput.js';
import { createCurrentConversationConnectionFixture } from './testkit/currentConnectionFixture.js';

afterEach(() => {
    inFlightWrites = 0;
    maxInFlightWrites = 0;
    vi.restoreAllMocks();
});

describe('W59-D Channels discussionInput performance cost contract', () => {
    it('writes multiple attachments concurrently while preserving exact deterministic attachment order and hashes', async () => {
        const attachmentCount = 8;
        const providerPluginId = 'happier.channel-telegram';
        const connectionId = 'conn-1';
        const attachmentDescriptors = Array.from({ length: attachmentCount }, (_, i) => ({
            attachmentId: `att-${i}`,
            name: `file-${i}.txt`,
            mediaType: 'text/plain',
            byteLength: 12,
        }));
        const observation = {
            v: 1,
            observationId: 'obs-1',
            endpoint: { kind: 'channel', id: 'chat-1', label: 'Team Chat' },
            actor: { id: 'u1', kind: 'person', label: 'Alice' },
            message: {
                id: 'msg-in-1',
                text: 'Here are the files',
                createdAtMs: 1_760_000_000_000,
                contentProvenance: 'original',
                attachments: attachmentDescriptors,
            },
        } as unknown as ConversationObservationV1;

        const attachments = channelFileSessionAttachments({
            connectionId,
            connectionAuthorityEpoch: 1,
            observation,
        });

        const connectionRowValue = createCurrentConversationConnectionFixture({
            connectionId,
            authority: {
                providerPluginId,
                providerContributionSelection: {
                    contributionId: 'provider',
                },
                providerSetupInput: {},
                credentialRef: null,
                transportOrigin: {
                    serverIdentityId: 'srv_discussion_test',
                    machineId: 'machine-1',
                },
                providerConnectionKey: 'telegram:bot-1',
                providerConfig: {},
                routingIdentityKey: 'r'.repeat(43),
                integrationPrincipal: { id: 'bot-1', label: 'Bot' },
                authorityEpoch: 1,
            },
        });

        let postedPayload: Record<string, unknown> | undefined;
        const context = {
            signal: new AbortController().signal,
            services: {
                storage: {
                    account: {
                        collection: () => ({
                            async get(rowId: string) {
                                return rowId === connectionId ? { rowId, revision: 1, value: connectionRowValue } : null;
                            },
                        }),
                    },
                },
                targetedContributions: {
                    observeForSelf: () => ({
                        async readCurrent() {
                            return {
                                point: CONVERSATION_PROVIDERS_CONTRIBUTION_POINT_REF_V1,
                                contributions: [{
                                    contributor: { pluginId: providerPluginId, contributionId: 'provider' },
                                    protocol: CONVERSATION_PROVIDERS_CONTRIBUTION_POINT_REF_V1.protocol,
                                    operations: { attachmentFetch: { opaque: 'fetch-op' } },
                                }],
                            };
                        },
                        dispose() {},
                    }),
                },
                actions: {
                    async executeAdmittedTargetedOperationWithExecutionOrigin() {
                        return {
                            result: {
                                kind: 'fetched',
                                attachments: attachmentDescriptors.map((d, i) => ({
                                    attachmentId: d.attachmentId,
                                    base64: Buffer.from(`payload-${i}!!!!`).toString('base64'),
                                })),
                            },
                        };
                    },
                    async execute(actionId: string, payload: Record<string, unknown>) {
                        if (actionId === 'discussion.post') {
                            postedPayload = payload;
                            return { messageId: 'msg-1' };
                        }
                        throw new Error(`Unexpected action ${actionId}`);
                    },
                },
            },
        } as unknown as PluginInvocationContext;

        await postConversationDiscussionInput({
            discussionId: 'disc-1',
            localId: 'local-1',
            providerPluginId,
            conversationDisplayName: 'Team Chat',
            observation,
            attachments,
        }, context);

        expect(postedPayload).toBeDefined();
        const content = postedPayload!.content as { parts: Array<{ t: string; attachment?: { name: string; id: string } }> };
        const fileParts = content.parts.filter((part) => part.t === 'attachment');
        expect(fileParts.map((part) => part.attachment?.name)).toEqual(
            Array.from({ length: attachmentCount }, (_, i) => `file-${i}.txt`),
        );
        const sources = postedPayload!.attachmentSources as Array<{ blobId: string; path: string }>;
        expect(sources).toHaveLength(attachmentCount);
        for (let i = 0; i < attachmentCount; i += 1) {
            expect(sources[i]!.blobId).toBe(fileParts[i]!.attachment?.id);
        }
        // On HEAD: serial loop yields maxInFlightWrites === 1; after: Promise.all yields maxInFlightWrites === 8.
        expect(maxInFlightWrites).toBe(attachmentCount);
    });
});

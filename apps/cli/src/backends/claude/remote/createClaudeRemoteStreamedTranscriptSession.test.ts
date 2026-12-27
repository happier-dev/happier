import { describe, expect, it, vi } from 'vitest';

import type { ACPMessageData, ACPProvider } from '@/api/session/sessionMessageTypes';
import { createClaudeRemoteStreamedTranscriptSession } from './createClaudeRemoteStreamedTranscriptSession';

const directTranscriptOrder = { runInOrder: <T,>(commit: () => Promise<T>) => commit() };

describe('createClaudeRemoteStreamedTranscriptSession', () => {
    it('proxies optional ephemeral agent messages when the session client supports them', () => {
        const ephemeralCalls: Array<{
            provider: ACPProvider;
            body: ACPMessageData;
            opts: {
                localId: string;
                createdAt: number;
                updatedAt?: number;
                meta?: Record<string, unknown>;
            };
        }> = [];

        const session = createClaudeRemoteStreamedTranscriptSession({
            sendAgentMessageEphemeral: (provider, body, opts) => {
                ephemeralCalls.push({ provider, body, opts });
                return { accepted: true, epoch: 0 };
            },
        }, directTranscriptOrder);

        expect(session.sendAgentMessageEphemeral).toBeTypeOf('function');

        session.sendAgentMessageEphemeral?.(
            'claude',
            { type: 'message', message: 'Hello' },
            {
                localId: 'segment-1',
                createdAt: 10,
                updatedAt: 20,
                meta: {
                    happierStreamSegmentV1: {
                        v: 1,
                        segmentKind: 'assistant',
                        segmentLocalId: 'segment-1',
                        segmentState: 'streaming',
                        updatedAtMs: 20,
                    },
                },
            },
        );

        expect(ephemeralCalls).toEqual([
            {
                provider: 'claude',
                body: { type: 'message', message: 'Hello' },
                opts: {
                    localId: 'segment-1',
                    createdAt: 10,
                    updatedAt: 20,
                    meta: {
                        happierStreamSegmentV1: {
                            v: 1,
                            segmentKind: 'assistant',
                            segmentLocalId: 'segment-1',
                            segmentState: 'streaming',
                            updatedAtMs: 20,
                        },
                    },
                },
            },
        ]);
    });

    it('keeps ephemeral sends unavailable when the session client does not support them', () => {
        const session = createClaudeRemoteStreamedTranscriptSession({
        }, directTranscriptOrder);

        expect(session.sendAgentMessageEphemeral).toBeUndefined();
    });

    it('proxies optional ephemeral delta sends and connection epochs when the session client supports them', () => {
        const acceptedOutcome = { accepted: true as const, epoch: 3 };
        const sendAgentMessageEphemeralDelta = vi.fn(() => acceptedOutcome);
        const getEphemeralStreamConnectionEpoch = vi.fn(() => 3);

        const session = createClaudeRemoteStreamedTranscriptSession({
            sendAgentMessageEphemeral: () => acceptedOutcome,
            sendAgentMessageEphemeralDelta,
            getEphemeralStreamConnectionEpoch,
        }, directTranscriptOrder);

        expect(session.sendAgentMessageEphemeralDelta).toBeTypeOf('function');
        const outcome = session.sendAgentMessageEphemeralDelta?.(
            'claude',
            { type: 'message', message: ' delta' },
            { localId: 'segment-1', tick: 2, baseLength: 5, createdAt: 10, updatedAt: 20 },
        );

        expect(sendAgentMessageEphemeralDelta).toHaveBeenCalledWith(
            'claude',
            { type: 'message', message: ' delta' },
            { localId: 'segment-1', tick: 2, baseLength: 5, createdAt: 10, updatedAt: 20 },
        );
        expect(outcome).toEqual(acceptedOutcome);
        expect(session.getEphemeralStreamConnectionEpoch?.()).toBe(3);
    });

    it('preserves the underlying session receiver while returning ephemeral outcomes', () => {
        const expectedOutcome = { accepted: true as const, epoch: 6 };
        const client = {
            expectedOutcome,
            sendAgentMessageEphemeral() {
                return this.expectedOutcome;
            },
            sendAgentMessageEphemeralDelta() {
                return this.expectedOutcome;
            },
        };
        const session = createClaudeRemoteStreamedTranscriptSession(client, directTranscriptOrder);

        expect(session.sendAgentMessageEphemeral?.(
            'claude',
            { type: 'message', message: 'snapshot' },
            { localId: 'segment-1', createdAt: 10 },
        )).toEqual(expectedOutcome);
        expect(session.sendAgentMessageEphemeralDelta?.(
            'claude',
            { type: 'message', message: ' delta' },
            { localId: 'segment-1', tick: 2, baseLength: 8, createdAt: 10 },
        )).toEqual(expectedOutcome);
    });

    it('keeps delta sends unavailable when the session client does not support them', () => {
        const session = createClaudeRemoteStreamedTranscriptSession({
            sendAgentMessageEphemeral: () => ({ accepted: true, epoch: 0 }),
        }, directTranscriptOrder);

        expect(session.sendAgentMessageEphemeralDelta).toBeUndefined();
        expect(session.getEphemeralStreamConnectionEpoch).toBeUndefined();
    });
});

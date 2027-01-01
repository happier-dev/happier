import { describe, expect, it, vi } from 'vitest';
import { AUTOMATION_V3_DEFINITION_LIST_MAX_ITEMS } from '@happier-dev/protocol/automations/automationApiV3';

const delay = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

const automationTracker = vi.hoisted(() => ({
    listActive: 0,
    listPeak: 0,
}));

vi.mock('@/sync/ops/actions/actionAccountContext', () => ({
    captureLazyActionAccountContext: vi.fn(async (serverId: string) => ({
        serverId,
        credentials: { token: 'tok-w84', secret: 'sec' },
        accountLifetime: { scope: { serverId, accountId: 'acct-1' }, isCurrent: () => true },
        readBorrowedAccountEncryptionCurrentness: vi.fn(async () => ({ mode: 'plain', version: 1 })),
        dispose: vi.fn(),
    })),
}));

vi.mock('@/sync/api/automations/apiAutomations', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@/sync/api/automations/apiAutomations')>();
    return {
        ...actual,
        listAutomationDefinitions: vi.fn(async (_creds: unknown, query: { automationIds?: readonly string[] }) => {
            automationTracker.listActive += 1;
            automationTracker.listPeak = Math.max(automationTracker.listPeak, automationTracker.listActive);
            await delay(20);
            try {
                return {
                    automations: (query.automationIds ?? []).map((id) => ({ id, name: `Auto ${id}` })),
                    nextCursor: null,
                };
            } finally {
                automationTracker.listActive -= 1;
            }
        }),
    };
});

vi.mock('@/sync/domains/automations/openAutomationListDisplays', () => ({
    openAutomationListDisplays: vi.fn(async (input: { automations: Array<{ id: string; name?: string }> }) => input.automations),
}));

import { readAutomationDefinitionDisplaysByIds } from './syncAutomations';
import { prepareDiscussionParticipantMentions } from '@/components/discussions/prepareDiscussionParticipantMentions';
import { buildMentionRefV1 } from '@happier-dev/protocol/runtime/input/mentionRefV1';
import { DISCUSSION_MODEL_SLOT_MENTION_KIND } from '@/components/discussions/discussionComposerDocument';
import { formatInlineReferenceTokenV1 } from '@happier-dev/protocol/runtime/input/inlineReferenceTokenV1';

describe('W84 UI automation reads and Discussion invitation cost contracts', () => {
    it('fetches multi-page automation definition display chunks concurrently in readAutomationDefinitionDisplaysByIds', async () => {
        automationTracker.listActive = 0;
        automationTracker.listPeak = 0;

        const totalIds = AUTOMATION_V3_DEFINITION_LIST_MAX_ITEMS * 3 + 5;
        const ids = Array.from({ length: totalIds }, (_, i) => `auto-${i}`);
        const displays = await readAutomationDefinitionDisplaysByIds(ids, {
            accountLifetime: {
                scope: { serverId: 'srv-1', accountId: 'acct-1' } as never,
                isCurrent: () => true,
            } as never,
        });

        expect(displays).toHaveLength(totalIds);
        expect(displays[0]).toEqual({ automationId: 'auto-0', displayName: 'Auto auto-0' });
        expect(displays[totalIds - 1]).toEqual({ automationId: `auto-${totalIds - 1}`, displayName: `Auto auto-${totalIds - 1}` });
        expect(automationTracker.listPeak).toBeGreaterThanOrEqual(2);
    });

    it('launches every mentioned model through the single active Discussion invitation', async () => {
        const slotCount = 5;
        let cursor = 0;
        const mentions = Array.from({ length: slotCount }, (_, i) => {
            const slotId = `slot-${i}`;
            const ref = buildMentionRefV1('discussion-participant', slotId);
            const tokenText = formatInlineReferenceTokenV1({ label: `Model ${i}`, ref });
            const start = cursor;
            const end = start + tokenText.length;
            cursor = end + 1;
            return {
                kind: DISCUSSION_MODEL_SLOT_MENTION_KIND,
                ref,
                label: `Model ${i}`,
                start,
                end,
                tokenText,
            };
        });
        const text = mentions.map((m) => m.tokenText).join(' ');

        const participants = Array.from({ length: slotCount }, (_, index) => ({
            participant: { kind: 'model', participantSlotId: `slot-${index}` },
            launch: {
                executionTarget: { serverId: 'srv-1', machineId: 'machine-1' },
                directory: { kind: 'path', path: '/workspace' },
                agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.codex', localId: 'codex' } },
            },
            answerPolicy: 'when_addressed',
            sessionId: null,
            createdAt: index,
        } as const));
        let inviteActive = 0;
        let invitePeak = 0;
        const invitedSlots: string[] = [];
        const result = await prepareDiscussionParticipantMentions({
            document: { text, mentions } as never,
            discussionId: 'disc-1',
            isCurrent: () => true,
            repository: {
                scope: { serverId: 'srv-1', accountId: 'acct-1' },
                participants: vi.fn(async () => ({
                    kind: 'succeeded' as const,
                    value: { participants },
                })),
            } as never,
            inviteExecutable: vi.fn(async (_target: unknown, opts: { participantSlotId: string }) => {
                invitedSlots.push(opts.participantSlotId);
                inviteActive += 1;
                invitePeak = Math.max(invitePeak, inviteActive);
                await Promise.resolve();
                inviteActive -= 1;
                return {
                    kind: 'succeeded' as const,
                    value: {
                        modelParticipant: {
                            participant: { kind: 'model' as const, participantSlotId: opts.participantSlotId },
                            sessionId: `sess-${opts.participantSlotId}`,
                        },
                    },
                };
            }) as never,
        });

        expect(result).toMatchObject({
            kind: 'ready',
            sessions: new Map(participants.map(({ participant: { participantSlotId: slot } }) => [slot, `sess-${slot}`])),
        });
        expect(invitedSlots).toEqual(['slot-0', 'slot-1', 'slot-2', 'slot-3', 'slot-4']);
        expect(invitePeak).toBe(1);
    });
});

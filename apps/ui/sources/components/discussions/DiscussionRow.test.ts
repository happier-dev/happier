import * as React from 'react';
import type { DiscussionOpenedSummaryV1 } from '@happier-dev/protocol/discussions/actions';
import { DiscussionMessageContentV1Schema } from '@happier-dev/protocol/discussions/content';
import { INTERNAL_TASK_SOURCE_V1, internalTaskLocalRefV1 } from '@happier-dev/protocol/tasks/entryRefV1';
import { HAPPIER_COLLECTION_ROW_METRICS } from '@happier-dev/plugin-ui/presentation';
import { act } from 'react-test-renderer';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createSessionFixture, renderScreen } from '@/dev/testkit';
import { renderRealAppRoute } from '@/dev/testkit/render/renderRealAppRoute';
import { installSettingsViewCommonModuleMocks } from '@/components/settings/settingsViewTestHelpers';
import { setScreenSharingPrivacyActive } from '@/desktop/capture/useNativeRecordingActive';
import { storage } from '@/sync/domains/state/storageStore';

installSettingsViewCommonModuleMocks({
    storage: async () => {
        const { createStorageModuleStub, createUseSettingMock } = await import('@/dev/testkit/mocks/storage');
        return createStorageModuleStub({ useSetting: createUseSettingMock({ values: { avatarStyle: 'gradient', showFlavorIcons: false } }) });
    },
});

import { Dimensions } from 'react-native';
import { CollectionList } from '@/components/ui/lists/collection/CollectionList';
import { Item } from '@/components/ui/lists/Item';
import { sessionCollaborationTranslations } from '@/text/translations/sessionCollaborationTranslations';
import { buildDiscussionRowAccessibilityLabel, DiscussionRow } from '@/components/discussions/DiscussionRow';
import { buildDiscussionRowSubtitle, readDiscussionRowAccountAvatar, resolveDiscussionRowGlyph, resolveDiscussionRowSummary } from '@/components/discussions/discussionRowContent';

const labels = {
    you: 'You',
    viaAgent: 'Via Agent',
    messages: (count: number) => `${count} messages`,
    unread: (count: number) => `${count} unread`,
    mentions: (count: number) => count === 1 ? '1 unread mention' : `${count} unread mentions`,
    onDoc: 'On a doc',
    openComments: (count: number) => `${count} open comments`,
    freshOpinions: (count: number) => `Fresh opinions · ${count} answers`,
    freshOpinionsSynthesis: (count: number) => `Fresh opinions · ${count} answers and a synthesis`,
    answerReviewSettled: 'Answer + review · settled',
};

function discussionFixture(): DiscussionOpenedSummaryV1 {
        return {
            id: 'many-unread', ownerAccountId: 'viewer', encryptionMode: 'plain', anchor: null,
            access: 'owner', keyReadiness: true, dataEncryptionKey: null, creationLocalId: null, title: 'Review',
            latestMessage: { id: 'message', localId: null, seq: 250, authorAccountId: 'author', accountActor: { v: 1, accountId: 'author', profile: null }, producerV1: null, createdAt: 1 },
            messageSeq: 250, lastReadSeq: 0, unreadCount: 250, unreadMentionCount: 0, recentAuthorAccountIds: [], archivedAt: null,
            capabilities: { postMessages: true, rename: true, archive: true, restore: false, askAgent: true, sendToSession: true, manageAccess: true, leave: false },
        };
}

afterEach(() => vi.restoreAllMocks());

describe('DiscussionRow presentation', () => {
    it('updates only rows displaying a Session mention when its recording visibility changes', async () => {
        const previous = storage.getState();
        const serverId = 'discussion-row-privacy-home';
        const session = createSessionFixture({ id: 'mentioned-session', serverId,
            metadata: { name: 'Private review queue', path: '/repo', host: 'tester.local' } });
        const plain = { ...discussionFixture(), latestMessage: { ...discussionFixture().latestMessage,
            content: { v: 1 as const, parts: [{ t: 'text' as const, text: 'Read the findings' }] },
        } };
        const mentioning = { ...plain, latestMessage: { ...plain.latestMessage,
            content: { v: 1 as const, parts: [{ t: 'mention' as const,
                participant: { kind: 'session' as const, sessionId: session.id } }] },
        } };
        const rows = [
            ...Array.from({ length: 12 }, (_, index) => ({ id: `plain-${index}`, discussion: plain, geometry: 'column' as const })),
            { id: 'pane', discussion: mentioning, geometry: 'pane' as const },
            { id: 'mentioned', discussion: mentioning, geometry: 'column' as const },
        ];
        const updates: string[] = [];
        storage.setState({ sessions: { [session.id]: session } });
        storage.getState().applySettingsLocal({ sessionListHiddenTagIdsWhileRecording: { [serverId]: ['private'] } });
        storage.getState().setSessionTagAssignmentsOptimistic(serverId, session.id, ['private']);
        try {
            const screen = await renderScreen(React.createElement(React.Fragment, null, rows.map(({ id, discussion, geometry }) =>
                React.createElement(React.Profiler, { key: id, id, onRender: (rowId, phase) => {
                    if (phase !== 'mount') updates.push(rowId);
                } }, React.createElement(DiscussionRow, { discussion: { ...discussion, id }, geometry, serverId,
                    viewerAccountId: 'viewer', onOpenDiscussion: () => {}, attentionReason: null, attentionType: null })),
            )));
            expect(screen.getTextContent()).toContain('Private review queue');
            updates.length = 0;
            await act(async () => setScreenSharingPrivacyActive(true));
            expect(screen.getTextContent()).not.toContain('Private review queue');
            expect(updates).toEqual(['pane', 'mentioned']);
            updates.length = 0;
            await act(async () => setScreenSharingPrivacyActive(false));
            expect(screen.getTextContent()).toContain('Private review queue');
            expect(updates).toEqual(['pane', 'mentioned']);
        } finally {
            await act(async () => {
                setScreenSharingPrivacyActive(false);
                storage.setState(previous);
            });
        }
    });

    it('shows the conversation preview in the pane and keeps its fallback for unopened content', async () => {
        const discussion = discussionFixture();
        const opened = { ...discussion, id: 'opened', latestMessage: { ...discussion.latestMessage,
            content: { v: 1 as const, parts: [{ t: 'text' as const, text: 'Read the findings' }] },
        } };
        const unavailable = { ...discussion, id: 'unavailable', encryptionMode: 'e2ee' as const, keyReadiness: false };
        const screen = await renderScreen(React.createElement(React.Fragment, null,
            [opened, unavailable].map(row => React.createElement(DiscussionRow, {
                key: row.id, discussion: row, viewerAccountId: 'viewer', serverId: 'home', onOpenDiscussion: () => {}, geometry: 'pane',
                attentionReason: null, attentionType: null,
            })),
        ));
        expect(screen.findByTestId('session-discussion-row-subtitle-opened')?.props.children).toContain('Read the findings');
        expect(screen.findByTestId('session-discussion-row-subtitle-unavailable')?.props.children).toContain('250');
    });

    it('attributes the preview and spoken subtitle to the person who sent the message', async () => {
        const base = discussionFixture();
        const content = { v: 1 as const, parts: [{ t: 'text' as const, text: 'Read the findings' }] };
        const ownMessage = { ...base.latestMessage, authorAccountId: 'viewer',
            accountActor: { v: 1 as const, accountId: 'viewer', profile: null }, content };
        const rows: readonly { id: string; author: string; latestMessage: DiscussionOpenedSummaryV1['latestMessage'] }[] = [
            { id: 'channel', author: 'Jordan from Acme', latestMessage: { ...ownMessage,
                content: { ...content, externalSource: {
                    kind: 'channel', providerPluginId: 'happier.channel.email', conversationDisplayName: 'Acme support', senderDisplayName: 'Jordan from Acme',
                } },
            } },
            { id: 'guest', author: 'Marta', latestMessage: { ...ownMessage, authorAccountId: null, accountActor: null,
                producerV1: { v: 1, kind: 'public_share_guest', shareId: 'share' },
                content: { ...content, publicReview: { name: 'Marta' } },
            } },
            { id: 'self', author: 'session.collaboration.pane.you', latestMessage: ownMessage },
        ];
        const screen = await renderScreen(React.createElement(React.Fragment, null,
            rows.map(({ id, latestMessage }) => React.createElement(DiscussionRow, {
                key: id, discussion: { ...base, id, latestMessage }, viewerAccountId: 'viewer', serverId: 'home',
                onOpenDiscussion: () => {}, geometry: 'pane', attentionReason: null, attentionType: null,
            })),
        ));

        expect(rows.map(({ id }) => ({
            preview: screen.findByTestId(`session-discussion-row-subtitle-${id}`)?.props.children,
            spoken: screen.findByTestId(`session-discussion-row-${id}`)?.props.accessibilityLabel,
        }))).toEqual(rows.map(({ author }) => ({
            preview: `${author}: Read the findings`,
            spoken: expect.stringContaining(author),
        })));
    });

    it('names the Session whose answer a Discussion is about, never the person who quoted it', async () => {
        const discussion = discussionFixture();
        const session = createSessionFixture({ id: 'worker', serverId: 'home', metadata: { name: 'Payments worker', path: '/pay', host: 'box' } });
        const previous = storage.getState();
        await act(async () => { storage.setState({ sessions: { worker: session } }); });
        const row = (id: string, parts: readonly { t: 'text'; text: string }[]) => ({ ...discussion, id,
            anchor: { kind: 'session' as const, sessionId: 'worker', messageId: 'answer' },
            latestMessage: { ...discussion.latestMessage, seq: 1, authorAccountId: 'viewer', content: { v: 1 as const, parts: [...parts] } } });
        const answer = { t: 'text' as const, text: 'Worker one is done.' };
        const screen = await renderScreen(React.createElement(React.Fragment, null,
            [row('quote', [answer]), row('asked', [answer, { t: 'text', text: 'Is that enough?' }])].map(item => React.createElement(DiscussionRow, {
                key: item.id, discussion: item, viewerAccountId: 'viewer', serverId: 'home', attentionReason: null, attentionType: null,
                onOpenDiscussion: () => {}, geometry: 'pane',
            }))));
        const text = screen.getTextContent();
        expect(text).toContain('Payments worker: Worker one is done.');
        expect(text).toContain('Is that enough?');
        expect(text).not.toContain(': Worker one is done.Is that enough?');
        await act(async () => { storage.setState(previous); });
    });

    it('keeps the row flat on the phone page while preserving the approval action and row facts', async () => {
        vi.spyOn(Dimensions, 'get').mockReturnValue({ width: 390, height: 844, scale: 1, fontScale: 1 });
        const screen = await renderRealAppRoute(() => React.createElement(CollectionList, {
            title: 'Discussions', phonePage: { backTestID: 'back', rowMark: 'chats-circle' },
            scrollContent: React.createElement(DiscussionRow, {
                discussion: discussionFixture(), viewerAccountId: 'viewer', geometry: 'column',
                onOpenDiscussion: () => {}, serverId: 'approval-home', approvalArtifactId: 'approval-artifact',
                attentionReason: 'approval_pending', attentionType: 'approval',
            }),
        }), null);
        const row = screen.findAllByType(Item).find(node => node.props.testID === 'session-discussion-row-many-unread');
        expect(row).toBeDefined();
        expect(row?.findAll(node => node.props.name === 'caret-right')).toHaveLength(0);
        expect(row?.props.subtitle).toBeTruthy();
        expect(screen.findByTestId('session-discussion-row-recent-authors-many-unread')).not.toBeNull();
        expect(row?.props.rightElementOutsidePressable).toBe(true);
        expect(screen.findHostByTestId('discussion-request-peek:many-unread')).not.toBeNull();
        expect(screen.findByTestId('session-discussion-row-unread-many-unread')).not.toBeNull();
    });

    it('gives a glyph, one face and two faces the Session rows\' leading slot, so every title in the column starts on their edge', async () => {
        const base = discussionFixture();
        const actor = (accountId: string) => ({ ...base.latestMessage.accountActor!, accountId });
        const rows: readonly DiscussionOpenedSummaryV1[] = [
            { ...base, id: 'glyph', participantAccounts: [actor('viewer')] },
            { ...base, id: 'one', recentAuthorAccountIds: ['author'] },
            { ...base, id: 'two', participantAccounts: [actor('viewer'), actor('author')] },
        ];
        const widths: unknown[] = [];
        for (const discussion of rows) {
            const screen = await renderScreen(React.createElement(DiscussionRow, { discussion, viewerAccountId: 'viewer', serverId: 'home', onOpenDiscussion: () => {},
                geometry: 'column', attentionReason: null, attentionType: null }));
            widths.push([screen.findByTestId(`session-discussion-row-recent-authors-${discussion.id}`)!.props.style].flat(4).filter(Boolean)
                .reduce((width: unknown, style: { width?: unknown }) => style.width ?? width, undefined));
            await screen.unmount();
        }
        const slot = HAPPIER_COLLECTION_ROW_METRICS.identity.compact.slotSize;
        expect(widths).toEqual([slot, slot, slot]);
    });

    it('caps the unread badge while announcing the complete count', async () => {
        const discussion = discussionFixture();
        const screen = await renderScreen(React.createElement(DiscussionRow, { discussion, viewerAccountId: 'viewer', serverId: 'home', onOpenDiscussion: () => {},
            attentionReason: null, attentionType: null }));
        const badge = screen.findByTestId('session-discussion-row-unread-many-unread');
        expect(badge?.findAll((node) => node.children.includes('99+')).length).toBeGreaterThan(0);
        expect(screen.findByTestId('session-discussion-row-many-unread')?.props.accessibilityLabel).toContain('250');
    });
    it.each(['pane', 'column'] as const)('keeps the admitted approval control accessible outside %s row navigation', async (geometry) => {
        const screen = await renderScreen(React.createElement(DiscussionRow, { discussion: discussionFixture(), viewerAccountId: 'viewer',
            onOpenDiscussion: () => {}, geometry, serverId: 'approval-home', approvalArtifactId: 'approval-artifact',
            attentionReason: 'approval_pending', attentionType: 'approval' }));
        const slot = screen.findHostByTestId('discussion-request-peek:many-unread');
        expect(slot).not.toBeNull();
        expect(screen.findByTestId('discussion-request-peek:many-unread:peek')).toBeNull();
        for (let node = slot?.parent; node; node = node.parent) {
            if (typeof node.type !== 'string') continue;
            expect(node.props.testID).not.toBe('session-discussion-row-many-unread');
            expect(node.props.importantForAccessibility).not.toBe('no-hide-descendants');
        }
    });
    it('names who wrote last and how long the conversation is, never an unread count in the subtitle', () => {
        expect(buildDiscussionRowSubtitle({
            latestAuthor: 'Ben',
            latestIsViewer: false,
            producedByAgent: false,
            messageCount: 14,
            labels,
        })).toEqual(['Ben', '14 messages']);
    });

    it('keeps an Agent message on its Session speaker instead of calling the executing Account You', () => {
        expect(buildDiscussionRowSubtitle({
            latestAuthor: 'Session participant',
            latestIsViewer: false,
            producedByAgent: true,
            messageCount: 6,
            labels,
        })).toEqual(['Session participant', 'Via Agent', '6 messages']);
    });

    it('omits an unknown latest author rather than inventing one', () => {
        expect(buildDiscussionRowSubtitle({
            latestAuthor: null,
            latestIsViewer: false,
            producedByAgent: false,
            messageCount: 1,
            labels,
        })).toEqual(['1 messages']);
    });

    it('never renders a retained former-member avatar in a row face', () => {
        const discussion = { ...discussionFixture(), latestMessage: { ...discussionFixture().latestMessage,
            accountActor: { v: 1 as const, accountId: 'author', accessibility: 'former' as const, profile: {
                name: 'Retained Person', firstName: 'Retained', lastName: 'Person', username: 'retained',
                avatarUrl: 'https://discussion-row.test/retained.png',
            } } } };
        const viewer = { serverId: 'discussion-home', accountId: 'viewer' };
        const actor = discussion.latestMessage.accountActor;
        expect(readDiscussionRowAccountAvatar(actor, 'author', viewer)).toEqual({
            id: 'former-member',
            imageUrl: null,
        });
        expect(readDiscussionRowAccountAvatar({ ...actor, accessibility: 'current' }, 'author', viewer).imageUrl)
            .toBe('https://discussion-row.test/retained.png');
    });

    it('speaks the mention and unread counts the badges show, then the time', () => {
        expect(buildDiscussionRowAccessibilityLabel({
            title: 'Relay retry plan',
            subtitle: ['Ben', '14 messages'],
            unreadCount: 2,
            unreadMentionCount: 1,
            relativeTime: '2m',
            labels,
        })).toBe('Relay retry plan. 1 unread mention, 2 unread, Ben, 14 messages, 2m');
        expect(buildDiscussionRowAccessibilityLabel({
            title: 'Release notes wording',
            subtitle: ['Mei', '9 messages'],
            unreadCount: 0,
            unreadMentionCount: 0,
            relativeTime: '1h',
            labels,
        })).toBe('Release notes wording. Mei, 9 messages, 1h');
    });

    it('provides a semantic unread-mention label for every supported locale', () => {
        for (const [locale, translations] of Object.entries(sessionCollaborationTranslations)) {
            const { format } = new Intl.NumberFormat(locale);
            const label = translations.discussion.unreadMentionCount({ count: 2 }, format);
            expect(label).toContain(format(2));
            expect(label).not.toBe(`@${format(2)}`);
        }
    });

    it('marks an agent-only Discussion by what it is about, not by the viewer\'s own face (lab T2-L)', () => {
        const base = { participantAccounts: [{ v: 1 as const, accountId: 'viewer', profile: null }] };
        expect(resolveDiscussionRowGlyph({ ...base, anchor: { kind: 'session', sessionId: 's', messageId: 'm' } } as never, 'viewer')).toBe('scales');
        expect(resolveDiscussionRowGlyph({ ...base, anchor: { kind: 'doc', doc: {} } } as never, 'viewer')).toBe('file-text');
        expect(resolveDiscussionRowGlyph({ ...base, anchor: null } as never, 'viewer')).toBe('robot');
        // Anyone else in it keeps the faces.
        expect(resolveDiscussionRowGlyph({ participantAccounts: [...base.participantAccounts, { v: 1, accountId: 'mei', profile: null }],
            anchor: null } as never, 'viewer')).toBeNull();
        // Who is in it is unknown: faces, never a guess.
        expect(resolveDiscussionRowGlyph({ anchor: null } as never, 'viewer')).toBeNull();
    });
});

describe('DiscussionRow summary line (lab T2-L)', () => {
    const round = (pattern: 'fresh_opinions' | 'answer_and_review', answerCount: number, synthesized: boolean, settled: boolean) =>
        ({ runId: 'run', pattern, answerCount, synthesized, settled });
    const doc = { kind: 'doc', doc: {} } as never;

    it('says what a round produced, from the summary facts alone', () => {
        expect(resolveDiscussionRowSummary({ anchor: null, roundOutcomeV1: round('fresh_opinions', 3, true, false) }, labels))
            .toBe('Fresh opinions · 3 answers and a synthesis');
        expect(resolveDiscussionRowSummary({ anchor: null, roundOutcomeV1: round('fresh_opinions', 2, false, false) }, labels))
            .toBe('Fresh opinions · 2 answers');
        expect(resolveDiscussionRowSummary({ anchor: null, roundOutcomeV1: round('answer_and_review', 1, false, true) }, labels))
            .toBe('Answer + review · settled');
    });

    it('keeps the conversation for a pending, unsettled or unknown round', () => {
        expect(resolveDiscussionRowSummary({ anchor: null, roundOutcomeV1: round('fresh_opinions', 0, false, false) }, labels)).toBeNull();
        expect(resolveDiscussionRowSummary({ anchor: null, roundOutcomeV1: round('answer_and_review', 1, false, false) }, labels)).toBeNull();
        expect(resolveDiscussionRowSummary({ anchor: null, roundOutcomeV1: null }, labels)).toBeNull();
        expect(resolveDiscussionRowSummary({ anchor: null }, labels)).toBeNull();
    });

    it('counts open comments only on a Doc, and an absent or empty count is not a summary', () => {
        expect(resolveDiscussionRowSummary({ anchor: doc, openCommentCount: 3 }, labels)).toBe('On a doc · 3 open comments');
        expect(resolveDiscussionRowSummary({ anchor: doc, openCommentCount: 0 }, labels)).toBeNull();
        expect(resolveDiscussionRowSummary({ anchor: doc, openCommentCount: null }, labels)).toBeNull();
        expect(resolveDiscussionRowSummary({ anchor: null, openCommentCount: 3 }, labels)).toBeNull();
    });

    it('prefers a round outcome over a Doc comment count', () => {
        expect(resolveDiscussionRowSummary({ anchor: doc, openCommentCount: 3, roundOutcomeV1: round('answer_and_review', 1, false, true) }, labels))
            .toBe('Answer + review · settled');
    });

    it('is translated in every locale with its count', () => {
        for (const [locale, translations] of Object.entries(sessionCollaborationTranslations)) {
            const { format } = new Intl.NumberFormat(locale);
            const d = translations.discussion;
            expect(d.rowFreshOpinions({ count: 3 }, format)).toContain(format(3));
            expect(d.rowFreshOpinionsSynthesis({ count: 3 }, format).length).toBeGreaterThan(d.rowFreshOpinions({ count: 3 }, format).length);
            expect(d.rowOpenComments({ count: 3 }, format)).toContain(format(3));
            expect(d.rowAnswerReviewSettled.length).toBeGreaterThan(0);
        }
    });

    async function renderColumn(discussion: DiscussionOpenedSummaryV1, factsOverride?: Pick<React.ComponentProps<typeof DiscussionRow>, 'attentionReason' | 'attentionType'>, statusWords?: boolean) {
        const screen = await renderScreen(React.createElement(DiscussionRow, { discussion, viewerAccountId: 'viewer', serverId: 'home', onOpenDiscussion: () => {},
            geometry: 'column', statusWords, ...(factsOverride ?? { attentionReason: null, attentionType: null }) }));
        const flat = (id: string) => JSON.stringify(screen.findByTestId(id)?.props.children ?? '');
        return { screen, subtitle: flat(`session-discussion-row-subtitle-${discussion.id}`) };
    }

    it('keeps the summary in the column row while it needs the viewer: the amber mark says so, the word only with status words on', async () => {
        const base = { ...discussionFixture(), unreadCount: 0, roundOutcomeV1: round('fresh_opinions', 3, true, false) };
        // The harness's `t` echoes keys with their params; the wording itself is covered per locale above.
        expect((await renderColumn(base)).subtitle).toContain('rowFreshOpinionsSynthesis(count=3)');
        const facts = { attentionReason: 'approval_pending', attentionType: 'approval' } as const;
        const attention = await renderColumn(base, facts);
        // Ruling 2026-11-01: needs you is the calm amber dot; the "Needs you" group heading carries the meaning.
        expect(attention.subtitle).toContain('rowFreshOpinionsSynthesis(count=3)');
        expect(attention.subtitle).not.toContain('approvalPending');
        expect(attention.screen.findByTestId(`session-discussion-row-status-word-${base.id}`)).toBeFalsy();
        // Its age stands beside the dot (lab first-open-1118).
        expect(attention.screen.findByTestId(`session-discussion-row-time-${base.id}`)).toBeTruthy();
        expect(attention.screen.findByTestId('session-discussion-row-many-unread')?.props.accessibilityLabel).toContain('approvalPending');
        const worded = await renderColumn(base, facts, true);
        expect(worded.subtitle).toContain('rowFreshOpinionsSynthesis(count=3)');
        const [word] = worded.screen.findAllHostsByTestId(`session-discussion-row-status-word-${base.id}`);
        const text = (node: unknown): string => typeof node === 'string' ? node
            : Array.isArray(node) ? node.map(text).join('')
                : node && typeof node === 'object' && 'children' in node ? text((node as { children: unknown }).children) : '';
        expect(text(word)).toContain('approvalPending');
    });

    it('shows an Agent\'s words alone when this device can\'t name its Session, never a kind word in its place', async () => {
        const base = discussionFixture();
        const screen = await renderScreen(React.createElement(DiscussionRow, { viewerAccountId: 'viewer', serverId: 'home', onOpenDiscussion: () => undefined,
            geometry: 'column', attentionReason: null, attentionType: null, discussion: { ...base, unreadCount: 0, latestMessage: { ...base.latestMessage,
            producerV1: { v: 1, kind: 'agent', sessionId: 'unseen-session' } as never,
            content: { v: 1, parts: [{ t: 'text', text: 'Yes, 03:00 holds.' }] } } } }));
        const subtitle = screen.getTextContent();
        expect(subtitle).toContain('Yes, 03:00 holds.');
        expect(subtitle).not.toContain('heldParticipant');
        expect(subtitle).not.toContain('Session participant');
    });

    it('previews a Task result by its words, without the Task it came from', async () => {
        const base = discussionFixture();
        const screen = await renderScreen(React.createElement(DiscussionRow, { viewerAccountId: 'viewer', serverId: 'home', onOpenDiscussion: () => undefined,
            geometry: 'column', attentionReason: null, attentionType: null, discussion: { ...base, unreadCount: 0, latestMessage: { ...base.latestMessage,
            producerV1: { v: 1, kind: 'agent', sessionId: 'unseen-session' } as never,
            content: DiscussionMessageContentV1Schema.parse({ v: 1, parts: [
                { t: 'triage_entry', entry: { source: INTERNAL_TASK_SOURCE_V1, ...internalTaskLocalRefV1('task-1', 'owner') } },
                { t: 'text', text: 'Find the reason' }, { t: 'text', text: '\n\nIt is the delivery price.' }] }) } } }));
        expect(screen.getTextContent()).toContain('It is the delivery price.');
        expect(screen.getTextContent()).not.toContain('Find the reason');
    });

    it('shows a stored Agent mention without a Session title and keeps it neutral during capture', async () => {
        const previous = storage.getState();
        const serverId = 'agent-mention-preview-home';
        const sessionId = 'unseen-opencode';
        const base = discussionFixture();
        const discussion = { ...base, unreadCount: 0, latestMessage: { ...base.latestMessage,
            content: { v: 1 as const, parts: [{ t: 'mention' as const,
                participant: { kind: 'session' as const, sessionId }, label: 'OpenCode 2' }] },
        } };
        storage.getState().applySettingsLocal({ sessionListHiddenTagIdsWhileRecording: { [serverId]: ['private'] } });
        storage.getState().setSessionTagAssignmentsOptimistic(serverId, sessionId, ['private']);
        try {
            const screen = await renderScreen(React.createElement(DiscussionRow, { discussion, serverId,
                viewerAccountId: 'viewer', onOpenDiscussion: () => undefined, geometry: 'column', attentionReason: null, attentionType: null }));
            expect(screen.getTextContent()).toContain('@OpenCode 2');
            await act(async () => setScreenSharingPrivacyActive(true));
            expect(screen.getTextContent()).not.toContain('OpenCode 2');
            expect(screen.getTextContent()).toContain('heldParticipant');
        } finally {
            await act(async () => {
                setScreenSharingPrivacyActive(false);
                storage.setState(previous);
            });
        }
    });

    it('falls back to the last message when a Doc has no open comments (an archived Discussion projects zero)', async () => {
        const archived = { ...discussionFixture(), unreadCount: 0, anchor: { kind: 'doc', doc: {} } as never, openCommentCount: 0, archivedAt: 5 };
        expect((await renderColumn(archived)).subtitle).not.toContain('open comments');
        const restored = { ...archived, archivedAt: null, openCommentCount: 3 };
        const shown = (await renderColumn(restored)).subtitle;
        expect(shown).toContain('rowOnDoc');
        expect(shown).toContain('rowOpenComments(count=3)');
    });

    it('labels a retained-profile mention as a former member from its explicit relationship fact', async () => {
        const former = { v: 1 as const, accountId: 'former', accessibility: 'former' as const,
            profile: { name: 'Alex Person', firstName: 'Alex', lastName: 'Person', username: 'alex', avatarUrl: null } };
        const discussion = { ...discussionFixture(), participantAccounts: [former], latestMessage: {
            ...discussionFixture().latestMessage,
            content: { v: 1 as const, parts: [
                { t: 'text' as const, text: 'Ask ' },
                { t: 'mention' as const, participant: { kind: 'account' as const, accountId: former.accountId } },
            ] },
        } };

        const { subtitle } = await renderColumn(discussion);

        expect(subtitle).toContain('message.accountActorFormerMember');
        expect(subtitle).not.toContain('Alex Person');
    });
});

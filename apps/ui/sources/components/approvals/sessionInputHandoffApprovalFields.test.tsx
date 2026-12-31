import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, describe, expect, it } from 'vitest';
import { settleApprovalRequestActionArgs } from '@happier-dev/protocol/approvals/approvalRequestTransition';
import { ApprovalRequestV2Schema } from '@happier-dev/protocol/approvals/approvalRequestV1';
import type { SessionInputHandoffInputV1 } from '@happier-dev/protocol/sessions/messages/sessionInputHandoffV1';

import { standardCleanup } from '@/dev/testkit/cleanup/standardCleanup';
import { createSessionFixture } from '@/dev/testkit/fixtures/sessionFixtures';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';
import { expandDisclosureAsync, renderScreen } from '@/dev/testkit/render/renderScreen';
import { removeServerProfile, upsertServerProfile } from '@/sync/domains/server/serverProfiles';
import { storage } from '@/sync/domains/state/storage';
import { t } from '@/text';

import { ActionApprovalFieldsCard } from './ActionApprovalFieldsCard';
import { describeApprovalRequestFields } from './approvalFieldValues';

await loadSyncSingletonForTests();

const actionId = 'session.input.handoff' as const;
const sessionId = '7c84c540-e7a8-4d06-a313-90db902b4ef1';
const initialState = storage.getState();
const profiles: string[] = [];

afterEach(async () => {
    await standardCleanup();
    storage.setState(initialState);
    for (const id of profiles.splice(0)) await removeServerProfile(id);
});

async function openHome() {
    const home = await upsertServerProfile({ name: 'Personal', serverUrl: 'https://handoff-approval.test' });
    profiles.push(home.id);
    await act(async () => {
        storage.setState({ settingsScope: { serverId: home.id, accountId: 'account' } });
        storage.getState().applySessions([createSessionFixture({ id: sessionId, serverId: home.id,
            metadata: { ...createSessionFixture().metadata!, name: 'Relay dashboard' } })]);
    });
    return home.id;
}

const existing = (serverId: string) => ({ kind: 'existing' as const, session: { selector: 'sessions' as const, addresses: [{ serverId, sessionId }] } });
const attachment = (label: string) => ({ attachmentLocalId: 'design-frame', value: { key: label, value: { frame: label }, presentation: { label } } });

/** A request the receiving Session itself asked for, as the Design panel in that Session makes it. */
function askFor(serverId: string, args: Omit<SessionInputHandoffInputV1, 'v' | 'idempotencyKey'>) {
    return ApprovalRequestV2Schema.parse({ v: 2, status: 'open', createdAtMs: 1, updatedAtMs: 1, createdBy: { surface: 'system', sessionId },
        actionId, actionArgs: { v: 1, idempotencyKey: 'build-1', ...args }, summary: 'Hand input to a Session',
        executionOriginV1: { v: 1, authority: 'account_automation', surface: 'plugin', caller: { kind: 'host' }, serverId, actionId,
            requestId: 'build-1', sessionId } });
}

async function show(serverId: string, request: ReturnType<typeof askFor>, view: Readonly<{ anatomy?: 'page'; collapsed?: boolean }>) {
    return renderScreen(<ActionApprovalFieldsCard {...view} serverId={serverId} request={request}
        presentation={describeApprovalRequestFields(request)} />);
}

const VIEWS = [{ name: 'the Session card', view: { collapsed: true } }, { name: 'an open card', view: {} },
    { name: 'the approval page', view: { anatomy: 'page' as const } }];

describe('an input waiting to be handed to a Session', () => {
    it.each(VIEWS)('names the receiving Session and shows the whole message on $name, with raw values in Details', async ({ view }) => {
        const home = await openHome();
        const text = Array.from({ length: 200 }, (_, index) => `Line ${index + 1}`).join('\n');
        const screen = await show(home, askFor(home, { sessionChoice: existing(home), delivery: 'send', input: { text } }), view);
        const shown = screen.getTextContent();
        expect(shown).toContain('Relay dashboard');
        expect(shown).toContain(t('transcript.selection.sendTo.send'));
        expect(shown).toContain(text);
        for (const raw of [sessionId, 'Selector', 'Addresses', 'build-1']) expect(shown).not.toContain(raw);
        await expandDisclosureAsync(screen.findAllByTestId('approvals.technical-details'));
        expect(screen.getTextContent()).toContain('"selector":"sessions"');
        expect(screen.getTextContent()).toContain(sessionId);
    });

    it('says that a draft is only written into the composer, and names what goes along', async () => {
        const home = await openHome();
        const input = { text: 'Look at these', attachments: ['Header', 'Footer', 'Menu', 'Search'].map(attachment) };
        const request = askFor(home, { sessionChoice: existing(home), delivery: 'compose', input });
        const card = (await show(home, request, { collapsed: true })).getTextContent();
        expect(card).toContain(t('transcript.selection.sendTo.newSessionSubtitle'));
        expect(card).toContain('Header');
        // The card's own fold for a long list: the first few, then how many more.
        expect(card).toContain(t('taskDeletion.andMore', { count: 1 }));
        expect((await show(home, request, { anatomy: 'page' })).getTextContent()).toContain('Search');
    });

    it('reads a new Session as a draft unless the request says where it starts', async () => {
        const home = await openHome();
        const defaults = (spawn?: NonNullable<SessionInputHandoffInputV1['newSession']>['spawn']): SessionInputHandoffInputV1['defaults'] =>
            ({ destination: { kind: 'new', seed: {}, ...(spawn ? { spawn } : {}) }, delivery: 'send' });
        const spawn: NonNullable<SessionInputHandoffInputV1['newSession']>['spawn'] = { executionTarget: { serverId: home, machineId: 'machine' }, directory: { kind: 'path', path: '/repo' },
            agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.codex', localId: 'codex' } } };
        const read = async (value: ReturnType<typeof defaults>) => (await show(home, askFor(home, {
            sessionChoice: { kind: 'configured' }, delivery: 'configured', defaults: value, input: { text: 'Build it' } }), {})).getTextContent();
        const draft = await read(defaults());
        expect(draft).toContain(t('transcript.selection.sendTo.newSession'));
        expect(draft).toContain(t('transcript.selection.sendTo.newSessionSubtitle'));
        const started = await read(defaults(spawn));
        expect(started).toContain(t('transcript.selection.sendTo.newSession'));
        expect(started).toContain(t('transcript.selection.sendTo.send'));
        expect(started).not.toContain(t('transcript.selection.sendTo.newSessionSubtitle'));
    });

    it('names a supplied picture and never prints its bytes', async () => {
        const home = await openHome();
        const screen = await show(home, askFor(home, { sessionChoice: existing(home), delivery: 'compose',
            input: { text: 'See the marked areas', mediaSource: { kind: 'suppliedImage', pngBase64: 'aGFwcGllcg==', name: 'Relay status.png' } } }), { anatomy: 'page' });
        await expandDisclosureAsync(screen.findAllByTestId('approvals.technical-details'));
        expect(screen.getTextContent()).toContain('Relay status.png');
        expect(screen.getTextContent()).not.toContain('aGFwcGllcg==');
        expect(screen.getTextContent()).toContain('See the marked areas');
    });

    it('still names the Session once the request settled and its message is gone', async () => {
        const home = await openHome();
        const open = askFor(home, { sessionChoice: existing(home), delivery: 'send', input: { text: 'Build it' } });
        const settled = { ...open, status: 'executed' as const, actionArgs: settleApprovalRequestActionArgs(open) };
        const text = (await show(home, settled, { anatomy: 'page' })).getTextContent();
        expect(text).toContain('Relay dashboard');
        expect(text).toContain(t('transcript.selection.sendTo.send'));
        expect(text).not.toContain('Selector');
        expect(text).not.toContain('Build it');
    });
});

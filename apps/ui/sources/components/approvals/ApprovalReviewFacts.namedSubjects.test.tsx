import * as React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { WORK_BOARD_ARTIFACT_KIND_V1 } from '@happier-dev/protocol/boards/workBoardArtifactV1';
import { ActionIdSchema } from '@happier-dev/protocol/actions/actionIds';
import { TaskResourceV1Schema } from '@happier-dev/protocol/actions/internalTaskActions';
import { DiscussionExactMessagesResponseV1Schema } from '@happier-dev/protocol/discussions/api';
import { ProjectSourceV1Schema } from '@happier-dev/protocol/projects/sources/projectSourceV1';
import { buildTriageEntryRouteSegmentV1, INTERNAL_TASK_SOURCE_V1, internalTaskLocalRefV1 } from '@happier-dev/triage-protocol/v1';
import { createRootLayoutFeaturesResponse } from '@/dev/testkit/fixtures/featureFixtures';
import { createSessionFixture } from '@/dev/testkit/fixtures/sessionFixtures';
import { flushHookEffects, renderScreen, standardCleanup } from '@/dev/testkit';
import { createHomeGovernanceHarness, installHomeGovernanceBoundaries } from '@/dev/testkit/harness/homeGovernanceHarness';
import { installDisconnectedServerSocketBoundary } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';
import { installApprovalCommonModuleMocks } from './approvalsTestHelpers';

installApprovalCommonModuleMocks({ text: () => vi.importActual<typeof import('@/text')>('@/text') });
const harness = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(harness);
installDisconnectedServerSocketBoundary();
const { t } = await import('@/text');
const { storage } = await import('@/sync/domains/state/storage');
const { TokenStorage } = await import('@/auth/storage/tokenStorage');
const { restoreConnectionToActiveServer } = await import('@/sync/runtime/orchestration/connectionManager');
const { ApprovalReviewFacts } = await import('./ApprovalReviewFacts');
const { readActionApprovalSubject } = await import('./actionApprovalPresentation');

const discussionId = '5dae718c-7782-4703-856d-6b0bf4c89e98';
const slot = '426a8f41-f165-4b8f-a628-8bbe3cec17eb';
const otherSlot = '526a8f41-f165-4b8f-a628-8bbe3cec17eb';
const sessionId = '287a7444-7a0b-4a53-9f3c-5b1c0e1f7a11';
const boardId = '3d703df7-5a51-4be7-91ec-dc877ae861ab';
const taskId = '626a8f41-f165-4b8f-a628-8bbe3cec17eb';
const blobId = '726a8f41-f165-4b8f-a628-8bbe3cec17eb';
const sourceId = 'cmsource00000000000000kit';
const person = { kind: 'account', accountId: 'cmaccount0recipient', name: 'Ada Lovelace', firstName: null, lastName: null, username: null, avatarUrl: null };
const agent = (participantSlotId: string, name: string, createdAt: number) => ({ participant: { kind: 'model', participantSlotId },
    display: { agentIdentity: { pluginId: 'happier.agent.opencode', localId: 'opencode' }, modelId: 'fixture', name },
    sessionId: null, answerPolicy: 'when_addressed', createdAt });

describe('requests that name what they are about', () => {
    beforeEach(async () => { standardCleanup(); await harness.reset(); await loadSyncSingletonForTests(); });
    afterEach(() => standardCleanup());

    async function read(actionId: string, args: Readonly<Record<string, unknown>> | ((home: string) => Readonly<Record<string, unknown>>),
        participants: readonly unknown[] | null = null, askedBy: string | null = null) {
        const home = await harness.addHome({ name: 'Home', serverUrl: 'https://named.test', accountId: 'viewer', currentAccount: true });
        harness.answer(home, '/v1/features', { body: createRootLayoutFeaturesResponse() });
        harness.answer(home, 'POST /v1/session-access/principals/resolve', { body: { v: 1, principals: [person] } });
        await restoreConnectionToActiveServer((await TokenStorage.getCredentialsForServerUrl('https://named.test', { serverId: home }))!);
        harness.answer(home, 'POST /v1/kv/bulk', { body: { values: [] } });
        for (const [ownerAccountId, title] of [['viewer', 'Order the oven'], [person.accountId, 'Measure the wall']] as const) {
            harness.answer(home, `GET /v1/tasks/${ownerAccountId}/${taskId}`, { body: TaskResourceV1Schema.parse({ ownerAccountId, taskId, access: 'edit',
                encryptionMode: 'plain', encryptedDataKey: null, version: 1, content: { t: 'plain', v: { id: taskId, title, done: false, createdAt: 1, updatedAt: 1 } } }) });
        }
        harness.answer(home, 'POST /v1/discussions/messages/read', { body: DiscussionExactMessagesResponseV1Schema.parse({ discussions: [{ discussionId,
            titleContent: { t: 'plain', v: { v: 1, title: 'Kitchen talk' } }, keyContext: { encryptionMode: 'plain', keyReadiness: true, dataEncryptionKey: null },
            messages: [{ id: 'message-one', discussionId, localId: null, seq: 1, authorAccountId: null, accountActor: null, producerV1: null, mentionedAccountIds: [], createdAt: 1,
                content: { t: 'plain', v: { v: 1, parts: [{ t: 'text', text: 'Here is the floor plan' }, { t: 'attachment', attachment: { kind: 'file', id: blobId, name: 'floor-plan.pdf',
                    file: { blobId, mime: 'application/pdf', sizeBytes: 3, sha256: 'a'.repeat(64) } } }] } } }] }] }) });
        if (participants) harness.answer(home, `GET /v1/discussions/${discussionId}/participants`, { body: { discussionId, ownerAccountId: 'viewer', access: 'owner', grants: [], participants } });
        harness.answer(home, `/v1/projects/sources/${sourceId}`, { body: { ok: true, source: ProjectSourceV1Schema.parse({ id: sourceId, name: 'Kitchen shop', revision: 1,
            audience: [], owner: { kind: 'account', accountId: 'viewer' }, createdByAccountId: 'viewer' }), canManage: true } });
        storage.setState({ settingsScope: { serverId: home, accountId: 'viewer' } });
        storage.getState().applySessions([createSessionFixture({ id: sessionId, serverId: home, metadata: { ...createSessionFixture().metadata!, name: 'Oven research' } })]);
        storage.getState().applyArtifacts([{ id: boardId, title: 'Kitchen board', isDecrypted: true, ownerAccountId: 'viewer', access: 'owner',
            header: { title: 'Kitchen board', kind: WORK_BOARD_ARTIFACT_KIND_V1 }, headerVersion: 1, body: '', bodyVersion: 1, seq: 1, createdAt: 1, updatedAt: 1 } as never]);
        const actionArgs = typeof args === 'function' ? args(home) : args;
        // A real request always stores its sentence; the card then says it in the reader's language.
        const screen = await renderScreen(<ApprovalReviewFacts actionId={ActionIdSchema.parse(actionId)} preview={{ actionId, actionArgs, summary: 'x.' }} status="open" serverId={home}
            testID="named-review" actionArgs={actionArgs} {...(askedBy ? { executionOriginV1: { caller: { kind: 'session', sessionId: askedBy } } as never } : {})} />);
        await flushHookEffects({ cycles: 25 });
        return screen;
    }
    const noIds = (text: string) => {
        for (const id of [slot, otherSlot, sessionId, boardId, taskId, blobId, sourceId, person.accountId, discussionId]) expect(text).not.toContain(id);
    };

    it.each([['reads_only', () => t('session.collaboration.discussion.participants.policyReadsOnly')],
        ['when_addressed', () => t('session.collaboration.discussion.participants.policyWhenAddressed')]] as const)(
        'invites a Session by its title and says how it answers (%s)', async (answerPolicy, words) => {
            const text = (await read('discussion.invite', { discussionId, participant: { kind: 'session', sessionId }, answerPolicy })).getTextContent();
            expect(text).toContain('Oven research');
            expect(text).toContain(words());
            expect(text).not.toMatch(/Kind|answer policy|reads_only|when_addressed/);
            noIds(text);
        });

    it.each([['discussion.invite', { answerPolicy: 'when_addressed' }], ['discussion.participant.remove', {}]])(
        'says who even when the Session asks about itself (%s)', async (actionId, change) => {
            const text = (await read(actionId, { discussionId, participant: { kind: 'session', sessionId }, ...change }, null, sessionId)).getTextContent();
            expect(text).toContain('Oven research');
            noIds(text);
        });

    it.each([['discussion.participant.remove', {}], ['discussion.participant.policy.set', { answerPolicy: 'watches_and_speaks_up' }]])(
        'names the agent of %s as its Discussion does', async (actionId, change) => {
            const participant = { kind: 'model', participantSlotId: slot };
            const screen = await read(actionId, { discussionId, participant, ...change }, [agent(otherSlot, 'Researcher', 1), agent(slot, 'Researcher', 2)]);
            await vi.waitFor(() => expect(screen.getTextContent()).toContain('Researcher 2'));
            const text = screen.getTextContent();
            if ('answerPolicy' in change) expect(text).toContain(t('session.collaboration.discussion.participants.policyWatches'));
            expect(text).not.toMatch(/Kind|Model|slot|watches_and/);
            noIds(text);
        });

    it('says so when the agent is not there any more', async () => {
        const screen = await read('discussion.participant.remove', { discussionId, participant: { kind: 'model', participantSlotId: slot } }, []);
        await vi.waitFor(() => expect(screen.getTextContent()).toContain(t('approvals.referenceNameUnavailable')));
        noIds(screen.getTextContent());
    });

    it.each([
        ['discussion.reaction.mutate', { change: { operation: 'remove', equalityToken: 'A'.repeat(43) } }, []],
        ['discussion.attachment.remove', { blobId }, ['floor-plan.pdf']],
    ])('says on which message, by its first words (%s)', async (actionId, change, names) => {
        const screen = await read(actionId, { discussionId, messageId: 'message-one', ...change });
        await vi.waitFor(() => expect(screen.getTextContent()).toContain('Here is the floor plan'));
        const text = screen.getTextContent();
        for (const name of names) expect(text).toContain(name);
        expect(text).not.toMatch(/message-one|Message id|Blob|AAAA|token/i);
        noIds(text);
    });

    it('starts a Discussion with its first message and those in it', async () => {
        const input = { creationLocalId: slot, title: 'Oven', firstMessage: { localId: otherSlot, content: { v: 1, parts: [{ t: 'text', text: 'Which oven?' }] } },
            participants: [{ kind: 'session', sessionId, answerPolicy: 'every_message' }, { kind: 'account', accountId: person.accountId }] };
        const text = (await read('discussion.create', input)).getTextContent();
        // It doesn't exist yet, and nobody in it is what the request is about.
        expect(readActionApprovalSubject({ actionId: 'discussion.create', actionArgs: input })).toBeUndefined();
        for (const word of ['Oven', 'Which oven?', 'Oven research', t('botTemplates.roomEveryMessage'), 'Ada Lovelace']) expect(text).toContain(word);
        expect(text).not.toMatch(/local id|Kind|Parts|every_message|\b[12]\b/i);
        noIds(text);
    });

    it('says who receives a Team credential how, in its window’s words and without numbers', async () => {
        const text = (await read('teams.credentials.audience.set', { resourceId: otherSlot, expectedRevision: 1, allMembersAllowedRoutes: ['brokered', 'direct'],
            groupGrants: [{ teamGroupId: slot, allowedRoutes: ['vendor-native'] }], memberGrants: [{ teamMembershipId: taskId, allowedRoutes: ['direct'] }] })).getTextContent();
        for (const word of [t('teams.credentials.audience.everyone'), t('teams.credentials.delivery.brokered'), t('teams.credentials.delivery.direct'),
            t('teams.credentials.delivery.vendorNative'), t('approvals.teamFields.group'), t('teams.credentials.limits.subject.member')]) expect(text).toContain(word);
        expect(text).not.toMatch(/brokered|vendor-native|group id|membership id|\b1\b/i);
        noIds(text);
    });

    it('says which single person receives a credential that belongs to no Team, and how', async () => {
        const text = (await read('teams.credentials.audience.set', { resourceId: otherSlot, expectedRevision: 1, allMembersAllowedRoutes: null, groupGrants: [], memberGrants: [],
            accountGrants: [{ accountId: person.accountId, allowedRoutes: ['direct'] }] })).getTextContent();
        expect(text).toContain('Ada Lovelace');
        expect(text).toContain(t('teams.credentials.delivery.direct'));
        expect(text).not.toMatch(/Account id|\b1\b/);
        noIds(text);
    });

    it.each([[{ kind: 'team' }, true, () => t('teams.credentials.audience.everyone')], [{ kind: 'team_member', teamMembershipId: taskId }, false, () => t('teams.credentials.limits.subject.member')]] as const)(
        'says whether Team automations may use a credential, and never that access is taken away (%s)', async (grant, allowed, who) => {
            const text = (await read('teams.credentials.audience.set', { resourceId: otherSlot, expectedRevision: 1, allMembersAllowedRoutes: null, groupGrants: [], memberGrants: [],
                automationScope: { grant, allowed } })).getTextContent();
            expect(text).toContain(`${t('secrets.catalog.allowTeamAutomations')} ${t(allowed ? 'common.yes' : 'common.no')}`);
            expect(text).toContain(who());
            expect(text.split(t('teams.credentials.audience.everyone')).length - 1).toBe(allowed ? 1 : 0);
            expect(text).not.toMatch(/team_member|\bKind\b/);
            noIds(text);
        });

    it('edits a shared item without its own id', async () => {
        const text = (await read('plugins.collections.shared.put', { collectionRef: { pluginId: 'acme.kitchen', collectionId: 'recipes', schemaVersion: 1, contractDigest: 'a'.repeat(64) }, ownerAccountId: 'viewer', expectedRevision: 1,
            value: { id: taskId, title: 'Bread' } })).getTextContent();
        expect(text).toContain('Bread');
        noIds(text);
    });

    it('names whom a message mentions', async () => {
        const text = (await read('discussion.post', { discussionId, localId: 'one', content: { v: 1, parts: [{ t: 'text', text: 'Which oven?' }] },
            mentionedAccountIds: [person.accountId], mentionedSessionIds: [sessionId] })).getTextContent();
        expect(text).toContain('Ada Lovelace');
        expect(text).toContain('Oven research');
        noIds(text);
    });

    it.each([
        ['delete', { kind: 'delete', boardId }, 'Delete this Board.', []],
        ['update', { kind: 'update', boardId, patch: { name: 'Garden board' } }, 'Rename this Board to “Garden board”.', []],
        ['update more', { kind: 'update', boardId, patch: { pinnedInSessions: true } }, 'Change this Board’s settings.', []],
        ['remove_item', { kind: 'remove_item', boardId, ref: { kind: 'session', qualifiedId: { serverId: 'home', id: sessionId } } }, 'Remove an item from this Board.', ['Oven research']],
        ['add_items', { kind: 'add_items', boardId, refs: [{ kind: 'session', qualifiedId: { serverId: 'home', id: sessionId } }] }, 'Add items to this Board.', ['Oven research']],
        ['set_positions', { kind: 'set_positions', boardId, positionsByItemRef: {} }, 'Move items on this Board.', []],
        ['widget_rename', { kind: 'widget_rename', boardId, ref: 'widget', displayName: 'Spend' }, 'Rename the widget to “Spend” on Work board.', []],
        ['widget_network', { kind: 'widget_network', boardId, ref: 'widget', network: { network: 'open' } }, 'Change network access for the widget on Work board.', []],
        ['board_inputs_reset', { kind: 'board_inputs_reset', boardId }, 'Reset the settings this Board’s widgets share.', []],
    ] as const)('says what happens to which Board: %s', async (_name, intent, sentence, names) => {
        const text = (await read('boards.apply', home => ({ intent: JSON.parse(JSON.stringify(intent)
            .replace('"ref":"widget"', `"ref":${JSON.stringify({ surface: { serverId: home, accountId: 'viewer', owner: { kind: 'workBoard', boardId } }, instanceId: slot })}`)
            .replaceAll('"serverId":"home"', `"serverId":"${home}"`)) }))).getTextContent();
        expect(text).toContain(sentence);
        expect(text).toContain('Board Kitchen board');
        for (const name of names) expect(text).toContain(name);
        expect(text).not.toMatch(/Kind|Refs|Qualified|intent/);
        noIds(text);
    });

    it('says which item leaves a Board when that is the asking Session itself', async () => {
        const text = (await read('boards.apply', home => ({ intent: { kind: 'remove_item', boardId, ref: { kind: 'session', qualifiedId: { serverId: home, id: sessionId } } } }),
            null, sessionId)).getTextContent();
        expect(text).toContain('Oven research');
        noIds(text);
    });

    const boardTask = (ownerAccountId: string) => buildTriageEntryRouteSegmentV1({ source: INTERNAL_TASK_SOURCE_V1, ...internalTaskLocalRefV1(taskId, ownerAccountId) });
    const boardItem = (home: string, id: string) => ({ kind: 'task', pluginId: INTERNAL_TASK_SOURCE_V1.pluginId, qualifiedId: { serverId: home, id } });
    it.each([['your own', 'viewer', 'Order the oven'], ['somebody else’s', person.accountId, 'Measure the wall']])('names a Task on a Board: %s', async (_name, owner, title) => {
        const screen = await read('boards.apply', home => ({ intent: { kind: 'remove_item', boardId, ref: boardItem(home, boardTask(owner)) } }));
        await vi.waitFor(() => expect(screen.getTextContent()).toContain(title));
        noIds(screen.getTextContent());
    });

    it('doesn’t say an item of another source was removed when only its name isn’t read', async () => {
        const id = buildTriageEntryRouteSegmentV1({ source: { pluginId: 'happier.triage.github', localId: 'github' }, kindId: 'issue', collisionScope: 'github.com', entryId: '42' });
        const text = (await read('boards.apply', home => ({ intent: { kind: 'add_items', boardId, refs: [boardItem(home, id)] } }))).getTextContent();
        expect(text).toContain(t('approvals.referenceNameNotRead'));
        expect(text).not.toContain(t('approvals.referenceNameUnavailable'));
        expect(text).not.toMatch(/github|e,/);
        noIds(text);
    });

    it('creates a Board by the name it gets', async () => {
        const text = (await read('boards.apply', { intent: { kind: 'create', board: { id: sessionId, name: 'Plans' } } })).getTextContent();
        expect(text).toContain('Create the Board “Plans”.');
        noIds(text);
    });

    it('says that a Task can’t be named, without its id', async () => {
        const screen = await read('tasks.internal.share', home => ({ scope: { serverId: home, accountId: 'viewer' }, taskId: slot, ownerAccountId: 'viewer',
            principal: { kind: 'account', accountId: person.accountId }, accessLevel: 'edit' }));
        await vi.waitFor(() => expect(screen.getTextContent()).toContain(t('approvals.referenceNameUnavailable')));
        noIds(screen.getTextContent());
    });

    it('names the Project a document is shared through', async () => {
        const screen = await read('artifact.access.grants.set', { artifactId: boardId, principal: { kind: 'team', teamId: 'team-design' }, accessLevel: 'view', projectSourceId: sourceId });
        await vi.waitFor(() => expect(screen.getTextContent()).toContain(`${t('widgetAdd.inputLabels.project')} Kitchen shop`));
        noIds(screen.getTextContent());
    });

    const computer = { machineId: slot, principal: { kind: 'account', accountId: person.accountId } };
    it.each([
        ['use', { level: 'view' }, () => [t('machines.sharing.use'), t('machines.sharing.approval.accountAccessUnset')]],
        ['manage', { level: 'admin' }, () => [t('machines.sharing.manage'), t('machines.sharing.approval.accountAccessUnset')]],
        ['full Account access', { level: 'view', accessClass: 'full' }, () => [t('machines.sharing.accessClass.full'), 'Their work here gets a sign-in to their Account.']],
        ['restricted Account access', { level: 'admin', accessClass: 'restricted' }, () => [t('machines.sharing.accessClass.restricted'), 'Their work here gets only the Sessions they start']],
        ['a restriction of their own', { restrictSelf: true }, () => [t('machines.sharing.accessClass.restrictedForMe')]],
    ] as const)('says what sharing a computer allows: %s', async (_name, change, words) => {
        const screen = await read('machines.access.grant.set', home => ({ serverId: home, ...computer, ...change }));
        const text = screen.getTextContent();
        for (const word of words()) expect(text).toContain(word);
        expect(text).not.toContain(t('approvals.unsafeDetailsTitle'));
        expect(text).not.toMatch(/Restrict self|\badmin\b/);
        noIds(text);
    });
});

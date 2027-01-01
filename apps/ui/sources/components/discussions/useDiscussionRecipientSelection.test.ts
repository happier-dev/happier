import * as React from 'react';
import { formatInlineReferenceTokenV1 } from '@happier-dev/protocol/runtime/input/inlineReferenceTokenV1';
import { afterEach, describe, expect, it } from 'vitest';
import { DiscussionParticipantsListResponseV1Schema } from '@happier-dev/protocol/discussions/participants';
import { act, renderHook, standardCleanup } from '@/dev/testkit';
import { resetSessionDraftRepositoryForTests } from '@/sync/ops/sessionDrafts/sessionDraftRepository';
import { createRecipientMultiSelectActionChip } from '@/components/sessions/agentInput/definitions/createRecipientActionChip';
import { useDiscussionDraft } from './useDiscussionDraft';
import { t } from '@/text';
import { describeUnstartedMember, readDiscussionAddressing, useDiscussionRecipientSelection, type DiscussionAnswerChoice } from './useDiscussionRecipientSelection';

afterEach(() => { standardCleanup(); resetSessionDraftRepositoryForTests(); });

describe('Discussion recipient chip model', () => {
    it('keeps a selected Crew slot in the draft and addresses its Session when sent', async () => {
        const scope = { serverId: 'crew-home', accountId: 'owner' };
        const address = { kind: 'discussion' as const, discussionId: 'crew-discussion' };
        const roster = DiscussionParticipantsListResponseV1Schema.parse({
            discussionId: address.discussionId, ownerAccountId: 'owner', access: 'owner', grants: [],
            participants: [{
                participant: { kind: 'model', participantSlotId: 'crew-slot' },
                launch: { kind: 'crew_member', crewId: 'crew', crewRowId: 'row',
                    display: { name: 'Designer', agentIdentity: { pluginId: 'happier.agent.codex', localId: 'codex' } } },
                sessionId: null, answerPolicy: 'when_addressed', createdAt: 1,
            }],
        });
        const label = () => 'Owner';
        const requests: string[][] = [];
        const resolveSlots = async (ids: readonly string[]) => {
            requests.push([...ids]);
            return new Map([['crew-slot', 'started-session']]);
        };
        const answerChoice: DiscussionAnswerChoice = {
            defaultResponder: { kind: 'session', sessionId: 'crew-slot' },
            askNobody: false,
            setAskNobody: () => undefined,
        };
        const hook = await renderHook(() => {
            const draft = useDiscussionDraft({ scope, address });
            return { draft, selection: useDiscussionRecipientSelection({ draft, roster, label, resolveSlots, answerChoice }) };
        });
        const content = { v: 1 as const, parts: [{ t: 'text' as const, text: 'Question' }] };
        expect(hook.getCurrent().selection.selectedIds).toEqual([]);
        expect(hook.getCurrent().selection.prepareContent(content)).toEqual(content);
        expect(requests).toEqual([]);
        act(() => hook.getCurrent().selection.toggle('model:crew-slot'));
        expect(hook.getCurrent().selection.summaryNames).toContain('Designer');
        expect(hook.getCurrent().draft.recipients).toEqual([{ kind: 'model', participantSlotId: 'crew-slot' }]);
        expect(requests).toEqual([]);
        expect(await hook.getCurrent().selection.prepareContent(content)).toEqual({ v: 1, parts: [
            { t: 'mention', participant: { kind: 'session', sessionId: 'started-session' } },
            { t: 'text', text: ' ' }, ...content.parts,
        ] });
        expect(requests).toEqual([['crew-slot']]);
        await hook.unmount();
    });
    it('lets only the inviter start an unbound default and shows read-only Crew members in To without a choice', async () => {
        const scope = { serverId: 'crew-home', accountId: 'writer' };
        const address = { kind: 'discussion' as const, discussionId: 'crew-default' };
        const slot = { kind: 'model', participantSlotId: 'designer' } as const;
        const display = { name: 'Designer', agentIdentity: { pluginId: 'happier.agent.codex', localId: 'codex' } };
        const launch = { kind: 'crew_member', crewId: 'crew', crewRowId: 'row', display };
        const row = { participant: slot, invitedByAccountId: 'inviter', sessionId: null, answerPolicy: 'when_addressed', createdAt: 1 };
        const makeRoster = (own: boolean, sessionId: string | null) => DiscussionParticipantsListResponseV1Schema.parse({
            discussionId: address.discussionId, ownerAccountId: 'inviter', access: 'owner', grants: [],
            participants: [
                { ...row, sessionId, ...(own ? { launch } : { display }) },
                { ...row, participant: { kind: 'model', participantSlotId: 'reader' }, launch, answerPolicy: 'reads_only' },
            ],
        });
        const content = { v: 1 as const, parts: [{ t: 'text' as const, text: 'Question' }] };
        const resolveSlots = async () => new Map([[slot.participantSlotId, 'started-session']]);
        const label = () => 'Inviter';
        const answerChoice = { defaultResponder: slot, askNobody: false, setAskNobody: () => undefined };
        const hook = await renderHook(({ roster }) => {
            const draft = useDiscussionDraft({ scope, address });
            return useDiscussionRecipientSelection({ draft, roster, label, answerChoice, resolveSlots,
                ensureRoster: async () => makeRoster(true, null) });
        }, { initialProps: { roster: makeRoster(false, null) as ReturnType<typeof makeRoster> | null } });
        expect(hook.getCurrent().waitingDefault).toEqual({ kind: 'awaitingInviter', participantSlotId: 'designer',
            memberName: 'Designer', inviterName: 'Inviter' });
        // To says before sending that nobody is asked, and who can change that.
        expect(hook.getCurrent().summaryDetail).toBe(t('session.collaboration.discussion.controls.crewWaitsForInviter', { name: 'Designer', inviter: 'Inviter' }));
        expect(hook.getCurrent().summaryWraps).toBe(true);
        expect(hook.getCurrent().prepareContent(content)).toEqual(content);
        // The member is in the list with its reason, at the place it keeps once it has started.
        const place = hook.getCurrent().targets.findIndex(target => target.id === 'model:designer');
        expect(hook.getCurrent().targets[place]).toMatchObject({ disabled: true, subtitle: describeUnstartedMember('Inviter') });
        const checked = hook.getCurrent().checkedIds;
        act(() => hook.getCurrent().toggle('model:designer'));
        expect(hook.getCurrent().checkedIds).toEqual(checked);
        expect(checked).not.toContain('model:designer');
        await hook.rerender({ roster: makeRoster(true, null) });
        expect(hook.getCurrent().targets[place]).toMatchObject({ id: 'model:designer' });
        expect(hook.getCurrent().targets[place]?.disabled).toBeUndefined();
        expect(hook.getCurrent().waitingDefault?.kind).toBe('startsAtSend');
        expect(hook.getCurrent().targets.find(target => target.id === 'model:reader')).toMatchObject({ disabled: true,
            subtitle: t('session.collaboration.discussion.controls.crewReadsOnly') });
        expect(await hook.getCurrent().prepareContent(content)).toMatchObject({ parts: [
            { t: 'mention', participant: { kind: 'session', sessionId: 'started-session' } },
            { t: 'text' }, ...content.parts,
        ] });
        await hook.rerender({ roster: null });
        expect(await hook.getCurrent().prepareContent(content)).toMatchObject({ parts: [
            { t: 'mention', participant: { kind: 'session', sessionId: 'started-session' } },
            { t: 'text' }, ...content.parts,
        ] });
        await hook.rerender({ roster: makeRoster(false, 'started-session') });
        expect(hook.getCurrent().waitingDefault).toBeUndefined();
        expect(hook.getCurrent().targets[place]).toMatchObject({ id: 'session:started-session' });
        expect(hook.getCurrent().checkedIds).toEqual(['session:started-session']);
        expect(hook.getCurrent().prepareContent(content)).toEqual(content);
        await hook.unmount();
    });
    it('asks a Crew with one press and takes it back with the next, whoever answers by default', async () => {
        const scope = { serverId: 'crew-home', accountId: 'owner' };
        const address = { kind: 'discussion' as const, discussionId: 'crew-press' };
        const member = (id: string, answerPolicy: string) => ({
            participant: { kind: 'model', participantSlotId: id },
            launch: { kind: 'crew_member', crewId: 'crew', crewRowId: id, display: { name: id, agentIdentity: { pluginId: 'happier.agent.codex', localId: 'codex' } } },
            sessionId: null, answerPolicy, createdAt: 1,
        });
        const roster = DiscussionParticipantsListResponseV1Schema.parse({
            discussionId: address.discussionId, ownerAccountId: 'owner', access: 'owner', grants: [],
            participants: [member('reader', 'reads_only'), member('lead', 'when_addressed'), member('writer', 'when_addressed')],
        });
        const crew = ['model:reader', 'model:lead', 'model:writer'];
        const slot = (participantSlotId: string) => ({ kind: 'model' as const, participantSlotId });
        const label = () => 'Owner';
        const initialProps: Readonly<{ defaultResponder: DiscussionAnswerChoice['defaultResponder']; replyingTo?: string | null }> = { defaultResponder: null };
        const hook = await renderHook(({ defaultResponder, replyingTo }: typeof initialProps) => {
            const [askNobody, setAskNobody] = React.useState(false);
            const answerChoice = React.useMemo(() => ({ defaultResponder, askNobody, setAskNobody }), [askNobody, defaultResponder]);
            const draft = useDiscussionDraft({ scope, address });
            return { draft, askNobody, selection: useDiscussionRecipientSelection({ draft, roster, label, answerChoice, replyingTo }) };
        }, { initialProps });
        const press = () => act(() => hook.getCurrent().selection.toggleCrew?.(crew));
        // Nobody answers by default: the first member that may answer is asked, then nobody again.
        press();
        expect(hook.getCurrent().draft.recipients).toEqual([slot('lead')]);
        expect(hook.getCurrent().selection.checkedIds).toEqual(['model:lead']);
        press();
        expect(hook.getCurrent().draft.recipients).toEqual([]);
        // A member answers by default: pressing leaves it out for this message and brings it back.
        await hook.rerender({ defaultResponder: slot('writer') });
        press();
        expect(hook.getCurrent().askNobody).toBe(true);
        press();
        expect(hook.getCurrent().askNobody).toBe(false);
        expect(hook.getCurrent().draft.recipients).toEqual([]);
        expect(hook.getCurrent().selection.checkedIds).toEqual(['model:writer']);
        // Another member was named instead: taking the Crew back asks nobody, not its default.
        act(() => hook.getCurrent().selection.toggle('model:lead'));
        press();
        expect(hook.getCurrent().draft.recipients).toEqual([]);
        expect(hook.getCurrent().selection.checkedIds?.filter(id => crew.includes(id))).toEqual([]);
        // A reply already says whom it asks.
        await hook.rerender({ defaultResponder: slot('writer'), replyingTo: null });
        expect(hook.getCurrent().selection.toggleCrew).toBeUndefined();
        await hook.unmount();
    });
    it('drops removed recipients before addressing and reports them without erasing persisted intent while the roster loads', async () => {
        const scope = { serverId: 'recipient-home', accountId: 'owner' };
        const address = { kind: 'discussion' as const, discussionId: 'discussion' };
        const label = () => 'Recipient';
        const removed = { kind: 'session' as const, sessionId: 'removed' };
        const kept = { kind: 'account' as const, accountId: 'owner' };
        const roster = DiscussionParticipantsListResponseV1Schema.parse({ discussionId: 'discussion', ownerAccountId: 'owner', access: 'owner', grants: [], participants: [] });
        const hook = await renderHook(({ currentRoster }) => {
            const draft = useDiscussionDraft({ scope, address });
            return { draft, selection: useDiscussionRecipientSelection({ draft, roster: currentRoster, label }) };
        }, { initialProps: { currentRoster: roster as typeof roster | null } });
        act(() => hook.getCurrent().draft.setRecipients([removed, kept]));
        expect(hook.getCurrent().selection.selectedRecipients).toEqual([kept]);
        expect(hook.getCurrent().selection.removedRecipients).toEqual([removed]);
        const plain = { v: 1 as const, parts: [{ t: 'text' as const, text: 'Question' }] };
        expect(hook.getCurrent().selection.prepareContent(plain)).toEqual({ v: 1, parts: [
            { t: 'mention', participant: kept }, { t: 'text', text: ' ' }, ...plain.parts,
        ] });
        await hook.rerender({ currentRoster: null });
        expect(hook.getCurrent().selection.removedRecipients).toEqual([]);
        expect(hook.getCurrent().selection.prepareContent(plain)).toBeNull();
        // An explicit Reply overrides the chip, even while its roster is loading.
        expect(hook.getCurrent().selection.prepareContent(plain, { replyTarget: { kind: 'message', messageId: 'explicit' } })).toEqual(plain);
        expect(hook.getCurrent().draft.recipients).toEqual([removed, kept]);
        await hook.rerender({ currentRoster: roster });
        act(() => hook.getCurrent().selection.toggle('account:owner'));
        expect(hook.getCurrent().draft.recipients).toEqual([]);
        await hook.unmount();
    });
    it('multi-selects admitted concrete identities with equal labels and restores them independently of the current roster', async () => {
        const scope = { serverId: 'recipient-home', accountId: 'owner' };
        const address = { kind: 'discussion' as const, discussionId: 'discussion' };
        const label = () => 'Same label';
        const roster = DiscussionParticipantsListResponseV1Schema.parse({ discussionId: 'discussion', ownerAccountId: 'owner', access: 'owner',
            grants: [{ principal: { kind: 'account', accountId: 'same-id' }, accessLevel: 'edit', createdByAccountId: 'owner', createdAt: 1, display: { name: 'Same label' } }],
            participants: [{ participant: { kind: 'session', sessionId: 'same-id' }, answerPolicy: 'when_addressed', createdAt: 1 },
                ...['bound', 'unbound'].map(slot => ({ participant: { kind: 'model', participantSlotId: slot },
                    sessionId: slot === 'bound' ? 'bound-session' : null, answerPolicy: 'when_addressed', createdAt: 1,
                    launch: { executionTarget: { serverId: scope.serverId, machineId: 'machine' }, directory: { kind: 'path', path: '/workspace' },
                        agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.codex', localId: 'codex' } },
                        configuration: { mode: { value: null, updatedAtMs: 1 }, model: { value: null, updatedAtMs: 1 },
                            permissionIntent: { value: 'read-only', updatedAtMs: 1 }, options: {} } } }))] });
        const hook = await renderHook(({ currentRoster }) => {
            const draft = useDiscussionDraft({ scope, address });
            return { draft, selection: useDiscussionRecipientSelection({ draft, roster: currentRoster, label }) };
        }, { initialProps: { currentRoster: roster as typeof roster | null } });
        expect(hook.getCurrent().selection.targets.map(target => target.id)).toEqual(['account:owner', 'account:same-id', 'session:same-id', 'session:bound-session']);
        act(() => hook.getCurrent().selection.toggle('account:same-id'));
        act(() => hook.getCurrent().selection.toggle('session:same-id'));
        expect(hook.getCurrent().selection.selectedIds).toEqual(['account:same-id', 'session:same-id']);
        expect(hook.getCurrent().draft.recipients).toEqual([{ kind: 'account', accountId: 'same-id' }, { kind: 'session', sessionId: 'same-id' }]);
        const stable = hook.getCurrent().selection;
        await hook.rerender({ currentRoster: roster });
        expect(hook.getCurrent().selection).toBe(stable);
        act(() => hook.getCurrent().draft.setText('Typing does not rebuild recipients'));
        expect(hook.getCurrent().selection).toBe(stable);
        act(() => hook.getCurrent().selection.toggle('session:outsider'));
        expect(hook.getCurrent().selection).toBe(stable);
        await hook.rerender({ currentRoster: null });
        expect(hook.getCurrent().selection.targets).toEqual([]);
        expect(hook.getCurrent().draft.recipients).toHaveLength(2);
        await hook.rerender({ currentRoster: roster });
        act(() => hook.getCurrent().selection.toggle('session:same-id'));
        expect(hook.getCurrent().selection.selectedIds).toEqual(['account:same-id']);
        act(() => hook.getCurrent().selection.clear());
        expect(hook.getCurrent().draft.recipients).toEqual([]);
        await hook.unmount();
    });
    it('ticks Everyone while nobody is named, takes a choice back with it, and offers to invite while no agent is here', async () => {
        const scope = { serverId: 'everyone-home', accountId: 'owner' };
        const address = { kind: 'discussion' as const, discussionId: 'everyone-discussion' };
        const roster = (sessionIds: readonly string[]) => DiscussionParticipantsListResponseV1Schema.parse({
            discussionId: address.discussionId, ownerAccountId: 'owner', access: 'owner',
            grants: [{ principal: { kind: 'account', accountId: 'sam' }, accessLevel: 'edit', createdByAccountId: 'owner', createdAt: 1, display: { name: 'Sam' } }],
            participants: sessionIds.map(sessionId => ({ participant: { kind: 'session', sessionId }, answerPolicy: 'when_addressed', createdAt: 1 })) });
        const label = () => 'Sam';
        let invited = 0;
        const invite = () => { invited += 1; };
        const hook = await renderHook((props: Readonly<{ agents: readonly string[]; mayInvite: boolean }>) => {
            const draft = useDiscussionDraft({ scope, address });
            const current = React.useMemo(() => roster(props.agents), [props.agents]);
            return { draft, selection: useDiscussionRecipientSelection({ draft, roster: current, label, viewerAccountId: 'owner',
                onInviteAgent: props.mayInvite ? invite : undefined }) };
        }, { initialProps: { agents: [] as readonly string[], mayInvite: true } });
        const menu = () => {
            const popover = createRecipientMultiSelectActionChip({ isReadOnly: false, model: hook.getCurrent().selection })!.collapsedOptionsPopover!;
            if (popover.presentation !== 'list' || popover.selection?.kind !== 'multiple') throw new Error('Expected the To list');
            const { selectedIds } = popover.selection;
            const rows = popover.rootStep!.sections.flatMap(section => section.kind === 'static' ? section.options : []);
            return { rows: rows.map(row => row.id), ticked: rows.map(row => row.id).filter(id => selectedIds.has(id)),
                press: (id: string) => act(() => rows.find(row => row.id === id)!.onSelect?.()) };
        };
        expect(menu().rows).toEqual(['everyone', 'account:sam', 'nobody', 'invite-agent']);
        expect(menu().ticked).toEqual(['everyone', 'nobody']);
        menu().press('account:sam');
        // Naming a person doesn't make an agent answer: nobody is here to.
        expect(menu().ticked).toEqual(['account:sam', 'nobody']);
        menu().press('everyone');
        expect(hook.getCurrent().draft.recipients).toEqual([]);
        expect(menu().ticked).toEqual(['everyone', 'nobody']);
        menu().press('invite-agent');
        expect(invited).toBe(1);
        await hook.rerender({ agents: [], mayInvite: false });
        expect(menu().rows).not.toContain('invite-agent');
        await hook.rerender({ agents: ['claude'], mayInvite: true });
        expect(menu().rows).not.toContain('invite-agent');
        await hook.unmount();
    });
    it('shows and leaves out the default before sending, behind a personal choice and a reply', async () => {
        const scope = { serverId: 'responder-home', accountId: 'owner' };
        const address = { kind: 'discussion' as const, discussionId: 'responder-discussion' };
        const session = (sessionId: string, answerPolicy: 'when_addressed' | 'when_mentioned' | 'reads_only' = 'when_addressed') =>
            ({ participant: { kind: 'session' as const, sessionId }, answerPolicy, createdAt: 1 });
        const roster = (...participants: ReturnType<typeof session>[]) => DiscussionParticipantsListResponseV1Schema.parse({
            discussionId: address.discussionId, ownerAccountId: 'owner', access: 'owner', grants: [], participants });
        const label = (participant: { kind: string; sessionId?: string }) => participant.sessionId ?? 'Owner';
        type Props = Readonly<{
            roster: ReturnType<typeof roster> | null;
            replyingTo?: string | null;
            unresolved?: DiscussionAnswerChoice['unresolved'];
            rosterFailed?: boolean;
            archivedSessionIds?: ReadonlySet<string>;
            viewerAccountId?: string;
        }>;
        const initialProps: Props = { roster: roster(session('claude'), session('codex')) };
        const hook = await renderHook((props: Props) => {
            const draft = useDiscussionDraft({ scope, address });
            const [askNobody, setAskNobody] = React.useState(false);
            const answerChoice = React.useMemo(() => ({ defaultResponder: { kind: 'session' as const, sessionId: 'claude' },
                unresolved: props.unresolved, askNobody, setAskNobody }), [askNobody, props.unresolved]);
            return { draft, askNobody, selection: useDiscussionRecipientSelection({ draft, roster: props.roster, label, answerChoice,
                replyingTo: props.replyingTo, rosterFailed: props.rosterFailed, archivedSessionIds: props.archivedSessionIds, viewerAccountId: props.viewerAccountId }) };
        }, { initialProps });
        const plain = { v: 1 as const, parts: [{ t: 'text' as const, text: 'Question' }] };
        const now = () => hook.getCurrent().selection;
        // Inherited: shown as asked, never written into the message by the App.
        expect(now().checkedIds).toEqual(['session:claude']);
        expect(now().summaryDetail).toContain('claude');
        // Asking one agent doesn't narrow who reads it; naming somebody does.
        expect(now().summaryAudience).toBeTruthy();
        expect(now().prepareContent(plain)).toBe(plain);
        // Pressing it leaves it out this once; the Discussion's setting is untouched.
        act(() => now().toggle('session:claude'));
        expect(hook.getCurrent().askNobody).toBe(true);
        expect(now().checkedIds).toEqual(['nobody']);
        // A personal choice ends Nobody and stands before the default.
        act(() => now().toggle('session:codex'));
        expect(hook.getCurrent().askNobody).toBe(false);
        expect(now().checkedIds).toEqual(['session:codex']);
        expect(now().summaryAudience).toBeUndefined();
        expect(now().prepareContent(plain)).toMatchObject({ parts: [{ t: 'mention', participant: { sessionId: 'codex' } }, {}, {}] });
        // Nobody holds back the saved choice for this message and keeps it for the next.
        act(() => now().answers?.onNobody());
        expect(now().prepareContent(plain)).toBe(plain);
        act(() => now().answers?.onNobody());
        expect(now().checkedIds).toEqual(['session:codex']);
        // Reply and text mentions are one choice for the label and the menu.
        await hook.rerender({ roster: roster(session('claude'), session('codex')), replyingTo: 'claude' });
        expect.soft(now().summaryLabel).toContain('claude');
        expect.soft(readDiscussionAddressing(now())).toEqual({ namedLabel: 'claude', agentDecided: true });
        expect.soft(now().checkedIds).toEqual(['session:claude']);
        expect(now().summaryDetail).toBeUndefined();
        await hook.rerender({ roster: roster(session('claude', 'when_mentioned'), session('codex')), replyingTo: 'claude' });
        expect.soft(now().checkedIds).toEqual(['nobody']);
        await hook.rerender({ roster: roster(session('claude'), session('codex')) });
        act(() => now().answers?.onNobody());
        // An archived Agent isn't asked by a reply or as the default, and a reply says so while the roster loads.
        await hook.rerender({ roster: roster(session('claude'), session('codex')), replyingTo: 'claude', archivedSessionIds: new Set(['claude']) });
        expect.soft(now().checkedIds).toEqual(['nobody']);
        await hook.rerender({ roster: null, replyingTo: 'claude' });
        expect.soft(now()).toMatchObject({ checkedIds: [], summaryLabel: t('session.participants.to'), summaryDetail: t('common.loading') });
        await hook.rerender({ roster: null, rosterFailed: true, replyingTo: 'claude' });
        expect.soft(now().summaryDetail).toBe(t('session.collaboration.discussion.controls.answererUnknown'));
        // The viewer never is a choice, with or without a mention in the text.
        await hook.rerender({ roster: roster(session('claude'), session('codex')), viewerAccountId: 'owner' });
        expect.soft(now().targets.map(target => target.id)).not.toContain('account:owner');
        expect.soft(now().withMentions([]).targets.map(target => target.id)).not.toContain('account:owner');
        await hook.rerender({ roster: roster(session('claude'), session('codex')) });
        const token = formatInlineReferenceTokenV1({ label: 'codex', ref: 'session:codex' });
        act(() => hook.getCurrent().draft.setComposer({ text: token, mentions: [
            { kind: 'happier.session', ref: 'session:codex', tokenText: token, start: 0, end: token.length },
        ] }));
        const mentioned = now().withMentions(hook.getCurrent().draft.mentions);
        expect.soft(mentioned.checkedIds).toEqual(['session:codex']);
        expect.soft(mentioned.summaryLabel).toContain('codex');
        expect.soft(readDiscussionAddressing(mentioned)).toEqual({ namedLabel: 'codex', agentDecided: true });
        act(() => hook.getCurrent().draft.setComposer({ text: '', mentions: [] }));
        const passage = { ref: { kind: 'doc' as const, artifactId: 'source', serverId: scope.serverId },
            revision: { headerVersion: 1, bodyVersion: 1 }, range: { start: 0, end: 6 }, quote: 'source' };
        act(() => hook.getCurrent().draft.setPassage(passage));
        expect.soft(now().prepareContent(plain)).toEqual(hook.getCurrent().draft.prepareContent(plain, { recipients: [] }));
        expect.soft(now().prepareContent(plain)).not.toEqual(plain);
        act(() => now().answers?.onNobody());
        // A default that can't answer any more isn't promised.
        act(() => hook.getCurrent().draft.setRecipients([]));
        await hook.rerender({ roster: roster(session('claude', 'reads_only'), session('codex')) });
        expect(now().checkedIds).toEqual(['nobody']);
        // An agent that only reads is listed with that reason; naming only it promises no answer.
        expect(now().targets.find(target => target.id === 'session:claude')).toMatchObject({ disabled: true,
            subtitle: t('session.collaboration.discussion.controls.crewReadsOnly') });
        const names = (...ids: string[]) => now().withMentions(ids.map(id => ({ kind: 'happier.session' as const, ref: `session:${id}`,
            tokenText: formatInlineReferenceTokenV1({ label: id, ref: `session:${id}` }), start: 0, end: 1 })));
        expect(names('claude').summaryDetail).toBe(t('session.collaboration.discussion.controls.nobodyAnswers'));
        expect(names('claude', 'codex').summaryDetail).toBeUndefined();
        act(() => hook.getCurrent().draft.setPassage(null));
        await hook.rerender({ roster: null, unresolved: 'loading' });
        expect(now()).toMatchObject({ checkedIds: [], summaryLabel: t('session.participants.to'), summaryDetail: t('common.loading') });
        expect(now().prepareContent(plain)).toBe(plain);
        await hook.rerender({ roster: roster(session('claude'), session('codex')), unresolved: 'unavailable' });
        expect(now()).toMatchObject({ checkedIds: [], summaryLabel: t('session.participants.to'),
            summaryDetail: t('session.collaboration.discussion.controls.answererUnknown') });
        act(() => now().toggle('session:codex'));
        expect(now()).toMatchObject({ checkedIds: ['session:codex'] });
        expect(now().summaryLabel).toContain('codex');
        await hook.unmount();
    });
});

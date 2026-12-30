import { expect, it, vi } from 'vitest';
import { createProtectedFirstInputHomeHarness } from '@/testkit/backends/protectedFirstInputHome.composed.testkit';
import { resolveParticipantRoutedSend } from '../../../../ui/sources/sync/domains/input/participants/resolveParticipantRoutedSend';
import { withClaudeEngine } from './claude';
import { openSession } from './host';

type Home = Awaited<ReturnType<typeof createProtectedFirstInputHomeHarness>>;
type Fixture = Awaited<ReturnType<Home['createSession']>>;
type Vendor = Parameters<Parameters<typeof withClaudeEngine>[0]>[0]['vendor'];

function withBusyLead(terminal: boolean, run: (fixture: Fixture, vendor: Vendor) => Promise<void>) {
  return withClaudeEngine(async engine => {
    const home = await createProtectedFirstInputHomeHarness();
    try {
      const fixture = await home.createSession('First message', { enqueueViaAccountHttp: true, metadata: { path: engine.cwd, flavor: 'claude' } });
      try {
        const conversation = await openSession(engine, null, undefined, undefined, fixture);
        try {
          await vi.waitFor(() => expect(engine.vendor.prompts.map(prompt => prompt.text)).toEqual(['First message']), { timeout: 5_000 });
          await vi.waitFor(async () => {
            expect((await fixture.client.readSessionTurnsProjection())?.turns.at(-1)).toMatchObject({ status: 'in_progress' });
          }, { timeout: 5_000 });
          await run(fixture, engine.vendor);
        } finally {
          await conversation.dispose();
        }
      } finally {
        await fixture.close();
      }
    } finally {
      await home.close();
    }
  }, terminal);
}

const beta = { kind: 'agent_team_member', teamId: 'team-a', memberId: 'beta@team-a', memberLabel: 'beta' } as const;

async function expectStoredUserText(fixture: Fixture, localId: string, text: string, participant?: object) {
  const stored = await fixture.readTranscript();
  expect(stored.filter(row => row.localId === localId)).toMatchObject([{
    content: { t: 'plain', v: {
      role: 'user', content: { type: 'text', text },
      meta: participant ? { happier: { kind: 'participant_message.v1', payload: { recipient: participant } } } : {},
    } },
  }]);
  const content = stored.find(row => row.localId === localId)?.content;
  if (!participant) expect(content).not.toMatchObject({ v: { meta: { happier: { kind: 'participant_message.v1' } } } });
}

it.each([false, true])('forwards a busy Broadcast and names the idle lead’s teammate (terminal=%s)', terminal =>
  withBusyLead(terminal, async (fixture, vendor) => {
    const broadcastRecipient = { kind: 'agent_team_broadcast', teamId: 'team-a' } as const;
    const broadcast = resolveParticipantRoutedSend({ recipient: broadcastRecipient, text: '/clear\n' + 'Long text. '.repeat(1_200) + 'End.' });
    const broadcastId = await fixture.enqueueOwnerInput(broadcast.text, undefined, broadcast.metaOverrides);
    expect((await fixture.readPending()).find(row => row.localId === broadcastId)).toMatchObject({ status: 'queued' });
    await vendor.finishTurn();
    await vi.waitFor(() => expect(vendor.prompts).toHaveLength(2), { timeout: 5_000 });
    expect(vendor.prompts[1]?.text).toContain('SendMessage');
    expect(vendor.prompts[1]?.text).toMatch(/every teammate/i);
    expect(vendor.prompts[1]?.text).toContain(broadcast.text);
    await vendor.finishTurn();
    await vi.waitFor(async () => {
      expect((await fixture.client.readSessionTurnsProjection())?.turns.at(-1)).toMatchObject({ status: 'completed' });
    }, { timeout: 5_000 });

    const member = resolveParticipantRoutedSend({ recipient: beta, text: '/clear\n~~~\nFor beta only.' });
    const memberId = await fixture.enqueueOwnerInput(member.text, undefined, member.metaOverrides);
    await vi.waitFor(() => expect(vendor.prompts).toHaveLength(3), { timeout: 5_000 });
    expect(vendor.prompts[2]?.text).toContain('SendMessage');
    expect(vendor.prompts[2]?.text).toContain('"beta" (id "beta@team-a")');
    expect(vendor.prompts[2]?.text).toContain(`~~~~\n${member.text}\n~~~~`);
    await vendor.finishTurn();
    await expectStoredUserText(fixture, broadcastId, broadcast.text, broadcastRecipient);
    await expectStoredUserText(fixture, memberId, member.text, beta);
  }), 60_000);

it.each([false, true])('steers a busy Claude lead using ordinary input admission (terminal=%s)', terminal =>
  withBusyLead(terminal, async (fixture, vendor) => {
    const recipient = { kind: 'agent_team_member', teamId: 'team-a', memberId: 'beta@team-a' } as const;
    const app = resolveParticipantRoutedSend({ recipient, text: '/clear\nFor beta during work.', requestedAction: { v: 1, kind: 'steer_now' } });
    const localId = await fixture.enqueueOwnerInput(app.text, undefined, app.metaOverrides, app.requestedAction);
    await vi.waitFor(() => expect(vendor.steers).toHaveLength(1), { timeout: 5_000 });
    expect(vendor.steers[0]).toContain('SendMessage');
    expect(vendor.steers[0]).toContain(recipient.memberId);
    expect(vendor.steers[0]).toContain(`~~~\n${app.text}\n~~~`);
    expect(vendor.prompts).toHaveLength(1);
    expect(vendor.stops).toBe(0);
    await expectStoredUserText(fixture, localId, app.text, recipient);
    await vendor.finishTurn();
  }), 60_000);

it.each([false, true])('keeps waiting teammate and ordinary messages distinct (terminal=%s)', terminal =>
  withBusyLead(terminal, async (fixture, vendor) => {
    const recipient = { kind: 'agent_team_member', teamId: 'team-a', memberId: 'beta@team-a' } as const;
    const team = resolveParticipantRoutedSend({ recipient, text: 'Forward these words only.' });
    const teamId = await fixture.enqueueOwnerInput(team.text, undefined, team.metaOverrides);
    const ordinary = 'Summarize your work for me.';
    const ordinaryId = await fixture.enqueueOwnerInput(ordinary);
    expect(await fixture.readPending()).toEqual(expect.arrayContaining([
      expect.objectContaining({ localId: teamId, status: 'queued' }),
      expect.objectContaining({ localId: ordinaryId, status: 'queued' }),
    ]));
    expect(vendor.prompts).toHaveLength(1);
    expect(vendor.steers).toEqual([]);

    await vendor.finishTurn();
    await vi.waitFor(() => expect(vendor.prompts).toHaveLength(2), { timeout: 5_000 });
    expect(vendor.prompts[1]?.text).toContain('SendMessage');
    expect(vendor.prompts[1]?.text).toContain(`~~~\n${team.text}\n~~~`);
    expect(vendor.prompts[1]?.text).not.toContain(ordinary);
    await vendor.finishTurn();
    await vi.waitFor(() => expect(vendor.prompts[2]?.text).toBe(ordinary), { timeout: 5_000 });
    await expectStoredUserText(fixture, teamId, team.text, recipient);
    await expectStoredUserText(fixture, ordinaryId, ordinary);
    await vendor.finishTurn();
  }), 60_000);

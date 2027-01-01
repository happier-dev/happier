// @vitest-environment jsdom
import * as React from 'react';
import { act } from 'react';
import { createPluginUiTestkit, createSurfaceContextFixture } from '@happier-dev/plugin-sdk/testing';
import type { PluginUiTestkit } from '@happier-dev/plugin-sdk/testing';
import type { RenderContext, SessionStateV1 } from '@happier-dev/plugin-sdk/ui';
import { defineUiSurface, Text } from '@happier-dev/plugin-ui';
import { createPluginUiRnwSemanticSurfaceAdapter } from '@happier-dev/plugin-ui/testing';
import type { TriageLinkedSessionProjectionV1 } from '@happier-dev/triage-protocol/v1';
import { afterEach, describe, expect, it } from 'vitest';

import { TriageDetailWholeBody } from './sessionPanel.js';

/**
 * The Triage entry's live Session (plan 05 §4.6). The host's real Session view is app composition,
 * so the semantic testkit's session stand-ins are the boundary: a group named "Session <id>" is
 * exactly the Session the host was asked to present.
 */

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const LINKED: readonly TriageLinkedSessionProjectionV1[] = Object.freeze([
  { sessionId: 'session-linked', displayTitle: 'Route repair' },
  { sessionId: 'session-other', displayTitle: 'Parser cleanup' },
]);

const calls: Array<Readonly<{ action: string; input: unknown }>> = [];
const mounted: PluginUiTestkit[] = [];
let openFails = false;
const ENTRY = { source: { pluginId: 'acme.tracker', localId: 'issues' }, kindId: 'issue', collisionScope: 'repo', entryId: '540' };

/** The host's canonical Session projection; `agent` is present only when the host admits it. */
function liveState(sessionId: string, agent?: SessionStateV1['agent']): SessionStateV1 {
  return {
    sessionId,
    title: LINKED.find((session) => session.sessionId === sessionId)?.displayTitle,
    lifecycle: 'active',
    runtime: 'waiting',
    operational: 'ready',
    workStatus: { state: 'ready', bucket: 'idle', tone: 'neutral', attentionType: null, word: 'Ready' },
    pendingPermissions: [],
    ...(agent === undefined ? {} : { agent }),
  } as SessionStateV1;
}

async function mountBody(
  sessions: readonly TriageLinkedSessionProjectionV1[],
  readSession: (sessionId: string) => SessionStateV1 | null = (sessionId) => liveState(sessionId),
  onUnlinked: () => Promise<void> = async () => {},
  sourceInstanceId?: string,
) {
  calls.length = 0;
  openFails = false;
  const surface = defineUiSurface(function EntryBody(_context: RenderContext): React.ReactElement {
    const [selectedSessionId, setSelectedSessionId] = React.useState<string | null>(null);
    return (
      <TriageDetailWholeBody sessions={sessions} entryRef={ENTRY} onUnlinked={onUnlinked}
        sourceInstanceId={sourceInstanceId}
        selectedSessionId={selectedSessionId} onSelectSession={setSelectedSessionId}>
        <Text value="The source's own detail" />
      </TriageDetailWholeBody>
    );
  });
  const fixture = await createPluginUiTestkit({
    identity: { instanceId: 'fixture-instance-session', mountNonce: 'fixture-mount-session' },
    authorPlugin: { id: 'happier.triage', version: '0.0.0' },
    surface,
    surfaceContext: createSurfaceContextFixture(),
    adapter: createPluginUiRnwSemanticSurfaceAdapter({ sessions: true, overlays: true }),
    handlers: {
      executeAction: async ({ action, input }) => {
        calls.push({ action: String(action), input });
        if (openFails) throw new Error('open failed');
        if (action === 'sessions/unlink-entry-v1') {
          if (sourceInstanceId !== undefined && (input as { sourceInstanceId?: string }).sourceInstanceId !== sourceInstanceId) throw new Error('sessionLinksSourceInstanceRequired');
          return { v: 1, status: 'unlinked' };
        }
        return {};
      },
      readSession: ({ sessionId }: { sessionId: string }) => readSession(sessionId),
    },
  });
  mounted.push(fixture);
  return fixture;
}

afterEach(async () => {
  for (const fixture of mounted.splice(0)) await fixture.dispose();
});

describe('Triage entry Session tab', () => {
  it('unlinks the selected source-owned relationship from the entry Session panel', async () => {
    let refreshes = 0;
    const body = await mountBody([LINKED[0]!], liveState, async () => { refreshes += 1; }, '11111111-1111-4111-8111-111111111111');
    await act(async () => { await body.press(await body.getByRole('tab', { name: 'Session' })); });
    await act(async () => { await body.press(await body.getByRole('button', { name: 'Unlink' })); });
    expect(refreshes).toBe(1);
    await expect(body.queryByText('This link could not be removed.')).resolves.toBeUndefined();
  });
  it('says why a Session that is gone or not shared cannot be shown, and offers nothing to open', async () => {
    const body = await mountBody([LINKED[0]!], () => null);
    await act(async () => { await body.press(await body.getByRole('tab', { name: 'Session' })); });
    await expect(body.getByText('It may have been deleted, or it isn’t shared with you.')).resolves.toBeDefined();
    await expect(body.queryByRole('group', { name: 'Session session-linked' })).resolves.toBeUndefined();
    await expect(body.queryByRole('button', { name: 'Open session' })).resolves.toBeUndefined();
    // Its link can still be taken off the entry, but not by somebody who may only look.
    await expect(body.getByRole('button', { name: 'Unlink' })).resolves.toBeDefined();
    const viewer = await createPluginUiTestkit({
      identity: { instanceId: 'fixture-instance-viewer', mountNonce: 'fixture-mount-viewer' },
      authorPlugin: { id: 'happier.triage', version: '0.0.0' },
      surface: defineUiSurface(() => <TriageDetailWholeBody sessions={[LINKED[0]!]} entryRef={ENTRY} onUnlinked={async () => {}} canUnlink={false}>
        <Text value="The source's own detail" />
      </TriageDetailWholeBody>),
      surfaceContext: createSurfaceContextFixture(),
      adapter: createPluginUiRnwSemanticSurfaceAdapter({ sessions: true, overlays: true }),
      handlers: { readSession: () => null },
    });
    mounted.push(viewer);
    await act(async () => { await viewer.press(await viewer.getByRole('tab', { name: 'Session' })); });
    await expect(viewer.getByText('It may have been deleted, or it isn’t shared with you.')).resolves.toBeDefined();
    await expect(viewer.queryByRole('button', { name: 'Unlink' })).resolves.toBeUndefined();
  });
  it('never names an unreadable link "Untitled session", and says so only for a Session the host reads as untitled', async () => {
    // Unknown is not untitled: a Session the host cannot (yet) read is "Linked session", never a persisted label or raw id.
    const body = await mountBody([LINKED[0]!], () => null);
    await act(async () => { await body.press(await body.getByRole('tab', { name: 'Session' })); });
    await act(async () => { await new Promise((resolve) => { setTimeout(resolve, 0); }); });
    await expect(body.getByText('Linked session')).resolves.toBeDefined();
    await expect(body.queryByText('Untitled session')).resolves.toBeUndefined();
    await expect(body.queryByText('Route repair')).resolves.toBeUndefined();
    const untitled = await mountBody([LINKED[0]!], (sessionId) => { const { title: _title, ...state } = liveState(sessionId); return state as SessionStateV1; });
    await act(async () => { await untitled.press(await untitled.getByRole('tab', { name: 'Session' })); });
    await act(async () => { await new Promise((resolve) => { setTimeout(resolve, 0); }); });
    await expect(untitled.getByText('Untitled session')).resolves.toBeDefined();
    const picker = await mountBody(LINKED, (sessionId) => sessionId === 'session-linked'
      ? { ...liveState(sessionId), title: 'Current investigation' } : null);
    await act(async () => { await picker.press(await picker.getByRole('tab', { name: 'Session' })); });
    await act(async () => { await picker.press(await picker.getByRole('button', { name: 'Linked session: Current investigation' })); });
    await expect(picker.getByRole('menuitemradio', { name: 'Linked session' })).resolves.toBeDefined();
    await expect(picker.queryByRole('menuitemradio', { name: 'Parser cleanup' })).resolves.toBeUndefined();
  });
  it('distinguishes Account-only links with current host Session titles and unlinks the chosen pair', async () => {
    const body = await mountBody(LINKED.map(({ sessionId }) => ({ sessionId })), (sessionId) => ({
      ...liveState(sessionId),
      title: sessionId === 'session-linked' ? 'Route repair' : 'Parser cleanup',
    }));
    await act(async () => { await body.press(await body.getByRole('tab', { name: 'Session' })); });
    await act(async () => { await body.press(await body.getByRole('button', { name: 'Linked session: Route repair' })); });
    await act(async () => { await body.press(await body.getByRole('menuitemradio', { name: 'Parser cleanup' })); });
    await expect(body.getByRole('group', { name: 'Session session-other' })).resolves.toBeDefined();
    await act(async () => { await body.press(await body.getByRole('button', { name: 'Unlink' })); });
    expect(calls).toEqual([{ action: 'sessions/unlink-entry-v1', input: { v: 1, sessionId: 'session-other', entryRef: ENTRY } }]);
  });
  it('lets the entry unlink the selected relationship even without a readable Session', async () => {
    let refreshes = 0;
    const body = await mountBody([LINKED[0]!], () => null, async () => { refreshes += 1; });
    await act(async () => { await body.press(await body.getByRole('tab', { name: 'Session' })); });
    await act(async () => { await body.press(await body.getByRole('button', { name: 'Unlink' })); });
    expect(calls).toEqual([{ action: 'sessions/unlink-entry-v1', input: { v: 1, sessionId: 'session-linked', entryRef: ENTRY } }]);
    expect(refreshes).toBe(1);
  });
  it('shows an inline Open failure and lets the user retry the same Session', async () => {
    const body = await mountBody(LINKED);
    await act(async () => { await body.press(await body.getByRole('tab', { name: 'Session' })); });
    openFails = true;
    await act(async () => { await body.press(await body.getByRole('button', { name: 'Open session' })); });
    await expect(body.getByText('This Session could not be opened.')).resolves.toBeDefined();
    openFails = false;
    await act(async () => { await body.press(await body.getByRole('button', { name: 'Open session' })); });
    await expect(body.queryByText('This Session could not be opened.')).resolves.toBeUndefined();
    expect(calls).toEqual([
      { action: 'session.open', input: { sessionId: 'session-linked' } },
      { action: 'session.open', input: { sessionId: 'session-linked' } },
    ]);
  });
  it('retains the relationship after a refused unlink and lets the reader retry', async () => {
    let refreshes = 0;
    const body = await mountBody([LINKED[0]!], () => null, async () => { refreshes += 1; });
    await act(async () => { await body.press(await body.getByRole('tab', { name: 'Session' })); });
    openFails = true;
    await act(async () => { await body.press(await body.getByRole('button', { name: 'Unlink' })); });
    await expect(body.getByText('This link could not be removed.')).resolves.toBeDefined();
    expect(refreshes).toBe(0);
    openFails = false;
    await act(async () => { await body.press(await body.getByRole('button', { name: 'Unlink' })); });
    await expect(body.queryByText('This link could not be removed.')).resolves.toBeUndefined();
    expect(refreshes).toBe(1);
  });
  it('presents the first linked Session live, follows the selection and still opens it in full', async () => {
    const body = await mountBody(LINKED);
    await expect(body.getByText("The source's own detail")).resolves.toBeDefined();

    await act(async () => {
      await body.press(await body.getByRole('tab', { name: 'Session' }));
    });
    await expect(body.getByRole('group', { name: 'Session session-linked' })).resolves.toBeDefined();

    await act(async () => {
      await body.press(await body.getByRole('button', { name: 'Linked session: Route repair' }));
    });
    await act(async () => {
      await body.press(await body.getByRole('menuitemradio', { name: 'Parser cleanup' }));
    });
    await expect(body.getByRole('group', { name: 'Session session-other' })).resolves.toBeDefined();
    await expect(body.queryByRole('group', { name: 'Session session-linked' })).resolves.toBeUndefined();

    await act(async () => {
      await body.press(await body.getByRole('tab', { name: 'Overview' }));
    });
    await expect(body.queryByRole('group', { name: 'Session session-other' })).resolves.toBeUndefined();
    expect(document.querySelector('[role="group"][aria-label="Session session-other"]')).toBeNull();
    await act(async () => {
      await body.press(await body.getByRole('tab', { name: 'Session' }));
    });
    // The detail owner preserves the linked-session selection while the live controller is recreated.
    await expect(body.getByRole('group', { name: 'Session session-other' })).resolves.toBeDefined();

    await act(async () => {
      await body.press(await body.getByRole('button', { name: 'Open session' }));
    });
    expect(calls).toEqual([{ action: 'session.open', input: { sessionId: 'session-other' } }]);
  });

  it('marks the toolbar title with the linked Agent only when the host admits that identity', async () => {
    // The testkit host carries no brand bytes or names, so a BrandMark draws its neutral monogram
    // ("P" for the unnamed plugin): its presence is the mark's presence.
    const single = [LINKED[0]!];
    const anonymous = await mountBody(single, (sessionId) => liveState(sessionId));
    await act(async () => { await anonymous.press(await anonymous.getByRole('tab', { name: 'Session' })); });
    await expect(anonymous.getByText('Route repair')).resolves.toBeDefined();
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 50)); });
    await expect(anonymous.queryByText('P')).resolves.toBeUndefined();

    const admitted = await mountBody(single, (sessionId) => liveState(sessionId, {
      agentId: 'codex', displayName: 'Codex', brand: { pluginId: 'happier.agent.codex' },
    } as SessionStateV1['agent']));
    await act(async () => { await admitted.press(await admitted.getByRole('tab', { name: 'Session' })); });
    await expect(admitted.getByText('Route repair')).resolves.toBeDefined();
    await expect.poll(async () => (await admitted.queryByText('P')) !== undefined).toBe(true);
  });

  it('keeps the source detail exactly as it was when the entry has no linked Session', async () => {
    const body = await mountBody([]);
    await expect(body.getByText("The source's own detail")).resolves.toBeDefined();
    await expect(body.queryByRole('tab', { name: 'Session' })).resolves.toBeUndefined();
    await expect(body.queryByRole('tab', { name: 'Overview' })).resolves.toBeUndefined();
  });
});

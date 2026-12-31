// @vitest-environment jsdom
import * as React from 'react';
import { act } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { PluginError } from '@happier-dev/plugin-sdk';
import { createPluginUiTestkit, createSurfaceContextFixture, type PluginUiTestkit } from '@happier-dev/plugin-sdk/testing';
import { buildAgentTargetKeyV2 } from '@happier-dev/plugin-sdk/agents';
import { defineUiSurface, usePluginHostApi } from '@happier-dev/plugin-ui';
import { createPluginUiRnwSemanticSurfaceAdapter } from '@happier-dev/plugin-ui/testing';
import { TRIAGE_READ_SOURCE_SESSION_LINKS_ACTION_LOCAL_ID_V1, TriagePullRequestStatusV1Schema } from '@happier-dev/triage-protocol/v1';
import type { TriageDetailPrimaryWriteV1 } from '@happier-dev/triage-sources/ui';

import { TESTKIT_SOURCE_INSTANCE_ID, testkitEntryRef } from '../../corpus/testkit/observations.test-support.js';
import { createTriageEntrySessionStartController } from '../../sessions/entrySessionStartController.js';
import { operationOffers } from '../../sessions/testkit/sessionPullRequestOperations.test-support.js';
import { TRIAGE_DEFAULT_ACTIONS_V1 } from '../../settings/actions.js';
import { TriageEntryActionControls } from './entryActionControls.js';
import { TriageFailedCheckFixProvider, useTriageFailedCheckFixOwner } from './useFailedCheckFix.js';

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const entryRef = testkitEntryRef({ kindId: 'pull-request' });
const sourceInstanceId = TESTKIT_SOURCE_INSTANCE_ID;
const maker = { kind: 'agent', identity: { pluginId: 'happier.test-backend', localId: 'maker' } } as const;
const failure = {
  repository: 'github:42', pullRequestNumber: 23, head: 'failed-head',
  checks: [{ id: 'check-1', name: 'Browser tests', excerpt: 'Expected one item' }],
};
const actions = TRIAGE_DEFAULT_ACTIONS_V1.filter((action) => action.target.kind !== 'reviewStart');
let fixture: PluginUiTestkit | undefined;
afterEach(async () => { await fixture?.dispose(); fixture = undefined; });

function redWrite(execute: () => Promise<void>): TriageDetailPrimaryWriteV1 {
  return {
    id: 'merge', title: 'Merge', disabledReason: null, pending: false, execute, failedChecks: failure,
    readiness: { label: 'Blocked', enabled: false, reason: null }, unmetRequirements: [], alternatives: [],
    nativeStatus: { kind: 'current', checkedAtMs: 2_000, value: TriagePullRequestStatusV1Schema.parse({
      kind: 'status', observedAtMs: 1_000, branch: { head: 'topic', base: 'main', headRevision: 'a'.repeat(40) },
      checks: { state: 'complete', passed: 5, failed: 1, pending: 0, total: 6, incomplete: false,
        rows: [{ id: 'check-1', name: 'Browser tests', state: 'failed', required: true }] },
      review: { decision: null, reviewers: [], incomplete: false },
      merge: { state: 'blocked', blocker: null, conflicts: false },
      facts: [], operations: { ...operationOffers, readiness: 'blocked' },
    }) },
  };
}

async function mount({ compact = false, linked = ['maker'], working = false, choice = null, startDisabledReason,
  reply = { status: 'accepted', localId: 'message' }, tasksUnread = false }: {
  compact?: boolean; linked?: readonly string[]; working?: boolean; choice?: string | null; startDisabledReason?: string;
  reply?: unknown | readonly unknown[]; tasksUnread?: boolean;
} = {}) {
  const replies = Array.isArray(reply) ? [...reply] : [reply];
  const send = vi.fn(async () => {
    const next = replies.length > 1 ? replies.shift() : replies[0];
    if (next instanceof Error) throw next;
    return next;
  });
  const merge = vi.fn(async () => {});
  const openChoice = vi.fn(async (_seed: string) => choice);
  const write = redWrite(merge);
  const onAction = vi.fn(() => null);
  let setRed!: (red: boolean) => void;
  const surface = defineUiSurface(() => {
    const [red, show] = React.useState(true);
    setRed = show;
    const host = usePluginHostApi();
    const owner = React.useMemo(() => createTriageEntrySessionStartController(host), [host]);
    React.useEffect(() => () => owner.dispose(), [owner]);
    const control = useTriageFailedCheckFixOwner(red ? { failure, entryRef, sourceInstanceId, action: { profileId: null },
      resolveAndStart: owner.getSnapshot().resolveAndStart, resolveChoice: openChoice,
      ...(tasksUnread ? { pullRequestUrl: 'https://github.com/owner/repo/pull/23' } : {}) } : null);
    const { failedChecks: _failed, ...green } = write;
    return <TriageFailedCheckFixProvider value={control}><TriageEntryActionControls
      target={{ kind: 'entry', sectionId: 'open', entryRef, sourceInstanceId }} actions={actions}
      workflowSubject="pullRequest" viewerIsAuthor reviewPreparation="ready" onAction={onAction}
      sourceWrite={red ? write : green} sourceLabel="GitHub" compact={compact}
      {...(startDisabledReason === undefined ? {} : { startDisabledReason })} /></TriageFailedCheckFixProvider>;
  });
  fixture = await createPluginUiTestkit({
    identity: { instanceId: 'check-fix-lead', mountNonce: 'check-fix-lead' },
    authorPlugin: { id: 'happier.triage', version: '0.0.0' }, surface,
    surfaceContext: createSurfaceContextFixture({ accountScope: { serverId: 'home', accountId: 'reader' },
      preferredAgent: { targetKey: 'backend:configured', label: 'Configured Agent' } }),
    adapter: createPluginUiRnwSemanticSurfaceAdapter({ overlays: true }),
    handlers: { async executeAction({ action }) {
      if (action === TRIAGE_READ_SOURCE_SESSION_LINKS_ACTION_LOCAL_ID_V1) {
        return { kind: 'complete', links: linked.map((sessionId) => ({
          entryRef, sourceInstanceId, sessionId, linkedAtMs: 1, displayPath: 'owner/repo#23',
        })), lanes: [{ source: entryRef.source, sourceInstanceId, displayLabel: 'GitHub',
          kindIds: [entryRef.kindId], health: { kind: 'complete' } }] } as never;
      }
      if (action === 'tasks.internal.list' && tasksUnread) return { kind: 'approval_request_created', artifactId: 'approval-1' } as never;
      if (action === 'session.status.get') {
        return { ok: true, session: { id: linked[0], createdAt: 1, updatedAt: 2, active: true, activeAt: 2, encryption: null },
          agentTarget: maker, ...(working ? { awareness: { v: 1, sessionId: linked[0], lifecycle: 'active', runtime: 'working',
            freshness: 'live', operational: { primary: 'working', reasons: ['working'] }, encryption: 'plain', availability: 'complete' } } : {}) } as never;
      }
      if (action === 'agents.backends.list') {
        return { items: [{ targetKey: buildAgentTargetKeyV2(maker), enabled: true, label: 'Claude', agentTarget: maker }] } as never;
      }
      if (action === 'session.message.send') return await send() as never;
      throw new Error(`Unexpected Action ${String(action)}`);
    } },
  });
  return { page: fixture, send, merge, openChoice, onAction, setRed: (red: boolean) => act(async () => { setRed(red); }) };
}

const pressFix = async (page: PluginUiTestkit, name = 'Fix with Claude') => {
  const button = await page.findByRole('button', { name });
  await act(async () => { await page.press(button); });
};

const said = (page: PluginUiTestkit, sentence: string) => vi.waitFor(() => page.getByText(sentence));

describe('Fix while a required check of a pull request is red', () => {
  it('leads the page with the Agent that made the change, holds Merge, and says what is left', async () => {
    const { page, merge, send } = await mount();
    await page.findByRole('button', { name: 'Fix with Claude' });
    expect((await page.getByRole('button', { name: 'Merge' })).state?.disabled).toBe(true);
    await expect(page.queryByRole('button', { name: 'Fix' })).resolves.toBeUndefined();
    await pressFix(page);
    expect(send).toHaveBeenCalledOnce();
    await said(page, 'Claude fixes what failed. The checks run again after that.');
    // It was handed over: nothing asks for it a second time.
    await expect(page.queryByRole('button', { name: 'Fix with Claude' })).resolves.toBeUndefined();
    await expect(page.queryByRole('button', { name: 'Merge' })).resolves.toBeUndefined();
    expect(merge).not.toHaveBeenCalled();
  });

  it('offers the same step from the open merge readiness', async () => {
    const { page, send } = await mount();
    await page.findByRole('button', { name: 'Fix with Claude' });
    await act(async () => { await page.press(await page.getByRole('button', { name: 'Merge readiness: 1 check failed' })); });
    await page.getByText('1 thing before you can merge');
    expect([...document.querySelectorAll('[role="button"]')].filter((node) => node.textContent === 'Fix with Claude')).toHaveLength(2);
    // Pressed there it closes what it stands in, so the page can say what became of it.
    await act(async () => { [...document.querySelectorAll<HTMLElement>('[role="button"]')].filter((node) => node.textContent === 'Fix with Claude').at(-1)!.click(); });
    await said(page, 'Claude fixes what failed. The checks run again after that.');
    expect(send).toHaveBeenCalledOnce();
    await expect(page.queryByText('1 thing before you can merge')).resolves.toBeUndefined();
  });

  it('gives Merge back once the check is green', async () => {
    const { page, setRed } = await mount();
    await page.findByRole('button', { name: 'Fix with Claude' });
    await setRed(false);
    expect((await page.getByRole('button', { name: 'Merge' })).state?.disabled).not.toBe(true);
    await expect(page.queryByRole('button', { name: 'Fix with Claude' })).resolves.toBeUndefined();
  });

  it('leads the phone band, and Merge waits in the menu without a way to press it', async () => {
    const { page, merge } = await mount({ compact: true });
    await page.findByRole('button', { name: 'Fix with Claude' });
    await act(async () => { await page.press(await page.getByRole('button', { name: 'More actions' })); });
    expect((await page.getByRole('menuitem', { name: 'Merge' })).state?.disabled).toBe(true);
    await page.getByRole('menuitem', { name: 'Fix with another Agent…' });
    expect(merge).not.toHaveBeenCalled();
  });

  it('lets the person choose somebody else, with what failed, instead of the plain Fix', async () => {
    const { page, openChoice, send, onAction } = await mount();
    await page.findByRole('button', { name: 'Fix with Claude' });
    await act(async () => { await page.press(await page.getByRole('button', { name: 'More actions' })); });
    await expect(page.queryByRole('menuitem', { name: 'Fix' })).resolves.toBeUndefined();
    await act(async () => { await page.press(await page.getByRole('menuitem', { name: 'Fix with another Agent…' })); });
    expect(openChoice).toHaveBeenCalledExactlyOnceWith(expect.stringContaining('Browser tests'), expect.any(AbortSignal));
    expect(send).not.toHaveBeenCalled();
    expect(onAction).not.toHaveBeenCalled();
    await page.findByRole('button', { name: 'Fix with Claude' });
  });

  it.each([
    ['the Agent is at work', { working: true }, 'Claude fixes what failed after what it is doing now.', false],
    ['the reply was lost', { reply: { status: 'outcomeUnknown', localId: 'm', code: 'receipt_unavailable' } },
      'It isn’t known whether Claude got it. Trying again never sends it twice.', true],
  ] as const)('says it plainly when %s', async (_case, given, sentence, again) => {
    const { page, send } = await mount(given);
    await pressFix(page);
    await said(page, sentence);
    expect(document.body.textContent).not.toMatch(/receipt_unavailable|session_input|outcome_unknown|rejected/);
    if (!again) { await expect(page.queryByRole('button', { name: 'Retry' })).resolves.toBeUndefined(); return; }
    await pressFix(page, 'Retry');
    expect(send).toHaveBeenCalledTimes(2);
  });

  it.each([
    ['its Session is archived', { reply: { status: 'rejected', code: 'session_input_archived' } }, 'Fix with Claude',
      'The Session behind this is archived. Choose who fixes it.'],
    ['its computer is not shared', { reply: new PluginError({ code: 'session_machine_not_shared', message: 'Not shared' }) }, 'Fix with Claude',
      'The computer behind this isn’t shared with you. Choose who fixes it.'],
    ['the refusal has no words of its own', { reply: { status: 'rejected', code: 'session_input_body_too_large' } }, 'Fix with Claude',
      'Choose who fixes it.'],
    ['the Tasks can’t be read', { tasksUnread: true }, 'Fix with Configured Agent',
      'Couldn’t find out who made this change. Choose who fixes it.'],
  ])('opens the choice and says why when %s', async (_case, given, name, sentence) => {
    const { page, openChoice } = await mount(given);
    await pressFix(page, name);
    await said(page, sentence);
    expect(openChoice).toHaveBeenCalledOnce();
    expect(document.body.textContent).not.toMatch(/session_|maker_unread/);
  });

  it('says why a retry was refused after a lost reply, and asks nobody else', async () => {
    const { page, openChoice } = await mount({ reply: [
      { status: 'outcomeUnknown', localId: 'm', code: 'receipt_unavailable' },
      { status: 'rejected', code: 'session_input_target_unavailable' },
    ] });
    await pressFix(page);
    await pressFix(page, 'Retry');
    await said(page, 'The Session behind this can’t be reached. An earlier try may have arrived, so nobody else was asked.');
    expect(openChoice).not.toHaveBeenCalled();
  });

  it.each([
    ['missing', undefined, 'No Fix action is turned on for pull requests.'],
    ['Starts are paused for this Task.', 'Starts are paused for this Task.', 'Starts are paused for this Task.'],
    ['spawn_unreachable', undefined, 'The choice of who fixes it couldn’t open. Try again.'],
  ])('says why nobody can be chosen (%s)', async (choice, startDisabledReason, sentence) => {
    const { page } = await mount({ linked: [], choice, ...(startDisabledReason === undefined ? {} : { startDisabledReason }) });
    await pressFix(page, 'Fix with Configured Agent');
    await said(page, sentence);
    expect(document.body.textContent).not.toContain('spawn_unreachable');
  });
});

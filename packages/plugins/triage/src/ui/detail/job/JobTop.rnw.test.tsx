// @vitest-environment jsdom
import * as React from 'react';
import { act } from 'react';
import { createPluginUiTestkit, createSurfaceContextFixture, type PluginUiTestkit } from '@happier-dev/plugin-sdk/testing';
import { defineUiSurface } from '@happier-dev/plugin-ui';
import type { SessionQuestionProps } from '@happier-dev/plugin-ui/components';
import { createPluginUiRnwSemanticSurfaceAdapter } from '@happier-dev/plugin-ui/testing';
import { afterEach, expect, it } from 'vitest';
import { PluginUiPresentationHostProviderInternal, useOptionalPluginUiPresentationHost } from '../../../../../../plugin-ui/src/presentationHost/context.js';
import { internalTaskRef, type TaskList } from '../../../internalTasks/source.js';
import { TriageJobTop } from './JobTop.js';
import { buildTriageJob, type TriageJobPiece } from './jobModel.js';
import { useTriageJobWords } from './jobWords.js';

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let fixture: PluginUiTestkit;
afterEach(async () => { await act(async () => { await fixture?.dispose(); }); });

const task = { state: 'unstarted', done: false, createdAt: 1, updatedAt: 1, version: 1, parentId: 'job' } as const;
const list: TaskList = {
  status: 'ok', scope: { accountId: 'owner', serverId: 'server-a' },
  todos: [
    { state: 'unstarted', done: false, createdAt: 1, updatedAt: 1, version: 1, id: 'job', title: 'Build', group: true },
    { ...task, id: 'texts', title: 'Agree on the texts' },
    { ...task, id: 'cart', title: 'Build the cart' },
    { ...task, id: 'checkout', title: 'Add checkout', blockedBy: [internalTaskRef('cart', 'owner', 'owner')] },
    { ...task, id: 'gift', title: 'Use a gift card' },
  ],
  undoneOrder: [], completedOrder: [],
};

/** Stands in for the App, which knows which of these Sessions waits for an answer. */
function QuestionHost(props: React.PropsWithChildren<{ answerable: string; onCandidates?: (sessionIds: string[]) => void }>) {
  const host = useOptionalPluginUiPresentationHost()!;
  return <PluginUiPresentationHostProviderInternal host={{ ...host, renderSessionQuestion: ({ candidates }: SessionQuestionProps) => {
    props.onCandidates?.(candidates.map(candidate => candidate.sessionId));
    return candidates.find(candidate => candidate.sessionId === props.answerable)?.detail ?? null;
  } }}>
    {props.children}
  </PluginUiPresentationHostProviderInternal>;
}

async function show(sessions: Readonly<Record<string, string>>, answerable: string,
  options: Readonly<{ tasks?: TaskList; phase?: boolean; onCandidates?: (sessionIds: string[]) => void }> = {}) {
  const built = buildTriageJob(options.tasks ?? list, internalTaskRef('job', 'owner', 'owner'))!;
  const pieces = built.pieces.map(piece => piece.title in sessions
    ? { ...piece, group: 'needs_you' as const } : piece);
  const model = { ...built, pieces };
  const session = (piece: TriageJobPiece) => sessions[piece.title];
  await act(async () => { fixture = await createPluginUiTestkit({
    identity: { instanceId: 'job-top', mountNonce: 'job-top' },
    authorPlugin: { id: 'happier.triage', version: '0.0.0' },
    surface: defineUiSurface(function Surface() {
      const words = useTriageJobWords(model);
      return <QuestionHost answerable={answerable} onCandidates={options.onCandidates}>
        <TriageJobTop model={model} words={words} start={null} questionSessionId={session} around={options.phase === true ? model : null}
          onOpen={() => undefined} onSeeCanStart={() => undefined} renderWho={() => null} />
      </QuestionHost>;
    }),
    surfaceContext: createSurfaceContextFixture(),
    adapter: createPluginUiRnwSemanticSurfaceAdapter({ overlays: true }), handlers: {},
  }); });
  // The picture names its squares for a screen reader; only the words beside the question count here.
  return [...document.querySelectorAll<HTMLElement>('[role="button"]')].map(row => row.textContent ?? '').join('\n');
}

/** Whose question the top asks the App for, first one first. */
async function candidates(sessions: Readonly<Record<string, string>>, tasks: TaskList, phase = false) {
  let asked: string[] = [];
  await show(sessions, 'nobody', { tasks, phase, onCandidates: ids => { asked = ids; } });
  return asked;
}

it('names the Task whose agent asks, also in a short job', async () => {
  expect(await show({ 'Agree on the texts': 'session-texts', 'Build the cart': 'session-cart' }, 'session-texts'))
    .toContain('Agree on the texts');
});

it('names the Task that holds the most up when one Session works on several', async () => {
  const shown = await show({ 'Agree on the texts': 'one-session', 'Build the cart': 'one-session' }, 'one-session');
  expect(shown).toContain('Build the cart');
  expect(shown).not.toContain('Agree on the texts');
});

it('asks what the Session that planned the job wants to know, after the agents at work', async () => {
  const planned: TaskList = { ...list, todos: list.todos.map(row => row.id === 'job' ? { ...row, savedLeadSessionId: 'session-lead' } : row) };
  expect(await candidates({}, planned)).toEqual(['session-lead']);
  expect(await candidates({ 'Agree on the texts': 'session-texts' }, planned)).toEqual(['session-texts', 'session-lead']);
});

it('leaves that question to the job when only a phase is open', async () => {
  const planned: TaskList = { ...list, todos: list.todos.map(row => row.id === 'job' ? { ...row, savedLeadSessionId: 'session-lead' } : row) };
  expect(await candidates({ 'Agree on the texts': 'session-texts' }, planned, true)).toEqual(['session-texts']);
});

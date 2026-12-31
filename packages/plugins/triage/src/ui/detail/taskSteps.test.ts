import { expect, it } from 'vitest';

import { readInternalTaskDetailDataV1 } from '../../internalTasks/detailData.js';
import { formatDiscussionTaskBody } from './formatDiscussionTaskBody.js';
import { readTaskSteps } from './taskSteps.js';

const you = { kind: 'you' };
const name = (value: string) => ({ kind: 'name', name: value });
const people = new Map([['owner', 'Mara'], ['guest', 'Pat']]);
const agents = new Map([['previous', 'Codex'], ['current', 'Claude']]);
const loaded = { personName: (id: string) => people.get(id), agentName: (id: string) => agents.get(id) };
const retained = {
  ask: { by: 'owner', to: 'guest', at: 20, answer: 'taken', answeredAt: 30 },
  claim: { attemptBinding: { sessionId: 'current' }, claimedAt: 50 },
  earlierResult: { by: { sessionId: 'previous' }, version: 3 },
  returnedAtMs: 40,
};

it.each([
  { viewerAccountId: 'owner', viewerIsAuthor: true, added: { who: you }, asker: you, taker: name('Pat') },
  { viewerAccountId: 'guest', viewerIsAuthor: false, added: {}, asker: name('Mara'), taker: you },
])('orders retained facts for $viewerAccountId and attributes the return to its own attempt', ({ added, asker, taker, ...viewer }) => {
  const detail = readInternalTaskDetailDataV1({ state: 'started', ...retained })!;
  expect(readTaskSteps(detail, { ...viewer, ...loaded, createdAtMs: 10, completedAtMs: 55 })).toEqual([
    { kind: 'added', at: 10, ...added },
    { kind: 'asked', at: 20, who: asker, to: taker },
    { kind: 'taken', at: 30, who: taker },
    { kind: 'returned', at: 40, who: name('Codex') },
    { kind: 'taken', at: 50, who: name('Claude') },
  ]);
});

it('says how many messages a Task was made from, not counting the notes under them', () => {
  const notes = formatDiscussionTaskBody([{ author: 'Mara', text: 'Too short.' }, { author: 'Pat', text: 'Two metres.' }], 'By Friday.');
  expect(readTaskSteps(readInternalTaskDetailDataV1({ state: 'unstarted', notes })!, { ...loaded, viewerIsAuthor: true, createdAtMs: 10 }))
    .toEqual([{ kind: 'added', at: 10, who: you, messages: 2 }]);
});

it('keeps timed facts after Agent Sessions are deleted and uses the fixed order on ties', () => {
  const detail = readInternalTaskDetailDataV1({
    ...retained, state: 'completed', returnedAtMs: 0,
    claim: { ...retained.claim, claimedAt: 0 },
    ask: { ...retained.ask, at: 0, answeredAt: 0 },
  })!;
  expect(readTaskSteps(detail, {
    viewerIsAuthor: false, createdAtMs: 0, completedAtMs: 0,
    personName: loaded.personName, agentName: () => undefined,
  })).toEqual([
    { kind: 'added', at: 0 },
    { kind: 'asked', at: 0, who: name('Mara'), to: name('Pat') },
    { kind: 'taken', at: 0, who: name('Pat') },
    { kind: 'taken', at: 0 },
    { kind: 'returned', at: 0 },
    { kind: 'done', at: 0 },
  ]);
});

it('does not date a saved result or an untimed claim, a declined ask, or a canceled Task', () => {
  const detail = readInternalTaskDetailDataV1({
    state: 'canceled',
    earlierResult: { by: { sessionId: 'previous' }, version: 0, addedAtSave: true },
    claim: { attemptBinding: { sessionId: 'current' } },
    ask: { ...retained.ask, answer: 'not_now' },
  })!;
  expect(readTaskSteps(detail, { ...loaded, viewerIsAuthor: true, createdAtMs: 10, completedAtMs: 55 })).toEqual([
    { kind: 'saved', at: 10, who: you },
    { kind: 'asked', at: 20, who: name('Mara'), to: name('Pat') },
  ]);
});

it('omits a self-ask and never presents an unnamed person as an Agent', () => {
  const presentation = { ...loaded, personName: () => undefined, viewerIsAuthor: false };
  const shared = readInternalTaskDetailDataV1({ ...retained, earlierResult: undefined })!;
  expect(readTaskSteps(shared, presentation)).toEqual([
    { kind: 'asked', at: 20 },
    { kind: 'taken', at: 50, who: name('Claude') },
  ]);

  const self = readInternalTaskDetailDataV1({ ask: { ...retained.ask, by: 'guest' } })!;
  expect(readTaskSteps(self, { ...presentation, viewerAccountId: 'guest' })).toEqual([
    { kind: 'taken', at: 30, who: you },
  ]);
});

it.each([
  { actor: { kind: 'person', accountId: 'owner' }, who: you },
  { actor: { kind: 'person', accountId: 'guest' }, who: name('Pat') },
  { actor: { kind: 'session', sessionId: 'current' }, who: name('Claude') },
  { actor: { kind: 'session', sessionId: 'unloaded' } },
  { actor: { kind: 'session', sessionId: 'current' }, noDate: true },
])('attributes a dated completion using only names already loaded ($actor, $noDate)', ({ actor, who, noDate }) => {
  const detail = readInternalTaskDetailDataV1({ state: 'completed', completedBy: actor })!;
  expect(readTaskSteps(detail, { ...loaded, viewerIsAuthor: true, viewerAccountId: 'owner', completedAtMs: noDate ? undefined : 10 }))
    .toEqual(noDate ? [] : [{ kind: 'done', at: 10, ...(who === undefined ? {} : { who }) }]);
});

it.each([
  { facts: { earlierResult: { by: { sessionId: 'previous' }, version: 0, addedAtSave: true } }, job: 'New checkout', first: { kind: 'saved', who: you, job: 'New checkout' } },
  { facts: { earlierResult: { by: { sessionId: 'previous' }, version: 0, addedAtSave: true } }, first: { kind: 'saved', who: you } },
  { facts: { savedJobLeadSessionId: 'current' }, first: { kind: 'saved', who: you } },
  // Added by hand to a saved job: nothing says it came with the save.
  { facts: {}, job: 'New checkout', first: { kind: 'added', who: you } },
  { facts: { earlierResult: { by: { sessionId: 'previous' }, version: 0, addedAtSave: true } }, job: 'New checkout', shared: true, first: { kind: 'added' } },
])('says a Task was saved only where its record says so ($facts, $job, $shared)', ({ facts, job, shared, first }) => {
  const detail = readInternalTaskDetailDataV1({ state: 'unstarted', ...facts })!;
  expect(readTaskSteps(detail, { ...loaded, viewerIsAuthor: shared !== true, viewerAccountId: 'owner', createdAtMs: 10, savedJobTitle: job }))
    .toEqual([{ at: 10, ...first }]);
});

import { randomBytes } from 'node:crypto';
import { expect, it } from 'vitest';
import { deriveChildSessionDataKeyV1, deriveWorkflowQuestionDataKeyV1, deriveWorkflowRunQuestionKeyV1 } from '../crypto/keyDerivation.js';
import { isWorkflowQuestionConfirmedV1, keepWorkflowQuestionRunV1, nameWorkflowQuestionRunV1 } from './workflowQuestionKeyV1.js';

const contentRoot = new Uint8Array(randomBytes(32));
const run = { homeId: 'home', runId: 'run' };
const hex = (key: Uint8Array) => Buffer.from(key).toString('hex');

it('gives every Home, Run and question its own key', () => {
  const runKey = deriveWorkflowRunQuestionKeyV1(contentRoot, run);
  const keys = [
    deriveWorkflowQuestionDataKeyV1(runKey, 'question-a'),
    deriveWorkflowQuestionDataKeyV1(runKey, 'question-b'),
    deriveWorkflowQuestionDataKeyV1(deriveWorkflowRunQuestionKeyV1(contentRoot, { ...run, runId: 'other' }), 'question-a'),
    deriveWorkflowQuestionDataKeyV1(deriveWorkflowRunQuestionKeyV1(contentRoot, { ...run, homeId: 'other' }), 'question-a'),
    // Moving a character from one part to the next is another Run.
    deriveWorkflowQuestionDataKeyV1(deriveWorkflowRunQuestionKeyV1(contentRoot, { homeId: 'homer', runId: 'un' }), 'question-a'),
  ].map(hex);
  expect(new Set(keys).size).toBe(keys.length);
  expect(hex(deriveWorkflowQuestionDataKeyV1(deriveWorkflowRunQuestionKeyV1(contentRoot, run), 'question-a'))).toBe(keys[0]);
});

it('recognises only the key this Account derives for exactly this question', () => {
  const dataKey = deriveWorkflowQuestionDataKeyV1(deriveWorkflowRunQuestionKeyV1(contentRoot, run), 'question');
  const header = nameWorkflowQuestionRunV1({ title: 'May the step start?' }, run);
  const check = (input: Partial<Parameters<typeof isWorkflowQuestionConfirmedV1>[0]>) =>
    isWorkflowQuestionConfirmedV1({ contentRoot, artifactId: 'question', header, dataKey, ...input });
  expect(check({})).toBe(true);
  expect(check({ dataKey: new Uint8Array(randomBytes(32)) })).toBe(false);
  expect(check({ artifactId: 'next-turn' })).toBe(false);
  expect(check({ header: nameWorkflowQuestionRunV1(header, { ...run, runId: 'other' }) })).toBe(false);
  // After the recovery key was renewed, the earlier question is no longer recognised.
  expect(check({ contentRoot: new Uint8Array(randomBytes(32)) })).toBe(false);
  expect(check({ contentRoot: null })).toBe(false);
  expect(check({ header: { ...header, workflowQuestion: 'run' } })).toBe(false);
  // The next state of the question still names its Run, and an item that is no such question needs no key of it.
  expect(check({ header: keepWorkflowQuestionRunV1(header, { title: 'answered' }), dataKey: new Uint8Array(randomBytes(32)) })).toBe(false);
  expect(check({ header: { title: 'A note' }, dataKey: new Uint8Array(randomBytes(32)) })).toBe(true);
});

it('gives a reader of the Run no way to a question', () => {
  const runDataKey = new Uint8Array(randomBytes(32));
  const dataKey = deriveWorkflowQuestionDataKeyV1(deriveWorkflowRunQuestionKeyV1(contentRoot, run), 'question');
  expect(hex(deriveWorkflowQuestionDataKeyV1(runDataKey, 'question'))).not.toBe(hex(dataKey));
  expect(hex(deriveChildSessionDataKeyV1(runDataKey, 'question'))).not.toBe(hex(dataKey));
});

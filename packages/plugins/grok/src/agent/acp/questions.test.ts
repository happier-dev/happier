import { InteractionTransientAuthorRequestV1Schema } from '@happier-dev/plugin-sdk/interactions';
import { describe, expect, it } from 'vitest';

import { buildGrokHostQuestions, buildGrokQuestionResponse, parseGrokQuestionRequest } from './questions.js';

describe('Grok xAI question codec', () => {
  const request = parseGrokQuestionRequest({
    sessionId: 'provider-session', toolCallId: 'tool-1', mode: 'default',
    questions: [{ id: 'q1', question: 'Choose?', options: [
      { label: 'Fast', description: 'Lower latency', preview: 'fast preview' },
      { label: 'Other', description: 'A literal provider option' },
    ] }],
  }, 'provider-session');

  it('offers provider choices plus typed freeform Other and returns provider keys', () => {
    expect(buildGrokHostQuestions(request)).toEqual([{
      id: 'q1', prompt: 'Choose?', type: 'singleChoice', required: true, allowCustom: true,
      choices: [
        { id: 'Fast', label: 'Fast', description: 'Lower latency' },
        { id: 'Other', label: 'Other', description: 'A literal provider option' },
      ],
    }]);
    expect(buildGrokQuestionResponse(request, {
      requestId: 'questions-1', kind: 'questions', status: 'answered',
      answers: { q1: { kind: 'singleChoice', answer: { kind: 'choice', choiceId: 'Fast' } } },
    })).toEqual({ outcome: 'accepted', answers: { 'Choose?': ['Fast'] }, annotations: { 'Choose?': { preview: 'fast preview' } } });
    expect(buildGrokQuestionResponse(request, {
      requestId: 'questions-2', kind: 'questions', status: 'answered',
      answers: { q1: { kind: 'singleChoice', answer: { kind: 'custom', value: 'My answer' } } },
    })).toEqual({ outcome: 'accepted', answers: { 'Choose?': ['Other'] }, annotations: { 'Choose?': { notes: 'My answer' } } });
  });

  it('leaves a choice without a description as its name alone', () => {
    const plain = parseGrokQuestionRequest({
      sessionId: 'provider-session', toolCallId: 'tool-1', mode: 'default',
      questions: [{ question: 'Choose?', options: [{ label: 'Fast' }, { label: 'Slow', description: '' }] }],
    }, 'provider-session');
    expect(buildGrokHostQuestions(plain)[0]).toMatchObject({ choices: [{ id: 'Fast', label: 'Fast' }, { id: 'Slow', label: 'Slow' }] });
    expect(JSON.stringify(buildGrokHostQuestions(plain))).not.toContain('description');
  });

  it('fails closed on mismatched sessions, duplicate labels, and ambiguous literal Other plus freeform', () => {
    expect(() => parseGrokQuestionRequest({
      sessionId: 'other', toolCallId: 'tool-1', mode: 'default', questions: [{ question: 'Q', options: [] }],
    }, 'provider-session')).toThrow('session');
    expect(() => parseGrokQuestionRequest({
      sessionId: 'provider-session', toolCallId: 'tool-1', mode: 'default', questions: [{ question: 'Q', options: [{ label: 'A' }, { label: 'A' }] }],
    }, 'provider-session')).toThrow('unique');
    expect(() => buildGrokQuestionResponse(request, {
      requestId: 'questions-3', kind: 'questions', status: 'answered',
      answers: { q1: { kind: 'multipleChoice', answers: [
        { kind: 'choice', choiceId: 'Other' }, { kind: 'custom', value: 'freeform' },
      ] } },
    })).toThrow('ambiguous');
  });

  it('accepts a method-consistent wrapped alias and rejects a mismatched method', () => {
    expect(parseGrokQuestionRequest({
      method: '_x.ai/ask_user_question',
      params: {
        sessionId: 'provider-session', toolCallId: 'tool-2', mode: 'plan',
        questions: [{ question: 'Continue?', options: [] }],
      },
    }, 'provider-session', '_x.ai/ask_user_question')).toMatchObject({ mode: 'plan', toolCallId: 'tool-2' });
    expect(() => parseGrokQuestionRequest({
      method: 'x.ai/ask_user_question',
      params: {
        sessionId: 'provider-session', toolCallId: 'tool-2', mode: 'plan',
        questions: [{ question: 'Continue?', options: [] }],
      },
    }, 'provider-session', '_x.ai/ask_user_question')).toThrow('does not match');
  });

  it('presents a batch of long provider questions that fits the host Interaction contract', () => {
    const questions = Array.from({ length: 17 }, (_, index) => ({
      id: `q${index}`, question: `${index.toString().padStart(2, '0')}${'x'.repeat(4_094)}`, options: [],
    }));
    const input = {
      sessionId: 'provider-session', toolCallId: 'tool-3', mode: 'default',
      questions,
    };
    const request = parseGrokQuestionRequest(input, input.sessionId);
    const interaction = InteractionTransientAuthorRequestV1Schema.parse({
      kind: 'questions', questions: buildGrokHostQuestions(request),
    });
    expect(interaction).toEqual({ kind: 'questions', questions: questions.map(({ id, question }) => ({
      id, prompt: question, type: 'text', required: true,
    })) });
  });
});

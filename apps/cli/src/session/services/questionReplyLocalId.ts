import { createHash } from 'node:crypto';

export function deriveQuestionReplyLocalId(input: Readonly<{
  requestKind?: 'question' | 'question_deferred' | 'session_input';
  requestSessionId: string; requestLocalId: string; sessionId: string; questionOccurrenceKey?: string;
}>): string {
  return `question-reply-v1:${createHash('sha256').update(JSON.stringify([
    input.requestKind === 'question_deferred' ? 'happier.question-deferred.v1' : 'happier.question-answer.v1',
    input.requestSessionId, input.requestLocalId, input.sessionId,
    ...(input.questionOccurrenceKey === undefined ? [] : [input.questionOccurrenceKey]),
  ])).digest('base64url')}`;
}

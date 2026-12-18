export { DISCUSSION_QUICK_REACTIONS } from '@happier-dev/protocol/expressions/quickReactionsV1';

/**
 * A Session's quick-reaction seed (Design Lab 4, `expressions-reactions-1205`) leads with the two answers an
 * agent's question needs. Discussions and guest comments share the Protocol seed above.
 */
export const SESSION_QUICK_REACTIONS = Object.freeze([
  '👍',
  '👎',
  '❤️',
  '😂',
  '🎉',
  '👀',
] as const);

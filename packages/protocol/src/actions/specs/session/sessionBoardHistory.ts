import { SessionBoardMutationActionResultV1Schema } from '../../../sessions/board/actions.js';
import { sessionAllowedReceipt } from '../../executor/sessionAllowedOutcome.js';

export const projectSessionAllowedBoardOutcome = sessionAllowedReceipt(
  SessionBoardMutationActionResultV1Schema,
  receipt => receipt.result.outcome === 'unchanged' ? undefined : 'done',
);

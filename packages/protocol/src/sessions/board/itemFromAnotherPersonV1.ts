import { isUnapprovedWorkForAnotherPersonV1 } from '../../actions/actionRequestAttributionV1.js';
import type { ActionExecutorContext } from '../../actions/executor/types.js';
import { isPresentUserHostInvocation, isTypedTerminalCommand } from '../../actions/invocationAuthority.js';
import { sameStrictJsonValue } from '../../json/strictJsonValue.js';
import type { SessionSurfaceItemV1 } from './item.js';

/** What an author wrote, apart from the choices a widget offers to whoever uses it. */
function readAuthored(item: SessionSurfaceItemV1): unknown {
  return item.source.kind === 'widget' ? item.source.instance.definition : item.source;
}

/**
 * Whether a Board item's content comes from another person than the Session's owner. Both writers of an item ask here.
 * Another person's change sets it, and only the owner's own change of that content takes it away.
 */
export function withSessionSurfaceItemPersonV1(params: Readonly<{
  item: SessionSurfaceItemV1;
  previous: SessionSurfaceItemV1 | null;
  context: ActionExecutorContext;
  /** Whether the Account that writes owns the Session. */
  ownsSession: boolean;
}>): SessionSurfaceItemV1 {
  const { previous, context } = params;
  const { fromAnotherPerson: carried, ...item } = params.item;
  const same = (left: unknown, right: unknown) => sameStrictJsonValue(left, right, { omitUndefinedObjectMembers: true });
  const byAnotherPerson = !params.ownsSession || context.contentFromAnotherPerson === true || isUnapprovedWorkForAnotherPersonV1(context);
  const byOwner = !byAnotherPerson && !context.agentAuthoredContent
    && (isPresentUserHostInvocation(context) || isTypedTerminalCommand(context, 'session.board.item.upsert'));
  const marked = byAnotherPerson && (!previous || !same(previous.source, item.source))
    || (previous ? previous.fromAnotherPerson && !(byOwner && !same(readAuthored(previous), readAuthored(item))) : carried);
  return marked ? { ...item, fromAnotherPerson: true } : item;
}

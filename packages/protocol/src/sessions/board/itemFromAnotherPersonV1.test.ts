import { describe, expect, it } from 'vitest';
import type { ActionExecutorContext } from '../../actions/executor/types.js';
import { ActionRequestAttributionV1Schema } from '../../actions/actionRequestAttributionV1.js';
import { SessionSurfaceItemV1Schema } from './item.js';
import { withSessionSurfaceItemPersonV1 } from './itemFromAnotherPersonV1.js';

const button = (actionId: string) => SessionSurfaceItemV1Schema.parse({ v: 1, title: 'Go', frame: 'card', height: { mode: 'auto', fallback: 'regular' },
  source: { kind: 'declarative', document: { version: 1, root: { kind: 'action', label: 'Go', hostAction: actionId, input: {} } } } });
const turnOf = (accountId: string): ActionExecutorContext => ({ surface: 'agent', authority: 'account_automation', runtimeAccountId: 'owner',
  actionCaller: { kind: 'session', sessionId: 'session', starterDepth: 0, turnDepth: 0 },
  actionRequestAttributionV1: ActionRequestAttributionV1Schema.parse({ requestRef: 'message', requester: { serverId: 'home', accountId },
    persona: { serverId: 'home', sessionId: 'session' }, origin: null }) });
const ownerInApp: ActionExecutorContext = { surface: 'ui', authority: 'present_user', runtimeAccountId: 'owner', actionCaller: { kind: 'host' } };
const own = button('session.stop');
const guests = { ...own, fromAnotherPerson: true as const };
const changed = button('machines.remove');
const write = (context: ActionExecutorContext, item: typeof own, previous: typeof own | null, ownsSession = true) =>
  withSessionSurfaceItemPersonV1({ item, previous, context, ownsSession }).fromAnotherPerson === true;

describe('whose content a Board item holds', () => {
  it('is marked in another person\u2019s turn and in their own App, and not for the owner or their Agent', () => {
    expect(write(turnOf('guest'), own, null)).toBe(true);
    expect(write(turnOf('guest'), changed, own)).toBe(true);
    expect(write({ ...ownerInApp, runtimeAccountId: 'guest' }, own, null, false)).toBe(true);
    expect(write(turnOf('owner'), own, null)).toBe(false);
    expect(write(ownerInApp, own, null)).toBe(false);
  });
  it('is no longer marked only once the owner changes that content themselves', () => {
    expect(write(ownerInApp, changed, guests)).toBe(false);
    expect(write(ownerInApp, { ...own, title: 'Renamed' }, guests)).toBe(true);
    expect(write(turnOf('owner'), changed, guests)).toBe(true);
    expect(write(turnOf('guest'), changed, guests)).toBe(true);
    // A press in a document is not the owner's own edit, and one that another person wrote is that person's.
    expect(write({ ...ownerInApp, agentAuthoredContent: true }, changed, guests)).toBe(true);
    expect(write({ ...ownerInApp, agentAuthoredContent: true, contentFromAnotherPerson: true }, own, null)).toBe(true);
  });
  it('stays the owner\u2019s when someone else only renames it, and goes along with a copy', () => {
    expect(write(turnOf('guest'), { ...own, title: 'Renamed' }, own)).toBe(false);
    expect(write({}, guests, null)).toBe(true);
  });
  it('lets the owner take authorship with a typed terminal edit', () => {
    const terminal: ActionExecutorContext = {
      surface: 'cli', authority: 'account_automation', actionCaller: { kind: 'host' },
      typedTerminalCommand: true,
      externalActionExecutionAuthorization: { token: 'signed', binding: {
        actionId: 'session.board.item.upsert',
        authentication: { kind: 'terminal', principalId: 'owner', credentialId: 'terminal' },
      } } as NonNullable<ActionExecutorContext['externalActionExecutionAuthorization']>,
    };
    expect(write({ ...terminal, typedTerminalCommand: undefined }, changed, guests)).toBe(true);
    expect(write(terminal, changed, guests, false)).toBe(true);
    expect(write(terminal, changed, guests)).toBe(false);
  });
});

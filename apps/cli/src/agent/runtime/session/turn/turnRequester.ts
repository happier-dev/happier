import { projectSessionAccessCapabilitiesV1 } from '@happier-dev/protocol/sessions/access/sessionEffectiveAccessV1';
import { readCurrentSessionGoalItemV1 } from '@happier-dev/protocol/sessions/work/state/sessionWorkStatePrimary';
import { readSessionWorkStateV1FromMetadata } from '@happier-dev/protocol/sessions/work/state/sessionWorkStateV1';
import { isFromAnotherPersonV1, sameActionRequestPersonV1, type ActionRequestAttributionV1 } from '@happier-dev/protocol/actions/actionRequestAttributionV1';
import { resolveSessionModeKind } from '@happier-dev/agents/sessionModes';

import { hasWaitingSessionPlanOffer } from '@/agent/permissions/sessionPlanOfferState';
import { classifyServerEndpointError } from '@/api/client/classifyServerEndpointError';
import type { ApiSessionClient } from '@/api/session/sessionClient';
import { nativePendingVerifiedPresentWriter, type UserMessage } from '@/api/types';
import type { PermissionModeQueuedPrompt } from '@/agent/runtime/permissions/queuedPrompt';
import { isContinuationLocalId } from '@/daemon/connectedServices/continuation/continuationLocalId';
import { isWrittenByAnother, keepsItsSender, readRelayedSender, readTypedSender, type TypedSender } from '@/session/services/transcript/typedSender';
import { logger } from '@/ui/logger';

type RequesterSession = Pick<ApiSessionClient, 'sessionId' | 'ownAccountId' | 'createdHere' | 'readLastTypedSender' | 'didOthersWrite'>
  & Partial<Pick<ApiSessionClient, 'getServerIdentityId' | 'hasOwnerMetadataAuthority' | 'getMetadataSnapshot' | 'getAgentStateSnapshot' | 'readSessionAccessGrants'>>;

/**
 * Whose turn it is: the Session's own Account's, or another person's. A turn belongs to the person who sent its message or
 * started its work (a finished Run, a Workflow step, a schedule), whoever typed something else since. Work delivered
 * without a known starter has the owner's rights only where nobody else ever wrote. An ordinary continuation, such as the end of
 * something the Session follows, can use whoever typed or sent an Agent message last.
 */
export type TurnRequester = Readonly<{
  bindSession: (session: RequesterSession) => void;
  /** Remembers who typed the message. Returns whether its turn stays its sender's, as for a typed message. */
  observe: (message: UserMessage) => boolean;
  /**
   * For work nobody typed. Work that names nobody goes to whoever typed last, where an undefined person is the Session's
   * own Account. Null while that isn't known, which `resolve` finds out.
   */
  limit: import('@happier-dev/agent-session-host/nativeSessionOperationTypes').SelfStartedTurnLimit;
  /** Undefined is the Session's own Account. Asks the Session's stored messages once if nobody typed in this process yet. */
  resolve: (prompt: PermissionModeQueuedPrompt, signal?: AbortSignal) => Promise<ActionRequestAttributionV1 | undefined>;
  /**
   * Text typed in the Agent's own terminal counts as the Session's own Account, as its stored row does. That is not
   * always the computer's owner. Whoever can type there already works as that Account. Without a known Home nobody is
   * named, which also is the Session's own Account.
   */
  typedInTerminal: (turnId: string) => Readonly<{ person?: ActionRequestAttributionV1 }>;
  /**
   * A turn the Agent began without saying why is the Session's own Account's where nobody else ever wrote. Null where
   * another person did, or while the Home can't answer. A Goal resumed from a previous process also needs
   * a complete Home grant list with no other writers.
   */
  withoutCause: (turnId: string) => Promise<Readonly<{ person?: ActionRequestAttributionV1 }> | null>;
  /**
   * For a question of work that names no starter. What another person, a Channel, a Workflow, an Automation or another
   * Agent sent could be behind it; what the present owner typed, stopped or set up could not. After reopening, the
   * Session's stored messages say whether another person or a Channel ever wrote, and its Goal must be the owner's.
   * The owner's own earlier Workflows, Automations and Agents no longer count then: the owner answers each question.
   */
  onlyOwnerWorked: import('@happier-dev/agent-session-host/nativeSessionOperationTypes').OnlyOwnerWorked;
  /** A known owner Goal disables the no-cause fallback. Other and unknown setters count as other writers. */
  goalSet: (setterAccountId?: string) => void;
}>;

/** Advertise the opening claim only when its input and the live turn belong to the same person. */
export function readTogetherOpeningLocalId(
  prompt: Pick<PermissionModeQueuedPrompt, 'opensPendingDrain' | 'actionRequestAttributionV1'>,
  localId: string | null,
  requestedBy: ActionRequestAttributionV1 | undefined,
  session: Pick<RequesterSession, 'ownAccountId' | 'getServerIdentityId'>,
): string | undefined {
  if (!prompt.opensPendingDrain || !localId || requestedBy?.fromAnotherPerson) return undefined;
  const serverId = session.getServerIdentityId?.();
  const accountId = session.ownAccountId;
  const owner = serverId && accountId ? { serverId, accountId } : undefined;
  return sameActionRequestPersonV1(requestedBy, prompt.actionRequestAttributionV1, owner) ? localId : undefined;
}

/** An Embed's visitor has no Account to name, but is known to be another person. */
const namesPerson = (attribution: ActionRequestAttributionV1 | undefined): boolean =>
  Boolean(attribution?.requester || attribution?.fromAnotherPerson);

function readActiveGoal(session: RequesterSession) {
  const work = readSessionWorkStateV1FromMetadata(session.getMetadataSnapshot?.());
  return readCurrentSessionGoalItemV1(work?.items ?? []);
}

async function canResumeOwnerGoal(session: RequesterSession): Promise<boolean | undefined> {
  const access = await session.readSessionAccessGrants?.();
  if (access?.visibility !== 'complete' || access.owner.accountId !== session.ownAccountId) return undefined;
  const otherGrants = access.grants.map(({ grant }) => grant).filter(({ subject }) =>
    subject.kind !== 'account' || subject.accountId !== session.ownAccountId);
  const capabilities = projectSessionAccessCapabilitiesV1({ owner: false, grants: otherGrants });
  return !capabilities.submitAgentInput && !capabilities.editSessionRecords;
}

export function createTurnRequester(openedSession: RequesterSession, onPersonInput?: (localId?: string | null) => void): TurnRequester {
  let session = openedSession;
  // Nobody typed before this process in a Session it created.
  const whenOpened = () => session.createdHere ? null : undefined;
  /** Undefined until somebody typed here or the stored messages were read; null when nobody typed yet. */
  let lastTyped: TypedSender | null | undefined = whenOpened();
  /** The last other person whose Agent sent something since somebody typed; undefined until that is known. */
  let relayed: ActionRequestAttributionV1 | null | undefined = whenOpened();
  /** Whether another person ever wrote here; undefined until that is known. */
  let othersWrote: boolean | undefined = session.createdHere ? false : undefined;
  /** Aborts at the first work here that the present owner didn't type. */
  let ownerAlone = new AbortController();
  let openingGoal = session.createdHere ? null : readActiveGoal(session);
  let ownGoalSetHere = false;
  let ownerGoalAccess: Promise<boolean | undefined> | undefined;
  /** The settled answer of `isOpeningGoalOwners`; undefined until it is known. */
  let openingGoalOwners: boolean | undefined;
  const readOthersWrote = async (signal?: AbortSignal): Promise<boolean | undefined> => {
    if (othersWrote !== undefined) return othersWrote;
    const asked = session.sessionId;
    const stored = await session.didOthersWrite(signal).catch((error: unknown) => {
      signal?.throwIfAborted();
      const { kind: errorCode, statusCode } = classifyServerEndpointError(error, { allowMessageHeuristics: false });
      logger.warnLocalFile('[turnRequester] Session history read failed', {
        sessionId: asked,
        read: 'didOthersWrite',
        errorCode,
        statusCode,
      });
      return undefined;
    });
    signal?.throwIfAborted();
    if (asked !== session.sessionId) return undefined;
    // Keep an observation that arrived while reading the transcript.
    othersWrote ??= stored;
    return othersWrote;
  };
  const mayClaim = () => othersWrote === false && !ownGoalSetHere;
  const isOpeningGoal = (goal: NonNullable<ReturnType<typeof readActiveGoal>>) =>
    openingGoal?.id === goal.id && openingGoal.title === goal.title;
  /** Whether nobody else could have set the Goal this Session was opened with. */
  const isOpeningGoalOwners = async (): Promise<boolean> => {
    const access = ownerGoalAccess ??= canResumeOwnerGoal(session).catch(() => undefined);
    const allowed = await access;
    if (ownerGoalAccess !== access) return false;
    if (allowed === undefined) ownerGoalAccess = undefined;
    openingGoalOwners = allowed;
    return allowed === true;
  };
  const ownAccount = (turnId: string): Readonly<{ person?: ActionRequestAttributionV1 }> => {
    const { sessionId, ownAccountId: accountId } = session;
    const serverId = session.getServerIdentityId?.();
    return serverId && accountId
      ? { person: { requestRef: turnId, requester: { serverId, accountId }, persona: { serverId, sessionId }, origin: null } } : {};
  };
  // Stored history still serves ordinary continuations. Only input admitted here can authorize a Goal turn.
  let hasLocallyAdmittedInput = false;
  const isPlanning = () => {
    const metadata = session.getMetadataSnapshot?.();
    return resolveSessionModeKind(metadata) === 'plan' || hasWaitingSessionPlanOffer(session.getAgentStateSnapshot?.(), metadata);
  };
  const limit: TurnRequester['limit'] = (startedBy, goalSetterAccountId) => {
    if (goalSetterAccountId !== undefined) {
      if (!hasLocallyAdmittedInput || isPlanning()) return null;
      const person = relayed ?? lastTyped?.person ?? undefined;
      const accountId = person ? person.requester?.accountId : session.ownAccountId;
      return accountId === goalSetterAccountId ? { person } : null;
    }
    if (namesPerson(startedBy)) return { person: startedBy };
    return lastTyped === undefined ? null : { person: lastTyped?.person ?? startedBy };
  };
  return {
    limit,
    bindSession: (next) => {
      const same = next.sessionId === session.sessionId;
      session = next;
      if (!same) {
        [lastTyped, relayed, othersWrote] = [whenOpened(), whenOpened(), session.createdHere ? false : undefined];
        hasLocallyAdmittedInput = false;
        openingGoal = session.createdHere ? null : readActiveGoal(session);
        ownerAlone = new AbortController();
        ownGoalSetHere = false;
        [ownerGoalAccess, openingGoalOwners] = [undefined, undefined];
      }
    },
    observe: (message) => {
      const sentFor = readRelayedSender(message, session.ownAccountId);
      if (isWrittenByAnother(message, session.ownAccountId)) othersWrote = true;
      const sender = readTypedSender(message, session.ownAccountId);
      const ownersOwn = isContinuationLocalId(message.localId) ? sentFor === undefined
        : sender?.person === null && message[nativePendingVerifiedPresentWriter] === 'owner' && !message.callerInputConstraints;
      if (!ownersOwn || othersWrote) ownerAlone.abort();
      hasLocallyAdmittedInput = (sender !== null || sentFor !== undefined) && !isContinuationLocalId(message.localId);
      if (sender) {
        [lastTyped, relayed] = [sender, null];
        onPersonInput?.(message.localId);
      } else if (lastTyped === undefined && isContinuationLocalId(message.localId)) {
        // The person a stopped turn goes on for already had these limits applied.
        const goesOnFor = message.actionRequestAttributionV1;
        lastTyped = { person: goesOnFor && isFromAnotherPersonV1(goesOnFor, session.ownAccountId) ? goesOnFor : null };
      } else {
        if (sentFor) relayed = sentFor;
      }
      return keepsItsSender(message, session.ownAccountId);
    },
    resolve: async (prompt, signal) => {
      if (prompt.hostContextOnly) hasLocallyAdmittedInput = false;
      if (prompt.hostContextOnly || prompt.inputProvenance?.kind === 'workflow_invocation') ownerAlone.abort();
      const startedBy = prompt.actionRequestAttributionV1;
      if (namesPerson(startedBy)) return startedBy;
      const hostInputKind = prompt.hostContextOnly?.kind;
      if (hostInputKind === 'worker_update' || hostInputKind === 'workflow_step' || prompt.inputProvenance?.kind === 'workflow_invocation') {
        // An unnamed Agent's helper belongs to the owner in an owner-only Session.
        // On a shared history, the latest writer cannot speak for work they didn't start.
        const writtenByOthers = await readOthersWrote(signal);
        if (writtenByOthers === false) return prompt.localId ? ownAccount(prompt.localId).person : undefined;
        const serverId = session.getServerIdentityId?.();
        if (writtenByOthers === undefined || !serverId || !prompt.localId) {
          throw Object.assign(new Error('The work’s requester could not be scoped to this Session'),
            { code: 'turn_requester_unavailable', status: 'preparation_pending' });
        }
        return { requestRef: prompt.localId, requester: null, fromAnotherPerson: true,
          persona: { serverId, sessionId: session.sessionId }, origin: null };
      }
      if (!prompt.hostContextOnly && !prompt.nobodyTyped) return startedBy;
      const limited = () => limit(relayed ?? startedBy);
      // A continuation says for whom it goes on, not what an Agent sent before it.
      const known = relayed === undefined && !lastTyped?.person ? null : limited();
      if (known) return known.person;
      const asked = session.sessionId;
      try {
        const stored = await session.readLastTypedSender(signal);
        if (asked !== session.sessionId) throw new Error('Another Session took over');
        // Somebody may have typed or sent something meanwhile.
        if (lastTyped === undefined) lastTyped = stored?.person === undefined ? null : { person: stored.person };
        if (relayed === undefined) relayed = stored?.relayed ?? null;
      } catch (cause) {
        signal?.throwIfAborted();
        // The prompt loop keeps this input and tries again; it never runs with more rights instead.
        throw Object.assign(new Error('The Session\u2019s last typed message could not be read', { cause }),
          { code: 'turn_requester_unavailable', status: 'preparation_pending' });
      }
      return limited()!.person;
    },
    typedInTerminal: (turnId) => {
      onPersonInput?.();
      [lastTyped, relayed] = [{ person: null }, null];
      hasLocallyAdmittedInput = true;
      return ownAccount(turnId);
    },
    withoutCause: async (turnId) => {
      if (await readOthersWrote() !== false || !mayClaim()) return null;
      const goal = readActiveGoal(session);
      if (goal) {
        if (!isOpeningGoal(goal)) return null;
        if (!await isOpeningGoalOwners() || !mayClaim()) return null;
        const currentGoal = readActiveGoal(session);
        if (!currentGoal || !isOpeningGoal(currentGoal) || isPlanning()) return null;
      }
      return ownAccount(turnId);
    },
    onlyOwnerWorked: () => {
      const { signal } = ownerAlone;
      if (signal.aborted || session.hasOwnerMetadataAuthority?.() !== true) return null;
      if (othersWrote || (openingGoal && openingGoalOwners === false)) return null;
      if (othersWrote === false && (!openingGoal || openingGoalOwners)) return signal;
      return readOthersWrote().then(async others =>
        others === false && (!openingGoal || await isOpeningGoalOwners()) && !signal.aborted ? signal : null);
    },
    goalSet: (setterAccountId) => {
      if (setterAccountId && setterAccountId === session.ownAccountId) ownGoalSetHere = true;
      else {
        othersWrote = true;
        ownerAlone.abort();
      }
    },
  };
}

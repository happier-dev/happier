import * as React from 'react';

import { actionOperationSelectors, isFailedProjectSetup, type ActionOperationProjection } from '@/sync/domains/actionOperations/actionOperationSelectors';
import { actionOperationStore } from '@/sync/domains/actionOperations/actionOperationStore';
import { useSessionActionOperations } from '@/sync/domains/actionOperations/useActionOperations';
import { useServerCredentialAccountScopeBindings } from '@/sync/domains/scope/useServerCredentialAccountScopes';
import { resolveServerProfileScopeIdForIdentifier } from '@/sync/domains/server/serverProfiles';

export function isHeldProjectSetupReview({ snapshot }: ActionOperationProjection): boolean {
  return snapshot.setupReview !== undefined && snapshot.domainRef?.kind === 'projectCommand';
}

type SessionSetupAddress = Readonly<{ sessionId: string; serverId?: string | null }>;

function useSetupAccount(address: SessionSetupAddress) {
  const serverId = address.serverId ? resolveServerProfileScopeIdForIdentifier(address.serverId) : null;
  const homes = React.useMemo(() => (serverId ? [serverId] : []), [serverId]);
  const binding = useServerCredentialAccountScopeBindings(homes).get(serverId ?? '');
  const accountId = binding?.isCurrent() ? binding.accountId : null;
  return { serverId, accountId, binding };
}

/** This Session's work under the signed-in Account, where its setup questions are. */
export function useSessionSetupOperations(address: SessionSetupAddress) {
  const account = useSetupAccount(address);
  const operations = useSessionActionOperations({ serverId: account.serverId, sessionId: address.sessionId, accountId: account.accountId });
  return { ...account, operations };
}

/** Those of these starts whose setup failed. A Run that ended is no longer listed, so each one is read by its own address. */
export function useFailedSetupOperations(starts: readonly ActionOperationProjection[]): readonly ActionOperationProjection[] {
  const read = () => starts.flatMap(({ serverId, snapshot }) => {
    const operation = actionOperationSelectors.selectById(actionOperationStore.getSnapshot(), { serverId, operationId: snapshot.operationId });
    return operation && isFailedProjectSetup(operation.snapshot) ? [operation] : [];
  });
  const last = React.useRef<ReturnType<typeof read>>([]);
  const current = () => {
    const next = read();
    if (next.length !== last.current.length || next.some((operation, index) => operation !== last.current[index])) last.current = next;
    return last.current;
  };
  return React.useSyncExternalStore(actionOperationStore.subscribe, current, current);
}

/** Project setup asks in the transcript, so a Session without messages shows its transcript while it does. */
export function useSessionAsksProjectSetup(sessionId: string, serverId: string | null | undefined): boolean {
  const account = useSetupAccount({ sessionId, serverId });
  // Only the answer, so a running command's progress doesn't redraw the Session.
  const read = () => account.accountId !== null && actionOperationSelectors.selectForSession(actionOperationStore.getSnapshot(),
    { serverId: account.serverId, sessionId, accountId: account.accountId }).some(isHeldProjectSetupReview);
  return React.useSyncExternalStore(actionOperationStore.subscribe, read, read);
}

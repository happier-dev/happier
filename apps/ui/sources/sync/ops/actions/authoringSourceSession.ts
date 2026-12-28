import { buildNewSessionTempDataFromSessionConfiguration } from '@/components/sessions/authoring/draft/sessionConfigurationSeed';
import { selectSessionViewShellSessionForRouteState } from '@/components/sessions/shell/sessionViewStableSession';
import { areServerAccountScopesEqual, type ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { isSessionContentReadable, readSessionContentAvailability } from '@/sync/domains/session/encryptedContentAvailability';
import { readSessionOwnerMetadataView } from '@/sync/domains/session/readSessionOwnerMetadataView';
import { getStorage } from '@/sync/domains/state/storageStore';
import { runWithServerRequestAuthorityForServerAccountScope } from '@/sync/runtime/orchestration/serverScopedRpc/createServerRequestWithServerScope';
import { readSessionSnapshotForAuthority } from '@/sync/runtime/orchestration/serverScopedRpc/readSessionSnapshotForAuthority';
import type { NewSessionData } from '@/utils/sessions/tempDataStore';
import { captureLazyActionAccountContext, type LazyActionAccountContext } from './actionAccountContext';

/** The earlier Session a draft starts from, or null when this Account can't read what it ran with. */
export async function readAuthoringSourceSession(account: LazyActionAccountContext,
    source: Readonly<{ serverId: string; sessionId: string }>,
    options: Readonly<{ signal?: AbortSignal; requireCurrent?: boolean }> = {}) {
    const state = getStorage().getState();
    // Bare ids are not Account provenance. Only borrow a held detail from its owning scope.
    const held = !options.requireCurrent && account.credentialAuthorityKind === 'account'
        && areServerAccountScopesEqual(state.profileScope, account.accountLifetime.scope)
        ? selectSessionViewShellSessionForRouteState(state, source.sessionId, source.serverId)
        : null;
    // A list row holds only what the list displays, not the accounts the Session ran with: read those from its Home.
    const session = held && held.metadataProjection !== 'displayOnly' ? held : (await runWithServerRequestAuthorityForServerAccountScope({
        scope: account.accountLifetime.scope, activeRequest: account.request,
    }, authority => readSessionSnapshotForAuthority({ authority, sessionId: source.sessionId,
        signal: options.signal, ...(options.requireCurrent ? { includeTurns: false } : {}),
        isCurrent: account.accountLifetime.isCurrent }))).session;
    account.assertCurrent();
    const metadata = readSessionOwnerMetadataView(session);
    return session.access?.capabilities.readTranscript === true
        && isSessionContentReadable(readSessionContentAvailability(session)) && metadata ? { session, metadata } : null;
}

/** The accounts the earlier Session ran with, as opening its draft fills them in; empty when it recorded none. */
export async function readAuthoringSourceAccounts(scope: ServerAccountScope, sessionId: string, signal: AbortSignal):
    Promise<NonNullable<NewSessionData['backendNewSessionOptionStateByTargetKey']>> {
    const account = await captureLazyActionAccountContext(scope.serverId, signal, undefined, scope);
    try {
        const source = await readAuthoringSourceSession(account, { serverId: scope.serverId, sessionId }, { signal });
        if (!source) throw new Error('The earlier Session is not readable');
        return buildNewSessionTempDataFromSessionConfiguration({ session: source.session, machineId: null })
            .backendNewSessionOptionStateByTargetKey ?? {};
    } finally {
        account.dispose();
    }
}

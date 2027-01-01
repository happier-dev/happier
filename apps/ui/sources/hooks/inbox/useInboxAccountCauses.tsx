import * as React from 'react';
import { buildQualifiedPluginContributionKey } from '@happier-dev/protocol/plugins/contribution-identity';
import { useShallow } from 'zustand/react/shallow';

import type { SessionActivityAttention } from '@/activity/attention/activityAttentionTypes';
import { classifyInboxSessionCandidate } from '@/activity/presentation/buildInboxSessionPresentation';
import { EMPTY_INBOX_ACCOUNT_CAUSES, hasInboxAccountSignInFailure, inboxAccountCauseKey, projectInboxAccountCauses } from '@/activity/presentation/inboxAccountCauses';
import type { InboxAccountCause } from '@/activity/presentation/inboxSharedCauses';
import { useLayoutPresentationActive } from '@/components/ui/presentation/PluginSurfaceFocusEligibility';
import { createActivitySourceAddressTable } from '@/activity/source/activitySourceSessionAddresses';
import { forEachActivitySummaryCandidate } from '@/activity/source/buildActivityOverviewFromSource';
import { useSharedActivitySourceProjection, type ActivitySourceProjector } from '@/activity/source/sharedActivitySourceProjection';
import { useQualifiedConnectedAccountProfileSource, type ProfilePresentationSource } from '@/hooks/server/connectedServices/useQualifiedConnectedAccountProfileSource';
import { connectedAccountNeedsSignIn } from '@/sync/domains/connectedServices/connectedAccountsNeedingSignIn';
import { normalizeCredentialScopeServerId, useServerCredentialAccountScopeBindings } from '@/sync/domains/scope/useServerCredentialAccountScopes';
import { serverAccountScopeKeySuffix, type ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { sessionAddressKey } from '@/sync/domains/session/sessionAddress';
import { useStorage } from '@/sync/domains/state/storageStore';

import { useInboxOtherHomeIds } from './useInboxOtherHomeIds';

type SignedOut = Parameters<typeof projectInboxAccountCauses>[2];

type AccountCauses = Readonly<{
    rows: readonly InboxAccountCause[];
    coveredUpdates: number;
    coveredNeedsYou: number;
    nextAttentionBoundaryMs: null;
}>;

const EMPTY: AccountCauses = { rows: EMPTY_INBOX_ACCOUNT_CAUSES, coveredUpdates: 0, coveredNeedsYou: 0, nextAttentionBoundaryMs: null };
const AccountCausesContext = React.createContext<AccountCauses | null>(null);
const ProfilesContext = React.createContext<ReadonlyMap<string, ProfilePresentationSource> | null>(null);

export function useInboxAccountCauses(): AccountCauses {
    return React.useContext(AccountCausesContext) ?? EMPTY;
}

export function useInboxAccountCauseProfile(scope: ServerAccountScope | null): ProfilePresentationSource | null | undefined {
    const profiles = React.useContext(ProfilesContext);
    if (!profiles) return undefined;
    return scope ? profiles.get(serverAccountScopeKeySuffix({ ...scope, serverId: normalizeCredentialScopeServerId(scope.serverId) })) ?? null : null;
}

function createProjector(audience: ReadonlyMap<string, ServerAccountScope>, signedOut: SignedOut,
    initial: AccountCauses): ActivitySourceProjector<AccountCauses> {
    let nowMs = 0;
    let published = initial;
    const failed = new Map<string, SessionActivityAttention>();
    const table = createActivitySourceAddressTable<SessionActivityAttention>({
        includeWarmSourceWhenNotReady: true,
        classify(source, addresses) {
            const candidates = new Map<string, SessionActivityAttention>();
            forEachActivitySummaryCandidate({ source, addresses, nowMs, includeWarmSourceWhenNotReady: true }, ({ entry, candidate }) => {
                if (audience.has(entry.address.serverId)) candidates.set(sessionAddressKey(entry.address), { ...candidate, address: entry.address });
            });
            return candidates;
        },
        onChange(key, _before, after) {
            if (after && hasInboxAccountSignInFailure(after)) failed.set(key, after);
            else failed.delete(key);
        },
    });
    return {
        observeUnchangedSource: state => table.observeUnchangedSource(state),
        project({ source, state, nowMs: at }) {
            nowMs = at;
            table.update(source, state);
            const candidates = table.entries();
            const rows = projectInboxAccountCauses(failed.values(), audience, signedOut, published.rows, key => candidates.get(key));
            let coveredUpdates = 0;
            let coveredNeedsYou = 0;
            for (const { affected } of rows) {
                for (const session of affected) {
                    const candidate = session.held && failed.get(session.itemKey);
                    if (!candidate) continue;
                    const { type, view } = classifyInboxSessionCandidate(candidate);
                    if (type !== 'update' || view === null) continue;
                    coveredUpdates += 1;
                    if (view === 'needs_you') coveredNeedsYou += 1;
                }
            }
            if (published.rows !== rows || published.coveredUpdates !== coveredUpdates || published.coveredNeedsYou !== coveredNeedsYou) {
                published = { rows, coveredUpdates, coveredNeedsYou, nextAttentionBoundaryMs: null };
            }
            return published;
        },
    };
}

type PeerRead = Readonly<{ scope: ServerAccountScope; source: ProfilePresentationSource }>;
type Publish = (serverId: string, value: PeerRead | null) => void;

function OtherHomeProfile({ serverId, publish }: Readonly<{
    serverId: string;
    publish: Publish;
}>) {
    const ids = React.useMemo(() => [serverId], [serverId]);
    const bindings = useServerCredentialAccountScopeBindings(ids);
    const binding = bindings.get(normalizeCredentialScopeServerId(serverId)) ?? null;
    const { source } = useQualifiedConnectedAccountProfileSource(binding, true, true);
    React.useLayoutEffect(() => {
        if (!binding?.isCurrent() || !source) return;
        publish(serverId, { scope: binding.scope, source });
        const retirement = binding.onRetire(() => publish(serverId, null));
        return () => { retirement.dispose(); publish(serverId, null); };
    }, [binding, publish, serverId, source]);
    return null;
}

function AccountCausesProvider({ children }: Readonly<{ children: React.ReactNode }>) {
    const presented = useLayoutPresentationActive();
    const active = useStorage(useShallow(state => {
        const scope = state.profileScope;
        if (!scope) return null;
        return { scope, accounts: state.profile.id === scope.accountId ? state.profile.connectedAccountsV4 : undefined,
            groups: state.profile.id === scope.accountId ? state.profile.connectedAccountGroupsV4 : undefined };
    }), { profileScope: true, profile: ['id', 'connectedAccountsV4', 'connectedAccountGroupsV4'] });
    const otherHomes = useInboxOtherHomeIds(presented ? active?.scope.serverId ?? null : null);
    const [peers, setPeers] = React.useState<ReadonlyMap<string, PeerRead>>(() => new Map());
    const publish = React.useCallback<Publish>((home, value) => {
        setPeers(previous => {
            if (!value && !previous.has(home)) return previous;
            const next = new Map(previous);
            if (value) next.set(home, value);
            else next.delete(home);
            return next;
        });
    }, []);

    const { audience, profiles, signedOut } = React.useMemo(() => {
        const audience = new Map<string, ServerAccountScope>();
        const profiles = new Map<string, ProfilePresentationSource>();
        const signedOut = new Map<string, Omit<InboxAccountCause, 'affected'>>();
        function include(home: string, scope: ServerAccountScope, source: ProfilePresentationSource) {
            audience.set(home, scope);
            audience.set(scope.serverId, scope);
            profiles.set(serverAccountScopeKeySuffix(scope), source);
            for (const account of source.connectedAccountsV4) {
                if (!connectedAccountNeedsSignIn(account.status)) continue;
                const serviceId = buildQualifiedPluginContributionKey(account.ref.service);
                const profileId = account.ref.accountId;
                const key = inboxAccountCauseKey(scope, serviceId, profileId);
                signedOut.set(key, { kind: 'account', key, serverId: scope.serverId, serviceId, profileId,
                    sinceMs: account.lastRefreshFailureAt ?? null });
            }
        }
        if (active) {
            const scope = { ...active.scope, serverId: normalizeCredentialScopeServerId(active.scope.serverId) || active.scope.serverId };
            include(active.scope.serverId, scope, { connectedAccountsV4: active.accounts ?? [], connectedAccountGroupsV4: active.groups ?? [] });
        }
        for (const home of otherHomes) {
            const peer = peers.get(home);
            if (peer) include(home, peer.scope, peer.source);
        }
        return { audience, profiles, signedOut };
    }, [active, otherHomes, peers]);
    const previous = React.useRef(EMPTY);
    const create = React.useCallback(() => createProjector(audience, signedOut, previous.current), [audience, signedOut]);
    const projection = useSharedActivitySourceProjection(create, (_previous, next) => next, { changeDetection: 'identity', presented });
    React.useLayoutEffect(() => { previous.current = projection; }, [projection]);

    return <ProfilesContext.Provider value={profiles}><AccountCausesContext.Provider value={projection}>
        {otherHomes.map(home => <OtherHomeProfile key={home} serverId={home} publish={publish} />)}
        {children}
    </AccountCausesContext.Provider></ProfilesContext.Provider>;
}

export function InboxAccountCausesBoundary({ children }: Readonly<{ children: React.ReactNode }>) {
    return React.useContext(AccountCausesContext) ? <>{children}</> : <AccountCausesProvider>{children}</AccountCausesProvider>;
}

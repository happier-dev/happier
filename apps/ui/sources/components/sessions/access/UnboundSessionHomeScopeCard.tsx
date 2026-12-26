import * as React from 'react';
import { useRouter } from '@/components/appShell/workspace/destinationRoute';

import { SurfaceStateCard, type SurfaceStateAction, type SurfaceStateSize } from '@/components/ui/surfaces/SurfaceStateCard';
import { retryServerCredentialAccountScope } from '@/sync/domains/scope/serverCredentialAccountScope';
import type { ServerCredentialAccountScopeResolution } from '@/sync/domains/scope/useServerCredentialAccountScopes';
import { getServerProfileById } from '@/sync/domains/server/serverProfiles';
import { t } from '@/text';
import { openAddHome } from '@/components/homes/add/openAddHome';

export type UnboundServerCredentialAccountScopeResolution =
    Exclude<ServerCredentialAccountScopeResolution, Readonly<{ kind: 'bound' }>>;

/**
 * The ONE presentation of an `unavailable` exact-Home resolution: this device
 * could not read its own saved credential. The Home is not down and nothing was
 * signed out, so the remedy is to read again, never to sign in or add a Home.
 * Every surface that meets this state renders this card; a surface with a way
 * out (Back) passes it as the secondary action.
 */
export function HomeCredentialUnreadableCard(props: Readonly<{
    serverId: string;
    testID: string;
    /** Surface-specific reassurance, e.g. that an invitation link still works. */
    reason?: string;
    homeLabel?: string;
    size?: SurfaceStateSize;
    secondaryAction?: SurfaceStateAction;
}>): React.ReactElement {
    const { serverId } = props;
    const retry = React.useCallback(() => retryServerCredentialAccountScope(serverId), [serverId]);
    return (
        <SurfaceStateCard
            testID={props.testID}
            kind="error"
            size={props.size}
            title={homeScopeTitle(t('homeGovernance.credentialUnreadableTitle'), props.homeLabel)}
            reason={props.reason ?? t('homeGovernance.credentialUnreadableBody')}
            action={{ label: t('homeGovernance.retry'), onPress: retry }}
            secondaryAction={props.secondaryAction}
            accessibilitySemantics="status"
        />
    );
}

export function UnknownHomeStateCard(props: Readonly<{
    testID: string;
    homeLabel?: string;
    size?: SurfaceStateSize;
    secondaryAction?: SurfaceStateAction;
}>): React.ReactElement {
    const router = useRouter();
    return <SurfaceStateCard
        testID={props.testID}
        kind="unavailable"
        size={props.size}
        title={homeScopeTitle(t('teams.join.unknownHomeTitle'), props.homeLabel)}
        action={{ label: t('server.addServerTitle'), onPress: () => openAddHome(router) }}
        secondaryAction={props.secondaryAction}
        accessibilitySemantics="status"
    />;
}

function homeScopeTitle(title: string, homeLabel?: string): string {
    return homeLabel ? `${homeLabel} · ${title}` : title;
}

/**
 * The ONE presentation of a Session host's non-bound exact-Home resolution.
 *
 * `useServerCredentialAccountScopeResolution` answers four settled non-bound
 * states, and each is a different fact with a different next step. A host that
 * folds them together either strands a settled failure on a spinner forever or
 * tells a device whose secure storage failed that it signed out — so the
 * compact and full collaboration hosts share this reducer instead of each
 * writing their own.
 *
 * `unavailable` is a device secure-storage read failure, not a refusal by the
 * Home and not an absent credential; it offers a re-read, never sign-in.
 */
export function UnboundSessionHomeScopeCard(props: Readonly<{
    resolution: UnboundServerCredentialAccountScopeResolution;
    homeLabel?: string;
    size?: SurfaceStateSize;
    serverId: string;
    /** Host-local testID prefix, e.g. `session-collaboration`. */
    testIDPrefix: string;
    /** The way out of a surface that has no header of its own. */
    secondaryAction?: SurfaceStateAction;
}>): React.ReactElement {
    const router = useRouter();
    const { serverId } = props;
    // Home connection starts at this Home, so nobody types an address the device already knows.
    const signIn = React.useCallback(() => openAddHome(router, {
        address: getServerProfileById(serverId)?.serverUrl,
        returnToOpener: true,
    }), [router, serverId]);

    if (props.resolution.kind === 'resolving') {
        return (
            <SurfaceStateCard
                testID={`${props.testIDPrefix}-home-loading`}
                kind="loading"
                size={props.size}
                title={homeScopeTitle(t('common.loading'), props.homeLabel)}
                accessibilitySemantics="status"
            />
        );
    }
    if (props.resolution.kind === 'unknown_home') {
        return <UnknownHomeStateCard testID={`${props.testIDPrefix}-unknown-home`} homeLabel={props.homeLabel} size={props.size} secondaryAction={props.secondaryAction} />;
    }
    if (props.resolution.kind === 'unavailable') {
        return (
            <HomeCredentialUnreadableCard
                serverId={props.serverId}
                homeLabel={props.homeLabel}
                size={props.size}
                testID={`${props.testIDPrefix}-home-unavailable`}
                secondaryAction={props.secondaryAction}
            />
        );
    }
    return (
        <SurfaceStateCard
            testID={`${props.testIDPrefix}-signed-out`}
            kind="unavailable"
            size={props.size}
            title={homeScopeTitle(t('homeGovernance.signedOutTitle'), props.homeLabel)}
            reason={t('session.accountSignedOut.detail')}
            action={{ label: t('session.accountSignedOut.action'), onPress: signIn }}
            secondaryAction={props.secondaryAction}
            accessibilitySemantics="status"
        />
    );
}

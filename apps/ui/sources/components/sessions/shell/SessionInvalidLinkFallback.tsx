import * as React from 'react';
import { View } from 'react-native';
import { useRouter } from '@/components/appShell/workspace/destinationRoute';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { Icon, ICON_SIZE } from '@/components/ui/icons/Icon';
import { PageHeader } from '@/components/ui/layout/PageHeader';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { SelectionList } from '@/components/ui/selectionList/SelectionList';
import type { SelectionListStep } from '@/components/ui/selectionList/_types';
import { useLayoutMaxWidthStyle } from '@/components/ui/layout/layout';
import { useNavigateToSession } from '@/hooks/session/useNavigateToSession';
import type { buildScopedSessionRouteHref } from '@/hooks/session/sessionRouteServerScope';
import { useServerProfilesGeneration } from '@/hooks/server/useServerProfilesGeneration';
import { getServerProfileById, listServerProfiles, resolveServerProfileScopeId } from '@/sync/domains/server/serverProfiles';
import { resolveHomeDisplayAddress, resolveHomeDisplayLabel } from '@/components/settings/server/homeDisplayName';
import type { SessionRouteHydrationState } from '@/sync/domains/session/sessionRouteHydrationState';
import { t } from '@/text';
import { useDeviceType } from '@/utils/platform/responsive';

import { SessionBlockedSurfaceCard } from './SessionBlockedSurfaceCard';
import { resolveSessionLinkBlockedSurfaceState } from './sessionBlockedSurfaceState';

const styles = StyleSheet.create(() => ({
    chooser: { flex: 1, width: '100%', alignSelf: 'center' },
    back: { marginVertical: 12, alignSelf: 'center' },
}));

type SessionLinkDestination = Pick<Parameters<typeof buildScopedSessionRouteHref>[0], 'sessionId' | 'suffix' | 'query'>;

function SessionHomeChooser(props: SessionLinkDestination & Readonly<{
    candidateServerIds: readonly string[];
    descriptionKey: 'session.whichHomeDescription' | 'session.whichHomeUnknownDescription';
}>) {
    const navigateToSession = useNavigateToSession();
    const router = useRouter();
    const insets = useSafeAreaInsets();
    const maxWidthStyle = useLayoutMaxWidthStyle();
    const profilesGeneration = useServerProfilesGeneration();
    const { theme } = useUnistyles();
    const homeMark = theme.colors.text.secondary;
    const step = React.useMemo<SelectionListStep>(() => ({
        id: 'homes',
        title: t('session.whichHomeTitle'),
        sections: [{
            kind: 'static',
            id: 'homes',
            options: props.candidateServerIds.map((serverId) => {
                const profile = getServerProfileById(serverId);
                const label = resolveHomeDisplayLabel(profile, serverId);
                const address = profile ? resolveHomeDisplayAddress(profile) : '';
                return {
                    id: serverId,
                    label,
                    // Each candidate is a Home the person can open: its mark, its name, then its address.
                    icon: () => <Icon name="house" size={ICON_SIZE.lg} color={homeMark} />,
                    ...(address && address !== label ? { subtitle: address } : {}),
                };
            }),
        }],
    }), [props.candidateServerIds, profilesGeneration, homeMark]);
    const backToSessions = React.useCallback(() => router.replace('/'), [router]);
    return (
        <View testID="session-home-chooser" style={[styles.chooser, maxWidthStyle, { paddingTop: insets.top, paddingBottom: insets.bottom }]}>
            <PageHeader title={t('session.whichHomeTitle')} description={t(props.descriptionKey)} testID="session-home-chooser.header" />
            <SelectionList
                rootStep={step}
                selectedOptionId={null}
                listAccessibilityLabel={t('session.whichHomeTitle')}
                fillAvailableSpace
                onSelect={(serverId) => {
                    if (props.candidateServerIds.includes(serverId)) {
                        void navigateToSession(props.sessionId, { serverId, suffix: props.suffix, query: props.query });
                    }
                }}
                onRequestClose={backToSessions}
                testID="session-home-chooser.list"
            />
            <RoundButton title={t('common.back')} display="inverted" size="normal" onPress={backToSessions} testID="session-home-chooser.back" style={styles.back} />
        </View>
    );
}

function UnknownSessionHomeChooser(props: SessionLinkDestination) {
    const profilesGeneration = useServerProfilesGeneration();
    const savedServerIds = React.useMemo(() => [...new Set(
        listServerProfiles().map((profile) => resolveServerProfileScopeId(profile)).filter(Boolean),
    )], [profilesGeneration]);
    if (savedServerIds.length === 0) return <SessionInvalidLinkMessage />;
    return <SessionHomeChooser {...props} candidateServerIds={savedServerIds} descriptionKey="session.whichHomeUnknownDescription" />;
}

/**
 * A page-sized error state with a way back. A link that names no Session is a broken link; a Session its Home no
 * longer shows this person (deleted, or access taken away while the page was open) says so, like the Session itself.
 */
export function SessionInvalidLinkMessage(props: Readonly<{ sessionGone?: boolean }>) {
    const router = useRouter();
    // The way back leads to the first page: on a phone that page is My work.
    const phone = useDeviceType() === 'phone';
    return (
        <View testID="session-invalid-link" style={{ flex: 1 }}>
            <SurfaceStateCard kind="error" size="page"
                title={t(props.sessionGone ? 'errors.sessionDeleted' : 'session.invalidLinkTitle')}
                reason={t(props.sessionGone ? 'errors.sessionDeletedDescription' : 'session.invalidLinkDescription')}
                action={{ label: t(phone ? 'session.backToMyWork' : 'common.back'), onPress: () => router.replace('/'), testID: 'session-invalid-link.back' }} />
        </View>
    );
}

/**
 * A bare Session link resolves only when its origin names the Home or exactly one
 * known Session address matches (Lane 07.1). Several known candidates ask which of
 * them; a link no Home is known to hold (`homeChoice: 'unknown'`) is never answered
 * by the focused Home — the person chooses which saved Home to open it on, with no
 * preselection, and that choice opens the exact qualified route.
 *
 * A Session page passes the read that failed: a Session its Team refuses to this sign-in is no broken link,
 * so it leads to that Team's sign-in like the Session itself.
 */
export function SessionInvalidLinkFallback(props: Partial<SessionLinkDestination> & Readonly<{
    candidateServerIds?: readonly string[];
    homeChoice?: 'unknown';
    hydration?: SessionRouteHydrationState & { retry?: () => void };
}> = {}) {
    const blockedState = resolveSessionLinkBlockedSurfaceState(props.hydration);
    if (blockedState) {
        return (
            <View style={{ flex: 1, justifyContent: 'center' }}>
                <SessionBlockedSurfaceCard
                    state={blockedState}
                    collaborationAvailable={false}
                    serverId={props.hydration?.serverId ?? null}
                    onAction={props.hydration?.retry}
                />
            </View>
        );
    }
    if (props.sessionId && props.candidateServerIds && props.candidateServerIds.length > 1) {
        return <SessionHomeChooser sessionId={props.sessionId} suffix={props.suffix} query={props.query} candidateServerIds={props.candidateServerIds} descriptionKey="session.whichHomeDescription" />;
    }
    if (props.sessionId && props.homeChoice === 'unknown') {
        return <UnknownSessionHomeChooser sessionId={props.sessionId} suffix={props.suffix} query={props.query} />;
    }
    return <SessionInvalidLinkMessage sessionGone={props.hydration?.kind === 'missing'
        && (props.hydration.cause === 'not_found' || props.hydration.cause === 'forbidden')} />;
}

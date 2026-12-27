import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';

import { useOptionalAuth } from '@/auth/context/AuthContext';
import { holdsAccountE2eeMaterial } from '@/auth/storage/tokenStorage';
import { holdLaunchCurtain } from '@/boot/launchCurtain';
import { useFirstOpenContentLayout } from '@/components/onboarding/firstOpen/FirstOpenWelcomeModelContext';
import { presentHomesChooserSheet } from '@/components/navigation/accountPopover/presentHomesChooserSheet';
import { EmptyState } from '@/components/ui/empty/EmptyState';
import { SurfaceStateCard, type SurfaceStateAction } from '@/components/ui/surfaces/SurfaceStateCard';
import { t } from '@/text';

/**
 * The one page that says a Home can't be reached (HOME-UNREACHABLE-UI-1211): the Home by name (else its host), what
 * comes back when it answers, Retry, and a way out to another Home, so a Home that is down never locks the person in.
 * The signed-in pane, the cold account restore and a `?server=` link to a Home that does not answer all draw it.
 */
export function HomeUnreachablePane(props: Readonly<{
    /** The Home's name, else its host (`resolveHomeNameOrHost`). */
    home: string;
    onRetry: () => void;
    retrying?: boolean;
    /** This computer hosts the Home: starting it is the way back, and the page's first answer instead of Retry. */
    onStartHome?: () => void;
    /** Defaults to the Homes chooser sheet; a caller that must first let go of the Home it was asked for passes its own. */
    onUseAnotherHome?: () => void;
    /** Defaults to a joined Home's promise that its machines and sessions come back; a Home never joined passes its own. */
    body?: string;
    /** A known cause's own words and its one repair on this device, in place of "can't be reached" and Retry. */
    title?: string;
    repair?: SurfaceStateAction;
    retryAlongsideRepair?: boolean;
    /** The requested Home's typed cause during Account startup. */
    startup?: Readonly<{ diagnosticCode: string; diagnosticDetail?: string }>;
    /** `screen`: drawn before the app's shell exists, so the page brings its own canvas. */
    presentation?: 'pane' | 'screen';
}>) {
    const { onRetry, onStartHome, onUseAnotherHome } = props;
    const retry = React.useMemo(() => onStartHome ? {
        label: t('personalHome.settings.startAction'),
        testID: 'home-unreachable-start',
        onPress: onStartHome,
    } : {
        label: t('common.retry'),
        testID: 'home-unreachable-retry',
        busy: props.retrying === true,
        onPress: onRetry,
    }, [onRetry, onStartHome, props.retrying]);
    const useAnother = React.useMemo(() => ({
        label: t('sidebarFooter.homeUnreachableUseAnother'),
        testID: 'home-unreachable-use-another',
        onPress: onUseAnotherHome ?? openHomesChooser,
    }), [onUseAnotherHome]);
    const canRetryBesideRepair = Boolean(props.repair && props.retryAlongsideRepair);
    const body = props.body ?? t('sidebarFooter.homeUnreachableBody');
    const screen = props.presentation === 'screen';
    // Before the shell, this page is the first destination drawn: the launch curtain leaves over it (its owner
    // lets the curtain go on the first frame nothing holds it), so the page is never hidden behind Loading.
    React.useLayoutEffect(() => (screen ? holdLaunchCurtain()() : undefined), [screen]);
    // A first visit's opening waits for its destination's first layout; before the shell, this page is that destination.
    const onOpeningLayout = useFirstOpenContentLayout();
    const page = props.startup ? <StartupHomeUnreachableCard cause={props.startup} retry={retry} useAnother={useAnother} /> : (
        <EmptyState
            layout="page"
            testID="home-unreachable"
            scene="homeOffline"
            title={props.title ?? t('sidebarFooter.homeUnreachableTitle', { home: props.home })}
            subtitle={body}
            primaryAction={props.repair ?? retry}
            secondaryAction={canRetryBesideRepair ? retry : useAnother}
            additionalAction={canRetryBesideRepair ? useAnother : undefined}
        />
    );
    return screen
        ? <View style={styles.screen} onLayout={onOpeningLayout ? (event) => onOpeningLayout(event, 'welcomeDim') : undefined}>{page}</View>
        : page;
}

function StartupHomeUnreachableCard({ cause, retry, useAnother }: Readonly<{
    cause: Readonly<{ diagnosticCode: string; diagnosticDetail?: string }>;
    retry: SurfaceStateAction;
    useAnother: SurfaceStateAction;
}>) {
    const credentials = useOptionalAuth()?.credentials;
    return <SurfaceStateCard testID="home-unreachable" kind="unavailable" size="page" scene="homeOffline"
        title={t('sidebarFooter.homeStartupUnreachableTitle')}
        reason={credentials && holdsAccountE2eeMaterial(credentials)
            ? t('sidebarFooter.homeStartupKeySafe') : t('sidebarFooter.availableWhenHomeAnswers')}
        action={retry} secondaryAction={useAnother} diagnosticCode={cause.diagnosticCode}
        diagnosticDetail={cause.diagnosticDetail} accessibilitySemantics="alert" />;
}

const styles = StyleSheet.create((theme) => ({
    screen: { flex: 1, justifyContent: 'center', backgroundColor: theme.colors.background.canvas },
}));

function openHomesChooser(): void {
    presentHomesChooserSheet();
}

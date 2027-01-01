import { isPrivateHttpHomeApplicationUrl } from '@happier-dev/protocol/auth/homeApplicationOriginV1';
import * as React from 'react';
import { Platform, View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';

import { useOptionalAuth } from '@/auth/context/AuthContext';
import { useCurrentRoutePathnameSelector } from '@/components/appShell/workspace/currentRouteLocation';
import { useWorkspaceNavigationActive } from '@/components/appShell/workspace/WorkspaceNavigationContext';
import { isLinkQuestionRoute } from '@/components/appShell/workspace/workspacePageOverlayRoutes';
import type { ConnectFamilyPhase } from '@/components/connectFamily/ConnectFamilyHead';
import { useGlyphFieldTap } from '@/components/atmosphere/glyph/useHomeGlyphField';
import { ConnectFamilyFrame } from '@/components/connectFamily/ConnectFamilyFrame';
import { FirstOpenOwnsWelcomePaint, WELCOME_WITHOUT_PLANET } from '@/components/onboarding/firstOpen/FirstOpenWelcomeModelContext';
import { useUnauthShellLayout } from '@/components/onboarding/unauthShell/useUnauthShellLayout';
import { WelcomeAtmosphere } from '@/components/onboarding/unauthShell/WelcomeAtmosphere';
import { TextLinkButton } from '@/components/ui/buttons/TextLinkButton';
import { FlowSurfaceActions } from '@/components/ui/flowSurface';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { Text } from '@/components/ui/text/Text';
import { Typography } from '@/constants/Typography';
import { t } from '@/text';
import { Icon, ICON_SIZE } from '@/components/ui/icons/Icon';

type TerminalConnectMessageState = Readonly<{
    kind: 'message';
    title: string;
    description?: string;
    tone?: 'default' | 'critical';
    loading?: boolean;
    /** The one way forward from this state. */
    action?: Readonly<{ testID: string; label: string; onPress: () => void }>;
    secondaryAction?: TerminalConnectMessageState['action'];
}>;

type TerminalConnectApprovalState = Readonly<{
    kind: 'approval';
    isLoading: boolean;
    homeUrl: string;
    /** The Home's display name, when it has one (`resolveHomeDisplayName`). */
    homeName?: string | null;
    storageMode: 'plain' | 'e2ee' | null;
    machineName?: string;
    onApprove: () => void | Promise<void>;
    onReject: () => void | Promise<void>;
}>;

export type TerminalConnectSurfaceState =
    | TerminalConnectMessageState
    | Readonly<{
        kind: 'sign-in';
        action: TerminalConnectMessageState['action'];
        /** The address the link leads to. Nothing has signed in there, so it stands without a name. */
        homeUrl: string;
        machineName?: string;
        onReject: () => void | Promise<void>;
    }>
    | TerminalConnectApprovalState;

export type TerminalConnectSurfaceProps = Readonly<{
    testID?: string;
    state: TerminalConnectSurfaceState;
    /** Go to Home from a problem or an answer: what the sheet's Close does there. */
    onHome?: () => void;
}>;

const stylesheet = StyleSheet.create((theme) => ({
    page: {
        flex: 1,
        backgroundColor: theme.colors.background.canvas,
    },
    overHome: {
        flex: 1,
    },
    // How it works: the browser line, then the facts as a small two-column table centred under it (lab `.facts`).
    how: {
        alignItems: 'center',
        gap: theme.space.s16,
    },
    howNote: {
        ...Typography.variant('body'),
        color: theme.colors.text.secondary,
        textAlign: 'center',
    },
    fact: {
        flexDirection: 'row',
        columnGap: theme.space.s12,
        maxWidth: '100%',
    },
    factLabel: {
        ...Typography.variant('reading'),
        color: theme.colors.text.secondary,
    },
    factValue: {
        ...Typography.variant('reading'),
        color: theme.colors.text.primary,
        flexShrink: 1,
    },
    footer: {
        gap: theme.space.s12,
    },
    // The encryption line under the answer: a lock, what is true, and the way to read how (lab `.line`).
    privacyLine: {
        flexDirection: 'row',
        flexWrap: 'wrap',
        alignItems: 'center',
        justifyContent: 'center',
        columnGap: theme.space.s6,
    },
    privacyText: {
        ...Typography.variant('meta'),
        color: theme.colors.text.secondary,
        textAlign: 'center',
    },
}));

/** The terminal's frame: the family's, with the machine at the end of the line and the route's step identity. */
function TerminalConnectFrame(props: Omit<React.ComponentProps<typeof ConnectFamilyFrame>, 'end' | 'stepId' | 'testID'> & Readonly<{ testID?: string }>) {
    // `onBack` is the sheet's Close. The signed-out step has its own ways on and no Back.
    const frame = <ConnectFamilyFrame {...props} onBack={props.signedIn ? props.onBack : undefined} end="machine" stepId="terminal-connect" testID={props.testID ?? 'terminal-connect-surface'} />;
    return props.signedIn ? <TerminalConnectPage>{frame}</TerminalConnectPage> : frame;
}

function selectLinkQuestion(pathname: string): boolean {
    return isLinkQuestionRoute({ pathname, platformOs: Platform.OS });
}

/**
 * Signed in, the question stands over Home where the workspace hosts the link's address. Anywhere else (the scanner,
 * a phone app, a Home that didn't open) it is a page of its own, on the signed-out page's atmosphere without its planet.
 */
function TerminalConnectPage(props: Readonly<{ children: React.ReactNode }>) {
    const host = React.useRef<View | null>(null);
    const { tap, onTouchEnd } = useGlyphFieldTap(host);
    const phone = useUnauthShellLayout() === 'compact';
    const linkQuestion = useCurrentRoutePathnameSelector(selectLinkQuestion);
    const overHome = useWorkspaceNavigationActive() && linkQuestion;
    return (
        <View ref={host} collapsable={false} style={overHome ? stylesheet.overHome : stylesheet.page} onTouchEnd={onTouchEnd}>
            {overHome ? null : <FirstOpenOwnsWelcomePaint.Provider value={WELCOME_WITHOUT_PLANET}>
                <WelcomeAtmosphere state="deep" stepId="terminal-connect" phone={phone} host={host} nativeTap={tap} quietColumn={null} />
            </FirstOpenOwnsWelcomePaint.Provider>}
            {props.children}
        </View>
    );
}

function TerminalConnectHomeFact(props: Readonly<{ homeUrl: string }>) {
    return (
        <View style={stylesheet.fact}>
            <Text style={stylesheet.factLabel}>{t('terminal.howHomeLabel')}</Text>
            <Text style={stylesheet.factValue} selectable>{props.homeUrl}</Text>
        </View>
    );
}

/** Null without a body to draw, so an encrypted address leaves no empty space on the sheet. */
function terminalConnectPlainHttpNotice(homeUrl: string) {
    return isPrivateHttpHomeApplicationUrl(homeUrl)
        ? <Text style={stylesheet.howNote}>{t('errors.privateHomeHttpNotice')}</Text> : null;
}

/**
 * How it works, in place of the question: what you, Home and the terminal each do under the picture, what that means
 * for this Account's storage, and the Home it joins. Back returns to the question. Every sentence restates what the
 * pairing code already does (the secret travels in the link; the response is encrypted for the terminal).
 */
function TerminalConnectHow(props: Readonly<{
    testID?: string;
    approval: TerminalConnectApprovalState;
    onBack: () => void;
}>) {
    const sealed = props.approval.storageMode === 'e2ee';
    // The ends keep the names the question just used: the machine the link names, the Home by its name. The generic
    // nouns stand in only where there is no name.
    const home = props.approval.homeName || t('terminal.howHome');
    const machine = props.approval.machineName || t('terminal.howMachine');
    return (
        <TerminalConnectFrame
            signedIn
            testID={props.testID}
            phase="ready"
            captions={sealed ? [
                { name: t('terminal.howYou'), says: t('terminal.howSealedYou') },
                { name: home, says: t('terminal.howSealedHome') },
                { name: machine, says: t('terminal.howSealedMachine') },
            ] : [
                { name: t('terminal.howYou'), says: t('terminal.howPlainYou') },
                { name: home, says: t('terminal.howPlainHome') },
                { name: machine, says: t('terminal.howPlainMachine') },
            ]}
            onBack={() => { props.onBack(); return false; }}
            title={sealed ? t('terminal.howSealedTitle') : t('terminal.howPlainTitle')}
            subtitle={sealed ? t('terminal.howSealedBody') : t('terminal.plaintextStorageDescription')}
            footer={(
                <RoundButton
                    testID="terminal-connect-how-back"
                    title={t('common.back')}
                    action={async () => { props.onBack(); }}
                    size="large"
                    display="inverted"
                />
            )}
        >
            <View style={stylesheet.how}>
                {Platform.OS === 'web' ? <Text style={stylesheet.howNote}>{t('terminal.howBrowserTrust')}</Text> : null}
                <TerminalConnectHomeFact homeUrl={props.approval.homeUrl} />
            </View>
        </TerminalConnectFrame>
    );
}

export function TerminalConnectSurface(props: TerminalConnectSurfaceProps) {
    const { theme } = useUnistyles();
    const styles = stylesheet;
    const signedIn = useOptionalAuth()?.isAuthenticated === true;

    const [detailsOpen, setDetailsOpen] = React.useState(false);
    const linkNameHint = props.state.kind !== 'message' && props.state.machineName
        ? `${t('terminal.linkNameHint')} `
        : '';

    // Declining turns this sheet into its answer, so a pulled sheet comes back up with it.
    const decline = (onReject: () => void | Promise<void>) => () => { void onReject(); return false as const; };
    if (props.state.kind === 'sign-in') {
        return <TerminalConnectFrame
            signedIn={signedIn}
            onBack={decline(props.state.onReject)}
            testID={props.testID}
            phase="ready"
            title={props.state.machineName ? t('terminal.signInToConnectMachine', { machineName: props.state.machineName })
                : t('terminal.signInToConnectTerminal')}
            subtitle={`${linkNameHint}${t('terminal.signInStep.subtitle')}`}
            primary={props.state.action}
            secondary={{ testID: 'terminal-connect-reject', label: t('terminal.reject'), onPress: props.state.onReject }}
        >
            <View style={styles.how}>
                <TerminalConnectHomeFact homeUrl={props.state.homeUrl} />
                {terminalConnectPlainHttpNotice(props.state.homeUrl)}
            </View>
        </TerminalConnectFrame>;
    }

    if (props.state.kind === 'message') {
        const { action, secondaryAction } = props.state;
        // While the link is checked the picture's line reaches Home only and one quiet line says so; a link that leads
        // nowhere keeps the whole picture and says what happened, with one way on.
        const loading = props.state.loading === true;
        const phase: ConnectFamilyPhase = loading ? 'checking' : 'problem';
        return (
            <TerminalConnectFrame
                signedIn={signedIn}
                onBack={props.onHome}
                testID={props.testID}
                phase={phase}
                // Signed in, the check is one quiet line under the picture (lab ask-0).
                title={loading && signedIn ? undefined : props.state.title}
                subtitle={loading && signedIn ? props.state.title : props.state.description}
                problem={props.state.tone === 'critical'}
                primary={action}
                secondary={secondaryAction}
            />
        );
    }

    const approval = props.state;
    const approvalLabel = approval.isLoading ? t('terminal.connecting') : t('terminal.acceptConnection');
    const approvalDisabled = approval.isLoading || !approval.storageMode;
    if (detailsOpen && !approval.isLoading) {
        return <TerminalConnectHow testID={props.testID} approval={approval} onBack={() => setDetailsOpen(false)} />;
    }
    const encrypted = approval.storageMode === 'e2ee';
    // Somebody else may have sent the link, so the question itself says which Home it leads to.
    const home = approval.homeName ? `${approval.homeName} (${approval.homeUrl})` : approval.homeUrl;
    // Approval is only reached signed in (the route asks a signed-out person to sign in first), so it is always the sheet.
    return (
        <TerminalConnectFrame
            signedIn
            testID={props.testID}
            phase={approval.isLoading ? 'running' : 'ready'}
            onBack={approval.isLoading ? () => false : decline(approval.onReject)}
            title={approval.machineName ? t('terminal.connectNamedMachine', { machineName: approval.machineName })
                : t('terminal.connectUnnamedTerminal')}
            subtitle={`${linkNameHint}${t('terminal.connectLead', { home })}`}
            footer={(
                <View style={styles.footer}>
                    <FlowSurfaceActions
                        placement="sheet"
                        primary={{
                            testID: 'terminal-connect-approve',
                            label: approvalLabel,
                            onPress: approval.onApprove,
                            disabled: approvalDisabled,
                            loading: approval.isLoading,
                        }}
                        secondary={approval.isLoading ? undefined : {
                            testID: 'terminal-connect-reject',
                            label: t('terminal.reject'),
                            onPress: approval.onReject,
                        }}
                    />
                    {approval.isLoading ? null : (
                        <View style={styles.privacyLine}>
                            {encrypted ? <Icon name="lock" size={ICON_SIZE.sm} color={theme.colors.text.secondary} /> : null}
                            {encrypted ? <Text style={styles.privacyText}>{t('terminal.encryptedSessionContent')}</Text> : null}
                            <TextLinkButton testID="terminal-connect-details" label={t('terminal.howItWorks')} onPress={() => setDetailsOpen(true)} />
                        </View>
                    )}
                </View>
            )}
        >
            {terminalConnectPlainHttpNotice(approval.homeUrl)}
        </TerminalConnectFrame>
    );
}

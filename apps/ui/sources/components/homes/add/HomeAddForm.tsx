import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';

import { AccountServiceMark } from '@/components/settings/account/AccountServiceMark';
import { OrganizationPolicyFieldNotice, OrganizationPolicyManagedState, readOrganizationPolicyFieldState } from '@/components/organizationPolicy/OrganizationPolicyFieldNotice';
import { SelectionTiles } from '@/components/ui/forms/SelectionTiles';
import { Icon } from '@/components/ui/icons/Icon';
import { Item } from '@/components/ui/lists/Item';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { ListPresentationProvider } from '@/components/ui/lists/listPresentation';
import { Text } from '@/components/ui/text/Text';
import { Typography } from '@/constants/Typography';
import { SetupPathPanel, type SetupPath } from '@/components/ui/setupBlocks/SetupPathPanel';
import { canSetUpServerHomeHere } from '@/sync/domains/server/setup/setupSurfacePolicy';
import type { CustomModalInjectedProps } from '@/modal/types';
import type { ServerProfile } from '@/sync/domains/server/serverProfiles';
import { t } from '@/text';
import { useViewportClass } from '@/utils/platform/useViewportClass';

import { DirectHomePathPane } from '../journeys/alreadyUse/DirectHomePathPane';
import { HomeSignInPane } from '../journeys/alreadyUse/HomeSignInPane';
import { OtherServicePathPane } from '../journeys/alreadyUse/OtherServicePathPane';
import { ServicePathPane } from '../journeys/alreadyUse/ServicePathPane';
import { UseServiceAsHomeBody } from '../journeys/serviceHome/UseServiceAsHomeSheet';
import { JourneyPanePresentationContext, PaneLink } from '../journeys/alreadyUse/journeyPaneKit';
import { useJourneyAccountService, type JourneyAccountService } from '../journeys/useJourneyAccountService';
import { addHomePathOfPane, type AddHomePath } from './addHomeFlowModel';
import { ConnectedHomePane } from './ConnectedHomePane';
import { HomeAddFlowSheet, useAddHomeSheetSlots } from './HomeAddFlowSheet';
import { ServerHomePane, useServerHomePlaces } from './ServerHomePane';
import { useAddHomeFlow, type AddHomeConnectedResult } from './useAddHomeFlow';

/**
 * `page`: Settings → Homes' draft (every path as a card). `panel`: Home's "Already use Happier?" block
 * (the three ways into Homes you already use, plus "have one hosted" as a quiet link). `sheet`: one path's
 * pane on its own, for the phone doorway whose buttons are the paths. `step`: one path's pane as a step
 * of a host page (the Welcome wizard), whose own back control steps back through the panes. `flow`: the Add a
 * Home flow sheet, every path a choice row holding its pane, under the sheet's head and over its footer.
 */
export type HomeAddFormLayout = 'page' | 'panel' | 'sheet' | 'step' | 'flow';

/** The paths of "Already use Happier?": ways into Homes someone already has. */
const ALREADY_USE_PATHS: ReadonlySet<AddHomePath> = new Set(['service', 'other_service', 'direct']);

/** A path's mark, title and line, for every Add a Home presentation (and the sheet's specimen). */
export function pathPresentation(service: JourneyAccountService, path: AddHomePath, color: string, size = 17): Omit<SetupPath<AddHomePath>, 'id'> {
    const serviceUrl = service.discovery?.endpointUrl ?? service.entry.endpoint.url;
    switch (path) {
        case 'service':
            return {
                glyph: <AccountServiceMark url={serviceUrl} size={size} />,
                title: t('homesJourneys.pathServiceTitle', { service: service.name }),
                subtitle: t('homesJourneys.pathServiceSubtitle'),
            };
        case 'other_service':
            return {
                glyph: <Icon name="globe" size={size} color={color} />,
                title: t('homesJourneys.pathOtherServiceTitle'),
                subtitle: t('homesJourneys.pathOtherServiceSubtitle'),
            };
        case 'direct':
            return {
                glyph: <Icon name="link" size={size} color={color} />,
                title: t('homesJourneys.pathDirectTitle'),
                subtitle: t('homesJourneys.pathDirectSubtitle'),
            };
        case 'use_service_as_home':
            return {
                glyph: <AccountServiceMark url={serviceUrl} size={size} />,
                title: t('homesJourneys.useServiceAsAHome', { service: service.name }),
                subtitle: t('homesJourneys.addServiceAsHomeSubtitle'),
            };
        case 'server_home':
            return {
                glyph: <Icon name="desktop" size={size} color={color} />,
                title: t('homesJourneys.addServerHome'),
                // Neutral to place: the pane's tabs choose this computer or a server over SSH.
                subtitle: t('homesJourneys.addServerHomeCardSubtitle'),
            };
    }
}

/**
 * Add a Home: the one form, in two frames. `panel` is Home's opened "Already use Happier?" block
 * (paths in a column, or chips when narrow); `page` is Settings → Homes' draft (paths as cards above
 * the pane). One path model (`useAddHomeFlow`) decides which paths this device can take, the
 * hand-overs between them and, once a Home is connected, whether this device switches to it.
 */
export function HomeAddForm(props: Readonly<{
    layout: HomeAddFormLayout;
    testID: string;
    initialPath?: AddHomePath;
    /** An address to start with; the explicit path wins, otherwise it opens Direct. */
    initialAddress?: string;
    returnToOpener?: boolean;
    /** The form is finished or abandoned (the block folds, the draft is discarded). */
    onClose: () => void;
    /** Whether the device switched to the Home it just connected (then the form has nothing left to show). */
    onFocusedHome?: () => void;
    /** "Show All Homes" after a Home joined an existing set. */
    onShowAllHomes?: () => void;
    /** The address typed into "Connect to a Home directly" (the Settings draft row shows it). */
    onAddressChange?: (address: string) => void;
    /**
     * `step`: the host's back control. A pane with a previous pane (a Home's sign-in) claims it to step
     * back; null hands it back to the host (leaving the form).
     */
    onBackChange?: (next: Readonly<{ onPress: () => void }> | null) => void;
    /** The Home typed or linked answered and is saved on this device (before its sign-in). */
    onHomeConnected?: (profile: ServerProfile) => void;
    /** `flow`: the sheet's chrome, which the form sets for each step (head, dots, Back and footer). */
    setChrome?: CustomModalInjectedProps['setChrome'];
}>) {
    const { theme } = useUnistyles();
    const homePolicy = readOrganizationPolicyFieldState('home');
    const phone = useViewportClass() === 'compact';
    const service = useJourneyAccountService();
    const flow = useAddHomeFlow({
        serviceStatus: service.entry.status,
        serviceHostsHome: service.hostsHome,
        canSetUpServerHome: canSetUpServerHomeHere(),
        initialPath: props.initialPath ?? (props.initialAddress ? 'direct' : undefined),
        initialAddress: props.initialAddress,
        onReturnToOpener: props.returnToOpener ? props.onClose : undefined,
    });
    const { onClose, onFocusedHome, onShowAllHomes, onBackChange } = props;
    const hostBack = props.layout === 'step';
    const sheetFlow = props.layout === 'flow' && props.setChrome !== undefined;
    const slots = useAddHomeSheetSlots();
    const places = useServerHomePlaces();
    // The sign-in pane steps back inside itself first: from a chosen way to the ways, then to the Home's welcome.
    const [signInBack, setSignInBack] = React.useState<{ onPress: () => void } | null>(null);
    const onSignInBackChange = React.useCallback((next: (() => void) | null) => setSignInBack(next && { onPress: next }), []);
    // A Home just set up had no address page before its sign-in: Back there leaves, and the Home stays in the list.
    const leaveSignIn = flow.pane.pane === 'home_sign_in' && flow.pane.address === undefined ? onClose : flow.back;
    const paneHasPrevious = flow.completion === null && flow.pane.pane === 'home_sign_in'
        && (signInBack !== null || flow.pane.address !== undefined);
    const back = signInBack?.onPress ?? leaveSignIn;
    React.useEffect(() => {
        if (!hostBack || !paneHasPrevious) return;
        onBackChange?.({ onPress: back });
        return () => onBackChange?.(null);
    }, [hostBack, paneHasPrevious, back, onBackChange]);

    const paths = React.useMemo(() => flow.paths.map((availability): SetupPath<AddHomePath> => ({
        id: availability.id,
        ...pathPresentation(service, availability.id, theme.colors.text.secondary),
    })), [flow.paths, service, theme.colors.text.secondary]);
    const active = addHomePathOfPane(flow.pane.pane);
    const personalHomeNotice = flow.pane.pane === 'server_home' ? null : <OrganizationPolicyFieldNotice field="personalHome" />;
    const phonePaths = phone && props.layout === 'page' ? (
        <ListPresentationProvider value="page">
            <ItemGroup accessibilityRole="radiogroup" accessibilityLabel={t('addFlows.addHome')}>
                {paths.map((path) => (
                    <Item key={path.id} testID={`${props.testID}.path.${path.id}`} title={path.title}
                        subtitle={path.subtitle} subtitleLines={0} icon={path.glyph}
                        accessibilityRole="radio" webRole="radio" selected={active === path.id}
                        onPress={() => flow.choosePath(path.id)} />
                ))}
            </ItemGroup>
        </ListPresentationProvider>
    ) : null;

    const completeConnection = React.useCallback((result: AddHomeConnectedResult | undefined) => {
        if (result?.kind === 'focused') (onFocusedHome ?? onClose)();
    }, [onClose, onFocusedHome]);
    const { setSignedInWith } = slots;
    const signedIn = React.useCallback(async (signedInWith?: string) => {
        if (flow.pane.pane !== 'home_sign_in') return onClose();
        setSignedInWith(signedInWith ?? null);
        completeConnection(await flow.onConnected(flow.pane.profile));
    }, [completeConnection, flow, onClose, setSignedInWith]);

    const { onHomeConnected } = props;
    const { setSavedHostNotice } = slots;
    const homeConnected = React.useCallback(async (home: ServerProfile, address?: string) => {
        setSavedHostNotice(null);
        onHomeConnected?.(home);
        completeConnection(await flow.homeConnected(home, address));
    }, [completeConnection, flow, onHomeConnected, setSavedHostNotice]);
    const homeMade = React.useCallback<React.ComponentProps<typeof ServerHomePane>['onHomeReady']>((home, completion) => {
        void homeConnected(home);
        setSavedHostNotice(completion.savedHostNotice);
    }, [homeConnected, setSavedHostNotice]);

    if (homePolicy.disabled) {
        return <View testID={props.testID} style={props.layout === 'sheet' ? styles.sheet : styles.page}>
            <OrganizationPolicyManagedState field="home" testID={`${props.testID}.managed`}
                closeLabel={t('common.back')} closeTestID={`${props.testID}.close`} onClose={onClose} />
        </View>;
    }

    let pane: React.ReactNode;
    if (flow.completion?.kind === 'connected') {
        pane = (
            <ConnectedHomePane
                profile={flow.completion.profile}
                savedHostNotice={slots.savedHostNotice}
                onOpen={() => flow.openConnectedHome(flow.completion!.profile)}
                onOpened={onFocusedHome ?? onClose}
                onShowAllHomes={async () => {
                    await flow.showAllHomes();
                    (onShowAllHomes ?? onClose)();
                }}
            />
        );
    } else {
        switch (flow.pane.pane) {
            case 'service':
                pane = <ServicePathPane service={service} shouldFocusNewHome={flow.shouldFocusNewHome} onChangeService={() => flow.choosePath('other_service')} onDone={onClose} />;
                break;
            case 'other_service':
                pane = <OtherServicePathPane initialAddress={flow.pane.initialAddress} onUseService={() => flow.choosePath('service')} onConnectAsHome={flow.connectAsHome}
                    onPrimaryChange={sheetFlow ? slots.setPrimary : undefined} />;
                break;
            case 'direct':
                pane = <DirectHomePathPane
                    initialAddress={flow.pane.initialAddress}
                    onHomeConnected={homeConnected}
                    onAddressChange={props.onAddressChange}
                    onLeave={onClose}
                    onPrimaryChange={sheetFlow ? slots.setPrimary : undefined}
                />;
                break;
            case 'home_sign_in':
                pane = <HomeSignInPane profile={flow.pane.profile} onBack={leaveSignIn} onDone={(signedInWith) => { void signedIn(signedInWith); }}
                    backControl={hostBack || sheetFlow ? 'host' : 'pane'} onHostBackChange={hostBack ? onSignInBackChange : undefined}
                    onPrimaryChange={sheetFlow ? slots.setPrimary : undefined} />;
                break;
            case 'use_service_as_home':
                pane = <UseServiceAsHomeBody service={service} shouldFocusNewHome={flow.shouldFocusNewHome} onDone={onClose} />;
                break;
            case 'server_home':
                pane = sheetFlow ? (
                    <ServerHomePane testID={`${props.testID}.serverHome`} onHomeReady={homeMade} where={slots.place}
                        onPrimaryChange={slots.setPrimary} onSetupHeadingChange={slots.setSetupHeading} onSetupBackChange={slots.setSetupBack} />
                ) : <ServerHomePane testID={`${props.testID}.serverHome`} onHomeReady={homeMade} />;
                break;
        }
    }

    if (sheetFlow && props.setChrome) {
        return <HomeAddFlowSheet testID={props.testID} flow={flow} slots={slots} places={places}
            presentPath={(path, size) => pathPresentation(service, path, theme.colors.text.primary, size)}
            pane={pane} notice={personalHomeNotice} setChrome={props.setChrome}
            onClose={onClose} onFocusedHome={onFocusedHome} onShowAllHomes={onShowAllHomes} />;
    }
    if (props.layout === 'sheet') {
        return <View testID={`${props.testID}.${flow.pane.pane}`} style={styles.sheet}>{personalHomeNotice}{pane}</View>;
    }
    if (props.layout === 'step') {
        return <JourneyPanePresentationContext.Provider value="step">
            <View testID={`${props.testID}.${flow.pane.pane}`} style={styles.page}>{personalHomeNotice}{pane}</View>
        </JourneyPanePresentationContext.Provider>;
    }

    if (props.layout === 'panel') {
        const offersHosted = flow.paths.some((path) => path.id === 'use_service_as_home');
        return (
            <SetupPathPanel
                testID={props.testID}
                title={t('homesJourneys.alreadyUseTitle')}
                paths={paths.filter((path) => ALREADY_USE_PATHS.has(path.id))}
                active={active}
                onChoose={flow.choosePath}
                pane={<>{personalHomeNotice}{pane}</>}
                foot={offersHosted ? (
                    <View style={styles.foot}>
                        <Text style={styles.footText}>{t('homesJourneys.hostedPrompt')}</Text>
                        <PaneLink
                            testID={`${props.testID}.use-service-as-home`}
                            label={t('homesJourneys.useServiceAsAHome', { service: service.name })}
                            onPress={() => flow.choosePath('use_service_as_home')}
                        />
                    </View>
                ) : null}
                onClose={onClose}
            />
        );
    }

    return (
        <View testID={props.testID} style={styles.page}>
            {personalHomeNotice}
            {phone ? phonePaths : <SelectionTiles<AddHomePath>
                testIdPrefix={`${props.testID}.path`}
                accessibilityLabel={t('addFlows.addHome')}
                density="compact"
                minimumColumns={2}
                maximumColumns={2}
                options={paths.map((path) => ({ id: path.id, title: path.title, subtitle: path.subtitle, mark: path.glyph }))}
                value={active}
                onChange={(next) => { if (next) flow.choosePath(next); }}
            />}
            <View style={styles.pane}>{pane}</View>
        </View>
    );
}

const styles = StyleSheet.create((theme) => ({
    page: {
        gap: theme.space.s20,
    },
    sheet: {
        paddingHorizontal: theme.space.s20,
        paddingTop: theme.space.s4,
        paddingBottom: theme.space.s20,
    },
    foot: {
        flexDirection: 'row',
        flexWrap: 'wrap',
        columnGap: theme.space.s4,
    },
    footText: {
        ...Typography.variant('meta'),
        color: theme.colors.text.secondary,
    },
    pane: {
        minWidth: 0,
    },
}));

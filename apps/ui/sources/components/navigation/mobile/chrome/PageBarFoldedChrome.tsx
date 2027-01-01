import * as React from 'react';
import { View, type StyleProp, type ViewStyle } from 'react-native';

import { useMountedScopeActionCommand } from '@/components/approvals/useMountedScopeActionCommand';
import { usePresentedDetailNavigationChrome } from '@/components/appShell/rightSidebar/usePresentedDetailNavigation';
import { useDestinationFocus } from '@/components/appShell/workspace/destinationInstanceContext';
import { useLayoutPresentationActive } from '@/components/ui/presentation/PluginSurfaceFocusEligibility';
import { useMobileWorkspaceExperienceState } from '@/components/workspaceCockpit/useMobileWorkspaceExperienceState';
import { useIsInsideModalBoundary } from '@/modal/context/ModalBoundaryContext';
import { useDeviceType } from '@/utils/platform/responsive';
import { CockpitBarFoldedContext, useReportPageBarFoldsChrome, useReportPageBarShown } from './pageBarChromeFold';

/** Whether a page's own bottom bar stands on the page on screen: never one of a retained page, nor one inside a modal. */
export function usePageBarOnScreen(shown = true): boolean {
    const inModal = useIsInsideModalBoundary();
    const presented = useLayoutPresentationActive();
    const focused = useDestinationFocus();
    return shown && !inModal && presented && focused;
}

/**
 * A page's own bottom bar takes the phone's bottom while it is the page on screen; a modal's bar never does.
 * `shown` is false while a bar that comes and goes (a selection bar with nothing selected) is away.
 */
export function useClaimPhoneBottomForPageBar(shown = true, covered = false): boolean {
    const phone = useDeviceType() === 'phone';
    const onScreen = usePageBarOnScreen(shown);
    const claims = onScreen && phone;
    useReportPageBarShown(onScreen && !(phone && covered));
    useReportPageBarFoldsChrome(claims);
    return claims;
}

/**
 * The detail page's bar, folded to one More inside the page's own bottom bar (FIN N4): the page keeps its way
 * between Map and Steps (or any page), and only one bar stands at the bottom. Draws nothing on a page with no
 * detail navigation.
 */
export function PageBarFoldedChrome(props: Readonly<{ style?: StyleProp<ViewStyle> }>) {
    const node = usePresentedPhoneBar();
    return node ? <View style={props.style}><CockpitBarFoldedContext.Provider value={true}>{node}</CockpitBarFoldedContext.Provider></View> : null;
}

/**
 * The same bar folded to one button of the page's own line at the top, for a page that keeps nothing at its foot: no
 * bar stands at the bottom while it shows (lab agents-at-work 11-5 at 390).
 */
export function PageHeadFoldedChrome() {
    const node = usePresentedPhoneBar();
    // It takes the bottom's bar away without standing there itself.
    useClaimPhoneBottomForPageBar(node !== null, true);
    return node ? <CockpitBarFoldedContext.Provider value="head">{node}</CockpitBarFoldedContext.Provider> : null;
}

function usePresentedPhoneBar(): React.ReactElement | null {
    const chrome = usePresentedDetailNavigationChrome();
    const execute = useMountedScopeActionCommand(chrome?.scope ?? null);
    const { cockpitEnabled } = useMobileWorkspaceExperienceState();
    return chrome && cockpitEnabled ? chrome.phoneChrome(execute)?.node ?? null : null;
}

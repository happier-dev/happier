import * as React from 'react';
import { View } from 'react-native';

import { CorePluginUiPresentationScope } from '@/components/plugins/surfaces/CorePluginUiPresentationScope';
import { RoundButtonSizeScope } from '@/components/ui/buttons/RoundButton';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import type { CustomModalChromeCardConfig, CustomModalChromeConfig } from '@/modal/types';

import { ModalCardFlowBackContext } from './ModalCardFooterActions';
import { FlowSheetPageGutterScope, useFlowSheetFooterTopPx } from './ModalCardFrame';
import { ModalCardHeader } from './ModalCardHeader';

export type ModalCardPageFlowSetChrome = (chrome: CustomModalChromeConfig | null) => void;

/**
 * A flow sheet's body placed on a page instead of in a card (Settings › Machines › Add a machine on a wide screen).
 * The flow publishes the same `setChrome` card chrome it gives a sheet; this draws it in the page's one section: the
 * step dots and question head (no brand band and no close, since the page header keeps the way out), the body on the
 * section's edge, and the footer with the flow's Back. `render` should be stable; it is called again when it changes.
 */
export function ModalCardPageFlow(props: Readonly<{
    testID?: string;
    render: (setChrome: ModalCardPageFlowSetChrome) => React.ReactNode;
}>): React.ReactElement {
    const [chrome, setCardChrome] = React.useState<CustomModalChromeCardConfig | null>(null);
    const setChrome = React.useCallback<ModalCardPageFlowSetChrome>((next) => {
        setCardChrome(next?.kind === 'card' ? next : null);
    }, []);
    const { render } = props;
    // The body publishes the chrome, so a chrome change re-renders only this host, never the body it already rendered.
    const body = React.useMemo(() => render(setChrome), [render, setChrome]);
    const footerTop = useFlowSheetFooterTopPx();
    const head = chrome !== null && (chrome.title != null || chrome.subtitle != null || chrome.headerTop != null) ? chrome : null;
    return (
        <ItemGroup surface="none">
            <CorePluginUiPresentationScope inherit>
                <View testID={props.testID}>
                    {head ? (
                        <ModalCardHeader
                            presentation="question"
                            placement="page"
                            top={head.headerTop}
                            title={head.title}
                            subtitle={head.subtitle}
                            subtitleLines={head.subtitleLines}
                            titleTestID={head.titleTestID}
                            subtitleTestID={head.subtitleTestID}
                        />
                    ) : null}
                    <FlowSheetPageGutterScope>{body}</FlowSheetPageGutterScope>
                    {chrome?.footer != null ? (
                        <View testID={props.testID ? `${props.testID}.footer` : undefined} style={{ paddingTop: footerTop }}>
                            <ModalCardFlowBackContext.Provider value={chrome.back ?? null}>
                                <RoundButtonSizeScope size="normal" presentation="uniform">{chrome.footer}</RoundButtonSizeScope>
                            </ModalCardFlowBackContext.Provider>
                        </View>
                    ) : null}
                </View>
            </CorePluginUiPresentationScope>
        </ItemGroup>
    );
}

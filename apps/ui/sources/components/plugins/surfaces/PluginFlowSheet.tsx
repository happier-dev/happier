import * as React from 'react';
import { View } from 'react-native';
import type { FlowSheetProps } from '@happier-dev/plugin-ui/components';
import { CustomModal } from '@/modal/components/CustomModal';
import { useFlowSheetGutterPx } from '@/modal/components/card/ModalCardFrame';
import { PageModalPortal } from '@/modal/portal/PageModalPortal';
import { PluginModalCardFooterSlotContext, useOfferedPluginModalCardFooter, usePluginModalCardFooterSlot } from './pluginModalCardFooterSlot';

function FlowBody(props: Readonly<{ children?: React.ReactNode }>) {
    const gutter = useFlowSheetGutterPx();
    return <View style={{ paddingHorizontal: gutter }}>{props.children}</View>;
}

/** Presentation only: CustomModal owns placement, focus, dismissal and the real ModalCardFrame. */
export function PluginFlowSheet(props: FlowSheetProps) {
    const close = React.useCallback(() => props.onOpenChange(false), [props.onOpenChange]);
    // A form in the body that owns its actions has them pinned here; the sheet's own footer stays its author's.
    const slot = usePluginModalCardFooterSlot();
    const offered = useOfferedPluginModalCardFooter(slot);
    return <PageModalPortal><PluginModalCardFooterSlotContext.Provider value={props.footer === undefined ? slot.set : null}>
        <CustomModal visible={props.open} onClose={close} config={{
            id: 'plugin-flow-sheet', type: 'custom', component: FlowBody,
            props: { children: props.children }, accessibilityLabel: props.title, webPlacement: 'top',
            chrome: { kind: 'card', header: 'question', title: props.title, subtitle: props.subtitle,
                headerTop: props.headerTop, footer: props.footer ?? offered ?? undefined, screenKey: props.screenKey,
                dimensions: { size: 'md' }, phonePresentation: 'sheet', scrollHost: 'bounded', bodyScroll: 'auto',
                testID: props.testID },
        }} />
    </PluginModalCardFooterSlotContext.Provider></PageModalPortal>;
}

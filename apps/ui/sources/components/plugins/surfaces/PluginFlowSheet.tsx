import * as React from 'react';
import { View } from 'react-native';
import type { FlowSheetProps } from '@happier-dev/plugin-ui/components';
import { CustomModal } from '@/modal/components/CustomModal';
import { useFlowSheetGutterPx } from '@/modal/components/card/ModalCardFrame';
import { PluginModalCardFooterSlotContext } from './pluginModalCardFooterSlot';

function FlowBody(props: Readonly<{ children?: React.ReactNode }>) {
    const gutter = useFlowSheetGutterPx();
    return <View style={{ paddingHorizontal: gutter }}>{props.children}</View>;
}

/** Presentation only: CustomModal owns placement, focus, dismissal and the real ModalCardFrame. */
export function PluginFlowSheet(props: FlowSheetProps) {
    const close = React.useCallback(() => props.onOpenChange(false), [props.onOpenChange]);
    return <PluginModalCardFooterSlotContext.Provider value={null}>
        <CustomModal visible={props.open} onClose={close} config={{
            id: 'plugin-flow-sheet', type: 'custom', component: FlowBody,
            props: { children: props.children }, accessibilityLabel: props.title, webPlacement: 'top',
            chrome: { kind: 'card', header: 'question', title: props.title, subtitle: props.subtitle,
                headerTop: props.headerTop, footer: props.footer, screenKey: props.screenKey,
                dimensions: { size: 'md' }, phonePresentation: 'sheet', scrollHost: 'bounded', bodyScroll: 'auto',
                testID: props.testID },
        }} />
    </PluginModalCardFooterSlotContext.Provider>;
}

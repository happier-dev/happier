import * as React from 'react';
import { View } from 'react-native';
import { Button, FlowSheet, ModalCardFooterActions, Row, Text } from '@happier-dev/plugin-ui';
import { CustomModal } from '@/modal/components/CustomModal';
import { useFlowSheetGutterPx } from '@/modal/components/card/ModalCardFrame';

function SpecimenBody() {
    return <Text>The source will be available to everyone working in this project.</Text>;
}

function CoreSpecimenBody() {
    const gutter = useFlowSheetGutterPx();
    return <View style={{ paddingHorizontal: gutter }}><SpecimenBody /></View>;
}

/** Open either presentation full size to compare the plugin bridge with the core sheet. */
export function FlowSheetSpecimen() {
    const [opened, setOpened] = React.useState<'plugin' | 'core' | null>(null);
    const close = React.useCallback(() => setOpened(null), []);
    const changeOpen = React.useCallback((open: boolean) => setOpened(open ? 'plugin' : null), []);
    const footer = <ModalCardFooterActions cancel={{ onPress: close }} note="Available in this project">
        <Button title="Connect source" variant="primary" onPress={close} testID="flow-sheet-specimen-connect" />
    </ModalCardFooterActions>;
    return <>
        <Row>
            <Button title="Open plugin flow sheet" onPress={() => setOpened('plugin')} testID="flow-sheet-specimen-plugin" />
            <Button title="Open core flow sheet" onPress={() => setOpened('core')} testID="flow-sheet-specimen-core" />
        </Row>
        <FlowSheet open={opened === 'plugin'} onOpenChange={changeOpen} title="Connect this source?"
            subtitle="Choose how this project gets its updates." screenKey="connect" footer={footer}
            testID="flow-sheet-specimen-plugin-frame"><SpecimenBody /></FlowSheet>
        <CustomModal visible={opened === 'core'} onClose={close} config={{
            id: 'flow-sheet-specimen-core', type: 'custom', component: CoreSpecimenBody, webPlacement: 'top',
            chrome: { kind: 'card', header: 'question', title: 'Connect this source?',
                subtitle: 'Choose how this project gets its updates.', screenKey: 'connect', footer,
                dimensions: { size: 'md' }, phonePresentation: 'sheet', scrollHost: 'bounded', bodyScroll: 'auto',
                testID: 'flow-sheet-specimen-core-frame' },
        }} />
    </>;
}

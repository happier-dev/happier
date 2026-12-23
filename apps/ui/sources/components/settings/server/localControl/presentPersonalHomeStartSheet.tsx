import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';

import { ActivitySpinner } from '@/components/ui/feedback/ActivitySpinner';
import { retryableLazy } from '@/components/ui/performance/retryableLazy';
import { Modal } from '@/modal';
import type { CustomModalInjectedProps } from '@/modal/types';
import { t } from '@/text';

// The runtime controls load when the sheet opens, not in every page that can say a Home is unreachable.
const LazyRuntimeControlSection = retryableLazy(async () => ({
    default: (await import('./PersonalHomeRuntimeControlSection')).PersonalHomeRuntimeControlSection,
}));

type PersonalHomeStartSheetProps = Readonly<{ homeLabel: string; onRunning: () => void }>;

function PersonalHomeStartSheet(props: PersonalHomeStartSheetProps & CustomModalInjectedProps) {
    const { onClose, onRunning } = props;
    return <React.Suspense fallback={<View style={{ minHeight: 160, alignItems: 'center', justifyContent: 'center' }}><ActivitySpinner /></View>}>
        <View style={styles.body}>
            <LazyRuntimeControlSection
                homeLabel={props.homeLabel}
                startOnly
                onStatusChange={(status) => {
                    if (status?.healthy !== true) return;
                    onRunning();
                    onClose();
                }}
            />
        </View>
    </React.Suspense>;
}

/** Starts the Home this computer hosts, over the page that says it does not answer. */
export function presentPersonalHomeStartSheet(props: PersonalHomeStartSheetProps): string {
    return Modal.show({
        component: PersonalHomeStartSheet,
        props,
        chrome: {
            kind: 'card',
            header: 'band',
            material: 'overContent',
            phonePresentation: 'sheet',
            testID: 'personal-home-start-sheet',
            title: props.homeLabel,
            scrollHost: 'bounded',
            bodyScroll: 'auto',
            dimensions: { size: 'md' },
        },
        closeOnBackdrop: true,
        webPlacement: 'top',
    });
}

const styles = StyleSheet.create({
    body: { paddingBottom: 16 },
});

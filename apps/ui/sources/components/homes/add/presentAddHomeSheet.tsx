import * as React from 'react';
import { View } from 'react-native';

import { ActivitySpinner } from '@/components/ui/feedback/ActivitySpinner';
import { retryableLazy } from '@/components/ui/performance/retryableLazy';
import { Modal } from '@/modal';
import { t } from '@/text';

import type { CustomModalChromeCardConfig } from '@/modal/types';

import type { AddHomePath } from './addHomeFlowModel';
import type { AddHomeSheetProps } from './AddHomeSheetContent';

// Every opener (Settings, the Home switcher, Team and Project entries, links) imports this presenter; the form and its
// panes load when the sheet opens, not in each opener's bundle.
const LazyAddHomeSheetContent = retryableLazy(async () => ({ default: (await import('./AddHomeSheetContent')).AddHomeSheetContent }));

function AddHomeSheet(props: AddHomeSheetProps) {
    return <React.Suspense fallback={<View style={{ flex: 1, alignItems: 'center', justifyContent: 'center' }}><ActivitySpinner /></View>}>
        <LazyAddHomeSheetContent {...props} />
    </React.Suspense>;
}

/** The sheet's frame, before its first step sets the head (also the `/dev/add-home-sheet` specimen's). */
export function createAddHomeSheetChrome(): CustomModalChromeCardConfig {
    return {
        kind: 'card',
        header: 'question',
        material: 'overContent',
        phonePresentation: 'sheet',
        testID: 'add-home-sheet',
        title: t('addFlows.addHome'),
        scrollHost: 'bounded',
        bodyScroll: 'auto',
        dimensions: { size: 'md' },
    };
}

/**
 * Add a Home as a flow sheet (FLOW-GRAMMAR-DECISIONS-1203): md wide, top-placed on the web, a bounded bottom sheet on
 * a phone, over whatever page opened it. The form sets each step's head and footer.
 */
export function presentAddHomeSheet(input: Readonly<{ initialPath?: AddHomePath; initialAddress?: string }> = {}): string {
    return Modal.show({
        component: AddHomeSheet,
        props: { initialPath: input.initialPath, initialAddress: input.initialAddress },
        chrome: createAddHomeSheetChrome(),
        closeOnBackdrop: true,
        webPlacement: 'top',
    });
}

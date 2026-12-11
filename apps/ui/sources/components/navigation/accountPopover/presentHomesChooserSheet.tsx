import * as React from 'react';
import { View } from 'react-native';

import { ActivitySpinner } from '@/components/ui/feedback/ActivitySpinner';
import { retryableLazy } from '@/components/ui/performance/retryableLazy';
import { Modal } from '@/modal';
import type { CustomModalInjectedProps } from '@/modal/types';
import { t } from '@/text';

// The Home/account content loads when the sheet opens, not in every page that can offer another Home.
const LazyConnectionStatusControl = retryableLazy(async () => ({
    default: (await import('@/components/navigation/ConnectionStatusControl')).ConnectionStatusControl,
}));

function HomesChooserSheet(props: CustomModalInjectedProps) {
    return <React.Suspense fallback={<View style={{ minHeight: 160, alignItems: 'center', justifyContent: 'center' }}><ActivitySpinner /></View>}>
        <LazyConnectionStatusControl variant="page" onDismiss={props.onClose} />
    </React.Suspense>;
}

/**
 * Account & Homes as a sheet over whatever page asked for another Home: the same identity, Homes and Add a Home as the
 * desktop popover and the phone's `/homes` page (`ConnectionStatusControl`), for a page that has no trigger of its own,
 * such as a Home that cannot be reached. Switching Homes or following one of its links closes it.
 */
export function presentHomesChooserSheet(): string {
    return Modal.show({
        component: HomesChooserSheet,
        props: {},
        chrome: {
            kind: 'card',
            header: 'band',
            material: 'overContent',
            phonePresentation: 'sheet',
            testID: 'homes-chooser-sheet',
            title: t('accountPopover.pageTitle'),
            scrollHost: 'bounded',
            bodyScroll: 'auto',
            dimensions: { size: 'md' },
        },
        closeOnBackdrop: true,
        webPlacement: 'top',
    });
}

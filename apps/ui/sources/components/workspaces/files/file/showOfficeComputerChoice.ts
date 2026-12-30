import type * as React from 'react';

import { Modal } from '@/modal';
import type { CustomModalCallerProps, CustomModalInjectedProps } from '@/modal/types';

/** The one window that asks where a file is changed while its computer is off. */
export function showOfficeComputerChoice<P extends CustomModalInjectedProps>(component: React.ComponentType<P>,
    props: CustomModalCallerProps<P>): void {
    Modal.show({
        component, props, webPlacement: 'top',
        chrome: {
            kind: 'card', header: 'question', phonePresentation: 'sheet', scrollHost: 'bounded', bodyScroll: 'auto',
            dimensions: { size: 'md', width: 480 },
        },
    });
}

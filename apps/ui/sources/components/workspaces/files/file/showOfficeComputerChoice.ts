import type * as React from 'react';

import { Modal } from '@/modal';
import type { CustomModalInjectedProps } from '@/modal/types';

/** The one window that asks where a file is changed while its computer is off. */
export function showOfficeComputerChoice<P extends CustomModalInjectedProps>(component: React.ComponentType<P>,
    props: Omit<P, keyof CustomModalInjectedProps>): void {
    Modal.show({
        component, props, webPlacement: 'top',
        chrome: {
            kind: 'card', header: 'question', phonePresentation: 'sheet', scrollHost: 'bounded', bodyScroll: 'auto',
            dimensions: { size: 'md', width: 480 },
        },
    });
}

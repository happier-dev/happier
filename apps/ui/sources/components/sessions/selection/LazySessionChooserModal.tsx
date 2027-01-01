import * as React from 'react';

import { retryableLazy } from '@/components/ui/performance/retryableLazy';

import type { SessionChooserModalProps } from './SessionChooserModal';

const Chooser = retryableLazy(async () => ({
    default: (await import('./SessionChooserModal')).SessionChooserModal,
}));

export function LazySessionChooserModal(props: SessionChooserModalProps) {
    return <React.Suspense fallback={null}><Chooser {...props} /></React.Suspense>;
}

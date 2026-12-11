import * as React from 'react';

import { Modal, type CustomModalInjectedProps } from '@/modal';
import type { ManagedMachineFlowRequest } from './ManagedOneOffMachineFlow';

const LazyManagedOneOffMachineFlowModal = React.lazy(() =>
  import('./ManagedOneOffMachineFlow').then((module) => ({
    default: module.ManagedOneOffMachineFlowModal,
  })),
);

function ManagedOneOffMachineFlowLazyModal(
  props: CustomModalInjectedProps & ManagedMachineFlowRequest,
): React.ReactElement {
  return (
    <React.Suspense fallback={null}>
      <LazyManagedOneOffMachineFlowModal {...props} />
    </React.Suspense>
  );
}

/**
 * Opens the one-off flow as its own sheet synchronously while deferring the configurator
 * implementation chunk until the modal mounts.
 */
export function presentManagedOneOffMachineFlow(request: ManagedMachineFlowRequest): void {
  Modal.show({ component: ManagedOneOffMachineFlowLazyModal, props: request, webPlacement: 'top' });
}

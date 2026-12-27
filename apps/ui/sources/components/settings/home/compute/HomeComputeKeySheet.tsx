import * as React from 'react';

import { COMPUTE_KEY_SHEET, ComputeKeySheet } from '@/components/settings/compute/ComputeKeySheet';
import type { ComputeKeySheetTarget } from '@/components/settings/compute/computeOwner';
import type { HomeAdministrationContext } from '@/components/settings/home/governance/homeAdministrationContext';
import { Modal, type CustomModalInjectedProps } from '@/modal';

import { useHomeComputeOwner } from './useHomeCompute';

type SheetProps = Readonly<{ context: HomeAdministrationContext; target: ComputeKeySheetTarget }>;

function HomeComputeKeySheet({ context, ...sheet }: SheetProps & CustomModalInjectedProps) {
  return <ComputeKeySheet {...sheet} owner={useHomeComputeOwner(context)} />;
}

export function showHomeComputeKeySheet(props: SheetProps): void {
  Modal.show({ ...COMPUTE_KEY_SHEET, component: HomeComputeKeySheet, props });
}

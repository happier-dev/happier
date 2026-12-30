import * as React from 'react';

import { COMPUTE_KEY_SHEET, ComputeKeySheet } from '@/components/settings/compute/ComputeKeySheet';
import type { ComputeKeySheetTarget } from '@/components/settings/compute/computeOwner';
import type { HomeAdministrationContext } from '@/components/settings/home/governance/homeAdministrationContext';
import { Modal, type CustomModalInjectedProps } from '@/modal';

import { HomeComputeAccessChoice } from './HomeComputeAudience';
import { useHomeComputeOwner } from './useHomeCompute';

type SheetProps = Readonly<{ context: HomeAdministrationContext; target: ComputeKeySheetTarget }>;

function HomeComputeKeySheet({ context, ...sheet }: SheetProps & CustomModalInjectedProps) {
  const owner = useHomeComputeOwner(context);
  const { read } = owner.state;
  // Plans decide on their own who may use a provider; there is nothing to choose here then.
  return <ComputeKeySheet {...sheet} owner={owner}
    audience={read && !read.plansDecide ? <HomeComputeAccessChoice context={context} owner={owner} access={read.access} /> : undefined} />;
}

export function showHomeComputeKeySheet(props: SheetProps): void {
  Modal.show({ ...COMPUTE_KEY_SHEET, component: HomeComputeKeySheet, props });
}

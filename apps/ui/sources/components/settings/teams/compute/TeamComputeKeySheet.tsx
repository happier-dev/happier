import * as React from 'react';

import { COMPUTE_KEY_SHEET, ComputeKeySheet } from '@/components/settings/compute/ComputeKeySheet';
import type { ComputeKeySheetTarget } from '@/components/settings/compute/computeOwner';
import { Modal, type CustomModalInjectedProps } from '@/modal';

import type { TeamSectionContext } from '../teamSectionContext';
import { useTeamComputeOwner } from './useTeamComputeOwner';

type SheetProps = Readonly<{ context: TeamSectionContext; target: ComputeKeySheetTarget }>;

function TeamComputeKeySheet({ context, ...sheet }: SheetProps & CustomModalInjectedProps) {
  return <ComputeKeySheet {...sheet} owner={useTeamComputeOwner(context)} />;
}

export function showTeamComputeKeySheet(props: SheetProps): void {
  Modal.show({ ...COMPUTE_KEY_SHEET, component: TeamComputeKeySheet, props });
}

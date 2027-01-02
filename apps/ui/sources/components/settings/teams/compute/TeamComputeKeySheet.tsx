import * as React from 'react';

import { ComputeKeySheet, showComputeKeySheet, type ComputeKeySheetInjectedProps } from '@/components/settings/compute/ComputeKeySheet';
import type { ComputeChangeResult, ComputeKeySheetTarget } from '@/components/settings/compute/computeOwner';

import type { TeamSectionContext } from '../teamSectionContext';
import { useTeamComputeOwner } from './useTeamComputeOwner';

type SheetProps = Readonly<{ context: TeamSectionContext; target: ComputeKeySheetTarget }>;

function TeamComputeKeySheet({ context, ...sheet }: SheetProps & ComputeKeySheetInjectedProps) {
  return <ComputeKeySheet {...sheet} owner={useTeamComputeOwner(context)} />;
}

export function showTeamComputeKeySheet(props: SheetProps): Promise<ComputeChangeResult> {
  return showComputeKeySheet((sheet) => <TeamComputeKeySheet {...props} {...sheet} />);
}

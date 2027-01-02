import * as React from 'react';

import { ComputeKeySheet, showComputeKeySheet, type ComputeKeySheetInjectedProps } from '@/components/settings/compute/ComputeKeySheet';
import type { ComputeChangeResult, ComputeKeySheetTarget } from '@/components/settings/compute/computeOwner';
import type { HomeAdministrationContext } from '@/components/settings/home/governance/homeAdministrationContext';

import { HomeComputeAccessChoice } from './HomeComputeAudience';
import { useHomeComputeOwner } from './useHomeCompute';

type SheetProps = Readonly<{ context: HomeAdministrationContext; target: ComputeKeySheetTarget }>;

function HomeComputeKeySheet({ context, ...sheet }: SheetProps & ComputeKeySheetInjectedProps) {
  const owner = useHomeComputeOwner(context);
  const { read } = owner.state;
  // Plans decide on their own who may use a provider; there is nothing to choose here then.
  return <ComputeKeySheet {...sheet} owner={owner}
    audience={read && !read.plansDecide ? <HomeComputeAccessChoice context={context} owner={owner} access={read.access} /> : undefined} />;
}

export function showHomeComputeKeySheet(props: SheetProps): Promise<ComputeChangeResult> {
  return showComputeKeySheet((sheet) => <HomeComputeKeySheet {...props} {...sheet} />);
}

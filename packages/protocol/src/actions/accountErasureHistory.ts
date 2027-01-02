export function projectAccountErasureHistory(receipt: Readonly<{
  status: 'cancelled' | 'deleted' | 'deleted_cleanup_pending' | 'disabled_pending_completion';
  unconfirmedExternalSteps?: readonly unknown[];
  unconfirmedMachines?: readonly unknown[];
  deploymentsMayRemain?: true;
}>) {
  if (receipt.status === 'cancelled') return;
  return receipt.status !== 'deleted' || receipt.unconfirmedExternalSteps?.length || receipt.unconfirmedMachines?.length
    || receipt.deploymentsMayRemain ? 'partly' : 'done';
}

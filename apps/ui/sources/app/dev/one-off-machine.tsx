import * as React from 'react';
import { View } from 'react-native';

import { isDevRouteEnabled } from '@/auth/routing/devRoutePolicy';
import { ManagedOneOffMachineFlowModal } from '@/components/settings/machines/managed/ManagedOneOffMachineFlow';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { Modal } from '@/modal';
import { useServerCredentialAccountScopeBinding } from '@/sync/domains/scope/useServerCredentialAccountScopes';
import { getActiveServerId } from '@/sync/domains/server/serverProfiles';

/**
 * Specimen of the one-off machine flow (lab machine-pick-1204 o-1…): the real flow modal New Session opens from its
 * machine picker, for the signed-in Account's active Home, with its live catalog. Nothing is created: Use is a no-op.
 */
export default function OneOffMachineScreen() {
  const serverId = getActiveServerId();
  const { binding } = useServerCredentialAccountScopeBinding(serverId);
  const accountId = binding?.accountId ?? null;
  const open = React.useCallback(() => {
    if (!accountId) return;
    Modal.show({ component: ManagedOneOffMachineFlowModal,
      props: { serverId, preset: null, accountId, onUse: () => {}, startsSession: false } });
  }, [serverId, accountId]);
  React.useEffect(() => {
    if (isDevRouteEnabled()) open();
  }, [open]);
  if (!isDevRouteEnabled()) return null;
  return (
    <View testID="dev-one-off-machine" style={{ padding: 24, alignItems: 'flex-start' }}>
      <RoundButton title="One-off machine…" onPress={open} />
    </View>
  );
}

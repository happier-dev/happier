import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';
import type { OrganizationPolicyMachineSummaryV1 } from '@happier-dev/protocol/machines/machinePublishedContentV1';

import { OrganizationPolicyMachineNotice } from '@/components/organizationPolicy/OrganizationPolicyMachineNotice';
import { ItemList } from '@/components/ui/lists/ItemList';

/** A Machine an organization manages, as its daemon reports the policy it applies. */
const MANAGED: OrganizationPolicyMachineSummaryV1 = {
  status: 'managed',
  organization: 'Acme Corp',
  supportUrl: 'https://help.acme.example/engineering',
  lockedFields: ['sessionDefaults', 'accountService'],
  limits: {
    permissionCeiling: 'acceptEdits',
    allowedAgents: ['claude', 'codex'],
  },
};
const INVALID: OrganizationPolicyMachineSummaryV1 = { status: 'invalid' };

/**
 * Dev-only: a Machine's organization policy through the real notice. `?placement=composer` the quiet lines above
 * the New Session composer (managed, then a policy file that failed to load); `section` (default) the Machine
 * Details section for a managed Machine. No device policy is read.
 */
export function OrganizationPolicySpecimen(
  props: Readonly<{ placement: 'composer' | 'section' }>,
) {
  if (props.placement === 'composer') {
    return (
      <View style={styles.composer} testID="dev-organization-policy-composer">
        <OrganizationPolicyMachineNotice
          summary={MANAGED}
          placement="composer"
        />
        <OrganizationPolicyMachineNotice
          summary={INVALID}
          placement="composer"
        />
      </View>
    );
  }
  return (
    <ItemList testID="dev-organization-policy-section">
      <OrganizationPolicyMachineNotice summary={MANAGED} placement="section" />
      <OrganizationPolicyMachineNotice summary={INVALID} placement="section" />
    </ItemList>
  );
}

const styles = StyleSheet.create((theme) => ({
  composer: {
    flex: 1,
    justifyContent: 'flex-end',
    gap: theme.space.s16,
    padding: theme.space.s16,
    backgroundColor: theme.colors.background.canvas,
  },
}));

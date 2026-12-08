import { useLocalSearchParams } from 'expo-router';
import * as React from 'react';

import { OrganizationPolicySpecimen } from '@/components/dev/organizationPolicy/OrganizationPolicySpecimen';

/** Dev-only: a Machine's organization policy notice. `?placement=composer|section`. */
export default function OrganizationPolicyDevScreen() {
  const params = useLocalSearchParams<{ placement?: string }>();
  return (
    <OrganizationPolicySpecimen
      placement={params.placement === 'composer' ? 'composer' : 'section'}
    />
  );
}

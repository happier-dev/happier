import * as React from 'react';

import { useMountedActionExecution } from '@/components/approvals/useMountedActionExecution';

export function useSpecimenBotTemplateExecution() {
  const execution = useMountedActionExecution(null);
  // Keep the template controls visible without an Account that can retain a draft.
  return React.useMemo(() => ({ ...execution, ready: true }), [execution]);
}

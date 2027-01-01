import { useEffect, useEffectEvent, useRef } from 'react';
import { usePluginHostApi, usePluginHostReadiness, usePluginSurfaceActivity } from '@happier-dev/plugin-ui';
import type { PluginError } from '@happier-dev/plugin-sdk';

import { isMachineUnreachable } from '../shell/windowState.js';

/** Reopen a detail read that settled with the host's Machine refusal. */
export function useTriageMachineReadRecovery(failure: PluginError | undefined, recover: () => void): void {
  const host = usePluginHostApi();
  const { active } = usePluginSurfaceActivity();
  const { pending, ready, revision } = usePluginHostReadiness();
  const previous = useRef({ host, revision });
  const recoverMachineFailure = useEffectEvent(() => {
    if (failure !== undefined && isMachineUnreachable(failure)) recover();
  });
  useEffect(() => {
    const readmitted = previous.current.host === host && previous.current.revision !== revision;
    previous.current = { host, revision };
    if (active && readmitted && !pending && ready === true) recoverMachineFailure();
  }, [active, host, pending, ready, revision]);
}

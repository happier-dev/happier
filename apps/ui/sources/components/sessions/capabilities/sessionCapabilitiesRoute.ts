import * as React from 'react';

import {
  useLocalSearchParams,
  useRouter,
} from '@/components/appShell/workspace/destinationRoute';

/** PD13: a sign-in that started from the session sheet returns to `session/<id>?capabilities=open`. */
export const SESSION_CAPABILITIES_OPEN_PARAM = 'capabilities';
export const SESSION_CAPABILITIES_OPEN_VALUE = 'open';

/** Offers a pending sign-in return to the focused composer and clears it after admission. */
export function useSessionCapabilitiesOpenRequest(open: () => boolean): () => void {
  const params = useLocalSearchParams<{ capabilities?: string | string[] }>();
  const router = useRouter();
  const value = params[SESSION_CAPABILITIES_OPEN_PARAM];
  const requested =
    (Array.isArray(value) ? value[0] : value) ===
    SESSION_CAPABILITIES_OPEN_VALUE;
  const consumed = React.useRef(false);
  React.useEffect(() => {
    if (!requested) consumed.current = false;
  }, [requested]);

  return React.useCallback(() => {
    if (!requested || consumed.current || !open()) return;
    consumed.current = true;
    router.setParams({ [SESSION_CAPABILITIES_OPEN_PARAM]: undefined });
  }, [open, requested, router]);
}

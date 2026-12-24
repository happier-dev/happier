import { useEffect, useRef } from 'react';
import { usePluginSurfaceActivity } from '@happier-dev/plugin-ui/hostApi';

/** The App keeps this page while another tab is shown; designs change there, so a list is read again on return. */
export function useReadOnReturn(read: (signal: AbortSignal) => void) {
  const { active } = usePluginSurfaceActivity();
  const latest = useRef(read);
  latest.current = read;
  const left = useRef(false);
  useEffect(() => {
    if (!active) return;
    const request = new AbortController();
    if (left.current) latest.current(request.signal);
    return () => {
      left.current = true;
      request.abort();
    };
  }, [active]);
}

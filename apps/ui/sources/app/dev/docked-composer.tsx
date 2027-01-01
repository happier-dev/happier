import * as React from 'react';
import { useLocalSearchParams } from 'expo-router';
import { retryableLazy } from '@/components/ui/performance/retryableLazy';
import { isDevRouteEnabled } from '@/auth/routing/devRoutePolicy';

const DockedComposerSpecimen = retryableLazy(async () => ({
  default: (await import('@/components/dev/sessions/DockedComposerSpecimen'))
    .DockedComposerSpecimen,
}));

/** Static dev-only QA entry for the docked new-session composer, outside authenticated mounts. `?kind=bot|session&page=home|transcript&theme=light|dark`, `&failure=short|refused|output|long`, `&setup=reopened|arrives`. */
export default function DockedComposerDevScreen() {
  const params = useLocalSearchParams<{
    kind?: string;
    page?: string;
    theme?: string;
    state?: string;
    failure?: string;
    setup?: string;
  }>();
  if (!isDevRouteEnabled()) return null;
  return (
    <React.Suspense fallback={null}>
      <DockedComposerSpecimen
        kind={params.kind === 'session' ? 'session' : 'bot'}
        page={params.page === 'transcript' ? 'transcript' : 'home'}
        theme={params.theme === 'light' ? 'light' : 'dark'}
        state={params.state}
        failure={params.failure}
        setup={params.setup}
      />
    </React.Suspense>
  );
}

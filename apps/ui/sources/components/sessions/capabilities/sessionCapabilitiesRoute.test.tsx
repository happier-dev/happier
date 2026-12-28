import * as React from 'react';
import { afterEach, expect, it, vi } from 'vitest';

import { renderScreen, standardCleanup } from '@/dev/testkit';
import { createExpoRouterMock } from '@/dev/testkit/mocks/router';

import { useSessionCapabilitiesOpenRequest } from './sessionCapabilitiesRoute';

const router = vi.hoisted(() => ({
  runtime: null as null | ReturnType<typeof createExpoRouterMock>,
}));
vi.mock('@/components/appShell/workspace/destinationRoute', () => ({
  useLocalSearchParams: () => router.runtime!.module.useLocalSearchParams(),
  useRouter: () => router.runtime!.module.useRouter(),
}));

afterEach(() => {
  standardCleanup();
});

it('keeps a sign-in return pending until the composer accepts it and consumes it once', async () => {
  router.runtime = createExpoRouterMock({ params: () => ({ id: 's1', capabilities: 'open' }) });
  const open = vi.fn<() => boolean>().mockReturnValueOnce(false).mockReturnValue(true);
  function Composer() {
    const offer = useSessionCapabilitiesOpenRequest(open);
    React.useEffect(() => {
      offer();
      offer();
      offer();
    }, [offer]);
    return null;
  }

  await renderScreen(<Composer />);
  expect(open).toHaveBeenCalledTimes(2);
  expect(router.runtime.spies.setParams).toHaveBeenCalledExactlyOnceWith({ capabilities: undefined });
  expect(router.runtime.state.params.capabilities).toBeUndefined();
});

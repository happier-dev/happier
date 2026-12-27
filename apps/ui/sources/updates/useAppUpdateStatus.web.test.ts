import { act } from 'react-test-renderer';
import { expect, it, vi } from 'vitest';

import { createRootLayoutFeaturesResponse, renderHook } from '@/dev/testkit';
import { useAppUpdateStatus } from './useAppUpdateStatus';

vi.mock('react-native', async () => {
    const { createReactNativeWebMock } = await import('@/dev/testkit/mocks/reactNative');
    return createReactNativeWebMock();
});

it('offers a reload after one manual check sees a newer served web deployment', async () => {
    let deploymentId = 'deployment_before';
    const readDeployment = vi.fn(async () => Response.json({ deploymentId }));
    vi.stubGlobal('fetch', async (input: RequestInfo | URL) =>
        input === '/.well-known/happier-ui-deployment'
            ? readDeployment()
            : Response.json(createRootLayoutFeaturesResponse()));
    try {
        const hook = await renderHook(() => useAppUpdateStatus());
        try {
            expect(readDeployment).toHaveBeenCalledOnce();
            expect(hook.getCurrent().model.item.state).toBe('upToDate');

            deploymentId = 'deployment_after';
            await act(async () => { await hook.getCurrent().checkNow(); });

            expect(hook.getCurrent().model).toMatchObject({
                channel: 'web-ui',
                item: { state: 'available', action: { kind: 'run', verb: 'reload' } },
            });
            expect(readDeployment).toHaveBeenCalledTimes(2);
        } finally {
            await hook.unmount();
        }
    } finally {
        vi.unstubAllGlobals();
    }
});

import { beforeEach, describe, expect, it, vi } from 'vitest';
import { APP_ICON_LIST_ACTION_ID_V1, APP_ICON_SET_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { createActionExecutor, type ActionExecutorDeps } from '@happier-dev/protocol/actions';

const native = vi.hoisted(() => ({
    supported: true,
    ignoresChange: false,
    current: null as string | null,
}));
vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeNativeMock({ platformOS: 'ios' }));
vi.mock('expo-modules-core', async importOriginal => ({
    ...await importOriginal<typeof import('expo-modules-core')>(),
    requireOptionalNativeModule: (name: string) => name === 'ExpoAlternateAppIcons' && native.supported ? {
        supportsAlternateIcons: true,
        getAppIconName: () => native.current,
        setAlternateAppIcon: async (name: string | null) => { if (!native.ignoresChange) native.current = name; return name; },
    } : null,
}));

const { createPlanActionDeps } = await import('./planActionDeps');
const { execute } = createActionExecutor({ planActions: createPlanActionDeps(undefined) } as ActionExecutorDeps);
const context = { surface: 'ui', authority: 'present_user', actionCaller: { kind: 'host' } } as const;

describe('device icon Actions', () => {
    beforeEach(() => { native.current = null; native.supported = true; native.ignoresChange = false; });

    it('sets a free icon through the installed native host and lists the resulting selection', async () => {
        await expect(execute(APP_ICON_SET_ACTION_ID_V1, { iconId: 'night' }, context)).resolves.toMatchObject({
            ok: true, result: { iconId: 'night' },
        });
        expect(await execute(APP_ICON_LIST_ACTION_ID_V1, {}, context)).toMatchObject({ ok: true, result: {
            supported: true, currentIconId: 'night', icons: [
                { id: 'default', locked: false }, { id: 'night', locked: false },
            ],
        } });
    });

    it('reports an older native build as unavailable', async () => {
        native.supported = false;
        expect(await execute(APP_ICON_LIST_ACTION_ID_V1, {}, context)).toMatchObject({ ok: true, result: { supported: false, icons: [] } });
        expect(await execute(APP_ICON_SET_ACTION_ID_V1, { iconId: 'night' }, context)).toMatchObject({ ok: false, errorCode: 'app_icon_unavailable' });
    });

    it('does not report success when the native host leaves the previous icon in place', async () => {
        native.ignoresChange = true;
        expect(await execute(APP_ICON_SET_ACTION_ID_V1, { iconId: 'night' }, context)).toMatchObject({ ok: false, errorCode: 'app_icon_change_failed' });
    });
});

import * as React from 'react';
import { expect, vi } from 'vitest';

import type { AuthCredentials } from '@/auth/storage/tokenStorage';
import type { RenderWithAppProvidersOptions } from '../render/renderWithAppProviders';

/** Wait for the mounted Settings writer before the test presses an Account control. */
export async function renderWithBoundAccountSettings<Screen>(
    render: (element: React.ReactElement, options: RenderWithAppProvidersOptions) => Promise<Screen>,
    element: React.ReactElement,
    account: Readonly<{ credentials: AuthCredentials; scope: Readonly<{ serverId: string }> }>,
    options: RenderWithAppProvidersOptions = {},
): Promise<Screen> {
    const { InjectedAuthProvider } = await import('@/auth/context/AuthContext');
    const { ServerCredentialAccountScopeBindingProvider, useServerCredentialAccountScopeBinding } =
        await import('@/sync/domains/scope/useServerCredentialAccountScopes');
    const { useSettingActionWriter } = await import('@/components/settings/catalog/useSettingActionWriter');
    const { credentials, scope: { serverId } } = account;
    const Wrapper = options.wrapper;
    let isCurrent: (() => boolean) | undefined;

    function Ready() {
        isCurrent = useSettingActionWriter().isCurrent;
        return null;
    }

    function AccountSettingsBoundary({ children }: React.PropsWithChildren) {
        const state = useServerCredentialAccountScopeBinding(serverId);
        return <InjectedAuthProvider credentials={credentials}>
            <ServerCredentialAccountScopeBindingProvider serverId={serverId} state={state}>
                <Ready />
                {Wrapper ? <Wrapper>{children}</Wrapper> : children}
            </ServerCredentialAccountScopeBindingProvider>
        </InjectedAuthProvider>;
    }

    const screen = await render(element, { ...options, wrapper: AccountSettingsBoundary });
    await vi.waitFor(() => expect(isCurrent?.()).toBe(true));
    return screen;
}

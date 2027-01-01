import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { renderScreen, standardCleanup } from '@/dev/testkit';
import { CurrentRouteLocationProvider } from '@/components/appShell/workspace/currentRouteLocation';
import { WorkspaceNavigationProvider, type WorkspaceNavigationContextValue } from '@/components/appShell/workspace/WorkspaceNavigationContext';
import { createWorkspaceState } from '@/components/appShell/workspace/workspaceState';
import { InjectedAuthProvider } from '@/auth/context/AuthContext';
import { TerminalConnectSurface } from './TerminalConnectSurface';

const navigation = vi.hoisted(() => ({ focused: true }));
vi.mock('expo-router/build/react-navigation/native/index', async () => {
    const { createReactNavigationNativeMock } = await import('@/dev/testkit/mocks/reactNavigation');
    return { ...createReactNavigationNativeMock(), useIsFocused: () => navigation.focused };
});

vi.mock('react-native', async () => {
    const { createReactNativeWebMock } = await import('@/dev/testkit/mocks/reactNative');
    return createReactNativeWebMock();
});
vi.mock('react-native-unistyles', async () => {
    const { createUnistylesMock } = await import('@/dev/testkit/mocks/unistyles');
    return createUnistylesMock();
});
vi.mock('@/text', async () => {
    const { createTextModuleMock } = await import('@/dev/testkit/mocks/text');
    return createTextModuleMock({ translate: (key, params) => params && 'home' in params ? `${key}(${params.home})` : key });
});

afterEach(() => {
    navigation.focused = true;
    standardCleanup();
});

describe('terminal pairing storage disclosure', () => {
    it('discloses server-readable storage instead of E2EE for a plain Account', async () => {
        const state = {
            kind: 'approval' as const,
            isLoading: false,
            storageMode: 'plain' as const,
            homeUrl: 'https://target-home.example.test',
            onApprove: vi.fn(),
            onReject: vi.fn(),
        };
        const screen = await renderScreen(<TerminalConnectSurface state={state} />);
        await screen.pressByTestIdAsync('terminal-connect-details');
        const content = screen.getTextContent();
        expect(content).toContain('terminal.plaintextStorageDescription');
        expect(content).toContain(state.homeUrl);
        expect(content).not.toContain('terminal.encryptedSessionContent');
    });

    it('discloses encryption for the target E2EE Account', async () => {
        const screen = await renderScreen(<TerminalConnectSurface state={{
            kind: 'approval',
            isLoading: false,
            storageMode: 'e2ee',
            homeUrl: 'https://target-home.example.test',
            onApprove: vi.fn(),
            onReject: vi.fn(),
        }} />);
        expect(screen.getTextContent()).toContain('terminal.encryptedSessionContent');
        expect(screen.getTextContent()).not.toContain('terminal.linkNameHint');
    });

    // Somebody may have been sent this link by another person: the question itself says where it leads.
    it('names the Home, with its address, in the question itself', async () => {
        const approval = { kind: 'approval' as const, isLoading: false, storageMode: 'e2ee' as const,
            homeUrl: 'https://target-home.example.test', onApprove: vi.fn(), onReject: vi.fn() };
        const named = await renderScreen(<TerminalConnectSurface state={{ ...approval, homeName: 'Fathom' }} />);
        expect(named.getTextContent()).toContain('Fathom (https://target-home.example.test)');
        const unnamed = await renderScreen(<TerminalConnectSurface state={approval} />);
        expect(unnamed.getTextContent()).toContain('terminal.connectLead(https://target-home.example.test)');
    });

    it.each([
        { homeUrl: 'http://192.168.10.11:3005', times: 1 },
        { homeUrl: 'http://home.tailnet.ts.net:3005', times: 1 },
        { homeUrl: 'https://target-home.example.test', times: 0 },
    ])('says $times time(s) that $homeUrl is not encrypted, before sign-in and in the question', async ({ homeUrl, times }) => {
        const said = (screen: Awaited<ReturnType<typeof renderScreen>>) =>
            screen.getTextContent().split('errors.privateHomeHttpNotice').length - 1;
        const signIn = await renderScreen(<TerminalConnectSurface state={{ kind: 'sign-in', homeUrl, onReject: vi.fn(),
            action: { testID: 'terminal-connect-sign-in', label: 'Sign in', onPress: vi.fn() } }} />);
        expect(said(signIn)).toBe(times);
        const approval = await renderScreen(<TerminalConnectSurface state={{ kind: 'approval', isLoading: false, storageMode: 'e2ee',
            homeUrl, onApprove: vi.fn(), onReject: vi.fn() }} />);
        expect(said(approval)).toBe(times);
    });

    it('asks the signed-in question on the welcome background without its planet, which the sheet draws', async () => {
        const homeUrl = 'https://target-home.example.test';
        const layOut = async (state: React.ComponentProps<typeof TerminalConnectSurface>['state']) => {
            const screen = await renderScreen(<TerminalConnectSurface state={state} />);
            await act(async () => {
                screen.findHostByTestId('welcome-atmosphere')?.props.onLayout({ nativeEvent: { layout: { x: 0, y: 0, width: 1200, height: 900 } } });
            });
            return screen;
        };
        const signedOut = await layOut({ kind: 'sign-in', action: { testID: 'sign-in', label: 'Sign in', onPress: vi.fn() }, homeUrl, onReject: vi.fn() });
        expect(signedOut.findAllHostsByTestId('welcome-planet')).toHaveLength(1);
        const approval = await layOut({ kind: 'approval', isLoading: false, storageMode: 'e2ee', homeUrl, onApprove: vi.fn(), onReject: vi.fn() });
        expect(approval.findAllHostsByTestId('welcome-atmosphere')).toHaveLength(1);
        expect(approval.findAllHostsByTestId('welcome-planet')).toHaveLength(0);
    });

    it.each([
        { page: 'the web link over an open Home', pathname: '/terminal/connect', active: true, ownPage: 0 },
        { page: 'the web link before Home opens', pathname: '/terminal/connect', active: false, ownPage: 1 },
        { page: 'the scanner', pathname: '/scan/terminal', active: true, ownPage: 1 },
    ])('draws a page of its own only where no Home stands under the question: $page', async ({ pathname, active, ownPage }) => {
        const workspace: WorkspaceNavigationContextValue = {
            active,
            state: createWorkspaceState({ id: 'home-tab', target: { kind: 'home', params: {} }, pinned: false, preview: false }),
            canGoBack: false, canGoForward: false, openHref: () => true,
            activateTab: () => {}, closeTab: () => {}, closeTabs: () => {}, dispatch: () => {}, back: () => {}, forward: () => {},
            navigationForTab: () => ({ push: () => {}, replace: () => {}, back: () => {} }),
            registerBackStep: () => () => {},
        };
        const screen = await renderScreen(<WorkspaceNavigationProvider value={workspace}>
            <CurrentRouteLocationProvider value={{ pathname, params: {} }}>
                <TerminalConnectSurface state={{ kind: 'approval', isLoading: false, storageMode: 'e2ee',
                    homeUrl: 'https://target-home.example.test', onApprove: vi.fn(), onReject: vi.fn() }} />
            </CurrentRouteLocationProvider>
        </WorkspaceNavigationProvider>);
        expect(screen.findAllHostsByTestId('welcome-atmosphere')).toHaveLength(ownPage);
        expect(screen.findByTestId('terminal-connect-approve')).not.toBeNull();
    });

    it('keeps approval unavailable until the target Account mode is known', async () => {
        const state = {
            kind: 'approval' as const,
            isLoading: false,
            storageMode: null,
            homeUrl: 'https://target-home.example.test',
            onApprove: vi.fn(),
            onReject: vi.fn(),
        };
        const screen = await renderScreen(<TerminalConnectSurface state={state} />);
        expect(screen.findByTestId('terminal-connect-approve')?.props.disabled).toBe(true);
        expect(screen.getTextContent()).not.toContain('terminal.encryptedSessionContent');
    });

    it('explains the sealed key in place of the question for an E2EE Account, and Back returns to it', async () => {
        const screen = await renderScreen(<TerminalConnectSurface state={{
            kind: 'approval',
            isLoading: false,
            storageMode: 'e2ee',
            machineName: 'devbox',
            homeUrl: 'https://target-home.example.test',
            onApprove: vi.fn(),
            onReject: vi.fn(),
        }} />);
        expect(screen.getTextContent()).toContain('terminal.linkNameHint');
        await screen.pressByTestIdAsync('terminal-connect-details');
        const how = screen.getTextContent();
        expect(how).toContain('terminal.howSealedTitle');
        expect(how).toContain('terminal.howSealedHome');
        expect(how).toContain('https://target-home.example.test');
        expect(screen.findByTestId('terminal-connect-approve')).toBeNull();

        await screen.pressByTestIdAsync('terminal-connect-how-back');
        expect(screen.findByTestId('terminal-connect-approve')).not.toBeNull();
        expect(screen.getTextContent()).not.toContain('terminal.howSealedTitle');
    });

    it('names the ends of How it works as the question did: the machine the link names and the Home by its name', async () => {
        const screen = await renderScreen(<TerminalConnectSurface state={{
            kind: 'approval',
            isLoading: false,
            storageMode: 'e2ee',
            machineName: 'devbox-ams',
            homeName: 'Fathom',
            homeUrl: 'https://target-home.example.test',
            onApprove: vi.fn(),
            onReject: vi.fn(),
        }} />);
        await screen.pressByTestIdAsync('terminal-connect-details');
        const how = screen.getTextContent();
        expect(how).toContain('devbox-ams');
        expect(how).toContain('Fathom');
        expect(how).not.toContain('terminal.howMachine');
        // The Home fact's own label (`terminal.howHomeLabel`) stays.
        expect(how).not.toMatch(/terminal\.howHome(?!Label)/);
    });

    it('keeps the generic end names when the link carries no machine name and the Home has none', async () => {
        const screen = await renderScreen(<TerminalConnectSurface state={{
            kind: 'approval',
            isLoading: false,
            storageMode: 'plain',
            homeUrl: 'https://target-home.example.test',
            onApprove: vi.fn(),
            onReject: vi.fn(),
        }} />);
        await screen.pressByTestIdAsync('terminal-connect-details');
        const how = screen.getTextContent();
        expect(how).toContain('terminal.howMachine');
        expect(how).toMatch(/terminal\.howHome(?!Label)/);
    });
});

describe('terminal connect frame', () => {
    const message = { kind: 'message' as const, title: 'terminal.connectTerminal', loading: true };

    // The approved lab draws a Close (and a phone's handle, which answers as Close does) on every step of the sheet.
    it('closes as the step already answers: decline while it asks, Back from How it works, Home on a problem', async () => {
        const [onReject, onHome] = [vi.fn(), vi.fn()];
        const approval = { kind: 'approval' as const, isLoading: false, storageMode: 'e2ee' as const,
            homeUrl: 'https://target-home.example.test', onApprove: vi.fn(), onReject };
        const close = 'terminal-link-close';
        const screen = await renderScreen(<TerminalConnectSurface testID="terminal-link" state={approval} />);
        await screen.pressByTestIdAsync('terminal-connect-details');
        await screen.pressByTestIdAsync(close);
        expect(screen.findByTestId('terminal-connect-approve')).not.toBeNull();
        expect(onReject).not.toHaveBeenCalled();

        // While the answer is on its way there is nothing left to decline.
        await screen.update(<TerminalConnectSurface testID="terminal-link" state={{ ...approval, isLoading: true }} />);
        await screen.pressByTestIdAsync(close);
        expect(onReject).not.toHaveBeenCalled();

        await screen.update(<TerminalConnectSurface testID="terminal-link" state={approval} />);
        await screen.pressByTestIdAsync(close);
        expect(onReject).toHaveBeenCalledOnce();

        await screen.unmount();
        const problem = await renderScreen(
            <InjectedAuthProvider credentials={null} authenticatedDisplay>
                <TerminalConnectSurface testID="terminal-link" onHome={onHome} state={{ kind: 'message', title: 'Declined' }} />
            </InjectedAuthProvider>,
        );
        await problem.pressByTestIdAsync(close);
        expect(onHome).toHaveBeenCalledOnce();
    });

    it('gives a signed-out problem no Back of its own for the sheet\'s Close', async () => {
        const screen = await renderScreen(<TerminalConnectSurface testID="terminal-link" onHome={vi.fn()} state={{ kind: 'message', title: 'Declined' }} />);
        expect(screen.findByTestId('terminal-link-close')).toBeNull();
        expect(screen.findByTestId('unauth-shell-back-chevron')).toBeNull();
    });

    it('keeps a signed-out terminal link in the welcome split workflow pane', async () => {
        const screen = await renderScreen(<TerminalConnectSurface testID="terminal-connect" state={message} />);
        expect(screen.findByTestId('unauth-shell-terminal-connect')).not.toBeNull();
        expect(screen.findByTestId('unauth-shell-workflow-pane')).not.toBeNull();
        expect(screen.findByTestId('terminal-connect-title')).not.toBeNull();
    });

    it('attributes the suggested Machine name before signing in', async () => {
        const screen = await renderScreen(<TerminalConnectSurface state={{
            kind: 'sign-in',
            machineName: 'devbox',
            homeUrl: 'https://home.example.test',
            action: { testID: 'sign-in', label: 'Sign in', onPress: vi.fn() },
            onReject: vi.fn(),
        }} />);
        expect(screen.getTextContent()).toContain('terminal.linkNameHint');
    });

    it('keeps the active standalone web approval visible before navigator focus is reported', async () => {
        navigation.focused = false;
        const { InjectedAuthProvider } = await import('@/auth/context/AuthContext');
        const onApprove = vi.fn();
        const screen = await renderScreen(
            <InjectedAuthProvider credentials={{ token: 'signed-in-token', secret: 'secret' }}>
                <TerminalConnectSurface testID="terminal-connect" state={{
                    kind: 'approval',
                    isLoading: false,
                    storageMode: 'e2ee',
                    homeUrl: 'https://target-home.example.test',
                    onApprove,
                    onReject: vi.fn(),
                }} />
            </InjectedAuthProvider>,
        );
        expect(screen.findByTestId('terminal-connect-approve')).not.toBeNull();
        await screen.pressByTestIdAsync('terminal-connect-approve');
        expect(onApprove).toHaveBeenCalledOnce();
    });
});

describe('terminal link problems', () => {
    async function renderProblem(linkState: 'invalid' | 'expired' | 'update_required' | 'used', signedIn: boolean) {
        const { terminalLinkProblemMessage } = await import('./terminalLinkProblem');
        const navigate = vi.fn();
        const state = terminalLinkProblemMessage({ linkState, signedIn, navigate, onHome: vi.fn() });
        const surface = <TerminalConnectSurface testID="terminal-connect" state={state} />;
        if (!signedIn) return { screen: await renderScreen(surface), navigate };
        const { InjectedAuthProvider } = await import('@/auth/context/AuthContext');
        return {
            screen: await renderScreen(
                <InjectedAuthProvider credentials={{ token: 'signed-in-token', secret: 'secret' }}>{surface}</InjectedAuthProvider>,
            ),
            navigate,
        };
    }

    it.each(['invalid', 'expired', 'update_required'] as const)('gives a signed-out %s link one way to enter a new link in the pane', async (linkState) => {
        const { screen, navigate } = await renderProblem(linkState, false);
        const next = screen.findByTestId('terminal-connect-next');
        expect(next).not.toBeNull();
        expect(screen.getTextContent()).toContain('connect.pasteTheLink');
        await next!.props.onPress?.();
        expect(navigate).toHaveBeenCalledWith('/restore?view=link');
    });

    it('sends a signed-in person to scan a new terminal code', async () => {
        const { screen, navigate } = await renderProblem('expired', true);
        expect(screen.getTextContent()).toContain('terminal.useNewLink');
        await screen.findByTestId('terminal-connect-next')!.props.onPress?.();
        expect(navigate).toHaveBeenCalledWith('/scan/terminal');
    });

    it('announces a signed-in problem under the sheet\'s own question head, with its ways on kept', async () => {
        const { screen } = await renderProblem('expired', true);
        // The problem is the question head's heading, in the style every state draws (FO-VISUAL-C item 9).
        const title = screen.findByTestId('terminal-connect-title');
        expect(title?.props.children).toBe('modals.authRequestExpired');
        expect(screen.findByTestId('terminal-connect-subtitle')?.props.children).toBe('modals.authRequestExpiredDescription');
        // The one polite announcer carries the problem's words.
        const status = screen.findByTestId('terminal-connect-status');
        expect(status?.props.role).toBe('status');
        expect(status?.props['aria-live']).toBe('polite');
        expect(JSON.stringify(status?.props.children?.props?.children)).toContain('modals.authRequestExpired. modals.authRequestExpiredDescription');
        // The sheet's head keeps the family picture, so no state card adds a mark of its own.
        expect(screen.findByTestId('terminal-connect-state')).toBeNull();
        expect(screen.findByTestId('terminal-connect-next')).not.toBeNull();
        expect(screen.getTextContent()).toContain('terminal.goToHome');
    });

    it('opens Machines for a link already spent on a machine, and a new link signed out', async () => {
        const signedIn = await renderProblem('used', true);
        expect(signedIn.screen.getTextContent()).toContain('terminal.openMachines');
        await signedIn.screen.findByTestId('terminal-connect-next')!.props.onPress?.();
        expect(signedIn.navigate).toHaveBeenCalledWith('/machines');
        await signedIn.screen.unmount();
        const signedOut = await renderProblem('used', false);
        await signedOut.screen.findByTestId('terminal-connect-next')!.props.onPress?.();
        expect(signedOut.navigate).toHaveBeenCalledWith('/restore?view=link');
    });

    it('names each problem by its own cause', async () => {
        const titles = await Promise.all((['invalid', 'expired', 'update_required'] as const).map(async (linkState) => {
            const { terminalLinkProblemMessage } = await import('./terminalLinkProblem');
            const state = terminalLinkProblemMessage({ linkState, signedIn: false, navigate: vi.fn(), onHome: vi.fn() });
            return state.kind === 'message' ? state.title : null;
        }));
        expect(titles).toEqual(['terminal.invalidConnectionLink', 'modals.authRequestExpired', 'terminal.olderLinkTitle']);
    });
});

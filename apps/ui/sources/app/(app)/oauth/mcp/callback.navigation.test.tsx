// @vitest-environment jsdom
import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { resolveConnectedAccountOAuthCallbackUrlV1 } from '@happier-dev/protocol/connect/oauthAuthorizationResponse';
import { renderScreen, standardCleanup } from '@/dev/testkit';
import { InjectedAuthProvider } from '@/auth/context/AuthContext';
import { installWebLockManagerMock } from '@/auth/storage/tokenStorage.web.testHelpers';
import { initializeAuthRouteRuntimeForTests } from '@/dev/testkit/harness/authRouteRuntimeHarness';
import {
  captureConnectedAccountOAuthCallbackUrl,
  readCapturedConnectedAccountOAuthCallbackUrl,
  releaseCapturedConnectedAccountOAuthCallbackUrl,
} from '@/sync/ops/connectedAccounts/connectedAccountOAuthCallbackUrl';

vi.mock('socket.io-client', async (importOriginal) =>
  (await import('@/dev/testkit/harness/serverAccountConnectionHarness')).createSocketIoClientBoundary(importOriginal));
vi.mock('react-native', async () =>
  (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());
vi.mock('react-native-unistyles', async () =>
  (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
vi.mock('@expo/vector-icons', async () =>
  (await import('@/dev/testkit/mocks/icons')).createExpoVectorIconsMock());
vi.mock('expo-router', async () =>
  (await import('@/dev/testkit/mocks/router')).loadActualExpoRouterModule('expo-router/build/index'));
vi.mock('expo-router/build/react-navigation/native/index', async () =>
  await vi.importActual('expo-router/build/react-navigation/native/index'));
// Native screens are the platform boundary; Expo's route, params and history owners stay real.
vi.mock('expo-router/build/react-navigation/native-stack/index', () => ({
  NativeStackView: (props: Readonly<{
    state: Readonly<{ index: number; routes: readonly Readonly<{ key: string }>[] }>;
    descriptors: Readonly<Record<string, Readonly<{ render: () => React.ReactNode }>>>;
  }>) => <>{props.descriptors[props.state.routes[props.state.index]!.key]!.render()}</>,
}));
vi.mock('@/utils/system/runtimeFetch', async (importOriginal) => ({
  ...await importOriginal<typeof import('@/utils/system/runtimeFetch')>(),
  runtimeFetch: async () => new Response('', { status: 503 }),
  runtimeFetchManualResponse: async (_input: unknown, _init: unknown, onIssued?: () => void) => {
    onIssued?.();
    return new Response('', { status: 503 });
  },
}));

const { ExpoRoot, Stack, useRoute, useLocalSearchParams, useNavigationContainerRef } = await import('expo-router');
const { getMockContext } = await import('expo-router/build/testing-library/mock-config');
const { default: McpCallback } = await import('./callback');
const { default: ConnectedAccountCallback } = await import('../connected-account/callback');
await initializeAuthRouteRuntimeForTests();

const query = '?code=code-1&state=attempt-1.nonce&iss=https%3A%2F%2Fissuer.example';
const callbacks = [
  { path: '/oauth/connected-account/callback', Route: ConnectedAccountCallback, prefix: 'connected-account-oauth-callback', canonical: `${window.location.origin}/oauth/connected-account/callback` },
  { path: '/oauth/mcp/callback', Route: McpCallback, prefix: 'mcp-oauth-callback', canonical: 'https://cloud.happier.dev/oauth/mcp/callback' },
];
const prefixedBase = '/clients/ui';
const coldCallbacks = [
  ...callbacks.map(callback => ({ ...callback, base: '' })),
  {
    ...callbacks[0]!,
    base: prefixedBase,
    canonical: resolveConnectedAccountOAuthCallbackUrlV1({ homeWebappUrl: window.location.origin + prefixedBase }),
  },
];
const clipboard = vi.fn(async (_value: string) => {});
let locks: ReturnType<typeof installWebLockManagerMock>;
beforeEach(() => {
  locks = installWebLockManagerMock();
  clipboard.mockClear();
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: clipboard } });
  window.history.replaceState(null, '', '/settings/connected-services');
});
afterEach(async () => {
  await standardCleanup();
  locks.restore();
  for (const callback of coldCallbacks) releaseCapturedConnectedAccountOAuthCallbackUrl(callback.canonical);
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

it.each(coldCallbacks)('keeps $base $path query-free through lazy route hydration and Copy code', async ({ base, path, Route, prefix, canonical }) => {
  vi.stubEnv('EXPO_BASE_URL', base);
  expect(window.opener).toBeFalsy();
  const original = `${canonical}${query}&provider_extra=private`;
  window.history.replaceState(null, '', `${base}${path}${query}&provider_extra=private`);
  const replace = vi.spyOn(window.history, 'replaceState');
  const push = vi.spyOn(window.history, 'pushState');
  captureConnectedAccountOAuthCallbackUrl();
  expect(window.location.search).toBe('');
  expect(readCapturedConnectedAccountOAuthCallbackUrl(canonical)).toBe(original);

  let resolveRoute!: (value: { default: React.ComponentType }) => void;
  const LazyCallback = React.lazy(() => new Promise<{ default: React.ComponentType }>((resolve) => { resolveRoute = resolve; }));
  const keys: string[] = [];
  function Callback() {
    keys.push(useRoute().key);
    return <LazyCallback />;
  }
  const context = getMockContext({
    _layout: () => <Stack screenOptions={{ headerShown: false }} />,
    '(app)/_layout': () => <Stack screenOptions={{ headerShown: false }} />,
    [`(app)${path}`]: () => <React.Suspense fallback={React.createElement('CallbackLoading')}><Callback /></React.Suspense>,
  });
  const screen = await renderScreen(<InjectedAuthProvider credentials={null}>
    <ExpoRoot context={context} location={new URL(window.location.href)} />
  </InjectedAuthProvider>, { wrapper: path.includes('connected-account') ? React.StrictMode : undefined });
  await vi.waitFor(() => expect(screen.findAllByType('CallbackLoading' as never)).toHaveLength(1));
  const initialKey = keys[0];
  await act(async () => { resolveRoute({ default: Route }); });
  await vi.waitFor(() => expect(screen.findAllHostsByTestId(`${prefix}:paste`)).toHaveLength(1));
  await screen.pressByTestIdAsync(`${prefix}:copy`);
  expect(clipboard).toHaveBeenCalledWith(original);
  expect(new Set(keys)).toEqual(new Set([initialKey]));
  expect(window.location.pathname).toBe(base + path);
  expect(window.location.search).toBe('');
  expect([...replace.mock.calls, ...push.mock.calls].every(([, , href]) => new URL(String(href), window.location.origin).search === '')).toBe(true);
  expect(readCapturedConnectedAccountOAuthCallbackUrl(canonical)).toBeUndefined();
});

it.each(callbacks)('clears $path response params while its real root registers and retains paste recovery', async ({ path, Route, prefix, canonical }) => {
  const replace = vi.spyOn(window.history, 'replaceState');
  const push = vi.spyOn(window.history, 'pushState');
  const readiness: boolean[] = [];
  let currentParams: ReturnType<typeof useLocalSearchParams> = {};
  let root: ReturnType<typeof useNavigationContainerRef> | undefined;
  function Callback() {
    root = useNavigationContainerRef();
    currentParams = useLocalSearchParams();
    React.useLayoutEffect(() => { readiness.push(root!.isReady()); }, []);
    return <Route />;
  }
  const context = getMockContext({
    _layout: () => <Stack screenOptions={{ headerShown: false }} />,
    '(app)/_layout': () => <Stack screenOptions={{ headerShown: false }} />,
    [`(app)${path}`]: Callback,
  });
  let arrive!: () => void;
  function App() {
    const [arrived, setArrived] = React.useState(false);
    arrive = () => setArrived(true);
    return <InjectedAuthProvider credentials={null}>{arrived
      ? <ExpoRoot context={context} location={new URL(`${window.location.origin}${path}${query}`)} />
      : React.createElement('RetainedCredentialsSurface')}</InjectedAuthProvider>;
  }
  const screen = await renderScreen(<App />);
  expect(screen.findAllByType('RetainedCredentialsSurface' as never)).toHaveLength(1);
  await act(async () => { arrive(); });
  await vi.waitFor(() => expect(screen.findAllHostsByTestId(`${prefix}:paste`)).toHaveLength(1));
  expect(readiness).toContain(false);
  expect(root!.isReady()).toBe(true);
  expect(currentParams.code).toBeUndefined();
  expect(currentParams.state).toBeUndefined();
  expect(currentParams.iss).toBeUndefined();
  await screen.pressByTestIdAsync(`${prefix}:copy`);
  expect(clipboard).toHaveBeenCalledWith(`${canonical}${query}`);
  await vi.waitFor(() => expect(window.location.pathname).toBe(path));
  expect(window.location.search).toBe('');
  // Expo registers the URL it was handed (replaceState with the query), then the page clears it; the
  // response params never gain a history entry and the last write is the cleared URL.
  const hasQuery = ([, , href]: readonly unknown[]) => new URL(String(href), window.location.origin).search !== '';
  expect(push.mock.calls.some(hasQuery)).toBe(false);
  const lastReplace = replace.mock.calls.at(-1);
  expect(lastReplace).toBeDefined();
  expect(hasQuery(lastReplace!)).toBe(false);
});

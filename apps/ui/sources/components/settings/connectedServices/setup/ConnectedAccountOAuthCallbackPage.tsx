import * as React from 'react';
import { Linking, Platform, View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';
import { useLocalSearchParams, useNavigation, useRouter } from 'expo-router';
import type { NavigationProp } from 'expo-router/build/react-navigation/native/index';

import { CONNECTED_SERVICE_ERROR_CODES } from '@happier-dev/protocol/connect/connectedServiceErrors';
import { readBrokerOAuthAppReturnV1 } from '@happier-dev/protocol/broker/brokerOAuthCallbacksV1';
import { buildQualifiedPluginContributionKey } from '@happier-dev/protocol/plugins/contribution-identity';
import { useAuth } from '@/auth/context/AuthContext';
import { useMountedActionExecution } from '@/components/approvals/useMountedActionExecution';
import { useActiveHomeUnavailable } from '@/components/navigation/connectionStatus/HomeReachabilityGate';
import { CodeBlockView } from '@/components/ui/code/blocks/CodeBlockView';
import { ActivitySpinner } from '@/components/ui/feedback/ActivitySpinner';
import { SurfaceStateCard, type SurfaceStateAction } from '@/components/ui/surfaces/SurfaceStateCard';
import { Text } from '@/components/ui/text/Text';
import {
  CONNECTED_ACCOUNT_OAUTH_CALLBACK_PROTOCOL,
  createConnectedAccountOAuthCallbackController,
  type ConnectedAccountOAuthCallbackProtocol,
  type ConnectedAccountOAuthCallbackInput,
  type ConnectedAccountOAuthCallbackOutcome,
} from '@/sync/ops/connectedAccounts/connectedAccountOAuthCallback';
import {
  readCapturedConnectedAccountOAuthCallbackUrl,
  readConnectedAccountOAuthContinuation,
  releaseCapturedConnectedAccountOAuthCallbackUrl,
} from '@/sync/ops/connectedAccounts/connectedAccountOAuthCallbackUrl';
import { buildConnectedServiceSetupRoute } from '@/sync/domains/connectedServices/connectedAccountSettingsRoute';
import { useAccountSettingsScope } from '@/sync/store/settingsWriters';
import { t } from '@/text';
import { useClipboardWrite } from '@/hooks/ui/useClipboardWrite';
import { resolveConnectedAccountOAuthDenialReason } from '../connectedServiceSettingsErrors';

const RESPONSE_PARAMS = [
  'code',
  'state',
  'iss',
  'error',
  'error_description',
  'error_uri',
] as const;

/**
 * The provider's answer, as the canonical callback address. The route *is* that address (the web app at
 * its deployed path, or the same route opened in the app by its universal link), so only the query is read
 * here, preferring the web entry's pre-router capture. Parsing and validation stay
 * with the callback controller and the daemon.
 */
function readCallbackUrl(
  params: Readonly<Record<string, string | string[] | undefined>>,
  canonicalCallbackUrl: string,
): string {
  if (Platform.OS === 'web') {
    const captured = readCapturedConnectedAccountOAuthCallbackUrl(canonicalCallbackUrl);
    if (captured) return captured;
    const visible = globalThis.location?.href;
    if (visible && readBrokerOAuthAppReturnV1(visible, canonicalCallbackUrl)) return visible;
  }
  // A warm route commits before Expo mirrors it into browser history. Its params
  // already belong to this callback; location.search may still belong to the previous page.
  const query = new URLSearchParams();
  for (const key of RESPONSE_PARAMS) {
    const value = params[key];
    const first = Array.isArray(value) ? value[0] : value;
    if (typeof first === 'string') query.set(key, first);
  }
  const encoded = query.toString();
  if (!encoded && typeof params.attemptId === 'string') {
    return `${canonicalCallbackUrl}?${new URLSearchParams({ attemptId: params.attemptId })}`;
  }
  if (encoded) return `${canonicalCallbackUrl}?${encoded}`;
  const search =
    Platform.OS === 'web'
      ? (globalThis as { location?: { search?: string } }).location?.search
      : undefined;
  return search
    ? `${canonicalCallbackUrl}${search.startsWith('?') ? search : `?${search}`}`
    : canonicalCallbackUrl;
}

function readBrowser(): ConnectedAccountOAuthCallbackInput['browser'] {
  if (Platform.OS !== 'web') return undefined;
  const browser = globalThis as unknown as {
    history?: {
      state: unknown;
      replaceState(data: unknown, unused: string, url: string): void;
    };
    close?: () => void;
    opener?: { location?: { origin?: string }; postMessage(message: unknown, origin: string): void } | null;
    self?: unknown;
  };
  const opener =
    browser.opener && browser.opener !== browser.self
      ? browser.opener
      : undefined;
  let openerOrigin: string | undefined;
  try {
    openerOrigin = opener?.location?.origin;
  } catch {
    // Cross-origin WindowProxy access is denied; preserve paste recovery.
  }
  return {
    replaceUrl: (path) => {
      browser.history?.replaceState(browser.history.state, '', path);
    },
    close: () => browser.close?.(),
    ...(opener
      ? {
          opener: {
            origin: openerOrigin,
            postMessage: (message, origin) =>
              opener.postMessage(message, origin),
          },
        }
      : {}),
  };
}

export type ConnectedAccountOAuthCallbackView = Readonly<{ kind: 'working' }> | ConnectedAccountOAuthCallbackOutcome;

export type ConnectedAccountOAuthCallbackCopy = Readonly<{
  finishing: string;
  closeTitle: string;
  closeBody: string;
  connectedTitle: string;
  connectedBody: string;
  pasteTitle: string;
  pasteBody: string;
  copyCode: string;
  copied: string;
  invalidTitle: string;
  invalidBody: string;
  unfinishedTitle: string;
  unfinishedBody: string;
  openConnections: string;
}>;

export function readConnectedAccountOAuthCallbackCopy(): ConnectedAccountOAuthCallbackCopy {
  return {
    finishing: t('capabilities.connectedAccountCallback.finishing'),
    closeTitle: t('capabilities.connectedAccountCallback.closeTitle'),
    closeBody: t('capabilities.connectedAccountCallback.closeBody'),
    connectedTitle: t('capabilities.connectedAccountCallback.connectedTitle'),
    connectedBody: t('capabilities.connectedAccountCallback.connectedBody'),
    pasteTitle: t('capabilities.connectedAccountCallback.pasteTitle'),
    pasteBody: t('capabilities.connectedAccountCallback.pasteBody'),
    copyCode: t('capabilities.connectedAccountCallback.copyCode'),
    copied: t('capabilities.connectedAccountCallback.copied'),
    invalidTitle: t('capabilities.connectedAccountCallback.invalidTitle'),
    invalidBody: t('capabilities.connectedAccountCallback.invalidBody'),
    unfinishedTitle: t('capabilities.connectedAccountCallback.unfinishedTitle'),
    unfinishedBody: t('capabilities.connectedAccountCallback.unfinishedBody'),
    openConnections: t('capabilities.connectedAccountCallback.openConnections'),
  };
}

/** One relay/recovery page for both public callback protocols. */
export function ConnectedAccountOAuthCallbackPage({
  protocol: callbackProtocol = CONNECTED_ACCOUNT_OAUTH_CALLBACK_PROTOCOL,
  copy = readConnectedAccountOAuthCallbackCopy(),
  testIdPrefix = 'connected-account-oauth-callback',
  openConnectionsPath = '/settings/connected-services',
  invalidClientCopy,
}: Readonly<{
  protocol?: ConnectedAccountOAuthCallbackProtocol;
  copy?: ConnectedAccountOAuthCallbackCopy;
  testIdPrefix?: string;
  openConnectionsPath?: string;
  invalidClientCopy?: Readonly<{ title: string; body: string }>;
}> = {}) {
  const router = useRouter();
  const navigation = useNavigation<NavigationProp<{ Callback: Partial<Record<typeof RESPONSE_PARAMS[number] | 'attemptId', string>> }>>();
  const params = useLocalSearchParams();
  const auth = useAuth();
  const settingsScope = useAccountSettingsScope();
  const scope = auth.isAuthenticated && settingsScope ? settingsScope : null;
  const execution = useMountedActionExecution(scope);
  const homeUnavailable = useActiveHomeUnavailable();
  const [view, setView] = React.useState<ConnectedAccountOAuthCallbackView>({ kind: 'working' });
  const writeClipboard = useClipboardWrite(scope, { enabled: view.kind === 'paste' });
  const [copied, setCopied] = React.useState(false);
  const [retrying, setRetrying] = React.useState(false);
  const started = React.useRef(false);
  const controller = React.useRef<ReturnType<typeof createConnectedAccountOAuthCallbackController> | null>(null);
  // Keep the address of this mounted relay even if navigation changes the browser URL.
  const protocol = React.useMemo(() => ({ ...callbackProtocol }), [callbackProtocol]);
  // Read once, before the controller strips the address.
  const routeCallbackUrl = React.useMemo(
    () =>
      readCallbackUrl(params as Record<string, string | string[] | undefined>, protocol.callbackUrl),
    [],
  ); // eslint-disable-line react-hooks/exhaustive-deps

  const [nativeCallbackUrl, setNativeCallbackUrl] = React.useState<string | null>(null);
  const [nativeReady, setNativeReady] = React.useState(Platform.OS === 'web' || routeCallbackUrl !== protocol.callbackUrl);
  React.useEffect(() => {
    if (Platform.OS === 'web' || routeCallbackUrl !== protocol.callbackUrl || !Linking?.getInitialURL) {
      setNativeReady(true);
      return;
    }
    let disposed = false;
    const capture = (url: string | null) => {
      if (!disposed && url && readBrokerOAuthAppReturnV1(url, protocol.callbackUrl)) setNativeCallbackUrl(url);
    };
    const subscription = Linking.addEventListener('url', ({ url }) => capture(url));
    void Linking.getInitialURL().then(capture).catch(() => {}).finally(() => {
      if (!disposed) setNativeReady(true);
    });
    return () => { disposed = true; subscription.remove(); };
  }, [protocol.callbackUrl, routeCallbackUrl]);
  const callbackUrl = nativeCallbackUrl ?? routeCallbackUrl;

  // Strip before passive credential-binding effects can start asynchronous work.
  React.useLayoutEffect(() => {
    if (!nativeReady) return;
    controller.current ??= createConnectedAccountOAuthCallbackController({ callbackUrl,
      browser: readBrowser(),
    }, protocol);
    releaseCapturedConnectedAccountOAuthCallbackUrl(protocol.callbackUrl);
    // Clear this mounted route before its later history publication can restore
    // the answer. The global Expo router may not have registered its root yet.
    if (RESPONSE_PARAMS.some(key => params[key] !== undefined)) {
      navigation.setParams({ ...Object.fromEntries(RESPONSE_PARAMS.map(key => [key, undefined])), attemptId: undefined });
    }
  }, [callbackUrl, nativeReady, navigation, params, protocol]);

  React.useEffect(() => {
    const captured = controller.current;
    if (started.current || !captured) return;
    // Signed in: wait for the Account and its binding, so the completion runs under its custody.
    // A Home that doesn't answer brings neither, so the person gets the answer to paste.
    if (auth.isAuthenticated && !execution.ready && !homeUnavailable
      && !readBrokerOAuthAppReturnV1(callbackUrl, protocol.callbackUrl)) return;
    started.current = true;
    const account: ConnectedAccountOAuthCallbackInput['account'] = scope
      ? {
          serverId: scope.serverId,
          expectedAccountId: scope.accountId,
          assertCurrent: () => {
            if (!execution.isCurrent())
              throw Object.assign(new Error('Account changed'), {
                code: 'action_account_scope_changed',
              });
          },
          executeAction: execution.execute,
        }
      : undefined;
    const continuationAttemptId = readConnectedAccountOAuthContinuation(callbackUrl, protocol.callbackUrl);
    void captured.complete(account).then((outcome) => {
      setView(outcome);
      try {
        if (outcome.kind === 'configurationRequired' && continuationAttemptId !== outcome.attemptId) {
          navigation.setParams({ attemptId: outcome.attemptId });
        }
        if (outcome.kind === 'connected') {
          router.replace(outcome.returnTo as never);
        }
      } catch {
        // The settled view still works when the router cannot update.
      }
    }, () => setView({ kind: 'invalid' }));
  }, [auth.isAuthenticated, homeUnavailable, callbackUrl, execution, nativeReady, navigation, protocol.callbackUrl, router, scope]);

  const openConnections = React.useCallback(
    () => {
      if (view.kind === 'configurationRequired' && scope) {
        const target = view.target;
        const serviceKey = buildQualifiedPluginContributionKey(target.kind === 'account' ? target.account.service : target.service);
        const resumeAttemptId = view.attemptId;
        const destination = buildConnectedServiceSetupRoute(target.kind === 'account'
          ? { kind: 'reconnect', serviceKey, accountId: target.account.accountId, resumeAttemptId }
          : { kind: 'service', serviceKey, resumeAttemptId });
        router.replace({ ...destination, params: { ...destination.params, expectedAccountId: scope.accountId } });
      } else {
        router.replace(openConnectionsPath as never);
      }
    },
    [router, openConnectionsPath, scope, view],
  );
  const copyAnswer = React.useCallback(async () => {
    if (view.kind !== 'paste') return;
    setCopied(await writeClipboard(view.answer));
  }, [view, writeClipboard]);
  const retry = React.useCallback(async () => {
    if (retrying || view.kind !== 'denied') return;
    if (!view.retry) return openConnections();
    setRetrying(true);
    try {
      const attempt = await view.retry();
      if (!execution.isCurrent()) return;
      if (attempt.status === 'awaitingOAuth' && attempt.authorizationUrl) {
        const opened = await execution.execute('links.openExternal', { url: attempt.authorizationUrl }, {});
        if (opened.ok && typeof opened.result === 'object' && opened.result !== null
            && 'status' in opened.result && opened.result.status === 'opened') return;
      }
      openConnections();
    } catch {
      if (execution.isCurrent()) openConnections();
    } finally {
      setRetrying(false);
    }
  }, [execution, openConnections, retrying, view]);

  return (
    <ConnectedAccountOAuthCallbackStateView
      view={view}
      copy={copy}
      testIdPrefix={testIdPrefix}
      invalidClientCopy={invalidClientCopy}
      copied={copied}
      onCopy={copyAnswer}
      onOpenConnections={openConnections}
      onRetry={retry}
      retrying={retrying}
      canOpenConnectionsWhenInvalid={auth.isAuthenticated}
    />
  );
}

/**
 * What the callback page shows for each outcome. Where the answer goes back by hand, the answer itself is
 * on the page (the value Copy writes), so the person sees what they carry, as on a provider's own
 * sign-in code page.
 */
export function ConnectedAccountOAuthCallbackStateView(props: Readonly<{
  view: ConnectedAccountOAuthCallbackView;
  copy: ConnectedAccountOAuthCallbackCopy;
  testIdPrefix: string;
  invalidClientCopy?: Readonly<{ title: string; body: string }>;
  copied: boolean;
  onCopy: SurfaceStateAction['onPress'];
  onOpenConnections: SurfaceStateAction['onPress'];
  onRetry?: SurfaceStateAction['onPress'];
  retrying?: boolean;
  canOpenConnectionsWhenInvalid: boolean;
}>) {
  const { view, copy, testIdPrefix, invalidClientCopy } = props;
  const copyLabel = props.copied ? copy.copied : copy.copyCode;
  let content: React.ReactNode;
  switch (view.kind) {
    case 'working':
      content = (
        <View style={styles.working} testID={testIdPrefix + ':working'}>
          <ActivitySpinner size="small" />
          <Text variant="body" style={styles.workingText}>
            {copy.finishing}
          </Text>
        </View>
      );
      break;
    case 'opener':
      content = (
        <SurfaceStateCard
          testID={testIdPrefix + ':opener'}
          kind="success"
          title={copy.closeTitle}
          reason={copy.closeBody}
        />
      );
      break;
    case 'connected':
      content = (
        <SurfaceStateCard
          testID={testIdPrefix + ':connected'}
          kind="success"
          title={copy.connectedTitle}
          reason={copy.connectedBody}
        />
      );
      break;
    case 'paste':
      content = (
        <SurfaceStateCard
          testID={testIdPrefix + ':paste'}
          kind="empty"
          // One step is left, not nothing: the glyph names that step (copy the code back), not an empty tray.
          iconName="clipboard"
          title={copy.pasteTitle}
          reason={copy.pasteBody}
          body={<CallbackAnswer testID={testIdPrefix + ':answer'} answer={view.answer} />}
          action={{
            testID: testIdPrefix + ':copy',
            label: copyLabel,
            onPress: props.onCopy,
          }}
        />
      );
      break;
    case 'denied': {
      const cancelled = view.denial.error === 'access_denied';
      content = (
        <SurfaceStateCard
          testID={testIdPrefix + ':denied'}
          kind={cancelled ? 'warning' : 'error'}
          title={cancelled ? resolveConnectedAccountOAuthDenialReason(view.denial)
            : view.providerName ? t('capabilities.connectedAccountCallback.providerDeniedTitle', { providerName: view.providerName })
            : t('capabilities.connectedAccountCallback.deniedTitle')}
          reason={cancelled
            ? view.retry ? undefined : t('capabilities.connectedAccountCallback.returnToCancel')
            : resolveConnectedAccountOAuthDenialReason(view.denial)}
          action={{
            testID: testIdPrefix + ':retry',
            label: view.retry ? t('capabilities.connectedAccountCallback.tryAgain') : copy.openConnections,
            busy: props.retrying,
            disabled: props.retrying,
            onPress: props.onRetry ?? props.onOpenConnections,
          }}
        />
      );
      break;
    }
    case 'invalid':
      content = (
        <SurfaceStateCard
          testID={testIdPrefix + ':invalid'}
          kind="warning"
          title={copy.invalidTitle}
          reason={copy.invalidBody}
          action={
            props.canOpenConnectionsWhenInvalid
              ? {
                  label: copy.openConnections,
                  onPress: props.onOpenConnections,
                }
              : undefined
          }
        />
      );
      break;
    case 'configurationRequired':
      content = (
        <SurfaceStateCard
          testID={testIdPrefix + ':configuration-required'}
          kind="warning"
          title={copy.unfinishedTitle}
          reason={t('capabilities.connectedAccountCallback.finishInStartingTab')}
          action={{
            testID: testIdPrefix + ':open-connections',
            label: copy.openConnections,
            onPress: props.onOpenConnections,
          }}
        />
      );
      break;
    case 'unfinished': {
      if ((view.response.status === 'rejected' && view.response.code === CONNECTED_SERVICE_ERROR_CODES.oauthInvalidGrant)
        || (view.response.status === 'unavailable' && view.response.code === 'connected_account_attempt_expired')) {
        content = (
          <SurfaceStateCard
            testID={testIdPrefix + ':code-refused'}
            kind="warning"
            title={t('capabilities.connectedAccountCallback.codeRefusedTitle')}
            action={{
              testID: testIdPrefix + ':open-connections',
              label: t('capabilities.connectedAccountCallback.startAgain'),
              onPress: props.onOpenConnections,
            }}
          />
        );
        break;
      }
      const invalidClient = Boolean(invalidClientCopy) && view.response.status === 'rejected' && view.response.code === 'invalid_client';
      content = (
        <SurfaceStateCard
          testID={testIdPrefix + (invalidClient ? ':invalid-client' : ':unfinished')}
          kind="warning"
          title={invalidClient ? invalidClientCopy!.title : copy.unfinishedTitle}
          reason={invalidClient ? invalidClientCopy!.body : copy.unfinishedBody}
          action={{
            label: copy.openConnections,
            onPress: props.onOpenConnections,
          }}
        />
      );
      break;
    }
  }
  return <View style={styles.page}>{content}</View>;
}

/** The answer in the code face, wrapping at any width; it is selectable, and Copy writes exactly this. */
function CallbackAnswer(props: Readonly<{ answer: string; testID: string }>) {
  return (
    <View testID={props.testID}>
      <CodeBlockView code={props.answer} showHeaderRow={false} wrap />
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  page: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    padding: theme.space.s16,
  },
  working: { flexDirection: 'row', alignItems: 'center', gap: theme.space.s8 },
  workingText: { color: theme.colors.text.secondary },
}));

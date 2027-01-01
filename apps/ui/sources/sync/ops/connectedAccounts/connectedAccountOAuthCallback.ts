import { readBrokerOAuthAppReturnV1 } from '@happier-dev/protocol/broker/brokerOAuthCallbacksV1';
import { parseOauthAuthorizationResponse, type OauthAuthorizationDenial } from '@happier-dev/protocol/connect/oauthAuthorizationResponse';
import { ConnectedAccountAttemptResponseSchema, ConnectedAccountOAuthDenialDiagnosticSchema,
    type ConnectedAccountAttemptResponse } from '@happier-dev/protocol/connect/connectedAccountDaemonRpcV1';
import type { runConnectedAccountAuthenticationAction } from './connectedAccountDaemon';
import { readConnectedAccountOAuthContinuation, resolveConnectedAccountOAuthCallbackPageUrl } from './connectedAccountOAuthCallbackUrl';

export const CONNECTED_ACCOUNT_OAUTH_OPENER_MESSAGE_TYPE = 'happier.connected-account.oauth';

type ConnectedAccountRef = Extract<ConnectedAccountAttemptResponse, { status: 'connected' }>['account'];
export type ConnectedAccountOAuthCallbackProtocol = Readonly<{
    callbackUrl: string;
    openerMessageType: string;
    service?: ConnectedAccountRef['service'];
    pendingProviderPrefix?: string;
    relayDenial?: boolean;
    connectedReturnPath(account: ConnectedAccountRef): string;
}>;

export const CONNECTED_ACCOUNT_OAUTH_CALLBACK_PROTOCOL: ConnectedAccountOAuthCallbackProtocol = {
    get callbackUrl() {
        return resolveConnectedAccountOAuthCallbackPageUrl();
    },
    openerMessageType: CONNECTED_ACCOUNT_OAUTH_OPENER_MESSAGE_TYPE,
    relayDenial: true,
    connectedReturnPath: () => '/settings/connected-services',
};

export type ConnectedAccountOAuthCallbackInput = Readonly<{
    callbackUrl: string;
    browser?: Readonly<{
        /** Clear the visible address synchronously, including when opened by a native universal link. */
        replaceUrl(path: string): void;
        close(): void;
        opener?: Readonly<{ origin?: string; postMessage(message: unknown, origin: string): void }>;
    }>;
    account?: Readonly<{
        serverId: string;
        expectedAccountId: string;
        assertCurrent(): void;
        executeAction?: Parameters<typeof runConnectedAccountAuthenticationAction>[0]['executeAction'];
        returnTo?: string;
        signal?: AbortSignal;
    }>;
}>;

export type ConnectedAccountOAuthCallbackOutcome =
    | Readonly<{ kind: 'invalid' }>
    | Readonly<{ kind: 'denied'; denial: OauthAuthorizationDenial; providerName?: string;
        retry?: () => Promise<ConnectedAccountAttemptResponse> }>
    | Readonly<{ kind: 'opener' }>
    /** `answer`: what the person carries to the sign-in that started this, shown and copied as is. */
    | Readonly<{ kind: 'paste'; answer: string }>
    | Readonly<{ kind: 'connected'; returnTo: string }>
    | Readonly<{ kind: 'configurationRequired'; attemptId: string; target: OAuthConfiguration['target'] }>
    | Readonly<{ kind: 'unfinished'; response: ConnectedAccountAttemptResponse }>;

export type ConnectedAccountOAuthCallbackController = Readonly<{
    complete(account?: ConnectedAccountOAuthCallbackInput['account']): Promise<ConnectedAccountOAuthCallbackOutcome>;
}>;

type OAuthSettlement = Extract<ConnectedAccountAttemptResponse, { status: 'connected' | 'rejected' | 'configurationRequired' }>;
type OAuthConfiguration = Extract<OAuthSettlement, { status: 'configurationRequired' }>;
function readOAuthConfiguration(response: ConnectedAccountAttemptResponse, attemptId: string,
    protocol: ConnectedAccountOAuthCallbackProtocol): (OAuthConfiguration & { attemptId: string }) | undefined {
    if (response.status !== 'configurationRequired' || response.attemptId !== attemptId
        || (response.target.kind === 'attempt' && response.target.attemptId !== attemptId)) return;
    const service = response.target.kind === 'account' ? response.target.account.service : response.target.service;
    if (protocol.service && (service.pluginId !== protocol.service.pluginId || service.localId !== protocol.service.localId)) return;
    return { status: response.status, attemptId, target: response.target, missingFieldIds: response.missingFieldIds };
}
type AccountAddress = Pick<NonNullable<ConnectedAccountOAuthCallbackInput['account']>, 'serverId' | 'expectedAccountId'>;
const settlementListeners = new Map<string, Set<(response: OAuthSettlement) => void>>();

function settlementAddress(account: AccountAddress, state: string): string {
    return JSON.stringify(['happier.connected-account.oauth-settlement', account.serverId, account.expectedAccountId, state]);
}

function openSettlementChannel(address: string): BroadcastChannel | undefined {
    if (typeof window === 'undefined' || typeof BroadcastChannel !== 'function') return;
    try { return new BroadcastChannel(address); } catch { return; }
    return undefined;
}

/** Project a Broker return onto the starter's existing completion command. */
export function readConnectedAccountBrokerReturn(url: string, callbackUrl: string, entryDigest: string) {
    const returned = readBrokerOAuthAppReturnV1(url.trim(), callbackUrl);
    return returned?.entryDigest === entryDigest ? { callbackUrl, state: entryDigest, code: returned.returnValue } : null;
}

const brokerReturnListeners = new Map<string, Set<(url: string) => void>>();

function brokerReturnAddress(entryDigest: string): string {
    return JSON.stringify(['happier.connected-account.broker-return', entryDigest]);
}

/** Deliver the fragment only to a mounted starter for its own signed entry. */
export function subscribeToConnectedAccountBrokerReturn(
    callbackUrl: string, entryDigest: string, listener: (url: string) => void,
): () => void {
    const deliver = (url: unknown) => {
        if (typeof url === 'string' && readConnectedAccountBrokerReturn(url, callbackUrl, entryDigest)) listener(url);
    };
    const address = brokerReturnAddress(entryDigest);
    const listeners = brokerReturnListeners.get(address) ?? new Set();
    listeners.add(deliver);
    brokerReturnListeners.set(address, listeners);
    const channel = openSettlementChannel(address);
    if (channel) channel.onmessage = event => deliver(event.data);
    return () => {
        channel?.close();
        listeners.delete(deliver);
        if (!listeners.size) brokerReturnListeners.delete(address);
    };
}

function relayBrokerReturn(entryDigest: string, url: string): ConnectedAccountOAuthCallbackOutcome {
    const address = brokerReturnAddress(entryDigest);
    const listeners = brokerReturnListeners.get(address);
    if (listeners?.size) {
        for (const listener of listeners) listener(url);
        return { kind: 'opener' };
    }
    const channel = openSettlementChannel(address);
    try {
        channel?.postMessage(url);
    } catch {
        // The existing paste view remains usable if another tab cannot receive it.
    } finally {
        channel?.close();
    }
    return { kind: 'paste', answer: url };
}

/** Observe the settled result for the exact state minted for this mounted sheet. */
export function subscribeToConnectedAccountOAuthSettlement(account: AccountAddress, authorizationUrl: string,
    listener: (response: OAuthSettlement) => void): (() => void) | undefined {
    let state: string | null;
    try { state = new URL(authorizationUrl).searchParams.get('state'); } catch { return; }
    if (!state) return;
    const address = settlementAddress(account, state);
    const channel = openSettlementChannel(address);
    if (channel) {
        channel.onmessage = event => {
            const parsed = ConnectedAccountAttemptResponseSchema.safeParse(event.data);
            if (parsed.success && (parsed.data.status === 'connected' || parsed.data.status === 'configurationRequired'
                || (parsed.data.status === 'rejected' && parsed.data.code === 'connected_account_oauth_denied'))) {
                listener(parsed.data);
            }
        };
        return () => channel.close();
    }
    const listeners = settlementListeners.get(address) ?? new Set();
    listeners.add(listener);
    settlementListeners.set(address, listeners);
    return () => {
        listeners.delete(listener);
        if (listeners.size === 0) settlementListeners.delete(address);
    };
}

function publishOAuthSettlement(account: AccountAddress, state: string, response: OAuthSettlement): void {
    const address = settlementAddress(account, state);
    const channel = openSettlementChannel(address);
    if (!channel) {
        for (const listener of settlementListeners.get(address) ?? []) listener(response);
        return;
    }
    // The state stays in the per-attempt address. The message carries the result only.
    try {
        channel.postMessage(response);
    } catch {
        // Delivery to another tab cannot undo the settled sign-in.
    } finally {
        channel.close();
    }
}

async function settleDenial(account: ConnectedAccountOAuthCallbackInput['account'], attemptId: string,
    completion: Readonly<{ state: string; iss?: string; callbackUrl: string; denial: OauthAuthorizationDenial }>,
): Promise<ConnectedAccountOAuthCallbackOutcome> {
    const fallback = { kind: 'denied' as const, denial: { error: completion.denial.error } };
    if (!account) return fallback;
    try {
        const { runConnectedAccountAuthenticationAction } = await import('./connectedAccountDaemon');
        const { requestId: _requestId, ...settled } = await runConnectedAccountAuthenticationAction({
            ...account, command: { operation: 'completeOAuth', attemptId, completion },
        });
        if (settled.status !== 'rejected' || settled.attemptId !== attemptId) return fallback;
        if (settled.code === 'connected_account_oauth_completion_invalid' || settled.code === 'connected_account_oauth_issuer_invalid') {
            return { kind: 'invalid' };
        }
        if (settled.code !== 'connected_account_oauth_denied') return fallback;
        const diagnostic = ConnectedAccountOAuthDenialDiagnosticSchema.safeParse(settled.diagnostic);
        if (!diagnostic.success) return fallback;
        publishOAuthSettlement(account, completion.state, settled);
        const { denial, providerName, retry, machineId } = diagnostic.data;
        return { kind: 'denied', denial, providerName,
            retry: () => runConnectedAccountAuthenticationAction({ ...account, machineId, command: retry }),
        };
    } catch {
        // A public callback can arrive on a browser without access to the attempt.
        return fallback;
    }
}

/** Capture and strip synchronously, even when the signed-in Action binding is not ready yet. */
export function createConnectedAccountOAuthCallbackController(
    input: Omit<ConnectedAccountOAuthCallbackInput, 'account'>,
    protocol = CONNECTED_ACCOUNT_OAUTH_CALLBACK_PROTOCOL,
): ConnectedAccountOAuthCallbackController {
    const continuation = readConnectedAccountOAuthContinuation(input.callbackUrl, protocol.callbackUrl);
    if (continuation) {
        return {
            async complete(account) {
                if (!account) return { kind: 'invalid' };
                const { runConnectedAccountAuthenticationAction } = await import('./connectedAccountDaemon');
                const response = await runConnectedAccountAuthenticationAction({
                    ...account, command: { operation: 'read', attemptId: continuation },
                });
                account.assertCurrent();
                const configuration = readOAuthConfiguration(response, continuation, protocol);
                return configuration ? { kind: 'configurationRequired', attemptId: configuration.attemptId,
                    target: configuration.target } : { kind: 'invalid' };
            },
        };
    }
    input.browser?.replaceUrl(new URL(protocol.callbackUrl).pathname);
    const brokerReturn = readBrokerOAuthAppReturnV1(input.callbackUrl, protocol.callbackUrl);
    if (brokerReturn) return { async complete() { return relayBrokerReturn(brokerReturn.entryDigest, input.callbackUrl); } };
    const response = parseOauthAuthorizationResponse({ input: input.callbackUrl, redirectUri: protocol.callbackUrl });
    return {
        complete: (account?: ConnectedAccountOAuthCallbackInput['account']) => completeCapturedCallback(input, protocol, response, account),
    };
}

export function completeConnectedAccountOAuthCallback(input: ConnectedAccountOAuthCallbackInput,
    protocol = CONNECTED_ACCOUNT_OAUTH_CALLBACK_PROTOCOL): Promise<ConnectedAccountOAuthCallbackOutcome> {
    return createConnectedAccountOAuthCallbackController(input, protocol).complete(input.account);
}

/**
 * The answer as the Connect sheet's paste field reads it: the shared parser's `code#state` when that holds
 * the whole answer (it reads back to the same code and state, and there is no issuer to carry), otherwise
 * the complete callback.
 */
function readPasteableAnswer(callbackUrl: string, response: ReturnType<typeof parseOauthAuthorizationResponse>): string {
    if (response.kind !== 'callback' || !response.code || !response.state || response.error || response.iss !== undefined) return callbackUrl;
    const compact = `${response.code}#${response.state}`;
    const reread = parseOauthAuthorizationResponse({ input: compact });
    return reread.kind === 'codeState' && reread.code === response.code && reread.state === response.state ? compact : callbackUrl;
}

async function completeCapturedCallback(
    input: Omit<ConnectedAccountOAuthCallbackInput, 'account'>,
    protocol: ConnectedAccountOAuthCallbackProtocol,
    response: ReturnType<typeof parseOauthAuthorizationResponse>,
    account: ConnectedAccountOAuthCallbackInput['account'],
): Promise<ConnectedAccountOAuthCallbackOutcome> {
    if (response.kind !== 'callback' || (!response.code && !response.error)
        || (response.code && response.error) || (response.error && !protocol.relayDenial)) return { kind: 'invalid' };
    if (!response.state) return response.error ? { kind: 'denied', denial: { error: response.error } } : { kind: 'invalid' };
    // Only a routing hint. The attempt owner validates the complete nonce, issuer, PKCE and authority.
    const separator = response.state.lastIndexOf('.');
    if (separator <= 0 || separator === response.state.length - 1) return { kind: 'invalid' };
    const attemptId = response.state.slice(0, separator);
    if (response.error) {
        const { error, errorDescription, errorUri } = response;
        return settleDenial(account, attemptId, { state: response.state, callbackUrl: protocol.callbackUrl,
            ...(response.iss === undefined ? {} : { iss: response.iss }), denial: { error,
            ...(errorDescription === undefined ? {} : { errorDescription }),
            ...(errorUri === undefined ? {} : { errorUri }),
            },
        });
    }
    const paste = () => ({ kind: 'paste' as const, answer: readPasteableAnswer(input.callbackUrl, response) });
    const origin = new URL(protocol.callbackUrl).origin;
    if (input.browser?.opener) {
        if (input.browser.opener.origin !== origin) return paste();
        input.browser.opener.postMessage({ type: protocol.openerMessageType,
            ...(response.code ? { code: response.code } : {}), state: response.state,
            ...(response.iss === undefined ? {} : { iss: response.iss }) }, origin);
        input.browser.close();
        return { kind: 'opener' };
    }
    if (!response.code || !account) return paste();
    const assertCurrent = () => { account.signal?.throwIfAborted(); account.assertCurrent(); };
    const { runConnectedAccountAuthenticationAction } = await import('./connectedAccountDaemon');
    const target = { serverId: account.serverId, expectedAccountId: account.expectedAccountId,
        assertCurrent, executeAction: account.executeAction, signal: account.signal };
    let restored;
    try {
        restored = await runConnectedAccountAuthenticationAction({ ...target, command: { operation: 'read', attemptId } });
        assertCurrent();
    } catch {
        // This client could not read the attempt. The starting client can still complete it.
        return paste();
    }
    // The callback may belong to an attempt on another signed-in client; retain its answer for Paste.
    if (restored.status === 'unavailable' && restored.code === 'connected_account_attempt_not_found') return paste();
    const settled = restored.attemptId === attemptId && restored.status === 'awaitingOAuth' && restored.callbackUrl === protocol.callbackUrl
        ? await runConnectedAccountAuthenticationAction({ ...target, command: { operation: 'completeOAuth', attemptId,
            completion: { code: response.code, state: response.state, callbackUrl: protocol.callbackUrl,
                ...(response.iss === undefined ? {} : { iss: response.iss }) } } })
        : restored;
    assertCurrent();
    const configuration = readOAuthConfiguration(settled, attemptId, protocol);
    if (configuration) {
        publishOAuthSettlement(account, response.state, configuration);
        return { kind: 'configurationRequired', attemptId: configuration.attemptId, target: configuration.target };
    }
    if (settled.status !== 'connected' || settled.attemptId !== attemptId || (protocol.service
        && (settled.account.service.pluginId !== protocol.service.pluginId || settled.account.service.localId !== protocol.service.localId))) {
        return { kind: 'unfinished', response: settled };
    }
    const { requestId: _requestId, ...receipt } = settled;
    publishOAuthSettlement(account, response.state, receipt);

    const { normalizeInternalReturnPath } = await import('@/utils/path/routeUtils');
    assertCurrent();
    let retainedReturn: string | null = null;
    if (protocol.pendingProviderPrefix) {
        const { TokenStorage } = await import('@/auth/storage/tokenStorage');
        assertCurrent();
        const pending = await TokenStorage.getPendingExternalConnect();
        assertCurrent();
        if (pending?.provider === `${protocol.pendingProviderPrefix}${attemptId}` && pending.serverId === account.serverId) {
            retainedReturn = normalizeInternalReturnPath(pending.returnTo);
            await TokenStorage.clearPendingExternalConnect();
            assertCurrent();
        }
    }
    return { kind: 'connected', returnTo: normalizeInternalReturnPath(account.returnTo) ?? retainedReturn
        ?? protocol.connectedReturnPath(settled.account) };
}

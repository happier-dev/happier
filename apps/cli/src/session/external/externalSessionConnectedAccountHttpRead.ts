import { ReadableStream } from 'node:stream/web';

import { connectedAccountStreamPath, hasExactPluginHttpCredentialScope, wrapPluginHttpStream, type HttpService } from '@happier-dev/cli-common/plugins/http';
import type { ConnectedAccountMaterializationRequest } from '@happier-dev/protocol/connect/connected-account-purposes';
import { isPluginError, PluginError } from '@happier-dev/plugin-sdk/errors';
import { createActionExecuteFailureError, projectActionFailureCauseV1 } from '@happier-dev/protocol/actions/actionExecutionResult';
import type { AgentExternalSessionsManagedEndpointRead } from '@happier-dev/plugin-sdk/sessions/external';

export function createExternalSessionConnectedAccountHttpRead(input: Readonly<{
    http: Pick<HttpService, 'requestStream'>;
    purpose: string;
    materialization: Extract<ConnectedAccountMaterializationRequest, { kind: 'httpHeaders' }>;
    signal: AbortSignal;
}>): AgentExternalSessionsManagedEndpointRead {
    const { origin, headerNames } = input.materialization;
    type Read = AgentExternalSessionsManagedEndpointRead;
    type ResolvePath = Parameters<NonNullable<Read['fromConnectedAccount']>>[0]['pathAndQuery'];
    const request = async (pathAndQuery: string | ResolvePath, headers?: Readonly<Record<string, string>>) => {
        input.signal.throwIfAborted();
        let url = origin;
        if (typeof pathAndQuery === 'string') {
            const target = new URL(pathAndQuery, origin);
            if (!pathAndQuery.startsWith('/') || target.hash || target.username || target.password
                || !hasExactPluginHttpCredentialScope({ url: target.href, method: 'GET', issued: { origin, method: 'GET' } })) {
                throw new PluginError({ code: 'invalid_request', message: 'External-session endpoint is outside its Connected Account purpose' });
            }
            url = target.href;
        }
        const requestInput = {
            url, method: 'GET', redirect: 'error',
            ...(headers === undefined ? {} : { headers }),
            credentialBinding: { kind: 'connectedAccountPurpose', purpose: input.purpose, origin, method: 'GET', headerNames },
            ...(typeof pathAndQuery === 'function' && { [connectedAccountStreamPath]: pathAndQuery }),
        } as const;
        const response = await input.http.requestStream(requestInput, { signal: input.signal }).catch((error: unknown) => {
            if (!isPluginError(error)) throw error;
            const failureCause = projectActionFailureCauseV1(error, 'external_sessions.connected_account_http');
            throw createActionExecuteFailureError({
                ok: false, errorCode: error.code, error: error.code, failureCause,
                ...(failureCause.phase === 'connected_account.http.materialize' ? { effectAttempted: false } : {}),
            });
        });
        return {
            ok: response.status >= 200 && response.status < 300,
            status: response.status,
            statusText: '',
            headers: response.headers,
            body: ReadableStream.from(wrapPluginHttpStream(response).chunks),
        };
    };
    const read: Read = ({ pathAndQuery, headers }) => request(pathAndQuery, headers);
    const fromConnectedAccount: NonNullable<Read['fromConnectedAccount']> = ({ pathAndQuery, headers }) =>
        request(pathAndQuery, headers);
    return Object.freeze(Object.assign(read, { fromConnectedAccount }));
}

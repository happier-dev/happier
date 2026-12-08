import { definePlugin, PluginError } from '@happier-dev/plugin-sdk';
import type { ConnectedAccountRuntime } from '@happier-dev/plugin-sdk/connected-accounts';

import { readHttpQuota, readHttpQuotaEndpoint } from './quota.js';

const label = 'HTTP quota source';
const learnMoreUrl = 'https://docs.happier.dev/accounts/connected-services#read-quota-from-an-http-endpoint';

const runtime: ConnectedAccountRuntime = {
    authentication: { modes: {
        endpoint: {
            kind: 'manual',
            async complete(_input, context) {
                if (!readHttpQuotaEndpoint(context.configuration.values.endpoint)) {
                    return { status: 'rejected', diagnostic: {
                        code: 'http_quota_endpoint_invalid', severity: 'error',
                        message: 'Enter an HTTP or HTTPS endpoint without a username or password.',
                    } };
                }
                await context.attemptCredentials.set('configured', 'true', { signal: context.signal });
                return { status: 'connected', credentialKind: 'token', displayName: label, scopes: [] };
            },
        },
    } },
    // The configuration holds a static credential. An unauthorized response can be repaired in Connect.
    async refresh() { return { status: 'connected', credentialKind: 'token' }; },
    async status() { return { status: 'connected', credentialKind: 'token' }; },
    async revoke() { return { status: 'remoteUnsupported' }; },
    async materialize() { throw new PluginError({ code: 'unsupported', message: 'This connection only reads quota.' }); },
    quota: readHttpQuota,
};

export const { manifest, activate } = definePlugin({
    id: 'happier.source.http-quota',
    version: '0.1.0',
    displayName: label,
    description: 'Read usage limits from a configured HTTP endpoint.',
    entrypoints: { daemon: './dist/index.js' },
    connectedAccountDescriptors: {
        'http-quota': {
            declaration: {
                title: label,
                description: 'Show allowance and reset times from an HTTP endpoint.',
                capabilities: ['usage'],
                accountStatusConsent: {
                    notice: 'Happier checks usage by sending a GET request to your configured endpoint from your machine.',
                    learnMoreUrl,
                },
                authentication: {
                    defaultModeId: 'endpoint',
                    modes: [{
                        id: 'endpoint', kind: 'manual', title: 'HTTP endpoint',
                        credentialOrigin: 'authentication', outcomeReconciliation: 'none', fields: [],
                        configuration: { scope: 'account', changeBehavior: 'refresh', fields: [{
                            id: 'endpoint', title: 'Quota endpoint URL', required: true, secret: false,
                            schema: { type: 'string', minLength: 1 },
                        }, {
                            id: 'bearerToken', title: 'Bearer token', secret: true,
                            schema: { type: 'string', minLength: 1 },
                        }] },
                    }],
                },
            },
            runtime,
        },
    },
});

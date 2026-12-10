import { isRecord } from '@happier-dev/plugin-sdk';
import {
    createManualTokenConnectedAccount,
    type ConnectedAccountRuntime,
    type ConnectedAccountPortableRuntime,
} from '@happier-dev/plugin-sdk/connected-accounts';
import { PluginError } from '@happier-dev/plugin-sdk/errors';

import { DEVIN_REST_ORIGIN } from '../agent/cloud/rest.js';

const ORGANIZATION_KEY = 'organizationId';

const tokenAccount = createManualTokenConnectedAccount({
    name: 'Devin Cloud',
    keyDescription: 'a Devin organization service-user API key',
    codePrefix: 'devin_cloud',
    headers: [{ origin: DEVIN_REST_ORIGIN, headerName: 'authorization', scheme: 'bearer' }],
    probe: {
        request: { url: DEVIN_REST_ORIGIN + '/v3/self', method: 'GET' },
        read(value) {
            if (!isRecord(value) || value.principal_type !== 'service_user'
                || typeof value.org_id !== 'string' || !value.org_id
                || typeof value.service_user_id !== 'string' || !value.service_user_id) return undefined;
            return {
                status: 'connected', credentialKind: 'token', displayName: 'Devin Cloud', scopes: [],
                providerIdentity: { accountId: value.service_user_id, organizationId: value.org_id },
            };
        },
    },
});

const tokenMode = tokenAccount.runtime.authentication.modes.token;
if (tokenMode?.kind !== 'manual') throw new Error('Devin Cloud expects a manual token runtime.');

export const devinCloudAccountRuntime: ConnectedAccountRuntime = {
    ...tokenAccount.runtime,
    authentication: { modes: { token: {
        kind: 'manual',
        async complete(input, context, options) {
            const result = await tokenMode.complete(input, context, options);
            if (result.status !== 'connected') return result;
            const organizationId = result.providerIdentity?.organizationId;
            if (!organizationId) return {
                status: 'rejected',
                diagnostic: { code: 'devin_cloud_organization_missing', severity: 'error', message: 'Use a key scoped to one Devin organization.' },
            };
            await context.attemptCredentials.set(ORGANIZATION_KEY, organizationId, options);
            return result;
        },
    } } },
    async status(context, options) {
        const [token, organizationId] = await Promise.all([
            context.credentials.get('token', options), context.credentials.get(ORGANIZATION_KEY, options),
        ]);
        return token && organizationId
            ? { status: 'connected', credentialKind: 'token' }
            : { status: 'reconnectRequired' };
    },
    // The verified scope and its authorization header are consumed from the same
    // admitted materialization. A credential replacement cannot separate them.
    async materialize(request, context, options) {
        const material = await tokenAccount.runtime.materialize(request, context, options);
        const organizationId = await context.credentials.get(ORGANIZATION_KEY, options);
        if (material.kind !== 'httpHeaders' || !organizationId) throw new PluginError({ code: 'credential_unavailable' });
        return { ...material, facts: { organizationId } };
    },
};

export const devinCloudAccountAuthentication: ConnectedAccountPortableRuntime = {
    authentication: devinCloudAccountRuntime.authentication,
    materialize: devinCloudAccountRuntime.materialize,
};

import type { PluginAccountApi } from '@happier-dev/plugin-sdk';
import type { ConnectedAccountPortableRuntime } from '@happier-dev/plugin-sdk/connected-accounts';
import { createMachineProvisionerApiKeyAccount } from '@happier-dev/plugin-sdk/machine-provisioners';
import { FlyAppsResponseSchema, formatFlyAuthorization } from './machine/nativeClient.js';
import { PluginError } from '@happier-dev/plugin-sdk';
import type { ConnectedAccountRuntime } from '@happier-dev/plugin-sdk/connected-accounts';
import { encodeBase64 } from '@happier-dev/plugin-sdk/protocol';

export const ACCOUNT_ID = 'fly-account';
export const ACCOUNT_PURPOSE = 'cloud-api';

const account = createMachineProvisionerApiKeyAccount({
  name: 'Fly', keyDescription: 'a Fly organization token with access to the selected organization, not an app-only deploy token', codePrefix: 'fly',
  purpose: ACCOUNT_PURPOSE,
  methods: ['GET', 'POST', 'DELETE'],
  headers: [
    { origin: 'https://api.machines.dev', headerName: 'Authorization', scheme: formatFlyAuthorization },
    { origin: 'https://api.fly.io', headerName: 'Authorization', scheme: formatFlyAuthorization },
    // Native /v2 challenge observed 2026-11-16: Basic realm=flyio-registry.fly.dev.
    // fly-go Tokens.Docker omits Bearer/FlyV1 in the Docker password.
    { origin: 'https://registry.fly.io', headerName: 'Authorization',
      scheme: token => 'Basic ' + encodeBase64(new TextEncoder().encode('x:' + token.replace(/^(?:Bearer|FlyV1)\s+/i, ''))) },
  ],
  probe: {
    request(context) {
      const organizationSlug = context.configuration.values.organizationSlug;
      if (typeof organizationSlug !== 'string' || !organizationSlug.trim()) return { status: 'rejected', diagnostic: {
        code: 'fly_invalid_configuration', severity: 'error', message: 'Choose the Fly organization to connect.' } };
      return { url: 'https://api.machines.dev/v1/apps?' + new URLSearchParams({ org_slug: organizationSlug }), method: 'GET' };
    },
    read(value, context) {
      const parsed = FlyAppsResponseSchema.safeParse(value);
      if (!parsed.success) return undefined;
      // Reconnect refuses another identity. A token of another organization would not find the Machines this
      // connection made, and "not found" reads as deleted while they still run and cost.
      return { status: 'connected', displayName: 'Fly', scopes: [],
        providerIdentity: { accountId: String(context.configuration.values.organizationSlug) } };
    },
  },
});
// The API-key account always supplies the shared portable materializer.
const materializeApiKey = account.portableRuntime.materialize!;
const materialize: NonNullable<ConnectedAccountPortableRuntime['materialize']> =
  async (request, context, options) => {
    if (request.kind === 'environment' && request.keys.length === 1 && request.keys[0] === 'FLY_REGISTRY_TOKEN') {
      // Reuse the credential owner and token validation; this transient value
      // reaches only the native cold builder through private stdin.
      const material = await materializeApiKey({ kind: 'httpHeaders', origin: 'https://api.machines.dev',
        headerNames: ['authorization'] }, context, options);
      if (material.kind !== 'httpHeaders') throw new PluginError({ code: 'credential_unavailable' });
      const token = new Headers(material.headers).get('authorization');
      if (!token) throw new PluginError({ code: 'credential_unavailable' });
      return { kind: 'environment', env: { FLY_REGISTRY_TOKEN: token } };
    }
    if (request.kind === 'environment' && request.keys.every(key => key === 'FLY_ORGANIZATION')) {
      const signal = options?.signal ? AbortSignal.any([context.signal, options.signal]) : context.signal;
      signal.throwIfAborted();
      const organizationSlug = context.configuration.values.organizationSlug;
      if (typeof organizationSlug !== 'string' || !organizationSlug.trim()) throw new PluginError({ code: 'credential_unavailable' });
      return { kind: 'environment', env: { FLY_ORGANIZATION: organizationSlug } };
    }
    return materializeApiKey(request, context, options);
  };
export const connectedAccountRuntime: ConnectedAccountRuntime = {
  ...account.runtime,
  materialize,
};
export const nativeFetch = account.nativeFetch;

export const flyAccountRuntime: ConnectedAccountPortableRuntime = {
  authentication: connectedAccountRuntime.authentication,
  materialize,
};

export function activate(api: PluginAccountApi): void {
  api.connectedAccounts.register(ACCOUNT_ID, flyAccountRuntime);
}

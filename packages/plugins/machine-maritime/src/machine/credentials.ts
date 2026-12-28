import { createMachineProvisionerMaterializedFetch } from '@happier-dev/plugin-sdk/machine-provisioners';
import type { PluginAccountActionContext } from '@happier-dev/plugin-sdk/actions';
import { ACCOUNT_PURPOSE } from '../account.js';

export const MARITIME_API_ORIGIN = 'https://api.maritime.sh';
export const MARITIME_SANDBOX_HOST_SUFFIX = 'sb.mtm.sh';

export function isMaritimeSandboxDataUrl(url: URL): boolean {
  return url.protocol === 'https:' && url.hostname.endsWith('.' + MARITIME_SANDBOX_HOST_SUFFIX);
}
type Invocation = Readonly<{
  signal: AbortSignal;
  services: Readonly<{
    connectedAccounts: Pick<PluginAccountActionContext['services']['connectedAccounts'], 'materialize'>;
    http: Pick<PluginAccountActionContext['services']['http'], 'request'>;
  }>;
}>;


/** One admitted role captures its credential; its HTTP fragments share that use. */
export function nativeFetch(context: Invocation): typeof fetch {
  return createMachineProvisionerMaterializedFetch(context, {
    purpose: ACCOUNT_PURPOSE, origin: MARITIME_API_ORIGIN, isGuestUrl: isMaritimeSandboxDataUrl, headerName: 'authorization', methods: ['GET', 'POST', 'PUT', 'DELETE'],
  });
}

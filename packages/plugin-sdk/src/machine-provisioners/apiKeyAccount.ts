/** @moduleRealm any */
import { PluginError } from '../errors.js';
import { createManualTokenConnectedAccount, formatManualTokenAuthorization } from '../connected-accounts/manualTokenAccount.js';
import type {
  ConnectedAccountAuthenticationContext, ConnectedAccountAuthCompletionResult,
  ConnectedAccountPortableRuntime, ConnectedAccountRuntime,
} from '../connected-accounts/index.js';
import type { HttpMethod, HttpRequest } from '../http.js';
import { createMachineProvisionerFetchWithBinding, type createMachineProvisionerFetch } from './http.js';

type ProbeResult = Extract<ConnectedAccountAuthCompletionResult, { status: 'connected' | 'rejected' | 'unavailable' }>;
type ProbeContext = Pick<ConnectedAccountAuthenticationContext, 'configuration'>;
type HeaderBinding = Readonly<{ origin: string; headerName: string; scheme: 'raw' | 'bearer' | ((token: string) => string) }>;
type ProbeRequest = Omit<HttpRequest, 'redirect'> & Partial<Pick<HttpRequest, 'redirect'>>;

/** Vendor facts only; the SDK owns verification, staging, health and materialization. */
export type MachineProvisionerApiKeyAccountDefinition = Readonly<{
  name: string;
  keyDescription: string;
  codePrefix: string;
  purpose: string;
  methods?: readonly HttpMethod[];
  headers: readonly HeaderBinding[];
  probe: Readonly<{
    request: ProbeRequest | ((context: ProbeContext) => ProbeRequest | Extract<ProbeResult, { status: 'rejected' }>);
    read: (value: unknown, context: ProbeContext) => ProbeResult | undefined;
    /** For documented vendor refusals such as Boat key permissions. Never echo response text. */
    rejection?: (status: number, value: unknown) => Extract<ProbeResult, { status: 'rejected' }> | undefined;
  }> | Readonly<{
    /** A native client can own multi-request verification through the attempt's bound HTTP adapter. */
    verify: (request: typeof fetch, signal: AbortSignal) => Promise<ProbeResult | undefined>;
  }>;
}>;

/** The cloud provisioner's fetch binding and the shared manual-token account. */
export function createMachineProvisionerApiKeyAccount(definition: MachineProvisionerApiKeyAccountDefinition): Readonly<{
  runtime: ConnectedAccountRuntime;
  portableRuntime: ConnectedAccountPortableRuntime;
  nativeFetch: (context: Parameters<typeof createMachineProvisionerFetch>[0], credential?: string | Readonly<Record<string, string>>) => typeof fetch;
}> {
  const nativeFetch = (context: Parameters<typeof createMachineProvisionerFetch>[0], credential?: string | Readonly<Record<string, string>>) =>
    createMachineProvisionerFetchWithBinding(context, definition.methods, url => {
      const binding = definition.headers.find(header => header.origin === url.origin);
      if (!binding) throw new PluginError({ code: 'credential_unavailable' });
      return {
        purpose: definition.purpose, headerName: binding.headerName.toLowerCase(),
        credential: typeof credential === 'string' ? { [binding.headerName]: formatManualTokenAuthorization(binding, credential) } : credential,
      };
    });

  const { probe } = definition;
  return {
    ...createManualTokenConnectedAccount({
      ...definition, probeFailurePhase: 'machine.account.probe',
      probe: 'verify' in probe ? {
        verify: ({ services }, token, signal) => probe.verify(nativeFetch({ services, signal }, token), signal),
      } : probe,
    }),
    nativeFetch,
  };
}

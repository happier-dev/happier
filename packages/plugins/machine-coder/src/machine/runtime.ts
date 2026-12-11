import { readManagedDependencyExecutable } from '@happier-dev/plugin-sdk/managed-services';
import { PluginError, type PluginInvocationContext } from '@happier-dev/plugin-sdk';
import { CoderCliUnavailable } from './cliPrerequisite.js';
import { prepareCoderConnection } from './connection.js';
import { createCoderClient } from './nativeClient.js';
import { createCoderTransport } from './transport.js';
import { CONTRIBUTION, DEPENDENCY_ID, type CoderResource, type ROLE_SCHEMAS } from './schemas.js';

export async function coderRuntime(context: PluginInvocationContext) {
  const connection = await prepareCoderConnection(context.services.connectedAccounts, context.services.http, context.signal);
  const client = createCoderClient({ endpoint: connection.endpoint, request: connection.request, signal: context.signal, observedAt: context.invokedAtMs,
    waitForObservation: () => context.services.machineProvisioners.waitForNativeObservation() });
  async function transport() {
    const status = await readManagedDependencyExecutable(context.services.managedServices.dependencies, DEPENDENCY_ID, context.signal);
    if (status.state === 'missing') throw new CoderCliUnavailable(connection.endpoint);
    if (status.state !== 'ready') throw new PluginError({ code: 'coder_cli_unavailable' });
    return createCoderTransport({ ...connection, exec: context.services.exec, executable: status.executable, signal: context.signal });
  }
  async function checkedTransport() {
    // Resolve both prerequisites before inspecting workspace state. If both
    // prerequisites fail, report the credential failure first.
    const [checked, resolved] = await Promise.allSettled([client.check(), transport()]);
    if (checked.status === 'rejected') throw checked.reason;
    if (resolved.status === 'rejected') throw resolved.reason;
    return resolved.value;
  }
  return { ...client,
    async check() {
      try { await checkedTransport(); }
      catch (error) {
        if (error instanceof CoderCliUnavailable) return error.checkResult;
        throw error;
      }
      return { available: true };
    },
    async exec(value: ReturnType<typeof ROLE_SCHEMAS.execInput.parse>) {
      const [transportOutcome, resourceOutcome] = await Promise.allSettled([
        checkedTransport(),
        client.guest(value.resource),
      ]);
      if (transportOutcome.status === 'rejected') throw transportOutcome.reason;
      if (resourceOutcome.status === 'rejected') throw resourceOutcome.reason;
      return transportOutcome.value.exec({ ...value, resource: resourceOutcome.value });
    },
    async stream(value: ReturnType<typeof ROLE_SCHEMAS.streamInput.parse>) {
      const [transportOutcome, resourceOutcome] = await Promise.allSettled([
        checkedTransport(),
        client.guest(value.resource, connection.openWorkspaceWatch),
      ]);
      if (transportOutcome.status === 'rejected') throw transportOutcome.reason;
      if (resourceOutcome.status === 'rejected') throw resourceOutcome.reason;
      return transportOutcome.value.stream({ ...value, resource: resourceOutcome.value });
    },
    async putFile(value: ReturnType<typeof ROLE_SCHEMAS.putFileInput.parse>) {
      const [transportOutcome, resourceOutcome] = await Promise.allSettled([
        checkedTransport(),
        client.guest(value.resource),
      ]);
      if (transportOutcome.status === 'rejected') throw transportOutcome.reason;
      if (resourceOutcome.status === 'rejected') throw resourceOutcome.reason;
      return transportOutcome.value.putFile({ ...value, resource: resourceOutcome.value });
    },
    async bootstrap(value: CoderResource) {
      const [transportOutcome, resourceOutcome] = await Promise.allSettled([
        checkedTransport(),
        client.guest(value),
      ]);
      if (transportOutcome.status === 'rejected') throw transportOutcome.reason;
      if (resourceOutcome.status === 'rejected') throw resourceOutcome.reason;
      const resolvedTransport = transportOutcome.value;
      const resource = resourceOutcome.value;
      const result = await resolvedTransport.exec({ resource, allowWake: false,
        argv: ['sh', '-c', 'printf "%s\\n" "$HOME"'] });
      if (!('stdoutBase64' in result) || result.termination.requestedBy.kind !== 'none'
        || result.termination.observed.kind !== 'exit' || result.termination.observed.exitCode !== 0) throw new PluginError({ code: 'native_boot_unconfirmed' });
      const homeDir = Buffer.from(result.stdoutBase64, 'base64').toString('utf8').trimEnd();
      if (!homeDir.startsWith('/') || homeDir.includes('\0') || homeDir.includes('\n')) throw new PluginError({ code: 'native_boot_unconfirmed' });
      return { kind: 'native' as const, transport: { contributionRef: CONTRIBUTION, schemaVersion: 1 },
        guestHome: { homeDir, happyHomeDir: homeDir.replace(/\/$/, '') + '/.happier', daemonStartup: 'native-process' as const } };
    },
  };
}

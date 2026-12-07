import { readManagedDependencyExecutable } from '@happier-dev/plugin-sdk/managed-services';
import { PluginError, type PluginInvocationContext } from '@happier-dev/plugin-sdk';
import { CoderCliUnavailable } from './cliPrerequisite.js';
import { prepareCoderConnection } from './connection.js';
import { createCoderClient } from './nativeClient.js';
import { createCoderTransport } from './transport.js';
import { CONTRIBUTION, DEPENDENCY_ID, type CoderResource, type ROLE_SCHEMAS } from './schemas.js';

export async function coderRuntime(context: PluginInvocationContext) {
  const connection = await prepareCoderConnection(context.services.connectedAccounts, context.services.http, context.signal);
  const client = createCoderClient({ request: connection.request, signal: context.signal, observedAt: context.invokedAtMs,
    waitForObservation: () => context.services.machineProvisioners.waitForNativeObservation() });
  async function transport() {
    const status = await readManagedDependencyExecutable(context.services.managedServices.dependencies, DEPENDENCY_ID, context.signal);
    if (status.state === 'missing') throw new CoderCliUnavailable(connection.endpoint);
    if (status.state !== 'ready') throw new PluginError({ code: 'coder_cli_unavailable' });
    return createCoderTransport({ ...connection, exec: context.services.exec, executable: status.executable, signal: context.signal });
  }
  return { ...client,
    async check() {
      const [checked, resolved] = await Promise.allSettled([client.check(), transport()]);
      if (checked.status === 'rejected') throw checked.reason;
      if (resolved.status === 'rejected') {
        if (resolved.reason instanceof CoderCliUnavailable) return resolved.reason.checkResult;
        throw resolved.reason;
      }
      return { available: true };
    },
    async exec(value: ReturnType<typeof ROLE_SCHEMAS.execInput.parse>) {
      const [resource, resolvedTransport] = await Promise.all([client.guest(value.resource), transport()]);
      return resolvedTransport.exec({ ...value, resource });
    },
    async stream(value: ReturnType<typeof ROLE_SCHEMAS.streamInput.parse>) {
      const [resource, resolvedTransport] = await Promise.all([client.guest(value.resource, connection.openWorkspaceWatch), transport()]);
      return resolvedTransport.stream({ ...value, resource });
    },
    async putFile(value: ReturnType<typeof ROLE_SCHEMAS.putFileInput.parse>) {
      const [resource, resolvedTransport] = await Promise.all([client.guest(value.resource), transport()]);
      return resolvedTransport.putFile({ ...value, resource });
    },
    async bootstrap(value: CoderResource) {
      const [resource, resolvedTransport] = await Promise.all([client.guest(value), transport()]);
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

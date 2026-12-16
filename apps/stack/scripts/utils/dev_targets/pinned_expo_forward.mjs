import { posix, win32 } from 'node:path';
import { waitForExpoMetroRunning } from '../expo/expo.mjs';
import { selectExpoDevMetroPort } from '../expo/metro_ports.mjs';
import { requirePinnedExpoRevision } from '../dev/pinned_expo_source.mjs';
import { assertCanonicalManagedStackName } from '../stack/names.mjs';
import { formatFailureDiagnostic, spawnProc, killProcessTree } from '../proc/proc.mjs';
import { createForwardReadiness } from './forward_readiness.mjs';
import { resolveDevTargetSshConfigFile } from './mutagen_runtime.mjs';
import { buildRemoteStackInlineCommand, buildSshForwardArgs, resolveRemoteStackStatePaths } from './remote_commands.mjs';
import { runDevTargetControlProcess } from './sync_project.mjs';

export function parsePinnedExpoForward(value, revision) {
  const [targetName, producerStack, ...extra] = String(value ?? '').split('/');
  if (!targetName || !producerStack || extra.length) {
    throw new Error('[expo] select the exact remote producer as TARGET/STACK');
  }
  assertCanonicalManagedStackName(producerStack, 'exact Expo producer');
  return { targetName, producerStack, revision: requirePinnedExpoRevision(revision) };
}

export async function openPinnedExpoForward({
  selection, targets, stackName, stackBaseDir, env, signal,
}) {
  const { targetName, producerStack, revision } = selection;
  const target = targets.find(entry => entry.name === targetName);
  if (!target) throw new Error(`[expo] no configured dev target named ${targetName}`);
  const stack = resolveRemoteStackStatePaths(target, { stackName: producerStack, runtimeMode: 'controlled' });
  const path = target.platform === 'windows' ? win32 : posix;
  const control = path.join(target.repoDir, 'apps/stack/scripts/utils/stack/runtime_state.mjs');
  const runtime = path.join(stack.stackBaseDir, 'stack.runtime.json');
  // Read only the producer's loaded result from its native Stack storage.
  // This route never starts or synchronizes a source replica.
  const read = `const { readActiveStackRuntimeStateFile, isPidAlive } = await import(require('node:url').pathToFileURL(${JSON.stringify(control)}));
const state = await readActiveStackRuntimeStateFile(${JSON.stringify(runtime)}, { stackName: ${JSON.stringify(producerStack)} });
const expo = state?.expo;
if (expo?.status === 'ready' && expo.webEnabled && isPidAlive(state.processes?.expoPid)) {
  process.stdout.write(JSON.stringify({ port: expo.webPort, pinnedSource: expo.pinnedSource }));
}`;
  const configFile = resolveDevTargetSshConfigFile(target, { stackBaseDir, env });
  const sshArgs = configFile ? ['-F', configFile] : [];
  const label = `remote:${target.name}`;
  const result = await runDevTargetControlProcess({
    label, command: 'ssh', args: [...sshArgs, '-o', 'BatchMode=yes', target.ssh,
      buildRemoteStackInlineCommand(target, 'source', `(async () => { ${read} })().catch(error => { console.error(error.message); process.exitCode = 1; })`)],
    env, signal, silent: true,
  });
  signal.throwIfAborted();
  if (result.code !== 0) {
    throw Object.assign(new Error(
      `[expo] could not read ${targetName}/${producerStack}'s runtime${formatFailureDiagnostic({ err: result.err, env })}`,
    ), { code: 'EEXPOPRODUCERQUERYFAILED' });
  }
  const loaded = result.out.trim() ? JSON.parse(result.out) : null;
  if (loaded?.pinnedSource?.revision !== revision || !loaded.pinnedSource.installIdentity
    || !Number.isInteger(loaded.port) || loaded.port < 1 || loaded.port > 65535) {
    throw Object.assign(new Error(`[expo] ${targetName}/${producerStack} is not serving the requested exact install`),
      { code: 'EEXPOPRODUCERUNAVAILABLE' });
  }

  const { port } = await selectExpoDevMetroPort({ env: { ...env, HAPPIER_STACK_EXPO_DEV_PORT: '' }, stackMode: true, stackName });
  const forwards = [{ direction: 'local', listenPort: port, targetPort: loaded.port }];
  const readiness = createForwardReadiness({ forwards, env });
  signal.throwIfAborted();
  const tunnel = spawnProc(label, 'ssh', buildSshForwardArgs(target, { sshArgs, forwards, observeReadiness: true }),
    { ...env, HAPPIER_STACK_PROCESS_KIND: 'infra' },
    { silent: true, persistOutput: false, onLine: readiness.onLine });
  const exit = new AbortController();
  void tunnel.completion.then(() => exit.abort());
  const forwardSignal = AbortSignal.any([signal, exit.signal]);
  let cancelWait;
  const cancelled = new Promise(resolve => { cancelWait = resolve; });
  signal.addEventListener('abort', cancelWait, { once: true });
  const close = async () => {
    if (tunnel.exitCode == null && tunnel.signalCode == null) {
      const result = await killProcessTree(tunnel, 'SIGTERM');
      if (!result.ok && tunnel.exitCode == null && tunnel.signalCode == null) {
        throw new Error(`[expo] SSH forward could not be retired (${result.reason})`);
      }
    }
    await tunnel.completion;
  };
  try {
    await readiness.wait({ tunnel, waitForProcess: child => child.completion, closeRequested: cancelled });
    const observation = await waitForExpoMetroRunning({ port, env, signal: forwardSignal });
    if (!observation.ok) throw new Error(`[expo] the forwarded producer failed Metro readiness (${observation.reason})`);
  } catch (error) {
    await close().catch(cleanup => console.error(cleanup.message));
    throw error;
  } finally {
    signal.removeEventListener('abort', cancelWait);
  }
  return { port, close, signal: forwardSignal, completion: tunnel.completion, patch: {
    placement: { expo: targetName },
    expo: {
      status: 'ready', port, webPort: port, mobilePort: null, webEnabled: true, devClientEnabled: false,
      host: 'localhost', scheme: null, tailscaleEnabled: false, tailscaleIp: null,
      forwardedProducer: producerStack, remoteTarget: targetName, pinnedSource: loaded.pinnedSource,
    },
    processes: { expoForwardPid: tunnel.pid, expoPid: null, expoTailscaleForwarderPid: null },
  } };
}

export const retiredExpoForwardPatch = {
  placement: { expo: 'disabled' },
  expo: null,
  processes: { expoForwardPid: null, expoPid: null, expoTailscaleForwarderPid: null },
};

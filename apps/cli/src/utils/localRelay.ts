import { createRelayHostEngine } from '@happier-dev/cli-common/relayHost';
import { resolveManagedCliReleaseChannelSync } from '@happier-dev/cli-common/firstPartyRuntime';
import type { RelayRuntimeTaskChannel } from '@happier-dev/cli-common/systemTasks';
import { readCliToolName } from '@/cli/runtime/publicReleaseChannel';

export type LocalRelayMatch = Readonly<{
  url: string;
  channel: RelayRuntimeTaskChannel;
  matchesCurrentChannel: boolean;
}>;

function createLocalRelayLookupEngine() {
  return createRelayHostEngine({
    installRemoteComponent: async () => {
      throw new Error('Remote component installation is not available for local relay lookup.');
    },
    resolveRemoteReleaseTarget: async () => {
      throw new Error('Remote target resolution is not available for local relay lookup.');
    },
    runRemoteText: async () => {
      throw new Error('Remote execution is not available for local relay lookup.');
    },
    copyLocalDirectoryToRemote: async () => {
      throw new Error('Remote copy is not available for local relay lookup.');
    },
  });
}

function readCurrentReleaseRingLabel() {
  return resolveManagedCliReleaseChannelSync({
    processEnv: process.env,
    argv: process.argv,
    argv0: process.argv0,
    execPath: process.execPath,
  }).label;
}

/** The relay channel a command means when it names none; a ring without a relay runtime is refused. */
async function readCurrentLocalRelayChannel(): Promise<RelayRuntimeTaskChannel> {
  const { readRelayRuntimeTaskChannel } = await import('@happier-dev/cli-common/systemTasks');
  return readRelayRuntimeTaskChannel(readCurrentReleaseRingLabel()) || 'stable';
}

export async function readLocalRelayUrlForChannel(channel: RelayRuntimeTaskChannel): Promise<string | null> {
  const engine = createLocalRelayLookupEngine();
  try {
    const status = await engine.readStatus({
      target: { kind: 'local' },
      channel,
      mode: 'user',
    });
    return status.installed ? status.baseUrl : null;
  } catch {
    return null;
  }
}

async function listInstalledLocalRelays(): Promise<ReadonlyArray<Readonly<{ channel: RelayRuntimeTaskChannel; url: string }>>> {
  const result: Array<Readonly<{ channel: RelayRuntimeTaskChannel; url: string }>> = [];
  const { RELAY_RUNTIME_TASK_CHANNELS } = await import('@happier-dev/cli-common/systemTasks');
  for (const channel of RELAY_RUNTIME_TASK_CHANNELS) {
    const url = await readLocalRelayUrlForChannel(channel);
    if (url) result.push({ channel, url });
  }
  return result;
}

export async function resolveLocalRelay(params: Readonly<{
  channel?: RelayRuntimeTaskChannel | null;
}> = {}): Promise<LocalRelayMatch | null> {
  const targetChannel = params.channel ?? await readCurrentLocalRelayChannel();
  const url = await readLocalRelayUrlForChannel(targetChannel);
  if (!url) return null;
  return {
    url,
    channel: targetChannel,
    matchesCurrentChannel: targetChannel === readCurrentReleaseRingLabel(),
  };
}

export async function buildMissingLocalRelayError(explicitChannel: RelayRuntimeTaskChannel | null): Promise<string> {
  const channel = explicitChannel ?? await readCurrentLocalRelayChannel();
  const others = (await listInstalledLocalRelays()).filter((entry) => entry.channel !== channel);
  const base = `No local relay installed on the ${channel} channel. Run \`${readCliToolName()} relay host install --channel ${channel}\` first.`;
  if (others.length === 0) return base;
  const installed = others.map((entry) => `${entry.channel} (${entry.url})`).join(', ');
  return `${base}\nOther installed local relays: ${installed}. Pass --local-channel <stable|preview|dev> to target one explicitly.`;
}

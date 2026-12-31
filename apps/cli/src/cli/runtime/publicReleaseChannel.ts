import packageJson from '../../../package.json' with { type: 'json' };
import {
  resolveManagedCliReleaseChannelSync,
  resolveManagedCliToolNameForRing,
} from '@happier-dev/cli-common/firstPartyRuntime/resolveManagedCliReleaseChannel';
import {
  getReleaseRingCatalogEntry,
  type PublicReleaseRingId,
  type PublicReleaseRingLabel,
} from '@happier-dev/release-runtime/releaseRings';
import { resolveInvokerName } from './resolveInvokerName';

/** Startup identity comes from the program, separate from a command's target channel. */
export function readCliProcessReleaseRing(env = process.env, argv: readonly string[] = process.argv): PublicReleaseRingId {
  return resolveManagedCliReleaseChannelSync({
    processEnv: env,
    argv: argv.slice(0, 2),
    packageVersion: packageJson.version,
    purpose: 'process',
  }).ringId;
}

/** The command this program is installed as (`happier`, `halpha`, …), for sentences that tell a person what to type next. */
export function readCliToolName(): string {
  // The npm package has one command name on every release channel; its launcher passes the name that was typed.
  const typed = process.env.HAPPIER_CLI_INVOKER_NAME ? resolveInvokerName() : null;
  return typed ?? resolveManagedCliToolNameForRing(readCliProcessReleaseRing());
}

export function inferPublicReleaseRingIdFromEnvAndArgv(params: Readonly<{
  env: NodeJS.ProcessEnv;
  argv: readonly string[];
  argv0?: string | null;
  execPath?: string | null;
  additionalCandidates?: readonly string[];
}>): PublicReleaseRingId {
  return resolveManagedCliReleaseChannelSync({
    argv: params.argv,
    argv0: params.argv0,
    execPath: params.execPath,
    processEnv: params.env,
    additionalCandidates: params.additionalCandidates,
  }).ringId;
}

export function resolvePublicReleaseRingIdFromCliArgs(params: Readonly<{
  args: readonly string[];
  invokedPath: string;
}>): PublicReleaseRingId {
  return resolveManagedCliReleaseChannelSync({
    args: params.args,
    invokedPath: params.invokedPath,
    markerFallback: 'never',
  }).ringId;
}

export function resolvePublicReleaseRingRollingSuffix(
  ring: PublicReleaseRingId | undefined | null,
): PublicReleaseRingLabel {
  const resolved: PublicReleaseRingId = ring ?? 'stable';
  // Public release rings always define rolling suffixes.
  return getReleaseRingCatalogEntry(resolved).rollingReleaseSuffix ?? (resolved === 'publicdev' ? 'dev' : resolved);
}

export function resolveReleaseRingScopedBasename(base: string, ring: PublicReleaseRingId | undefined | null): string {
  const name = String(base ?? '').trim();
  if (!name) {
    throw new Error('base is required');
  }
  const resolved: PublicReleaseRingId = ring ?? 'stable';
  if (resolved === 'stable') return name;
  return `${name}.${resolvePublicReleaseRingRollingSuffix(resolved)}`;
}

export function resolveDaemonStateBasenameForRing(ring: PublicReleaseRingId | undefined | null): string {
  const resolved: PublicReleaseRingId = ring ?? 'stable';
  if (resolved === 'stable') return 'daemon.state.json';
  return `daemon.${resolvePublicReleaseRingRollingSuffix(resolved)}.state.json`;
}

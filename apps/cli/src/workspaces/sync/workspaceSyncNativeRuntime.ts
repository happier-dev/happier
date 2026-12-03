import { join } from 'node:path';

import {
  assertMutagenEngineArtifactPayload, MUTAGEN_ENGINE_VERSION, resolveMutagenEngineArtifactPaths,
  resolveMutagenEngineArtifactTarget, type MutagenEngineArtifactTarget,
} from '@happier-dev/cli-common/firstPartyRuntime/mutagenEngineArtifact';
import { FIRST_PARTY_INSTALL_HOME_ENV_KEY } from '@happier-dev/cli-common/firstPartyRuntime/installLayoutContract';
import { resolveInstalledFirstPartyComponentPaths } from '@happier-dev/cli-common/firstPartyRuntime/resolveInstalledComponentPaths';
import type { ensureInstalledFirstPartyComponent } from '@happier-dev/cli-common/firstPartyRuntime';
import { startSessionLaunchPhase } from '@/session/creation/sessionLaunchTiming';
import type { PublicReleaseRingId } from '@happier-dev/release-runtime/releaseRings';

/** The native process that executes the endpoint resolves its own verified
 * artifact. A controller's executable path is never a guest executable path. */
export async function resolveWorkspaceSyncNativeRuntime(input: Readonly<{
  releaseChannel: PublicReleaseRingId;
  managedGuestHome?: string;
  guestTiming?: Readonly<{ managedId: string; operationId?: string }>;
  resolveInstalled?: (input: Readonly<{ componentId: 'mutagen-engine'; channel: PublicReleaseRingId }>) => Readonly<{ currentPath: string; resolvedCurrentPath: string | null }>;
  ensureInstalled?: typeof ensureInstalledFirstPartyComponent;
  resolvePaths?: (payloadRoot: string, targetTriple: MutagenEngineArtifactTarget) => Readonly<{ managerPath: string; agentPath: string }>;
  assertPayload?: (input: Readonly<{ payloadRoot: string; targetTriple: MutagenEngineArtifactTarget; engineVersion?: string }>) => Readonly<{ engineVersion: string; protocolEpoch: string }> | Promise<Readonly<{ engineVersion: string; protocolEpoch: string }>>;
  resolveTarget?: typeof resolveMutagenEngineArtifactTarget;
}>) {
  const finish = input.guestTiming && startSessionLaunchPhase('guest_mutagen_validate', input.guestTiming);
  let fallbackInstalled = false;
  try {
    const targetTriple = (input.resolveTarget ?? resolveMutagenEngineArtifactTarget)();
    const validatePayload = (payloadRoot: string) => (input.assertPayload ?? assertMutagenEngineArtifactPayload)({
      payloadRoot, targetTriple, engineVersion: MUTAGEN_ENGINE_VERSION,
    });
    let installed: Readonly<{ currentPath: string; resolvedCurrentPath: string | null }>;
    let manifest: Readonly<{ engineVersion: string; protocolEpoch: string }>;
    try {
      installed = (input.resolveInstalled ?? resolveInstalledFirstPartyComponentPaths)({ componentId: 'mutagen-engine', channel: input.releaseChannel });
      manifest = await validatePayload(installed.resolvedCurrentPath ?? installed.currentPath);
    } catch {
      // A prepared guest can read verified engines from the CLI installation.
      // Acquiring a missing engine takes a mutation lock and writes the payload,
      // so use the same guest-owned home as the workspace worker's state.
      const processEnv = input.managedGuestHome === undefined ? undefined : {
        ...process.env,
        [FIRST_PARTY_INSTALL_HOME_ENV_KEY]: undefined,
        HAPPIER_HOME_DIR: join(input.managedGuestHome, '.happier'),
      };
      const ensureInstalled = input.ensureInstalled ?? (await import('@happier-dev/cli-common/firstPartyRuntime')).ensureInstalledFirstPartyComponent;
      installed = await ensureInstalled({ componentId: 'mutagen-engine',
        channel: input.releaseChannel, versionId: MUTAGEN_ENGINE_VERSION, validatePayload, processEnv });
      fallbackInstalled = true;
      manifest = await validatePayload(installed.resolvedCurrentPath ?? installed.currentPath);
    }
    const paths = (input.resolvePaths ?? resolveMutagenEngineArtifactPaths)(installed.resolvedCurrentPath ?? installed.currentPath, targetTriple);
    finish?.('completed', { fallbackInstalled });
    return { managerPath: paths.managerPath, agentPath: paths.agentPath, manifest };
  } catch (error) {
    finish?.('failed', { fallbackInstalled });
    throw error;
  }
}

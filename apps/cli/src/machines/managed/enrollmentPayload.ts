import { readdir } from 'node:fs/promises';
import { join, posix } from 'node:path';
import { Readable, type Duplex } from 'node:stream';
import { safeBashSingleQuote } from '@happier-dev/cli-common/ssh';
import { SystemTaskExecutionError, type ManagedNativePayloadInstallation } from '@happier-dev/cli-common/systemTasks/nativeRemoteSshBootstrap';
import { installRemoteFirstPartyComponentPayload } from '@happier-dev/cli-common/systemTasks';
import { logger } from '@/ui/logger';
import { fetchWithConfiguredHomeTransport, hasConfiguredHomeCertificateForUrl, prepareConfiguredManagedCertificateForUrl } from '@/utils/proxy/resolveHomeTransportForUrl';
import { writeManagedChannelFile } from './channelFileDelivery';
import { deliverManagedNativeFile } from './nativeFileDelivery';

/** Node/filesystem strategy only; shared enrollment owns placement and identity. */
export async function installManagedNativePayload(input: ManagedNativePayloadInstallation & Readonly<
  | { openChannel?: undefined }
  | { signal: AbortSignal; openChannel: (argv: readonly string[], signal: AbortSignal) => Duplex }
>): Promise<Readonly<{ binaryPath: string }>> {
  const { channel, signal, dedicatedIdentity, home, os, arch, remoteHomeDir, resource, exec, putFile, bootstrapExec, cleanupExec, openChannel } = input;
  if (input.guestCli?.source === 'home-payload' && input.guestCli.payloads) {
    await prepareConfiguredManagedCertificateForUrl(input.homeUrl, 'home', { signal });
  }
  return await installRemoteFirstPartyComponentPayload({
    requireHomePayload: true,
    preferGuestHomeArchiveDownload: !openChannel && !hasConfiguredHomeCertificateForUrl(input.homeUrl),
    homeUrl: input.homeUrl,
    guestCli: input.guestCli,
    componentId: 'happier-cli', channel, signal, onPhase: input.onPhase, onPromotionBranch: input.onPromotionBranch,
    ...(remoteHomeDir ? { remoteHomeDir } : {}),
  }, {
    homeFetchImpl: fetchWithConfiguredHomeTransport,
    resolveRemoteReleaseTarget: async () => ({ os, arch }),
    // Enrollment starts its daemon explicitly; payload promotion must never
    // repair or restart a guest service through an incumbent CLI migration.
    runRemoteText: async ({ remoteCommand, signal: commandSignal }) => exec({
      command: `export HAPPIER_CLI_SKIP_INSTALL_PAYLOAD_MIGRATION=1; ${remoteCommand}`, signal: commandSignal,
    }),
    cleanupRemoteText: async command => {
      try {
        // The native invocation would otherwise inherit the cancelled enrollment.
        const result = await cleanupExec({ command, signal: new AbortController().signal });
        if (result.status !== 0 || result.stderr) logger.warn('[managed] Guest CLI upload staging cleanup failed');
        return result;
      } catch (error) {
        logger.warn('[managed] Guest CLI upload staging cleanup failed');
        throw error;
      }
    },
    ...(openChannel ? {
      transferHomeArchive: async ({ path, chunks }: Readonly<{ path: string; chunks: AsyncIterable<Uint8Array> }>) => {
        await writeManagedChannelFile({
          path, bytes: Readable.from(chunks, { objectMode: false }), signal,
          openChannel: argv => openChannel(argv, signal),
        });
      },
    } : {}),
    copyLocalDirectoryToRemote: async ({ localPath, remotePath, signal: copySignal }) => {
      const archiveRoot = posix.resolve(home, remotePath, localPath.split(/[\\/]/u).at(-1)!);
      const mkdirResult = await exec({ command: `umask 077; mkdir -p ${safeBashSingleQuote(archiveRoot)}`, signal: copySignal });
      if (mkdirResult.status !== 0) throw new SystemTaskExecutionError('remote_command_failed', 'Native payload staging failed.');
      for (const entry of await readdir(localPath, { withFileTypes: true })) {
        if (!entry.isFile()) throw new SystemTaskExecutionError('invalid_payload', 'The binary payload archive was not a regular file.');
        await deliverManagedNativeFile({ localPath: join(localPath, entry.name), guestPath: `${archiveRoot}/${entry.name}`,
          resource, signal: copySignal, onProgress: input.onTransferProgress }, { exec, putFile, dedicatedIdentity, bootstrapExec, cleanupExec });
      }
    },
  });
}

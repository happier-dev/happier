import type { Metadata } from '@happier-dev/session-core/state';
import { t } from '@/text';
import {
  getVersionSupportState,
  MINIMUM_CLI_VERSION,
} from '@/utils/system/versionUtils';

/** The command a person runs on the Machine to bring its Happier CLI up to date. */
export const SESSION_CLI_UPDATE_COMMAND = 'happier self update';

export type SessionCliVersionNotice = Readonly<{
  title: string;
  reason: string;
  command: string;
}>;

/**
 * Whether a terminal window from before 0.3 still holds the Session on a computer that runs 0.3: it takes no more
 * messages until that window closes. A 0.3 host keeps the Session's first `version`, but always records its own
 * process start, which no older host did.
 */
export function isSessionOpenInOlderTerminal(
  metadata: (Partial<Pick<Metadata, 'startedBy' | 'hostPid' | 'hostProcessStartTimeMs'>> & { version?: string | null }) | null,
  machineVersion: string | null | undefined,
): boolean {
  return metadata !== null
    && metadata.startedBy === 'terminal'
    && metadata.hostPid != null
    && metadata.hostProcessStartTimeMs == null
    && getVersionSupportState(metadata.version?.trim()) === 'unsupported'
    && getVersionSupportState(machineVersion?.trim()) === 'supported';
}

/** Shared copy for the Session composer, Session Info and computer rows. */
export function resolveSessionCliVersionNotice(
  input: Readonly<{
    version?: string | null;
    machineVersion?: string | null;
    machineLabel: string | null | undefined;
  }>,
): SessionCliVersionNotice | null {
  const machineSupport = getVersionSupportState(input.machineVersion?.trim());
  const support = machineSupport === 'unknown' ? getVersionSupportState(input.version?.trim()) : machineSupport;
  if (support !== 'unsupported') return null;
  return {
    title: input.machineLabel
      ? t('sessionPages.info.cliNoticeTitle', { machine: input.machineLabel })
      : t('sessionInfo.cliVersionOutdated'),
    reason: t('sessionPages.info.cliNoticeReason', {
      version: MINIMUM_CLI_VERSION,
      command: SESSION_CLI_UPDATE_COMMAND,
    }),
    command: SESSION_CLI_UPDATE_COMMAND,
  };
}

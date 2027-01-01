import type { ActionFailureCauseV1 } from '@happier-dev/protocol/actions/actionExecutionResult';
import { formatMissingSystemLibraryMessageV1, isVendorInstallKilledV1, VENDOR_INSTALL_KILLED_V1,
  type AgentInstallJobFailureCode } from '@happier-dev/protocol/daemon/agent-install-jobs';

const publicFailureMessages = {
  in_use: 'Stop the sessions using this Agent before changing its managed installation.',
  not_managed: 'The Agent is not installed through Happier.',
  consent_required: 'Approve the installer before running the vendor recipe.',
  unsupported_platform: 'The Agent or its required dependency does not support this host platform.',
  install_not_available: 'No managed installation is available for this Agent on this host.',
  archive_expanded_byte_limit: 'The archive exceeds the expanded size limit.',
  download_failed: 'The Agent download failed.',
  rate_limited: 'The GitHub API rate limit has been reached. Try again when it resets.',
  verification_failed: 'Happier could not verify the installed Agent.',
  timeout: 'The Agent installer timed out.',
  cancelled: 'Agent installation was cancelled.',
  install_failed: 'Agent installation failed.',
  update_not_available: 'No managed update is available for this Agent.',
} as const satisfies Record<AgentInstallJobFailureCode, string>;

export type InstallFailureDetails = Readonly<{ rateLimitResetAtMs?: number | null; failureCause?: ActionFailureCauseV1 }>;

const resetPrefix = 'The GitHub API rate limit has been reached. Try again after ';

/** Rebuild public copy from closed causes. The member wire carries the reset only in the
 * message, so accept that instant only if the entire sentence round-trips exactly. */
export function publicInstallFailureMessage(code: AgentInstallJobFailureCode,
  { failureCause, rateLimitResetAtMs, message }: InstallFailureDetails & { message?: string }): string {
  if (code === 'rate_limited') {
    const reset = rateLimitResetAtMs ?? (message?.startsWith(resetPrefix)
      ? Date.parse(message.slice(resetPrefix.length, -1)) : Number.NaN);
    const date = new Date(reset);
    if (Number.isFinite(date.getTime())) {
      const canonical = `${resetPrefix}${date.toISOString()}.`;
      if (rateLimitResetAtMs != null || message === canonical) return canonical;
    }
  }
  if (code === 'install_failed' && isVendorInstallKilledV1(failureCause)) return VENDOR_INSTALL_KILLED_V1.errorMessage;
  return formatMissingSystemLibraryMessageV1(failureCause) ?? publicFailureMessages[code];
}

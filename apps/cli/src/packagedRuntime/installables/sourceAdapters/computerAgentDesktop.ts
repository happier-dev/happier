import { COMPUTER_AGENT_DESKTOP_INSTALLABLE_DESCRIPTOR, COMPUTER_AGENT_DESKTOP_INSTALLABLE_KEY } from '@happier-dev/protocol/installables';
import { getComputerReleaseArchiveDownloadAdapter, getComputerReleaseArchiveRuntimeAdapter } from './computerReleaseArchive';

export { COMPUTER_AGENT_DESKTOP_INSTALLABLE_KEY };
export const getComputerAgentDesktopRuntimeInstallableAdapter = getComputerReleaseArchiveRuntimeAdapter;

export function getComputerAgentDesktopArchiveDownloadInstallableAdapter() {
  return getComputerReleaseArchiveDownloadAdapter(COMPUTER_AGENT_DESKTOP_INSTALLABLE_DESCRIPTOR);
}

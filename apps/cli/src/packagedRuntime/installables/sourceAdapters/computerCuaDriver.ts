import { COMPUTER_CUA_DRIVER_INSTALLABLE_DESCRIPTOR, COMPUTER_CUA_DRIVER_INSTALLABLE_KEY } from '@happier-dev/protocol/installables';
import { getComputerReleaseArchiveDownloadAdapter, getComputerReleaseArchiveRuntimeAdapter } from './computerReleaseArchive';

export { COMPUTER_CUA_DRIVER_INSTALLABLE_KEY };
export const getComputerCuaDriverRuntimeInstallableAdapter = getComputerReleaseArchiveRuntimeAdapter;

export function getComputerCuaDriverArchiveDownloadInstallableAdapter() {
  return getComputerReleaseArchiveDownloadAdapter(COMPUTER_CUA_DRIVER_INSTALLABLE_DESCRIPTOR);
}

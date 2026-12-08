import { FIRST_PARTY_INSTALL_HOME_ENV_KEY } from '@happier-dev/cli-common/firstPartyRuntime';
import { quoteRemotePathWithHomeExpansion as quote } from '@happier-dev/cli-common/ssh/shellQuote';
import type { ManagedGuestCliBuildInput } from '@happier-dev/cli-common/systemTasks/nativeRemoteSshBootstrap';
import type { MachineProvisionerContributionV1 } from '@happier-dev/protocol/plugins/contributions/machineProvisioners';
import { readManagedGuestCliInstallLocation } from './workspaceEffectArgv';

/** Prepare and acquire select the same supplier identity for the provider's delivery mode. */
export function selectManagedPresetPreparationCliDelivery(
    provisioner: Pick<MachineProvisionerContributionV1, 'preparation'>, homeId: string,
): Readonly<{ guestDownload?: Readonly<{ homeId: string }> }> {
    return provisioner.preparation?.cliPayloadDelivery === 'guest-download' ? { guestDownload: { homeId } } : {};
}

/** Install the guest's pinned engine beside the CLI, within the builder's disposable state home. */
export function withManagedPresetWorkspaceSyncEngine(cli: ManagedGuestCliBuildInput): ManagedGuestCliBuildInput {
    const location = readManagedGuestCliInstallLocation(cli.binaryPath);
    if (!location) return cli;
    const command = `${FIRST_PARTY_INSTALL_HOME_ENV_KEY}=${quote(location.installHome)} ${quote(cli.binaryPath)} self __prepare-workspace-sync-engine ${location.channel}`;
    return {
        ...cli,
        // An older selected CLI or unavailable optional engine keeps the current first-use path.
        installScript: `(
${cli.installScript}
)
if ! ${command}; then
  printf '%s\\n' 'Workspace Sync engine will be installed on first use.' >&2
fi
`,
    };
}

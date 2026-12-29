import { renderHelpPage } from '@happier-dev/cli-common/output';
import { filterRelayAccessProviderDescriptors, type RelayAccessProviderDescriptor } from '@happier-dev/cli-common/relayAccess/descriptors';
import type { FeatureId } from '@happier-dev/protocol';

type FeatureEnabled = (featureId: FeatureId) => boolean;

export function readAvailableRelayAccessDescriptors(isEnabled: FeatureEnabled): readonly RelayAccessProviderDescriptor[] {
    return filterRelayAccessProviderDescriptors({
        allowTailscale: isEnabled('setup.relayAccess.allowTailscale'),
        allowCloudflareTunnel: isEnabled('setup.relayAccess.allowCloudflareTunnel'),
    }).filter(descriptor => descriptor.definition.targets.includes('homeRelay'));
}

export function showRelayAccessHelp(isEnabled: FeatureEnabled): void {
    console.log(renderHelpPage({
        title: 'happier relay access',
        subtitle: 'Relay share URL configuration',
        usage: [
            { label: 'happier relay access status [--ssh <user@host>] [--ssh-port <number>] [--ssh-auth agent|keyfile|password] [--identity-file <path>] [--ssh-config-file <path>] [--known-hosts-path <path>] [--trusted-host-key <line>] [--yes] [--json]', description: 'Show configured method + current share URL (if available)' },
            { label: 'happier relay access configure --provider <provider-id> [--config <json>] [--credential-refs <json>] [--upstream-url <url>] [--ssh <user@host>] [--ssh-port <number>] [--ssh-auth agent|keyfile|password] [--identity-file <path>] [--ssh-config-file <path>] [--known-hosts-path <path>] [--trusted-host-key <line>] [--yes] [--json]', description: 'Configure share URL strategy' },
            { label: 'happier relay access disable [--ssh <user@host>] [--ssh-port <number>] [--ssh-auth agent|keyfile|password] [--identity-file <path>] [--ssh-config-file <path>] [--known-hosts-path <path>] [--trusted-host-key <line>] [--yes] [--json]', description: 'Disable share URL strategy (remove persisted config)' },
        ],
        notes: [
            `Providers: ${readAvailableRelayAccessDescriptors(isEnabled).map(descriptor => descriptor.id).join(', ')}`,
            'String config fields also accept --<field> <value>. Credentials use Saved Secret or Connected Account references, never raw values.',
            'The share URL may require completing provider setup on the host before it becomes available.',
            'Share URLs are provider status only. Home routes are admitted through server-published connection descriptors.',
            'SSH checks host keys against the system known_hosts by default. Trust the host there first, or pass --known-hosts-path to let Happier manage a separate trust file. With that file, --yes accepts new host keys. Changed keys are rejected.',
        ],
    }));
}


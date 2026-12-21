import { HOME_CERTIFICATE_SETTING_KEYS } from '@happier-dev/protocol/serverConfig/homeSettingsOwnership';
import type { HomeSettingsProjectionV1 } from '@happier-dev/protocol/home/governance';

import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';

import { useHomeSettingsSelection } from './useHomeSettingsWithCompanion';

function selectCertificateAutoProvision(settings: HomeSettingsProjectionV1): boolean | null {
    const value = settings.entries.find(entry => entry.key === HOME_CERTIFICATE_SETTING_KEYS.autoProvision)?.value;
    return typeof value === 'boolean' ? value : null;
}

/** The saved first-sign-in setting, shared with the certificate editor on the same Home. */
export function useHomeCertificateAutoProvision(scope: ServerAccountScope | null, enabled: boolean) {
    return useHomeSettingsSelection(scope, enabled, selectCertificateAutoProvision);
}

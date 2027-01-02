import * as React from 'react';

import { useSavedSecretCatalogName } from '@/components/secrets/useSavedSecretCatalog';
import type { AccountSettingsScope } from '@/sync/domains/settings/scope/accountSettingsScope';
import { useAccountSettingsScope } from '@/sync/store/settingsWriters';
import { t } from '@/text';

/** Reports one Saved Secret's name from the catalog's metadata; it draws nothing and never reads the secret itself. */
export function SavedSecretNameReader(props: Readonly<{
    secretRef: string;
    /** Absent: the active Account's catalog. */
    scope: AccountSettingsScope | undefined;
    onRead: (secretRef: string, name: string) => void;
}>): null {
    const { secretRef, onRead } = props;
    const active = useAccountSettingsScope();
    const reading = useSavedSecretCatalogName(secretRef, props.scope ?? active);
    const name = reading.name ?? t(reading.resolving ? 'common.loading' : 'secrets.catalog.unavailableName');
    React.useEffect(() => { onRead(secretRef, name); }, [name, onRead, secretRef]);
    return null;
}

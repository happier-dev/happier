import * as React from 'react';
import { formatSharedSavedSecretRefV1 } from '@happier-dev/protocol/account/settings/savedSecretReferenceV1';
import type { HostedWorkerSecretPinV1 } from '@happier-dev/protocol/account/settings/savedSecretResourceContentV1';

import { useSavedSecretCatalogEntries } from '@/components/secrets/useSavedSecretCatalog';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { isOpenedManagedMachinePresetV1, type ManagedMachinePresetListEntryV1 } from '@/sync/ops/machines/machinePresetCollectionClient';

/**
 * Which of these cloud runs permissions ended because the person turned encryption on: the switch encrypted the key they
 * name, so their Home can't read it any more. One that was deleted or withdrawn isn't encrypted, and is never named here.
 */
export function useCloudRunsKeysEndedByEncryption(scope: ServerAccountScope | null,
    pins: readonly HostedWorkerSecretPinV1[]): ReadonlySet<string> {
    const refs = pins.map(pin => formatSharedSavedSecretRefV1(pin.resourceId));
    const entries = useSavedSecretCatalogEntries({ scope: refs.length > 0 ? scope : null, refs });
    return React.useMemo(() => new Set(entries.flatMap(entry => entry.encryptionMode === 'e2ee' ? [entry.ref] : [])), [entries]);
}

/** Whether this one permission ended that way. */
export function useCloudRunsEndedByEncryption(scope: ServerAccountScope | null, pin: HostedWorkerSecretPinV1 | null | undefined): boolean {
    return useCloudRunsKeysEndedByEncryption(scope, pin ? [pin] : []).size > 0;
}

/** The presets whose scheduled runs stopped that way, by preset id. */
export function useMachinePresetsWithoutCloudRuns(scope: ServerAccountScope | null,
    presets: readonly ManagedMachinePresetListEntryV1[] | undefined): ReadonlySet<string> {
    const allowed = React.useMemo(() => (presets ?? []).flatMap(preset => isOpenedManagedMachinePresetV1(preset) && preset.hostedProviderSecretRef
        ? [{ id: preset.id, pin: preset.hostedProviderSecretRef }] : []), [presets]);
    const ended = useCloudRunsKeysEndedByEncryption(scope, allowed.map(({ pin }) => pin));
    return React.useMemo(() => new Set(allowed.flatMap(({ id, pin }) => ended.has(formatSharedSavedSecretRefV1(pin.resourceId)) ? [id] : [])), [allowed, ended]);
}

import { isSameActionInputOptionValue, readActionInputOptionValue, resolveEffectiveActionInputFields, type ActionInputHints } from '@happier-dev/protocol/actions/actionInputHintsRuntime';
import { readInputPath } from '@happier-dev/protocol/inputs';
import type { ValidatedLaunchSnapshotV1 } from '@happier-dev/protocol/machines/managed/managedMachineV1';
import type { ManagedConfigurationFactsV1 } from '@happier-dev/protocol/machines/managed/managedConfigurationV1';

type Size = NonNullable<NonNullable<ManagedConfigurationFactsV1['nativeFacts']>['size']>;
type SavedFacts = Pick<NonNullable<ManagedConfigurationFactsV1['nativeFacts']>, 'size' | 'image'>;

/** The size a field's saved choice declares ("Small" is 2 cores and 4 GB). */
export function savedOptionSize(field: ActionInputHints['fields'][number], value: unknown) {
    const saved = readActionInputOptionValue(value);
    return saved === undefined ? undefined : field.options?.find(option => isSameActionInputOptionValue(option.value, saved))?.size;
}

/** Interpret only declared roles on saved choices, using the shared field visibility rules. */
export function savedConfigurationFacts(launch: ValidatedLaunchSnapshotV1, inputHints?: ActionInputHints): SavedFacts {
    const dimensions: Pick<Size, 'cpuCores' | 'memoryBytes' | 'diskBytes'> = {};
    let image: SavedFacts['image'];
    for (const field of resolveEffectiveActionInputFields({ inputHints }, launch.choices)) {
        const value = readInputPath(launch.choices, field.path);
        Object.assign(dimensions, savedOptionSize(field, value));
        if (!field.role) continue;
        if (field.role === 'image') {
            if ((field.widget === 'text' || field.widget === 'url' || field.widget === 'select')
                && typeof value === 'string' && value.trim()) image = { id: value, title: value };
            continue;
        }
        if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) continue;
        const amount = field.unit === 'bytes' ? value : value * 1024 ** 3;
        switch (field.role) {
            case 'cpu': dimensions.cpuCores = value; break;
            case 'memory': dimensions.memoryBytes = amount; break;
            case 'disk': dimensions.diskBytes = amount; break;
        }
    }
    return {
        ...(Object.keys(dimensions).length ? { size: { id: 'saved-options', title: launch.name, ...dimensions } } : {}),
        ...(image ? { image } : {}),
    };
}

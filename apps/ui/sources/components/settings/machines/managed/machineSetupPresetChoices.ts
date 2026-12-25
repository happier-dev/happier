import * as React from 'react';
import type { MachineSetupSourceApplyEntryV1 } from '@happier-dev/protocol/machines/managed/actionsV1';
import type { ManagedMachinePresetLaunchNameOverrideV1 } from '@happier-dev/protocol/machines/managed/managedMachinePresetContentV1';
import type { MachineSetupSourceEntryV1 } from '@happier-dev/protocol/machines/setup/machineSetupSourcesV1';
import { useAppShellPluginUiDeclarationProjection } from '@/components/appShell/plugins/AppShellPluginUiProjection';
import { usePluginAccountAvailabilityReader } from '@/sync/domains/plugins/availability/projection';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { usePluginLocalizedTextResolver, type PluginLocalizedTextResolver } from '@/sync/domains/plugins/ui/i18n';
import type { PluginUiProjectionModel } from '@/sync/domains/plugins/ui/projection';
import { fireAndForget } from '@/utils/system/fireAndForget';
import { isOpenedManagedMachinePresetV1, type ManagedMachinePresetListEntryV1, type OpenedManagedMachinePresetV1 } from '@/sync/ops/machines/machinePresetCollectionClient';

export type BundledMachineSetupPresetChoice = Extract<MachineSetupSourceEntryV1, { kind: 'bundledPreset' }>
    & Readonly<{ id: string; name: string; description: string }>;
export type SavedMachineSetupPresetChoice = OpenedManagedMachinePresetV1
    & Readonly<{ setup: NonNullable<OpenedManagedMachinePresetV1['setup']> }>;
export type MachineSetupPresetChoice = SavedMachineSetupPresetChoice | BundledMachineSetupPresetChoice;
export type MachineSetupPresetInput = Pick<OpenedManagedMachinePresetV1,
    'id' | 'revision' | 'contentEncryptionMode' | 'setup' | 'setupRevision'> & Partial<Pick<OpenedManagedMachinePresetV1, 'name' | 'recipientProjection'>>
    | Extract<MachineSetupSourceEntryV1, { kind: 'bundledPreset' }>;

export function readBundledMachineSetupPresetChoice(
    entry: PluginUiProjectionModel['machineSetupPresetsById'][string],
    localize: PluginLocalizedTextResolver,
): BundledMachineSetupPresetChoice {
    return {
        kind: 'bundledPreset', id: entry.id, name: localize(entry.pluginId, entry.definition.title),
        description: entry.definition.description ? localize(entry.pluginId, entry.definition.description) : '',
        ref: { pluginId: entry.pluginId, localId: entry.definition.id, revision: entry.definition.revision },
        setup: entry.definition.setup,
    };
}

/** Saved and bundled setup presets share the same list and source preparation. */
export function readMachineSetupPresetChoices(
    saved: readonly ManagedMachinePresetListEntryV1[],
    projection: Pick<PluginUiProjectionModel, 'machineSetupPresetsById'> | null,
    localize: PluginLocalizedTextResolver,
): MachineSetupPresetChoice[] {
    return [
        ...saved.filter(isOpenedManagedMachinePresetV1).filter((preset): preset is SavedMachineSetupPresetChoice => !!preset.setup && preset.archivedAt == null),
        ...Object.values(projection?.machineSetupPresetsById ?? {}).map(entry => readBundledMachineSetupPresetChoice(entry, localize)),
    ];
}

/**
 * The setup presets a person can choose. While they are wanted, this asks for the installed plugins and for the
 * declarations that first paint leaves out: a plugin's setup presets come with its recipes.
 */
export function useMachineSetupPresetChoices(scope: ServerAccountScope | null, saved: readonly ManagedMachinePresetListEntryV1[],
    wanted: boolean): Readonly<{ choices: MachineSetupPresetChoice[]; localize: PluginLocalizedTextResolver }> {
    const reader = usePluginAccountAvailabilityReader(scope, undefined, { enabled: wanted });
    React.useEffect(() => {
        if (wanted && reader) fireAndForget(reader.ensureCurrentAccountExecutionDeclarations({ family: 'machineRecipes' }),
            { tag: 'machineSetupPresetChoices.declarations' });
    }, [reader, wanted]);
    const projection = useAppShellPluginUiDeclarationProjection();
    const localize = usePluginLocalizedTextResolver({ projection });
    const choices = React.useMemo(() => readMachineSetupPresetChoices(saved, projection, localize), [saved, projection, localize]);
    return { choices, localize };
}

export function machineSetupPresetSource(preset: MachineSetupPresetInput): Exclude<MachineSetupSourceEntryV1, { kind: 'direct' }> {
    return 'kind' in preset
        ? { kind: 'bundledPreset', ref: preset.ref, setup: preset.setup }
        : { kind: 'accountPreset', presetId: preset.id, presetRevision: preset.revision,
            ...(preset.setupRevision === undefined ? {} : { setupRevision: preset.setupRevision }),
            contentEncryptionMode: preset.contentEncryptionMode, setup: preset.setup ?? {} };
}

/** The Action/Home wire carries saved setup presets by exact opaque revision, never their opened setup bytes. */
export function machineSetupPresetApplySource(preset: MachineSetupPresetInput,
    presetContentOverride?: ManagedMachinePresetLaunchNameOverrideV1): MachineSetupSourceApplyEntryV1 {
    if ('kind' in preset) return { kind: 'bundledPreset', ref: preset.ref, setup: preset.setup };
    return { kind: 'accountPresetOpaque', presetId: preset.id, presetRevision: preset.revision,
        ...(preset.setupRevision === undefined ? {} : { setupRevision: preset.setupRevision }),
        contentEncryptionMode: preset.contentEncryptionMode,
        ...(presetContentOverride ? { presetContentOverride } : {}) };
}

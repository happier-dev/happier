import { sameStrictJsonValue } from '@happier-dev/protocol/json/strictJsonValue';
import { compilePluginJsonSchema } from '@happier-dev/protocol/plugins/actions/json-schema-validation';
import {
    createStablePluginSettingsModel,
    parsePluginSettingsFieldQualifiedId,
    projectPluginLeveledSettingDescriptorV1,
} from '@happier-dev/protocol/plugins/contributions/ui';
import type { LeveledSettingChoicesV1, LeveledSettingTargetV1 } from '@happier-dev/protocol/teams/leveledSettingsV1';

import type { Tx } from '@/storage/inTx';
import { readAccountSelectedPluginDeclarationInTx } from './currentDeclaration';

type ChoiceEdit = Readonly<{
    place: LeveledSettingTargetV1;
    previous?: LeveledSettingChoicesV1;
    next?: LeveledSettingChoicesV1;
}>;

export type LeveledPluginChoiceError = 'setting_declaration_unavailable' | 'setting_target_mismatch' | 'invalid_setting_value';

/** Only the Account making the edit supplies the selected declaration. Unchanged choices and resets need no declaration. */
export async function validateLeveledPluginChoicesInTx(tx: Tx, actorAccountId: string, edits: readonly ChoiceEdit[]):
    Promise<LeveledPluginChoiceError | undefined> {
    const declarations = new Map<string, Awaited<ReturnType<typeof readAccountSelectedPluginDeclarationInTx>>>();
    for (const { place, previous, next } of edits) {
        for (const [id, value] of Object.entries(next ?? {})) {
            if (previous && Object.hasOwn(previous, id) && sameStrictJsonValue(previous[id], value)) continue;
            const key = parsePluginSettingsFieldQualifiedId(id);
            if (!key) continue;
            if (key.scope !== 'account') return 'setting_declaration_unavailable';
            if (!declarations.has(key.pluginId)) {
                declarations.set(key.pluginId, await readAccountSelectedPluginDeclarationInTx(tx, actorAccountId, key.pluginId));
            }
            const selected = declarations.get(key.pluginId);
            if (!selected) return 'setting_declaration_unavailable';
            const contribution = selected.manifest.contributes?.settings?.find(
                contribution => contribution.scope === key.scope && contribution.id === key.contributionId,
            );
            if (!contribution) return 'setting_declaration_unavailable';
            const { fields } = createStablePluginSettingsModel({ pluginId: key.pluginId, contribution });
            const field = fields.find(field => field.qualifiedId === id);
            const descriptor = field && projectPluginLeveledSettingDescriptorV1(field, compilePluginJsonSchema);
            if (!descriptor) return 'setting_declaration_unavailable';
            if (!descriptor.settingsTargets.includes(place)) return 'setting_target_mismatch';
            if (!descriptor.read(value)?.ok) return 'invalid_setting_value';
        }
    }
}

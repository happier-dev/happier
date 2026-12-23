import {
    ACTION_SETTINGS_FAMILY_ORDER,
    ACTION_SETTINGS_FAMILY_SPLIT,
    ACTION_SETTINGS_FAMILY_TITLE_KEYS,
    resolveActionSettingsPlacement,
    type ActionSettingsFamily,
} from './actionSettingsFamily';
import { getBuiltInApprovalProfileV1, READ_ONLY_APPROVAL_PROFILE_ID, resolveApprovalProfileActionDefaultV1 } from '@happier-dev/protocol/actions/approvalProfiles';
import { isActionAllowedByProfileDefaultV1 } from '@happier-dev/protocol/actions/actionReadOnlyProfile';
import type { ActionId } from '@happier-dev/protocol/actions/actionIds';
import type { ActionSettingsEntry } from './buildActionSettingsEntries';
import type { TranslationKey } from '@/text';

export type ActionSettingsFamilySection = Readonly<{
    /** Unique per section, including two sections of one family. */
    key: string;
    family: ActionSettingsFamily;
    /** A contributing plugin's own name, which titles its section instead of `titleKey`. */
    title?: string;
    pluginId?: string;
    titleKey: Extract<TranslationKey, `settingsActions.families.${string}.title`>;
    descriptionKey?: Extract<TranslationKey, `settingsActions.families.${string}.description`>;
    relatedActionIds?: readonly ActionId[];
    /** What a related link says about why it is listed here. */
    relatedSubtitleKey?: Extract<TranslationKey, `settingsActions.families.${string}`>;
    entries: readonly ActionSettingsEntry[];
}>;

/** Group Settings and Session Allowed Actions, preserving the incoming row order. */
export function groupActionSettingsEntriesByFamily(
    entries: readonly ActionSettingsEntry[],
    /** Contributing plugins' display names, from the selected machine's projection. */
    pluginTitles?: ReadonlyMap<string, string>,
): readonly ActionSettingsFamilySection[] {
    const entriesByFamily = new Map<ActionSettingsFamily, ActionSettingsEntry[]>();
    const entriesByPlugin = new Map<string, ActionSettingsEntry[]>();
    for (const entry of entries) {
        const { category: family, pluginId } = resolveActionSettingsPlacement(entry.actionId);
        if (family === 'plugins' && pluginTitles !== undefined) {
            const id = pluginId ?? '';
            const bucket = entriesByPlugin.get(id);
            if (bucket) bucket.push(entry); else entriesByPlugin.set(id, [entry]);
            continue;
        }
        const bucket = entriesByFamily.get(family);
        if (bucket) {
            bucket.push(entry);
        } else {
            entriesByFamily.set(family, [entry]);
        }
    }

    return ACTION_SETTINGS_FAMILY_ORDER.flatMap<ActionSettingsFamilySection>((family) => {
        if (family === 'plugins' && pluginTitles !== undefined) {
            // Use the selected daemon's display name for each contributing plugin.
            return [...entriesByPlugin]
                .map(([pluginId, pluginEntries]) => {
                    const title = pluginTitles.get(pluginId);
                    return {
                        key: `${family}:${pluginId}`,
                        family,
                        titleKey: ACTION_SETTINGS_FAMILY_TITLE_KEYS[family],
                        ...(pluginId ? { pluginId } : {}),
                        ...(title === undefined ? {} : { title }),
                        entries: pluginEntries,
                    };
                })
                .sort((left, right) => (left.title ?? '').localeCompare(right.title ?? ''));
        }
        const familyEntries = entriesByFamily.get(family);
        if (!familyEntries || familyEntries.length === 0) {
            return [];
        }
        if (ACTION_SETTINGS_FAMILY_SPLIT[family] === 'safety') {
            const profile = getBuiltInApprovalProfileV1(READ_ONLY_APPROVAL_PROFILE_ID);
            const defaultPolicy = profile && resolveApprovalProfileActionDefaultV1(profile);
            const reading: ActionSettingsEntry[] = [];
            const changing: ActionSettingsEntry[] = [];
            for (const entry of familyEntries) {
                const readOnly = entry.kind === 'host' && defaultPolicy !== null
                    && isActionAllowedByProfileDefaultV1(defaultPolicy, entry.actionId);
                (readOnly ? reading : changing).push(entry);
            }
            return ([
                ['reading', reading],
                ['changing', changing],
            ] as const).flatMap(([section, sectionEntries]) => sectionEntries.length > 0 ? [{
                key: `${family}:${section}`,
                family,
                titleKey: `settingsActions.families.resources.${section}.title` as const,
                descriptionKey: `settingsActions.families.resources.${section}.description` as const,
                ...(section === 'changing' ? { relatedActionIds: ['session.stop', 'scm.worktree.remove'] as const,
                    relatedSubtitleKey: 'settingsActions.families.resources.related' as const } : {}),
                entries: sectionEntries,
            }] : []);
        }
        return [{
            key: family,
            family,
            titleKey: ACTION_SETTINGS_FAMILY_TITLE_KEYS[family],
            entries: familyEntries,
        }];
    });
}

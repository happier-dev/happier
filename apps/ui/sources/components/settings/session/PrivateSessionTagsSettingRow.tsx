import * as React from 'react';

import { SettingAnchor } from '@/components/settings/shell/SettingRow';
import { useSettingActionFeedback } from '@/components/settings/shell/useSettingActionFeedback';
import { DropdownMenu } from '@/components/ui/forms/dropdown/DropdownMenu';
import { SEARCHABLE_CANDIDATE_THRESHOLD } from '@/components/ui/forms/dropdown/MultiSelectField';
import { Item } from '@/components/ui/lists/Item';
import { areServerProfileIdentifiersEquivalent, captureServerProfileScopeResolver } from '@/sync/domains/server/serverProfiles';
import { readSessionOrganizationTagLabel } from '@/sync/domains/session/organization/tagLabels';
import { useSetting } from '@/sync/domains/state/storage';
import { useActiveServerAccountScope, useSessionOrganizationProjection } from '@/sync/store/hooks';
import { readSettingWithPreview } from '@/sync/store/settingsPreview';
import { t } from '@/text';

import { SESSION_SETTINGS } from './sessionSettings';

const setting = SESSION_SETTINGS.settings.recordingHiddenTags;
const NO_TAGS: Readonly<Record<string, readonly string[]>> = Object.freeze({});

/** This Home's chosen tags. An entry saved under an older identifier of the same Home counts too, as it does for the lists. */
function readHomeTagIds(tagIdsByHome: Readonly<Record<string, readonly string[]>>, serverId: string): readonly string[] {
    return [...new Set(Object.entries(tagIdsByHome)
        .flatMap(([home, tagIds]) => areServerProfileIdentifiersEquivalent(home, serverId) ? tagIds : []))];
}

/**
 * "Private Session tags": which tags of the selected Home keep their Sessions out of lists while recording or sharing.
 * Tags belong to one Home, so other Homes' choices are kept untouched.
 */
export const PrivateSessionTagsSettingRow = React.memo(function PrivateSessionTagsSettingRow(props: Readonly<{
    popoverBoundaryRef?: React.ComponentProps<typeof DropdownMenu>['popoverBoundaryRef'];
}>) {
    const serverId = useActiveServerAccountScope()?.serverId ?? '';
    const projection = useSessionOrganizationProjection(serverId);
    const tagsEnabled = useSetting('sessionTagsEnabled');
    const tagIdsByHome = useSetting('sessionListHiddenTagIdsWhileRecording');
    const { setSetting } = useSettingActionFeedback();
    const [open, setOpen] = React.useState(false);

    const tagsById = projection?.tagsById ?? {};
    const chosenIds = readHomeTagIds(tagIdsByHome ?? NO_TAGS, serverId);
    const items = Object.values(tagsById).flatMap((tag) => {
        const title = tag.archivedAt == null ? readSessionOrganizationTagLabel(tag) : null;
        return title ? [{ id: tag.tagId, title, checked: chosenIds.includes(tag.tagId), multiSelect: true }] : [];
    }).sort((left, right) => left.title.localeCompare(right.title));
    const chosenNames = items.filter((item) => item.checked).map((item) => item.title);
    // A chosen tag whose name can't be read here still hides its Sessions, so the row never says "None" for it.
    if (chosenIds.some((id) => tagsById[id]?.archivedAt === null && !items.some((item) => item.id === id))) {
        chosenNames.push(t('common.unavailable'));
    }
    const value = chosenNames.join(', ');

    const toggle = (tagId: string) => {
        // The choice a press before this one is still saving counts, so two quick presses keep both tags.
        const saved = readSettingWithPreview('sessionListHiddenTagIdsWhileRecording') ?? NO_TAGS;
        const previous = readHomeTagIds(saved, serverId);
        const next = previous.includes(tagId) ? previous.filter((id) => id !== tagId) : [...previous, tagId];
        const otherHomes = Object.entries(saved).filter(([home]) => !areServerProfileIdentifiersEquivalent(home, serverId));
        void setSetting(setting, Object.fromEntries([
            ...otherHomes,
            ...(next.length > 0 ? [[captureServerProfileScopeResolver()(serverId) || serverId, next] as const] : []),
        ].map(([home, tagIds]) => [home, [...tagIds]])));
    };

    const title = t(setting.titleKey);
    const description = setting.descriptionKey ? t(setting.descriptionKey) : undefined;
    return (
        <SettingAnchor setting={setting}>
            {tagsEnabled && items.length > 0 ? (
                <DropdownMenu
                    open={open}
                    onOpenChange={setOpen}
                    items={items}
                    onSelect={toggle}
                    closeOnSelect={false}
                    search={items.length > SEARCHABLE_CANDIDATE_THRESHOLD}
                    searchPlaceholder={t('common.search')}
                    variant="selectable"
                    rowKind="item"
                    showCategoryTitles={false}
                    matchTriggerWidth={true}
                    connectToTrigger={true}
                    popoverBoundaryRef={props.popoverBoundaryRef}
                    itemTrigger={{
                        title,
                        subtitle: description,
                        showSelectedSubtitle: false,
                        detailFormatter: () => value || t('sessionTags.none'),
                        itemProps: { testID: 'settings-session-privateTags-trigger' },
                    }}
                />
            ) : (
                <Item
                    testID="settings-session-privateTags"
                    title={title}
                    subtitle={tagsEnabled ? description : t('settingsSession.sessionList.tagsDisabledSubtitle')}
                    // Nothing is claimed until this Home's tags have been read.
                    detail={value || (projection?.schemaVersion == null ? undefined : t(items.length > 0 ? 'sessionTags.none' : 'sessionTags.noTagsFound'))}
                    disabled={!tagsEnabled}
                    showChevron={false}
                />
            )}
        </SettingAnchor>
    );
});

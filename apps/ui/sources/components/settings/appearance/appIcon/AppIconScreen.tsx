import * as React from 'react';
import { Platform, View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';
import { AppIconListOutputSchema } from '@happier-dev/protocol/actions';
import { APP_ICON_LIST_ACTION_ID_V1, APP_ICON_SET_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import type { z } from 'zod/mini';
import { useShallow } from 'zustand/react/shallow';

import { useRouter } from '@/components/appShell/workspace/destinationRoute';
import { canPurchaseSupporterOffer, showSupporterOfferSheet } from '@/components/plans/offer/showSupporterOfferSheet';
import { SETTINGS_ROUTES } from '@/components/settings/catalog/routes';
import { usePlanSurfaceAvailability } from '@/components/settings/plans/usePlanSurfaceVisibility';
import { SettingsPageHeader } from '@/components/settings/shell/SettingsPageHeader';
import { SelectionTiles } from '@/components/ui/forms/SelectionTiles';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { ItemList } from '@/components/ui/lists/ItemList';
import { useLayoutPresentationActive } from '@/components/ui/presentation/PluginSurfaceFocusEligibility';
import { useAccountPlan, type AccountPlanEntry } from '@/sync/domains/plans/accountPlanResource';
import { hasSupporterPerks } from '@/sync/domains/plans/supporterPerks';
import { createFrontDoorActionExecute } from '@/sync/ops/actions/frontDoorRuntimeActionExecutor';
import { t } from '@/text';

import { AppIconTile } from './AppIconTile';
import type { AppIconHost } from './appIconHost';

type AppIconList = z.infer<typeof AppIconListOutputSchema>;
const selectSupporter = (entry: AccountPlanEntry) => ({
    offer: entry.data?.offers?.supporter ?? null,
    perks: hasSupporterPerks(entry.data),
});
const execute = createFrontDoorActionExecute();

export function AppIconScreen({ host }: Readonly<{ host: AppIconHost }>) {
    const router = useRouter();
    const { visible: supporterIconsOffered } = usePlanSurfaceAvailability();
    const { offer, perks } = useAccountPlan(useShallow(selectSupporter), { enabled: useLayoutPresentationActive(supporterIconsOffered) });
    const [list, setList] = React.useState<AppIconList | null>(null);
    const [failed, setFailed] = React.useState(false);
    const pending = React.useRef(false);
    React.useEffect(() => {
        const controller = new AbortController();
        void execute(APP_ICON_LIST_ACTION_ID_V1, {}, { surface: 'ui', signal: controller.signal }).then(result => {
            if (controller.signal.aborted) return;
            const parsed = result.ok ? AppIconListOutputSchema.safeParse(result.result) : null;
            if (parsed?.success) setList(parsed.data);
            else setFailed(true);
        }).catch(() => {
            if (!controller.signal.aborted) setFailed(true);
        });
        return () => controller.abort();
    }, [supporterIconsOffered, perks]);

    const choose = async (iconId: string | null) => {
        const option = list?.icons.find(icon => icon.id === iconId);
        if (!option || pending.current || option.id === list?.currentIconId) return;
        if (option.locked) {
            if (offer && canPurchaseSupporterOffer(offer)) showSupporterOfferSheet({ offer, previewIconId: option.id });
            else router.push(SETTINGS_ROUTES.plan);
            return;
        }
        pending.current = true;
        setFailed(false);
        try {
            const result = await execute(APP_ICON_SET_ACTION_ID_V1, { iconId: option.id }, { surface: 'ui' });
            if (result.ok) setList(current => current && { ...current, currentIconId: option.id });
            else setFailed(true);
        } catch {
            setFailed(true);
        } finally {
            pending.current = false;
        }
    };

    const note = host.kind === 'desktop' ? 'settingsAppearance.appIcon.noteDesktop'
        : Platform.OS === 'android' ? 'settingsAppearance.appIcon.noteAndroid' : 'settingsAppearance.appIcon.noteIos';
    const description = failed ? t('settingsAppearance.appIcon.failed')
        : list?.supported === false ? t('settingsAppearance.appIcon.unsupported') : t(note);
    return (
        <ItemList>
            <SettingsPageHeader />
            <ItemGroup title={t('settingsAppearance.appIcon.chooseTitle')} description={description}>
                {list?.supported && (
                    <View style={styles.tiles}>
                        <SelectionTiles
                            variant="visual"
                            testIdPrefix="settings-app-icon"
                            options={list.icons.map(option => ({
                                id: option.id,
                                title: option.name,
                                subtitle: option.locked ? t('settingsAppearance.appIcon.supporterTag') : undefined,
                                preview: <AppIconTile iconId={option.id} />,
                            }))}
                            value={list.currentIconId}
                            onChange={iconId => { void choose(iconId); }}
                        />
                    </View>
                )}
            </ItemGroup>
        </ItemList>
    );
}

const styles = StyleSheet.create(theme => ({
    tiles: { padding: theme.space.s12 },
}));

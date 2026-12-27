import * as React from 'react';
import { Platform } from 'react-native';
import { useUnistyles } from 'react-native-unistyles';
import type { AccountPlanResponseV1 } from '@happier-dev/protocol';

import { useRouter } from '@/components/appShell/workspace/destinationRoute';
import { formatMinorAmount, formatPlanDate, formatStorageBytes } from '@/components/plans/planSurfaceCopy';
import { SETTINGS_ROUTES } from '@/components/settings/catalog/routes';
import { Icon, type IconName } from '@/components/ui/icons/Icon';
import { Item } from '@/components/ui/lists/Item';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { useLayoutPresentationActive } from '@/components/ui/presentation/PluginSurfaceFocusEligibility';
import { supportsHappierVoicePackCheckout } from '@/sync/domains/purchases/purchaseFlow';
import { t } from '@/text';
import { requestOpenExternalUrl } from '@/utils/url/requestOpenExternalUrl';
import { useHappierVoiceMinutes } from '@/voice/minutes/happierVoiceMinutes';
import { showHappierVoiceMinutesSheet } from '@/voice/minutes/showHappierVoiceMinutesSheet';

/** Company sponsorships are sold through GitHub Sponsors only. */
const GITHUB_SPONSORS_URL = 'https://github.com/sponsors/happier-dev';

type AddOnRow = Readonly<{
    id: string;
    icon: IconName;
    title: string;
    subtitle: string;
    detail?: string;
    onPress: (() => void) | null;
    external?: boolean;
    wrapSubtitle?: boolean;
}>;

/**
 * Happier Cloud's add-ons, one line each (plans-system r2): each opens its owner's own page or sheet, so this list
 * decides nothing about them. The App Store and Play builds leave out what is bought on the web only (Voice packs,
 * Backup Vault, the Company Supporter Pass, company sponsorships; Guideline 3.1.1). Hosted Homes are not offered.
 */
export function PlanAddOns(props: Readonly<{
    showSupporter: boolean;
    /** The person already has the Supporter Pack, through a plan or their own support. */
    supporterIncluded: boolean;
    /** The Supporter offer's minimum, formatted; null when the server sends no offer or this app shows no web prices. */
    supporterFrom: string | null;
    onSupporter: (() => void) | null;
    /** One more managed server, formatted with its unit; null where the Home sells none or this app shows no web prices. */
    extraServerPrice: string | null;
    companyPass: CompanyPassOffer | null;
    voicePacks?: NonNullable<AccountPlanResponseV1['offers']>['voicePacks'];
    backupVault?: NonNullable<AccountPlanResponseV1['offers']>['backupVault'];
    backupVaultReplacement?: AccountPlanResponseV1['backupVaultReplacement'];
    backupVaultSubscription?: AccountPlanResponseV1['backupVaultSubscription'];
    onManageBackupVault?: () => void;
    onBackupVault: (offerId: string) => void;
}>) {
    const router = useRouter();
    const web = Platform.OS === 'web';
    const presented = useLayoutPresentationActive();
    const voiceMinutes = useHappierVoiceMinutes(web && presented && props.voicePacks === undefined);
    const voicePack = props.voicePacks === undefined
        ? voiceMinutes?.canPurchaseTopUp ? voiceMinutes.packOffers[0] : undefined
        : web && supportsHappierVoicePackCheckout() ? props.voicePacks[0] : undefined;
    const replacement = props.backupVaultReplacement;
    const vaultNotice = replacement?.renewed
        ? t('planSurface.vaultRenewedNotice')
        : replacement ? t('planSurface.vaultRenewalNotice', { date: formatPlanDate(Date.parse(replacement.previousDeletedAt)) }) : null;
    const subscription = props.backupVaultSubscription;
    const vaultPeriod = subscription?.endsAt != null && subscription.renews !== undefined
        ? t(subscription.renews ? 'planSurface.planRenewsOn' : 'planSurface.planEndsLine', { date: formatPlanDate(subscription.endsAt) })
        : null;
    const rows: AddOnRow[] = [
        ...(props.showSupporter ? [{
            id: 'supporter',
            icon: 'heart' as const,
            title: t('planSurface.addOnSupporterTitle'),
            subtitle: t('planSurface.addOnSupporterBody'),
            ...(props.supporterIncluded
                ? { detail: t('planSurface.included') }
                : props.supporterFrom ? { detail: t('planSurface.fromAmountShort', { amount: props.supporterFrom }) } : {}),
            onPress: props.supporterIncluded ? null : props.onSupporter,
        }] : []),
        { id: 'server', icon: 'hard-drives', title: t('planSurface.addOnServerTitle'), subtitle: t('planSurface.addOnServerBody'), ...(props.extraServerPrice ? { detail: props.extraServerPrice } : {}), onPress: () => router.push(SETTINGS_ROUTES.deployments) },
        ...(voicePack ? [{ id: 'voice', icon: 'microphone' as const, title: t('planSurface.addOnVoiceTitle'), subtitle: t('planSurface.addOnVoiceBody'), detail: formatMinorAmount(voicePack.amountMinor, voicePack.currency), onPress: () => showHappierVoiceMinutesSheet() }] : []),
        ...(web ? [{
            id: 'vault', icon: 'archive' as const, title: t('planSurface.addOnVaultTitle'),
            subtitle: subscription
                ? [formatStorageBytes(subscription.storageBytes), vaultPeriod, vaultNotice].filter(Boolean).join(' · ')
                : vaultNotice ?? t('planSurface.addOnVaultBody'),
            wrapSubtitle: vaultNotice !== null,
            onPress: null,
        }] : []),
        ...(web ? props.backupVault?.map((offer): AddOnRow => ({
            id: offer.offerId,
            icon: 'archive',
            title: formatStorageBytes(offer.storageBytes),
            subtitle: offer.region ? `Backblaze B2, ${offer.region}` : t('planSurface.addOnVaultTitle'),
            detail: `${formatMinorAmount(offer.amountMinor, offer.currency)} ${t('planSurface.perMonthShort')}`,
            onPress: () => props.onBackupVault(offer.offerId),
            external: true,
        })) ?? [] : []),
        ...companyPassRows(props.companyPass),
        ...(web && props.showSupporter ? [{ id: 'sponsors', icon: 'github-logo' as const, title: t('planSurface.addOnSponsorsTitle'), subtitle: t('planSurface.addOnSponsorsBody'), onPress: () => void requestOpenExternalUrl(GITHUB_SPONSORS_URL), external: true }] : []),
    ];
    return (
        <ItemGroup title={t('planSurface.addOnsTitle')} testID="plan-add-ons">
            {rows.flatMap((row) => [
                <AddOnItem key={row.id} row={row} />,
                ...(row.id === 'vault' && props.onManageBackupVault ? [
                    <Item key="manage-vault" title={t('planSurface.manageBilling')} testID="plan-manage-vault" onPress={props.onManageBackupVault} />,
                ] : []),
            ])}
        </ItemGroup>
    );
}

/** The one-time Company / Self-Hosted Server Supporter Pass: its price, formatted, and the sheet it opens. */
export type CompanyPassOffer = Readonly<{ amount: string; onPress: () => void }>;

/** The pass is bought on the web only (Guideline 3.1.1), so App Store and Play builds get no row. */
function companyPassRows(pass: CompanyPassOffer | null): AddOnRow[] {
    return Platform.OS === 'web' && pass
        ? [{ id: 'companyPass', icon: 'seal-check', title: t('planSurface.addOnCompanyPassTitle'), subtitle: t('planSurface.addOnCompanyPassBody'), detail: pass.amount, onPress: pass.onPress }]
        : [];
}

/** The Support page on a server without Cloud plans: the same pass row on its own, where a company or a self-hosted server buys it. */
export function CompanyPassGroup(props: Readonly<{ companyPass: CompanyPassOffer | null }>) {
    const rows = companyPassRows(props.companyPass);
    return rows.length > 0 ? (
        <ItemGroup>
            {rows.map((row) => <AddOnItem key={row.id} row={row} />)}
        </ItemGroup>
    ) : null;
}

function AddOnItem(props: Readonly<{ row: AddOnRow }>) {
    const { theme } = useUnistyles();
    const { row } = props;
    return (
        <Item
            testID={`plan-add-on-${row.id}`}
            icon={<Icon name={row.icon} size={22} color={theme.colors.text.secondary} />}
            title={row.title}
            subtitle={row.subtitle}
            subtitleLines={row.wrapSubtitle ? 0 : undefined}
            {...(row.detail ? { detail: row.detail } : {})}
            {...(row.onPress ? { onPress: row.onPress } : { mode: 'info' as const, showChevron: false })}
            {...(row.external ? { rightElement: <Icon name="arrow-square-out" size={16} color={theme.colors.text.secondary} /> } : {})}
        />
    );
}

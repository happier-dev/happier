import * as React from 'react';
import { useRouter } from '@/components/appShell/workspace/destinationRoute';
import { isHappierCloudServerUrl } from '@happier-dev/cli-common/happierCloud';
import { SERVER_CONFIG } from '@happier-dev/protocol/serverConfig/registry';
import { FEATURE_IDS, type FeatureId } from '@happier-dev/protocol/features/catalog';

import { Icon } from '@/components/ui/icons/Icon';
import { AttentionBanner } from '@/components/ui/lists/AttentionBanner';
import { Item } from '@/components/ui/lists/Item';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { ItemLoadStateRows, type ItemLoadState } from '@/components/ui/lists/ItemLoadStateRows';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { useHomeSettings } from '@/hooks/home/useHomeSettings';
import { useEventCallback } from '@/hooks/ui/useEventCallback';
import { Modal } from '@/modal';
import { setHomeSettings } from '@/sync/ops/home/homeGovernanceOperations';
import { t } from '@/text';

import { FeatureSwitchRow } from './HomeAdministrationFeaturesScreen';
import { HomeAdministrationSection } from './HomeAdministrationSection';
import type { HomeAdministrationContext } from './homeAdministrationContext';
import { homeAdministrationPoliciesPath, homeAdministrationServerSettingsPath } from './homeAdministrationRoutes';
import { isHomeConsoleDestinationAvailable } from './homeConsoleDestinations';
import { useHomeConsoleFeatures } from './HomeConsoleNavigation';
import { HOME_CLOUD_FEATURE_FAMILY, familyOf, selectHomeFeatureRows } from './homeFeatureRows';
import { homeGovernanceFailureNotice } from './homeGovernanceLabels';
import { buildHomeSettingWrite, type HomeSettingDraftValue } from './homeSettingDraft';

const LOADING: ItemLoadState = Object.freeze({ kind: 'loading' as const });
/** One loading row per Happier Cloud switch in the catalog, so the section stands where it lands. */
const CLOUD_SWITCH_ROWS = FEATURE_IDS.filter((id) => familyOf(id) === HOME_CLOUD_FEATURE_FAMILY).length;

function CloudLoading() {
    return (
        <ItemGroup title={t('homeGovernance.cloud.switches')}>
            <ItemLoadStateRows testID="home-cloud-loading" state={LOADING} rows={CLOUD_SWITCH_ROWS} accessibilityLabel={t('homeGovernance.cloud.title')} />
        </ItemGroup>
    );
}

type InFlight = Readonly<{ key: string; value: boolean }>;

const CloudPage = React.memo(function CloudPage(props: Readonly<{ context: HomeAdministrationContext }>) {
    const { context } = props;
    const router = useRouter();
    const { capabilities } = context.projection;
    const features = useHomeConsoleFeatures(context.scope.serverId);
    // The console's own rule for this page, so a direct link or a search result opens it only where the rail offers it.
    const available = isHomeConsoleDestinationAvailable('happier-cloud', context.projection, features);
    const readOnly = !capabilities.manageHomeSettings;
    const home = useHomeSettings(context.scope, available);
    // The switch being written: it shows its new value until the Home answers, and the others wait.
    const [inFlight, setInFlight] = React.useState<InFlight | null>(null);

    const wasPendingRef = React.useRef(context.approvalPending);
    const { reload } = home;
    React.useEffect(() => {
        if (wasPendingRef.current && !context.approvalPending) reload();
        wasPendingRef.current = context.approvalPending;
    }, [context.approvalPending, reload]);

    const settings = home.settings;
    const rows = React.useMemo(() => (settings ? selectHomeFeatureRows(settings) : null), [settings]);
    const disabled = !context.mutationsAvailable || inFlight !== null;

    // Each switch commits as it flips (lab `4 · Moderation › cloud`, Round 8: no save bar), through the
    // Home's settings write and its audit, against the revision the page read.
    const commit = useEventCallback(async (key: string, value: HomeSettingDraftValue | null) => {
        if (!settings || inFlight || value?.kind !== 'value' || typeof value.value !== 'boolean') return;
        const write = buildHomeSettingWrite(settings.entries, { [key]: value });
        if (!write.ok || !write.changed) return;
        setInFlight({ key, value: value.value });
        try {
            const outcome = await setHomeSettings({ scope: context.scope, expectedRevision: settings.revision, values: write.values });
            if (outcome.kind === 'succeeded') {
                home.adoptSettings(outcome.value);
                return;
            }
            if (outcome.kind === 'approval_pending') {
                context.requestApproval?.(outcome.artifactId);
                return;
            }
            if (outcome.failure.code === 'home_settings_revision_conflict') {
                await Modal.alertAsync(t('homeGovernance.cloud.conflictTitle'), t('homeGovernance.features.conflictBody'));
                home.reload();
                return;
            }
            const notice = homeGovernanceFailureNotice(outcome.failure);
            await Modal.alertAsync(notice.title, notice.body);
        } finally {
            setInFlight(null);
        }
    });
    const stage = React.useCallback((key: string, value: HomeSettingDraftValue | null) => { void commit(key, value); }, [commit]);
    const noDependency = React.useCallback((_featureId: FeatureId) => {}, []);

    const policies = isHomeConsoleDestinationAvailable('policies', context.projection, features);
    const serverId = context.scope.serverId;
    const openPolicies = React.useCallback(() => router.push(homeAdministrationPoliciesPath(serverId) as never), [router, serverId]);
    const openServerSettings = React.useCallback(() => router.push(homeAdministrationServerSettingsPath(serverId) as never), [router, serverId]);

    if (!available) {
        return (
            <ItemGroup>
                {capabilities.viewAdministration ? (
                    <SurfaceStateCard testID="home-cloud-not-here" kind="unavailable" size="line"
                        title={t('homeGovernance.cloud.notHereTitle')} reason={t('homeGovernance.cloud.notHereBody')} />
                ) : (
                    <SurfaceStateCard testID="home-cloud-forbidden" kind="denied" size="line"
                        title={t('homeGovernance.forbiddenTitle')} reason={t('homeGovernance.forbiddenBody')} />
                )}
            </ItemGroup>
        );
    }

    const readOnlyNote = readOnly ? (
        <AttentionBanner
            testID="home-cloud-admin-read-only"
            tone="neutral"
            title={t('homeGovernance.cloud.adminTitle')}
            description={t('homeGovernance.features.adminBody')}
        />
    ) : null;

    if (!rows) {
        if (home.failure) {
            return (
                <SurfaceStateCard
                    testID="home-cloud-error"
                    kind="error"
                    title={t('homeGovernance.features.loadFailed')}
                    reason={homeGovernanceFailureNotice(home.failure, { effect: 'read' }).body}
                    action={home.failure.retryable ? { testID: 'home-cloud-retry', label: t('homeGovernance.retry'), onPress: () => home.reload() } : undefined}
                />
            );
        }
        return (
            <>
                {readOnlyNote}
                <CloudLoading />
            </>
        );
    }

    const authentication = context.projection.policy.authentication;
    const signInMode = context.projection.authenticationOptions.signInService.deploymentMode;
    let signInAllowed: boolean | undefined;
    if (authentication.status !== 'unreadable' && signInMode !== null) {
        if (signInMode === 'external' && !(authentication.status === 'narrowed' && authentication.signInServiceDisabled)) {
            const endpoint = settings?.entries.find(({ key }) => key === SERVER_CONFIG.HAPPIER_AUTH_SIGN_IN_SERVICE_URL.key)?.value;
            if (typeof endpoint === 'string') signInAllowed = isHappierCloudServerUrl(endpoint);
        } else {
            signInAllowed = false;
        }
    }

    return (
        <>
            {readOnlyNote}

            <ItemGroup title={t('homeGovernance.cloud.switches')}>
                {/* Whether people can sign in with Happier Cloud is the Home's sign-in rules' answer, kept in Policies. */}
                <Item
                    testID="home-cloud-sign-in"
                    title={t('homeGovernance.cloud.signIn')}
                    detail={signInAllowed === undefined ? undefined : signInAllowed ? t('homeGovernance.cloud.signInAllowed') : t('common.off')}
                    subtitle={t('homeGovernance.cloud.signInBody')}
                    subtitleLines={0}
                    {...(policies ? { onPress: openPolicies } : { mode: 'info' as const, showChevron: false })}
                />
                {rows.cloud.map((row) => (
                    <FeatureSwitchRow
                        key={row.featureId}
                        {...row}
                        description={row.featureId === 'happierCloud.recommendSignIn' && signInAllowed === false
                            ? t('homeGovernance.cloud.recommendInactive') : undefined}
                        staged={inFlight && row.entry?.key === inFlight.key ? inFlight.value : undefined}
                        decisionsById={null}
                        readOnly={readOnly}
                        disabled={disabled}
                        onStage={stage}
                        onOpenFeature={noDependency}
                    />
                ))}
            </ItemGroup>

            <ItemGroup title={t('homeGovernance.cloud.contentServices')}>
                <Item
                    testID="home-cloud-keys"
                    title={t('homeGovernance.cloud.keys')}
                    subtitle={t('homeGovernance.cloud.keysBody')}
                    subtitleLines={0}
                    onPress={openServerSettings}
                />
            </ItemGroup>

            <ItemGroup title={t('homeGovernance.cloud.who')}>
                <Item
                    testID="home-cloud-both-needed"
                    icon={<Icon name="cloud" />}
                    title={t('homeGovernance.cloud.bothNeeded')}
                    subtitle={t('homeGovernance.cloud.bothNeededBody')}
                    subtitleLines={0}
                    mode="info"
                    showChevron={false}
                />
            </ItemGroup>
        </>
    );
});

/**
 * What people on a self-hosted Home may use from Happier Cloud (owner 2026-12-05 §5; OWNED-FINAL
 * ruling 2026-12-14 20:43Z): its five switches, moved here from Features so each has one place, each
 * committing as it flips; where the content services' keys are set; and who can use a Cloud feature.
 * Owners change it; admins read it.
 */
export const HomeAdministrationHappierCloudScreen = React.memo(function HomeAdministrationHappierCloudScreen(
    props: Readonly<{ serverId: string }>,
) {
    return (
        <HomeAdministrationSection
            serverId={props.serverId}
            title={t('homeGovernance.cloud.title')}
            description={t('homeGovernance.cloud.description')}
            renderLoading={CloudLoading}
        >
            {(context) => <CloudPage context={context} />}
        </HomeAdministrationSection>
    );
});

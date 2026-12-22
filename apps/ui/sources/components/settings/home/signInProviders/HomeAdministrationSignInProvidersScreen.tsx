import * as React from 'react';
import type { HomeIdentityDeploymentServicesV1 } from '@happier-dev/protocol/home/governance';

import { useUnistyles } from 'react-native-unistyles';

import { useRouter } from '@/components/appShell/workspace/destinationRoute';
import { SettingSection } from '@/components/settings/shell/SettingRow';
import { Icon, ICON_SIZE } from '@/components/ui/icons/Icon';
import { AttentionBanner } from '@/components/ui/lists/AttentionBanner';
import { Item } from '@/components/ui/lists/Item';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import type { HomeSettingsRead } from '@/hooks/home/useHomeSettings';
import { useHomeAdministrationRead } from '@/hooks/home/useHomeAdministrationRead';
import { useHomeSettings } from '@/hooks/home/useHomeSettings';
import { homeReachabilityRead } from '@/sync/engine/home/governance/homeAdministrationReads';
import { t } from '@/text';

import { HomeAdministrationSection } from '../governance/HomeAdministrationSection';
import { HomeSettingsDraftBoundary } from '../governance/HomeSettingsDraftBoundary';
import type { HomeAdministrationContext } from '../governance/homeAdministrationContext';
import {
    homeManagedGitHubAppCreatePath,
    homeManagedGitHubAppSurface,
    ManagedGitHubAppsSection,
} from '../githubApps/ManagedGitHubAppsSection';
import { HomeIdentityProvidersCollection } from '../identity/HomeIdentityProvidersCollection';
import { homeSettingIgnoredReasonLabel } from '../governance/homeServerSettingLabels';
import { homeSettingTitle } from '../governance/homeServerSettingsRows';
import { homeFeatureKeyHref } from '../governance/homeFeatureSettings';
import {
    HomePrivateEndpointsSection,
    HomeTeamSignInRulesSection,
    PRIVATE_NETWORK_CEILING_KEY,
} from './HomeSignInProviderPolicySections';
import { HomeSignInPlatformsSection } from './HomeSignInPlatformsSection';
import { SignInProvidersRestartBanner } from './SignInProvidersRestartBanner';
import { useHomeCertificateDraft, useHomeCertificateDraftStore } from './certificate/homeCertificateDraft';
import { HomeCertificateReachContext } from './certificate/homeCertificateReach';
import { homeSignInPlatformHref, selectHomeSignInPlatforms } from './homeSignInPlatforms';
import { HOME_SIGN_IN_PROVIDERS_SETTINGS } from './homeSignInProvidersSettings';

/**
 * The OIDC providers the deployment itself declares (read only, named with the key that declares
 * them), after the Home's own. WorkOS is a sign-in platform, not one of them (DR-02).
 */
const DeploymentIdentityRows = React.memo(function DeploymentIdentityRows(props: Readonly<{
    services: HomeIdentityDeploymentServicesV1;
}>) {
    const { theme } = useUnistyles();
    return (
        <>
            {(props.services.deploymentOidcProviders ?? []).map((provider) => (
                <Item
                    key={provider.id}
                    testID={`home-sign-in-deployment-oidc:${provider.id}`}
                    title={provider.displayName}
                    subtitle={t('homeGovernance.signInProviders.fromDeploymentReadOnly')}
                    subtitleLeading={<Icon name="lock" size={ICON_SIZE.xs} color={theme.colors.text.secondary} />}
                    showChevron={false}
                />
            ))}
        </>
    );
});

/**
 * A sign-in key the last start could not use is said at the top of the page, with the way to the
 * row that fixes it (lab `hcSignin-RI`). The row itself carries the same fact in rose.
 */
const SignInIgnoredBanner = React.memo(function SignInIgnoredBanner(props: Readonly<{
    serverId: string;
    home: HomeSettingsRead;
}>) {
    const router = useRouter();
    const settings = props.home.settings;
    const ignored = React.useMemo(() => {
        for (const platform of settings ? selectHomeSignInPlatforms(settings) : []) {
            if (platform.id !== 'certificate' && platform.state.kind === 'ignored') return { id: platform.id, entry: platform.state.entry };
        }
        return null;
    }, [settings]);
    const reason = ignored?.entry.applied?.ignoredReason;
    if (!ignored || !reason) return null;
    return (
        <AttentionBanner
            testID="home-sign-in-ignored"
            tone="danger"
            title={t('homeGovernance.signInProviders.ignoredBannerTitle')}
            description={t('homeSettings.banner.ignoredBody', {
                setting: homeSettingTitle(ignored.entry),
                reason: homeSettingIgnoredReasonLabel(reason),
            })}
            action={{
                label: t('homeGovernance.signInProviders.showMe'),
                onPress: () => router.push(homeSignInPlatformHref(props.serverId, ignored.id) as never),
            }}
        />
    );
});

function SignInPlatformsWithGatewayReach(props: Readonly<{
    context: HomeAdministrationContext;
    home: HomeSettingsRead;
}>) {
    const { context, home } = props;
    const certificateDraft = useHomeCertificateDraftStore(context.scope);
    const gatewayOpen = useHomeCertificateDraft(certificateDraft, (state) => state.open === 'gateway');
    const { snapshot, refresh, adopt } = useHomeAdministrationRead(
        homeReachabilityRead,
        gatewayOpen && context.projection.capabilities.viewAdministration ? context.scope : null,
    );
    const { reload } = home;
    const reach = React.useMemo(() => ({
        reach: snapshot?.data ?? null,
        failure: snapshot?.failure ?? null,
        adoptReach: adopt,
        reload: () => { refresh(); void reload(); },
    }), [adopt, refresh, reload, snapshot?.data, snapshot?.failure]);
    return (
        <HomeCertificateReachContext.Provider value={reach}>
            <HomeSignInPlatformsSection context={context} home={home} />
        </HomeCertificateReachContext.Provider>
    );
}

const SignInProvidersContent = React.memo(function SignInProvidersContent(props: Readonly<{
    context: HomeAdministrationContext;
}>) {
    const { context } = props;
    const services = context.projection.identityServices ?? null;
    const home = useHomeSettings(context.scope, context.projection.capabilities.viewAdministration);
    const entries = home.settings?.entries ?? null;
    const fixed = React.useCallback((key: string): boolean | null => {
        if (!entries) return null;
        return entries.find((entry) => entry.key === key)?.fixed ?? null;
    }, [entries]);
    const canManage = context.projection.capabilities.manageAuthentication;
    const deploymentRows = services?.deploymentOidcProviders?.length ? <DeploymentIdentityRows services={services} /> : undefined;

    return (
        <>
            <SignInIgnoredBanner serverId={context.scope.serverId} home={home} />
            <SignInProvidersRestartBanner context={context} home={home} />
            <SignInPlatformsWithGatewayReach context={context} home={home} />
            {/* Company sign-in is one collection: the Home's OIDC providers, then what the deployment
                declares. A Home-level WorkOS connection (AM-13, lab `hcSignin-RH`) is one more row of
                this same collection and one more entry of its "+", inside the section below. */}
            <HomeIdentityProvidersCollection context={context} deploymentRows={deploymentRows} />
            {canManage ? (
                <>
                    <ManagedGitHubAppsSection surface={homeManagedGitHubAppSurface(context)} createPath={homeManagedGitHubAppCreatePath(context)} />
                </>
            ) : null}
            <SettingSection section={HOME_SIGN_IN_PROVIDERS_SETTINGS.sectionRefs.identityNetwork}>
                <HomePrivateEndpointsSection
                    context={context}
                    ceilingFixed={fixed(PRIVATE_NETWORK_CEILING_KEY)}
                    ceilingHref={homeFeatureKeyHref(context.scope.serverId, home.settings, PRIVATE_NETWORK_CEILING_KEY)}
                />
            </SettingSection>
            <SettingSection section={HOME_SIGN_IN_PROVIDERS_SETTINGS.sectionRefs.teamProviders}>
                <HomeTeamSignInRulesSection context={context} />
            </SettingSection>
        </>
    );
});

/**
 * Sign-in providers (plan §3.13, AM-12): the platforms the Home signs in through (GitHub sign-in,
 * WorkOS) edited in place, the Home's identity providers and GitHub Apps, where managed sign-in may
 * reach, and what Teams may add. Setup, discovery and test sign-in are the existing
 * provider and App pages beneath it; Policies keeps the switches that turn a provider on for sign-in.
 */
export const HomeAdministrationSignInProvidersScreen = React.memo(function HomeAdministrationSignInProvidersScreen(
    props: Readonly<{ serverId: string }>,
) {
    return (
        <HomeAdministrationSection
            serverId={props.serverId}
            title={t('homeGovernance.signInProviders.title')}
            description={t('homeGovernance.signInProviders.description')}
        >
            {(context) => (
                <HomeSettingsDraftBoundary tag="HomeAdministrationSignInProvidersScreen.beforeRemove">
                    <SignInProvidersContent context={context} />
                </HomeSettingsDraftBoundary>
            )}
        </HomeAdministrationSection>
    );
});

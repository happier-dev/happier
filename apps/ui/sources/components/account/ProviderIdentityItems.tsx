import { ItemLoadStateRows } from '@/components/ui/lists/ItemLoadStateRows';
import React from 'react';
import { Linking } from 'react-native';
import { useRouter } from 'expo-router';
import { Image } from 'expo-image';
import { useUnistyles } from 'react-native-unistyles';

import { Item } from '@/components/ui/lists/Item';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { SafeIonicons } from '@/components/ui/icons/SafeIonicons';
import { Switch } from '@/components/ui/forms/Switch';
import type { Profile } from '@/sync/domains/profiles/profile';
import { getLinkedProvider } from '@/sync/domains/profiles/profile';
import { useHappyAction } from '@/hooks/ui/useHappyAction';
import { AccountCertificateIdentityItem } from './AccountCertificateIdentityItem';
import type { AnotherSignInWays } from './showAnotherSignInWay';
import { Modal } from '@/modal';
import { t } from '@/text';
import { sync } from '@/sync/sync';
import { HappyError } from '@/utils/errors/errors';
import { setAccountIdentityShowOnProfile } from '@/sync/api/account/apiIdentity';
import { storage } from '@/sync/domains/state/storageStore';
import { useActiveServerAccountScope } from '@/sync/domains/state/storage';
import { TokenStorage, type AuthCredentials } from '@/auth/storage/tokenStorage';
import { authProviderRegistry, getAuthProvider, normalizeProviderId } from '@/auth/providers/registry';
import type { AuthProvider } from '@/auth/providers/types';
import { fetchHomeAuthEntry } from '@/auth/entry/authEntryClient';
import {
    isNativeAuthenticationMethodId,
    projectAuthEntryMethodCapabilities,
    projectAuthenticationMethodCapabilities,
    type AuthenticationMethodCapabilities,
} from '@/auth/capabilities/authMethodCapabilities';
import { useOAuthProviderConfigured } from '@/hooks/server/useOAuthProviderConfigured';
import { captureActiveServerAccountScopeLifetime } from '@/sync/domains/scope/activeServerAccountScope';
import { areServerProfileIdentifiersEquivalent } from '@/sync/domains/server/serverProfiles';
import { isHomeAdministrationAccountChange, subscribeHomeAccountChange } from '@/sync/runtime/orchestration/homeAccountChange';
import { useActiveServerSnapshot } from '@/hooks/server/useActiveServerSnapshot';
import { isSafeExternalAuthUrl } from '@/auth/providers/externalAuthUrl';
import { Icon } from '@/components/ui/icons/Icon';
import { oauthProviderIconName } from '@/components/account/auth/homeAuthenticationActionPresentation';
import { teamAuthenticationPath } from '@/components/settings/teams/teamsRoutes';
import { useServerFeaturesRuntimeSnapshot } from '@/sync/domains/features/featureDecisionRuntime';
import { identityAdministrationFailureMessage } from '@/components/settings/identity/identityAdministrationFailure';
import { readHomeTransportFailure } from '@/sync/http/client';
import { NonRetryableServerResponseError, RetryableServerResponseError } from '@/sync/runtime/connectivity/transientConnectivityErrors';

type ProviderIdentityItemsProps = Readonly<{
    profile: Pick<Profile, 'linkedProviders' | 'linkedIdentityManagementV1'>;
    credentials: AuthCredentials | null;
    applyProfile: (profile: Profile) => void;
    returnTo: string;
    /** Whether this Account may turn encryption on at this Home; undefined while that isn't known. */
    canTurnEncryptionOn?: boolean | undefined;
}>;

type ProviderIdentityRowProvider = (typeof authProviderRegistry)[number] | Readonly<{
    id: 'mtls';
    displayName: string;
    badgeIconName?: string;
}>;


/** The Team whose requirement keeps the certificate linked: the one managing it, else the first that requires it. */
function certificateTeamAddress(
    serverId: string,
    management: NonNullable<Profile['linkedIdentityManagementV1']>[number] | null,
): ManagedTeamAddress | undefined {
    const teamId = management?.managedBy?.kind === 'team' ? management.managedBy.team.id : management?.requiredByTeams[0]?.id;
    return teamId ? { serverId, teamId } : undefined;
}

function createCertificateRowProvider(displayName: string): ProviderIdentityRowProvider {
    return { id: 'mtls', displayName };
}

type ProviderDescriptor = Readonly<{
    id: string;
    displayName: string;
    iconHint?: string | null;
    canConnect: boolean;
    /** Once connected, it signs in to an Account without end-to-end encryption, the kind a certificate alone signs in to. */
    canSignIn: boolean;
}>;

type ManagedTeamAddress = Readonly<{
    serverId: string;
    teamId: string;
}>;

type ProviderCatalogState =
    | Readonly<{ kind: 'loading' }>
    | Readonly<{ kind: 'legacy' }>
    | Readonly<{ kind: 'current'; descriptors: readonly ProviderDescriptor[]; anotherWays: AnotherWaysOffered }>
    | Readonly<{ kind: 'unavailable' }>;

type ProviderCatalogSnapshot = Readonly<{
    targetKey: string;
    catalog: ProviderCatalogState;
    requestStatus: 'loading' | 'ready' | 'failed' | 'retrying';
}>;

function mapIdentityErrorToMessage(error: unknown, providerDisplayName: string): string {
    if (error instanceof RetryableServerResponseError || error instanceof NonRetryableServerResponseError) {
        if (error.status === 408) return t('errors.connectionTimeout');
        if (error.status === 429) return t('identityAdministration.errorRateLimited');
        if (error.status >= 500) return t('errors.serverError');
    }
    const transportFailure = readHomeTransportFailure(error);
    if (transportFailure === 'read_timeout') return t('errors.connectionTimeout');
    if (transportFailure !== null) return t('errors.networkError');
    if (!(error instanceof HappyError)) return t('errors.operationFailed');
    const code = error.code ?? error.message;
    switch (code) {
        case 'username-taken':
            return t('friends.username.taken');
        case 'invalid-username':
            return t('friends.username.invalid');
        case 'username-disabled':
            return t('friends.username.disabled');
        case 'friends-disabled':
            return t('friends.disabled');
        case 'provider-already-linked':
            return t('errors.providerAlreadyLinked', { provider: providerDisplayName });
        default:
            return identityAdministrationFailureMessage(code);
    }
}

async function openProviderConnectUrl(params: {
    url: string;
}): Promise<boolean> {
    if (!isSafeExternalAuthUrl(params.url)) {
        await TokenStorage.clearPendingExternalConnect();
        await Modal.alert(t('common.error'), t('settingsProviders.links.failedToOpen'));
        return false;
    }

    const supported = await Linking.canOpenURL(params.url);
    if (!supported) {
        await TokenStorage.clearPendingExternalConnect();
        await Modal.alert(t('common.error'), t('settingsProviders.links.failedToOpen'));
        return false;
    }

    try {
        await Linking.openURL(params.url);
        return true;
    } catch {
        await TokenStorage.clearPendingExternalConnect();
        await Modal.alert(t('common.error'), t('settingsProviders.links.failedToOpen'));
        return false;
    }
}

/** The connections the Home offers in Account settings. */
function providerDescriptorsFrom(methods: AuthenticationMethodCapabilities['catalog']['methods']): readonly ProviderDescriptor[] {
    const descriptors = new Map<string, ProviderDescriptor>();
    for (const method of methods) {
        const id = normalizeProviderId(method.id);
        if (!id || (isNativeAuthenticationMethodId(id) && id !== 'mtls')) continue;
        descriptors.set(id, {
            id,
            displayName: method.presentation?.displayName ?? id,
            ...(method.presentation?.iconHint !== undefined
                ? { iconHint: method.presentation.iconHint }
                : {}),
            canConnect: method.enabledActions.some((action) => action.id === 'connect'),
            canSignIn: method.enabledActions.some((action) => action.id === 'login' && action.mode !== 'keyed'),
        });
    }
    return [...descriptors.values()];
}

/** Whether the Home offers a password or a provider at all, whether a password can be added and signed in with, and recovery-key sign-in. */
type AnotherWaysOffered = Readonly<{ any: boolean; password: boolean; recoveryKey: boolean }>;

function anotherWaysOfferedBy(methods: AuthenticationMethodCapabilities['catalog']['methods']): AnotherWaysOffered {
    const password = methods.find((method) => method.id === 'email_password')?.enabledActions ?? [];
    return {
        any: methods.some((method) => method.id === 'email_password' || !isNativeAuthenticationMethodId(method.id)),
        password: password.some((action) => action.id === 'connect') && password.some((action) => action.id === 'login'),
        recoveryKey: methods.some((method) => method.id === 'key_challenge' && method.enabledActions.some((action) => action.id === 'login')),
    };
}

/**
 * Retain the last live catalog for its exact Home and Account, or for a public visit. The list's local state
 * ends when the page closes. The single retained answer is memory-only.
 */
let lastSettledCatalog: Readonly<{
    targetKey: string;
    catalog: ProviderCatalogState;
    generation: number;
    linkedProviderKey: string;
    stale: boolean;
    accountLifetime: ReturnType<typeof captureActiveServerAccountScopeLifetime>;
}> | null = null;

function settledCatalogFor(targetKey: string): ProviderCatalogState | null {
    return lastSettledCatalog?.targetKey === targetKey && lastSettledCatalog.accountLifetime?.isCurrent() !== false
        ? lastSettledCatalog.catalog
        : null;
}

type CatalogAccountLifetime = NonNullable<ReturnType<typeof captureActiveServerAccountScopeLifetime>>;

let catalogGovernance: Readonly<{
    lifetime: CatalogAccountLifetime;
    readers: Set<() => void>;
    dispose: () => void;
}> | null = null;

function catalogGovernanceReaders(lifetime: CatalogAccountLifetime): Set<() => void> {
    if (catalogGovernance?.lifetime === lifetime) return catalogGovernance.readers;
    catalogGovernance?.dispose();

    const readers = new Set<() => void>();
    // Keep the invalidation while Account is closed. Only mounted readers issue a request.
    const stopChanges = subscribeHomeAccountChange(event => {
        if (!areServerProfileIdentifiersEquivalent(event.serverId, lifetime.scope.serverId)) return;
        if (event.source === 'socket' && event.changesCatchUp) return;
        if (event.settingsDocumentChange === 'only' || (event.changeKinds && !event.changeKinds.includes('account'))) return;
        if (!isHomeAdministrationAccountChange(event)) return;
        if (lastSettledCatalog?.accountLifetime === lifetime) {
            lastSettledCatalog = { ...lastSettledCatalog, stale: true };
        }
        for (const refresh of readers) refresh();
    });
    const dispose = () => {
        stopChanges();
        retirement.dispose();
        catalogGovernance = null;
    };
    const retirement = lifetime.onRetire(dispose);
    catalogGovernance = { lifetime, readers, dispose };
    return readers;
}

/** Test seam: forget the held catalog. */
export function resetProviderCatalogForTests(): void {
    catalogGovernance?.dispose();
    lastSettledCatalog = null;
}

/**
 * Whether this Home can host a managed identity at all.
 *
 * A Home that predates managed integrations answers "no management metadata"
 * correctly, and its members keep the disconnect and profile-publication
 * controls that Home has always enforced server-side. Only a Home that could
 * have sent management metadata and did not is unclassified, and there the
 * destructive and publication controls fail closed rather than guessing
 * "personal".
 */
function releasedIdentityControlsApply(catalog: ProviderCatalogState): boolean {
    return catalog.kind === 'legacy';
}

/** Opens a provider's own page to connect it; its answer comes back to `returnTo`. */
function useProviderConnect(
    credentials: AuthCredentials | null,
    returnTo: string,
): ReturnType<typeof useHappyAction<[AuthProvider]>> {
    return useHappyAction(async (provider: AuthProvider) => {
        const providerId = normalizeProviderId(provider.id);
        if (!credentials || !providerId) return;

        try {
            await TokenStorage.setPendingExternalConnect({ provider: providerId, returnTo });
            const url = await provider.getConnectUrl(credentials);
            await openProviderConnectUrl({ url });
        } catch (error) {
            await TokenStorage.clearPendingExternalConnect();
            await Modal.alert(t('common.error'), mapIdentityErrorToMessage(error, provider.displayName ?? provider.id));
        }
    });
}

function ProviderIdentityItem(props: Readonly<{
    provider: (typeof authProviderRegistry)[number];
    management: NonNullable<Profile['linkedIdentityManagementV1']>[number] | null;
    /** The Home cannot host managed identities, so its released controls stand. */
    releasedControls: boolean;
    /** Undefined means the released feature-capability fallback owns availability. */
    connectAvailable?: boolean | null;
    profile: Pick<Profile, 'linkedProviders' | 'linkedIdentityManagementV1'>;
    credentials: AuthCredentials | null;
    applyProfile: (profile: Profile) => void;
    returnTo: string;
    managedTeamAddress?: ManagedTeamAddress;
}>) {
    const { theme } = useUnistyles();
    const router = useRouter();
    const providerId = normalizeProviderId(props.provider.id);
    const providerDisplayName = props.provider.displayName ?? props.provider.id;
    const identity = providerId ? getLinkedProvider(props.profile, providerId) : null;
    const oauthSupported = useOAuthProviderConfigured(providerId ?? '__none__');
    const connectAvailable = props.connectAvailable === undefined
        ? oauthSupported
        : props.connectAvailable;
    const canDisconnect = props.management?.canDisconnect ?? props.releasedControls;
    const canPublishProfile = props.management?.canPublishProfile ?? props.releasedControls;
    const openManagedTeam = React.useCallback(() => {
        if (!props.managedTeamAddress) return;
        router.push(teamAuthenticationPath(props.managedTeamAddress));
    }, [props.managedTeamAddress, router]);
    const [savingShowOnProfile, setSavingShowOnProfile] = React.useState(false);

    const [disconnecting, disconnect] = useHappyAction(async () => {
        if (!canDisconnect) return;
        if (!props.credentials) return;
        const confirmed = await Modal.confirm(
            t('modals.disconnectService', { service: providerDisplayName }),
            t('modals.disconnectServiceConfirm', { service: providerDisplayName }),
            { confirmText: t('modals.disconnect'), destructive: true },
        );
        if (!confirmed) return;
        await props.provider.disconnect(props.credentials);
        await sync.refreshProfile();
    });

    const [connecting, connect] = useProviderConnect(props.credentials, props.returnTo);

    const onToggleShowOnProfile = async (value: boolean) => {
        if (
            !canPublishProfile
            || !props.credentials
            || !identity
            || savingShowOnProfile
        ) return;

        setSavingShowOnProfile(true);
        try {
            await setAccountIdentityShowOnProfile({
                credentials: props.credentials,
                providerId: identity.id,
                showOnProfile: value,
            });

            const currentProfile = storage.getState().profile;
            props.applyProfile({
                ...currentProfile,
                linkedProviders: (currentProfile.linkedProviders ?? []).map((linkedProvider) =>
                    normalizeProviderId(linkedProvider.id) === normalizeProviderId(identity.id)
                        ? { ...linkedProvider, showOnProfile: value }
                        : linkedProvider,
                ),
            });
        } catch (error) {
            await Modal.alert(t('common.error'), mapIdentityErrorToMessage(error, providerDisplayName));
        } finally {
            setSavingShowOnProfile(false);
        }
    };

    // The provider's mark comes from the one presentation owner Welcome draws it with; a hint the app ships no
    // mark for takes its generic sign-in mark.
    const iconName = oauthProviderIconName(props.provider.id, {
        displayName: providerDisplayName,
        iconHint: props.provider.badgeIconName ?? null,
    });
    const iconColor = theme.colors.text.secondary;
    const icon =
        identity?.avatarUrl ? (
            <Image
                source={{ uri: identity.avatarUrl }}
                style={{ width: 29, height: 29, borderRadius: 14.5 }}
                contentFit="cover"
                transition={200}
                cachePolicy="memory-disk"
            />
        ) : (
            <Icon name={iconName} color={iconColor} />
        );

    if (!identity) {
        return (
            <Item
                title={providerDisplayName}
                subtitle={connectAvailable === false
                    ? t('settingsAccount.connectionNotOffered')
                    : t('settingsAccount.connectionNotConnected')}
                mode="info"
                showChevron={false}
                icon={icon}
                rightElementOutsidePressable
                rightElement={connectAvailable === false ? undefined : (
                    <RoundButton
                        testID={`settings-account-identity-${providerId ?? props.provider.id}-connect`}
                        size="small"
                        display="secondary"
                        title={t('settingsAccount.connect')}
                        accessibilityLabel={t('friends.providerGate.connect', { provider: providerDisplayName })}
                        onPress={() => connect(props.provider)}
                        disabled={connectAvailable !== true || connecting}
                        loading={connecting || connectAvailable == null}
                    />
                )}
            />
        );
    }

    return (
        <>
            <Item
                title={providerDisplayName}
                detail={identity.login ? `@${identity.login}` : identity.displayName ?? undefined}
                subtitle={canDisconnect
                    ? undefined
                    : props.management?.managedBy?.kind === 'team'
                        ? t('teams.groups.managedBy', { source: props.management.managedBy.team.name })
                        : props.management?.managedBy?.kind === 'home'
                            ? t('teams.groups.managedBy', { source: t('identityAdministration.providerOwnerHome') })
                            : props.management?.requiredByTeams.length
                                ? t('teams.groups.managedBy', {
                                    source: props.management.requiredByTeams.map((team) => team.name).join(', '),
                                })
                                : undefined}
                onPress={!canDisconnect && props.managedTeamAddress ? openManagedTeam : undefined}
                mode={!canDisconnect && props.managedTeamAddress ? 'interactive' : 'info'}
                showChevron={!canDisconnect && props.managedTeamAddress !== undefined}
                icon={icon}
                rightElementOutsidePressable
                rightElement={canDisconnect ? (
                    <RoundButton
                        testID={`settings-account-identity-${providerId ?? props.provider.id}-disconnect`}
                        size="small"
                        display="secondary"
                        title={t('modals.disconnect')}
                        accessibilityLabel={t('modals.disconnectService', { service: providerDisplayName })}
                        onPress={disconnect}
                        loading={disconnecting}
                    />
                ) : undefined}
            />
            {canPublishProfile ? (
                <Item
                    title={t('settingsAccount.showProviderOnProfile', { provider: providerDisplayName })}
                    rightElement={(
                        <Switch
                            value={identity.showOnProfile}
                            onValueChange={(value) => {
                                void onToggleShowOnProfile(value);
                            }}
                            disabled={savingShowOnProfile}
                        />
                    )}
                    showChevron={false}
                />
            ) : null}
        </>
    );
}

export const ProviderIdentityItems = React.memo((props: ProviderIdentityItemsProps) => {
    const activeServer = useActiveServerSnapshot();
    const signedIn = props.credentials !== null;
    const accountScope = useActiveServerAccountScope(signedIn ? activeServer.serverId : null);
    const featuresSnapshot = useServerFeaturesRuntimeSnapshot();
    const targetKey = JSON.stringify([activeServer.serverId, activeServer.serverUrl, signedIn, accountScope?.accountId ?? null]);
    const linkedProviderKey = React.useMemo(() => JSON.stringify(
        (props.profile.linkedProviders ?? []).map(identity => normalizeProviderId(identity.id)).sort(),
    ), [props.profile.linkedProviders]);
    const [catalogSnapshot, setCatalogSnapshot] = React.useState<ProviderCatalogSnapshot>(() => {
        const settled = settledCatalogFor(targetKey);
        return settled
            ? { targetKey, catalog: settled, requestStatus: 'ready' }
            : { targetKey, catalog: { kind: 'loading' }, requestStatus: 'loading' };
    });
    const [readAttempt, setReadAttempt] = React.useState(0);
    const settled = catalogSnapshot.targetKey === targetKey ? null : settledCatalogFor(targetKey);
    const catalog: ProviderCatalogState = catalogSnapshot.targetKey === targetKey
        ? catalogSnapshot.catalog
        : settled ?? { kind: 'loading' };
    const requestStatus = catalogSnapshot.targetKey === targetKey
        ? catalogSnapshot.requestStatus
        : settled ? 'ready' : 'loading';
    // Only the live entry says which connections a Home offers: its released features may name methods the entry
    // then omits (Home policy, the provider catalog). So no connection is drawn from them; they only count the
    // lines to hold. A Home that released no method list keeps its one held line: its live answer always draws
    // the registry's rows.
    const releasedDescriptors = React.useMemo(() => {
        if (featuresSnapshot.status !== 'ready') return null;
        const capabilities = projectAuthenticationMethodCapabilities(featuresSnapshot.features);
        return capabilities.usesStructuredMethods ? providerDescriptorsFrom(capabilities.catalog.methods) : null;
    }, [featuresSnapshot]);
    const releasedMethodList = releasedDescriptors !== null;
    // A first visit holds one unlabelled line per advertised connection not already linked (a linked identity
    // draws its own row), so the usual Home moves nothing when the entry lands. Nothing on a held line names its
    // method; one the entry omits collapses once. A return visit draws its last settled rows instead.
    const reservedLines = requestStatus === 'loading' && releasedDescriptors
        ? releasedDescriptors.filter((descriptor) => descriptor.canConnect
            && !getLinkedProvider(props.profile, descriptor.id)).length
        : 0;

    React.useEffect(() => {
        // A signed-in visit waits for the applied Account scope instead of dispatching a public read.
        if (signedIn && !accountScope) return;
        const accountLifetime = signedIn ? captureActiveServerAccountScopeLifetime() : null;
        if (signedIn && !accountLifetime) return;
        const readers = accountLifetime ? catalogGovernanceReaders(accountLifetime) : null;
        const abortController = new AbortController();
        const refresh = () => {
            abortController.abort();
            setReadAttempt(attempt => attempt + 1);
        };
        readers?.add(refresh);
        const stop = () => {
            readers?.delete(refresh);
            abortController.abort();
        };

        const last = lastSettledCatalog;
        if (accountLifetime && readAttempt === 0 && last?.targetKey === targetKey
            && !last.stale && last.accountLifetime === accountLifetime && last.generation === activeServer.generation
            && last.linkedProviderKey === linkedProviderKey) {
            setCatalogSnapshot(previous => previous.targetKey === targetKey
                && previous.catalog === last.catalog && previous.requestStatus === 'ready'
                ? previous
                : { targetKey, catalog: last.catalog, requestStatus: 'ready' });
            return stop;
        }
        const settle = (snapshot: ProviderCatalogSnapshot) => {
            lastSettledCatalog = {
                targetKey, catalog: snapshot.catalog, generation: activeServer.generation, linkedProviderKey, stale: false, accountLifetime,
            };
            setCatalogSnapshot(snapshot);
        };
        setCatalogSnapshot((previous) => {
            const known = previous.targetKey === targetKey ? previous.catalog : settledCatalogFor(targetKey) ?? { kind: 'loading' };
            const retrying = previous.targetKey === targetKey
                && (previous.requestStatus === 'failed' || previous.requestStatus === 'retrying');
            return {
                targetKey,
                catalog: known,
                // A settled catalog stays drawn while it is read again.
                requestStatus: retrying ? 'retrying' : known.kind === 'loading' ? 'loading' : 'ready',
            };
        });
        const fail = (retainCatalog: boolean) => {
            if (abortController.signal.aborted || accountLifetime?.isCurrent() === false) return;
            if (!retainCatalog && lastSettledCatalog?.targetKey === targetKey) lastSettledCatalog = null;
            setCatalogSnapshot((previous) => ({
                targetKey,
                catalog: retainCatalog && previous.targetKey === targetKey && previous.catalog.kind !== 'loading'
                    ? previous.catalog
                    : { kind: 'unavailable' },
                requestStatus: 'failed',
            }));
        };
        void fetchHomeAuthEntry({
            ...(accountScope ? { accountScope } : {}),
            signal: abortController.signal,
        })
            .then((result) => {
                if (abortController.signal.aborted || accountLifetime?.isCurrent() === false) return;
                if (result.kind === 'unsupported') {
                    settle({ targetKey, catalog: { kind: 'legacy' }, requestStatus: 'ready' });
                    return;
                }
                if (result.kind !== 'ready' || result.projection.state !== 'ready') {
                    fail(result.kind === 'unavailable');
                    return;
                }

                const capabilities = projectAuthEntryMethodCapabilities(result.projection);
                settle({
                    targetKey,
                    catalog: {
                        kind: 'current',
                        descriptors: providerDescriptorsFrom(capabilities.catalog.methods),
                        anotherWays: anotherWaysOfferedBy(capabilities.catalog.methods),
                    },
                    requestStatus: 'ready',
                });
            })
            .catch(() => fail(true));
        return stop;
    }, [accountScope, activeServer.generation, linkedProviderKey, targetKey, readAttempt, signedIn]);

    const rows = React.useMemo(() => {
        const byId = new Map<string, Readonly<{
            provider: ProviderIdentityRowProvider;
            connectAvailable?: boolean | null;
            management: NonNullable<Profile['linkedIdentityManagementV1']>[number] | null;
        }>>();
        // While the catalog loads nothing is guessed from the registry or the released features: a guessed
        // row would vanish or change on arrival.
        if (catalog.kind === 'legacy') {
            for (const provider of authProviderRegistry) {
                const id = normalizeProviderId(provider.id);
                if (!id) continue;
                byId.set(id, { provider, management: null });
            }
            if (featuresSnapshot.status === 'ready') {
                for (const [rawId, descriptor] of Object.entries(featuresSnapshot.features.capabilities.auth.providers)) {
                    const id = normalizeProviderId(rawId);
                    if (!id || id === 'mtls' || !descriptor.enabled || !descriptor.configured) continue;
                    const provider = getAuthProvider(id, {
                        displayName: descriptor.ui?.displayName ?? rawId,
                        ...(descriptor.ui?.iconHint ? { badgeIconName: descriptor.ui.iconHint } : {}),
                    });
                    if (!provider) continue;
                    byId.set(id, {
                        provider,
                        connectAvailable: true,
                        management: null,
                    });
                }
            }
        } else if (catalog.kind === 'current') {
            for (const descriptor of catalog.descriptors) {
                if (!descriptor.canConnect && !getLinkedProvider(props.profile, descriptor.id)) continue;
                const provider = descriptor.id === 'mtls'
                    ? createCertificateRowProvider(descriptor.displayName)
                    : getAuthProvider(descriptor.id, {
                        displayName: descriptor.displayName,
                        ...(descriptor.iconHint ? { badgeIconName: descriptor.iconHint } : {}),
                    });
                if (provider) byId.set(descriptor.id, {
                    provider,
                    connectAvailable: descriptor.canConnect,
                    management: null,
                });
            }
        }

        const managementByProviderId = new Map(
            (props.profile.linkedIdentityManagementV1 ?? []).map((management) => [
                normalizeProviderId(management.providerId),
                management,
            ]),
        );
        for (const identity of props.profile.linkedProviders ?? []) {
            const id = normalizeProviderId(identity.id);
            if (!id) continue;
            const management = managementByProviderId.get(id) ?? null;
            const existing = byId.get(id);
            const provider = id === 'mtls'
                ? existing?.provider ?? createCertificateRowProvider(
                    management?.descriptor.displayName ?? t('settingsAccount.deviceSignIns.methods.certificate'),
                )
                : (management
                ? getAuthProvider(id, {
                    displayName: management.descriptor.displayName ?? id,
                    ...(management.descriptor.iconHint
                        ? { badgeIconName: management.descriptor.iconHint }
                        : {}),
                })
                : getAuthProvider(id)) ?? existing?.provider;
            if (provider) byId.set(id, {
                provider,
                connectAvailable: existing?.connectAvailable ?? false,
                management,
            });
        }
        return [...byId.values()];
    }, [catalog, featuresSnapshot, props.profile]);

    const releasedControls = releasedIdentityControlsApply(catalog);

    // What could take the certificate's place. Null until the Home has answered, and where it offers a method that
    // can't take that place: only a Home that offers none at all is said to have none, and only once it is known
    // whether encryption would bring a recovery key instead.
    const anotherWays = React.useMemo((): AnotherSignInWays | null => {
        if (catalog.kind !== 'current') return null;
        const { any, password, recoveryKey } = catalog.anotherWays;
        const providers = rows.flatMap(({ provider }) => 'getConnectUrl' in provider
            && !getLinkedProvider(props.profile, provider.id)
            && catalog.descriptors.some((descriptor) => descriptor.id === normalizeProviderId(provider.id)
                && descriptor.canConnect && descriptor.canSignIn) ? [provider] : []);
        if (!password && providers.length === 0 && (any || props.canTurnEncryptionOn === undefined)) return null;
        return { password, providers, recoveryKeyInstead: recoveryKey && props.canTurnEncryptionOn === true };
    }, [catalog, props.canTurnEncryptionOn, props.profile, rows]);
    const [connectingAnotherWay, connectAnotherWay] = useProviderConnect(props.credentials, props.returnTo);

    // Retry stays pending (and not pressable again) until the retried read settles.
    const retrySettledRef = React.useRef<(() => void) | null>(null);
    React.useEffect(() => {
        if (requestStatus === 'retrying') return;
        retrySettledRef.current?.();
        retrySettledRef.current = null;
    }, [requestStatus]);
    const retryCatalog = React.useCallback(() => new Promise<void>((resolve) => {
        retrySettledRef.current = resolve;
        setReadAttempt((attempt) => attempt + 1);
    }), []);

    return (
        <>
            {/* A failed read takes the connections line with Retry; on a Home that released no method list
                that line is held while the catalog loads. */}
            {requestStatus !== 'ready' && (requestStatus !== 'loading' || !releasedMethodList) ? (
                <ItemLoadStateRows
                    testID="settings-account-identity-catalog"
                    state={requestStatus === 'loading'
                        ? { kind: 'loading' }
                        : {
                            kind: 'failed',
                            reason: t('settingsAccount.providerCatalogUnavailable'),
                            onRetry: retryCatalog,
                        }}
                    rows={1}
                    lines={2}
                    accessibilityLabel={t('common.loading')}
                />
            ) : null}
            {reservedLines > 0 ? (
                <ItemLoadStateRows
                    testID="settings-account-identity-reserve"
                    state={{ kind: 'loading' }}
                    rows={reservedLines}
                    lines={2}
                    accessibilityLabel={t('common.loading')}
                />
            ) : null}
            {rows.map(({ provider, connectAvailable, management }) => 'getConnectUrl' in provider ? (
                <ProviderIdentityItem
                    key={provider.id}
                    provider={provider}
                    management={management}
                    releasedControls={releasedControls}
                    {...(connectAvailable !== undefined ? { connectAvailable } : {})}
                    profile={props.profile}
                    credentials={props.credentials}
                    applyProfile={props.applyProfile}
                    returnTo={props.returnTo}
                    {...(management?.managedBy?.kind === 'team'
                        ? { managedTeamAddress: { serverId: activeServer.serverId, teamId: management.managedBy.team.id } }
                        : {})}
                />
            ) : (
                <AccountCertificateIdentityItem
                    key={targetKey}
                    scope={accountScope}
                    displayName={provider.displayName}
                    linked={getLinkedProvider(props.profile, provider.id) !== null}
                    connectAvailable={connectAvailable === true}
                    management={management}
                    managedTeamAddress={certificateTeamAddress(activeServer.serverId, management)}
                    anotherWays={anotherWays}
                    connectProvider={connectAnotherWay}
                    connectingProvider={connectingAnotherWay}
                />
            ))}
        </>
    );
});

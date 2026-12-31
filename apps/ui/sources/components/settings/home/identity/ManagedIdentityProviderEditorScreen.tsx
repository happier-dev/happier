import * as React from 'react';
import { useNavigation, useRouter } from '@/components/appShell/workspace/destinationRoute';
import { teamAuthenticationPath } from '@/components/settings/teams/teamsRoutes';
import { presentTeamSignInRequired } from '@/components/teams/entry/teamSignInRequirement';
import { sameOidcBrokerSignInBinding } from '@happier-dev/protocol/identity/oidcBrokerV1';
import type { ManagedIdentityProviderOwnerV1, ManagedIdentityProviderV1 } from '@happier-dev/protocol/identity/providers';
import { MANAGED_IDENTITY_PROVIDER_UPDATE_ACTION_ID_V1 } from '@happier-dev/protocol/identity/providersActionIdsV1';

import { CopiedPill } from '@/components/ui/copy/CopiedPill';
import { useHappierCopyFeedback } from '@happier-dev/plugin-ui/presentation';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { AttentionBanner } from '@/components/ui/lists/AttentionBanner';
import { announceAccessibilityMessage } from '@/components/ui/accessibility/announceAccessibilityMessage';
import { identityAdministrationFailureMessage } from '@/components/settings/identity/identityAdministrationFailure';
import {
    revisionedSettingsDraftTransition,
    type RevisionedSettingsDraftOrigin,
} from '@/components/settings/identity/revisionedSettingsDraft';
import { SettingAnchor, SettingRow } from '@/components/settings/shell/SettingRow';
import { HOME_MANAGED_OIDC_SETTINGS, TEAM_MANAGED_OIDC_SETTINGS } from '@/components/settings/identity/identitySettings';
import { Item } from '@/components/ui/lists/Item';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { ItemLoadStateRows } from '@/components/ui/lists/ItemLoadStateRows';
import { Modal } from '@/modal';
import { t } from '@/text';
import { useClipboardWrite } from '@/hooks/ui/useClipboardWrite';
import { readManagedOidcSecretService } from '@/sync/ops/connectedAccounts/managedOidcBrokerAdministration';
import { useUnsavedChangesBeforeRemoveGuard } from '@/utils/navigation/useUnsavedChangesBeforeRemoveGuard';
import { promptUnsavedChangesAlert } from '@/utils/ui/promptUnsavedChangesAlert';
import { useMountedRef } from '@/hooks/ui/useMountedRef';
import { serverAccountScopeKeySuffix } from '@/sync/domains/scope/serverAccountScope';
import { homeDomainFailureFromActionFailure } from '@/sync/api/home/homeDomainActions';
import type { ActionApprovalRegistration } from '@/components/approvals/actionApprovalContinuation';

import { HomeAdministrationSection } from '../governance/HomeAdministrationSection';
import type { HomeAdministrationContext } from '../governance/homeAdministrationContext';
import { homeAdministrationIdentityProviderPath, homeAdministrationSignInProvidersPath } from '../governance/homeAdministrationRoutes';
import { useManagedIdentityProviderClient, useManagedIdentityProviders } from './useManagedIdentityProviders';
import { managedIdentityProviderFailure, type ManagedIdentityProviderActionOutput, type ManagedIdentityProviderFailure, type ManagedOidcCreate } from './managedIdentityProviderClient';
import { ManagedOidcProviderFields, managedOidcValidationMessage, type ManagedOidcProviderInputRefs } from './ManagedOidcProviderFields';
import {
    EMPTY_MANAGED_OIDC_PROVIDER_DRAFT,
    managedOidcConfigFromDraft,
    managedOidcDraftFromProvider,
    validateManagedIdentityProviderDraft,
    type ManagedOidcProviderDraft,
} from './managedOidcProviderDraft';
import { subscribeAppStateChange } from '@/utils/runtime/isRuntimeActive';
export {
    EMPTY_MANAGED_OIDC_PROVIDER_DRAFT,
    managedOidcConfigFromDraft,
    managedOidcDraftFromProvider,
    validateManagedIdentityProviderDraft,
    type ManagedOidcProviderDraft,
} from './managedOidcProviderDraft';

export type ManagedIdentityProviderSaveResult =
    | Readonly<{ kind: 'completed' }>
    | Readonly<{ kind: 'approval_pending' }>
    | Readonly<{ kind: 'failed'; code: string }>;

export type ManagedIdentityProviderSaveCallbacks = Readonly<{
    onApprovalFailed: (code: string) => void;
    /** Leaves the saved editor. Everything is stored, so the page does not ask about unsaved changes. */
    leave: (navigate: () => void) => void;
}>;

export { ManagedOidcProviderFields } from './ManagedOidcProviderFields';

export const ManagedOidcProviderEditorContent = React.memo(function ManagedOidcProviderEditorContent(props: Readonly<{
    scope: HomeAdministrationContext['scope'];
    owner: ManagedIdentityProviderOwnerV1;
    provider?: ManagedIdentityProviderV1 | null;
    loading?: boolean;
    refreshing?: boolean;
    refreshFailure?: Readonly<{ code: string; retryable: boolean }> | null;
    mutationsAvailable: boolean;
    onRefreshRequested?: () => void;
    onSaved: (provider: ManagedIdentityProviderV1, callbacks: ManagedIdentityProviderSaveCallbacks) => Promise<ManagedIdentityProviderSaveResult> | ManagedIdentityProviderSaveResult;
    onApprovalPending?: (registration: ActionApprovalRegistration) => void;
    createProvider?: ManagedOidcCreate;
    additionalDirty?: boolean;
    /** The page's own fields for who may sign in, in place of the ones under advanced settings. */
    additionalFields?: (editable: boolean, created: ManagedIdentityProviderV1 | null) => React.ReactNode;
    testIdPrefix?: string;
    saveTestId?: string;
}>) {
    const navigation = useNavigation();
    const router = useRouter();
    const settings = props.owner.kind === 'home' ? HOME_MANAGED_OIDC_SETTINGS : TEAM_MANAGED_OIDC_SETTINGS;
    const client = useManagedIdentityProviderClient(props.scope);
    const mountedRef = useMountedRef();
    const ownerTeamId = props.owner.kind === 'team' ? props.owner.teamId : null;
    const owner = React.useMemo<ManagedIdentityProviderOwnerV1>(
        () => ownerTeamId === null ? { kind: 'home' } : { kind: 'team', teamId: ownerTeamId },
        [ownerTeamId],
    );
    const initialProvider = React.useRef(props.provider ?? null).current;
    const copyFeedback = useHappierCopyFeedback();
    const writeClipboard = useClipboardWrite(props.scope);
    const copyCallbackUrl = React.useCallback(async (url: string) => {
        if (!await writeClipboard(url)) {
            await Modal.alertAsync(t('common.error'), t('items.failedToCopyToClipboard'));
            return;
        }
        copyFeedback.markCopied();
    }, [copyFeedback, writeClipboard]);
    const initialDraft = React.useRef(
        initialProvider ? managedOidcDraftFromProvider(initialProvider) : EMPTY_MANAGED_OIDC_PROVIDER_DRAFT,
    ).current;
    const [createdProvider, setCreatedProvider] = React.useState<ManagedIdentityProviderV1 | null>(null);
    const externalProviderIsNewer = Boolean(
        createdProvider
        && props.provider
        && props.provider.id === createdProvider.id
        && props.provider.revision > createdProvider.revision,
    );
    const provider = externalProviderIsNewer ? props.provider ?? null : createdProvider ?? props.provider ?? null;
    const [draft, setDraft] = React.useState<ManagedOidcProviderDraft>(initialDraft);
    const [baseline, setBaseline] = React.useState<ManagedOidcProviderDraft>(initialDraft);
    const [draftOrigin, setDraftOrigin] = React.useState<RevisionedSettingsDraftOrigin | null>(
        initialProvider ? { resourceId: initialProvider.id, revision: initialProvider.revision } : null,
    );
    const [revisionConflict, setRevisionConflict] = React.useState(false);
    const [appliedDraft, setAppliedDraft] = React.useState<ManagedOidcProviderDraft | null>(
        initialProvider ? initialDraft : null,
    );
    const [commitPending, setCommitPending] = React.useState(false);
    const [advanced, setAdvanced] = React.useState(false);
    const [saving, setSaving] = React.useState(false);
    const [testing, setTesting] = React.useState(false);
    const [tested, setTested] = React.useState(false);
    const [error, setError] = React.useState<string | ManagedIdentityProviderFailure | null>(null);
    const validationFailure = typeof error === 'string' ? null : error;
    const failureContext = ownerTeamId === null ? 'managed_provider_read' : 'team_managed_provider_read';
    const [validation, setValidation] = React.useState<ReturnType<typeof validateManagedIdentityProviderDraft>>(null);
    // React state disables the rendered controls; this ref closes the smaller
    // same-frame window before that render commits. Save and validation share
    // it because both act on the same provider revision/security revision.
    const operationInFlightRef = React.useRef<symbol | null>(null);

    React.useEffect(() => () => {
        operationInFlightRef.current = null;
    }, []);
    const displayNameInputRef = React.useRef<{ focus(): void } | null>(null);
    const issuerInputRef = React.useRef<{ focus(): void } | null>(null);
    const clientIdInputRef = React.useRef<{ focus(): void } | null>(null);
    const clientSecretInputRef = React.useRef<{ focus(): void } | null>(null);
    const scopesInputRef = React.useRef<{ focus(): void } | null>(null);
    const loginClaimInputRef = React.useRef<{ focus(): void } | null>(null);
    const emailClaimInputRef = React.useRef<{ focus(): void } | null>(null);
    const groupsClaimInputRef = React.useRef<{ focus(): void } | null>(null);
    const inputRefs = React.useMemo<ManagedOidcProviderInputRefs>(() => ({
        displayName: displayNameInputRef,
        issuer: issuerInputRef,
        clientId: clientIdInputRef,
        clientSecret: clientSecretInputRef,
        scopes: scopesInputRef,
        loginClaim: loginClaimInputRef,
        emailClaim: emailClaimInputRef,
        groupsClaim: groupsClaimInputRef,
    }), []);

    React.useEffect(() => {
        const subscription = subscribeAppStateChange((nextState) => {
            if (nextState === 'active') return;
            setDraft((current) => current.clientSecret ? { ...current, clientSecret: '' } : current);
            setBaseline((current) => current.clientSecret ? { ...current, clientSecret: '' } : current);
            setAppliedDraft((current) => current?.clientSecret ? { ...current, clientSecret: '' } : current);
        });
        return subscription;
    }, []);

    const isEdit = Boolean(provider);
    const providerDirty = JSON.stringify(draft) !== JSON.stringify(baseline);
    // A newly created provider is an incomplete two-phase Team setup until
    // `onSaved` attaches it. Keep that phase retryable after an ordinary
    // failure, while `commitPending` separately fences deferred approval from
    // replaying either mutation.
    const dirty = providerDirty || Boolean(props.additionalDirty) || Boolean(createdProvider) || commitPending;
    React.useEffect(() => {
        if (!props.provider) return;
        if (createdProvider
            && createdProvider.id === props.provider.id
            && props.provider.revision <= createdProvider.revision) return;
        const transition = revisionedSettingsDraftTransition({
            origin: draftOrigin,
            current: { resourceId: props.provider.id, revision: props.provider.revision },
            dirty: providerDirty,
        });
        if (transition === 'keep') return;
        if (transition === 'conflict') {
            setRevisionConflict(true);
            return;
        }
        const next = managedOidcDraftFromProvider(props.provider);
        setDraft(next);
        setBaseline(next);
        setAppliedDraft(next);
        setDraftOrigin({ resourceId: props.provider.id, revision: props.provider.revision });
        setTested(false);
        setRevisionConflict(false);
    }, [createdProvider, draftOrigin, props.provider, providerDirty]);
    const dirtyRef = React.useRef(dirty);
    dirtyRef.current = dirty;
    const ignoreRef = React.useRef(false);
    const requestDecision = React.useCallback(async () => await promptUnsavedChangesAlert(
        (title, message, buttons) => Modal.alert(title, message, buttons),
        {
            title: t('common.discardChanges'),
            message: t('common.unsavedChangesWarning'),
            discardText: t('common.discard'),
            saveText: t('common.save'),
            keepEditingText: t('common.keepEditing'),
        },
    ), []);

    // The outcome appears in a footer below the control that was pressed, so a
    // screen reader still focused on that control would otherwise hear nothing.
    // Announcing through the same helper keeps the two exactly in step.
    const reportError = React.useCallback((message: string) => {
        if (!mountedRef.current) return;
        setError(message);
        announceAccessibilityMessage(message);
    }, [mountedRef]);
    const reportFailure = React.useCallback(
        (code: string) => reportError(identityAdministrationFailureMessage(code)),
        [reportError],
    );
    const reportSaveApprovalFailure = React.useCallback((code: string) => {
        setCommitPending(false);
        reportFailure(code);
    }, [reportFailure]);
    const reportApprovalPending = React.useCallback(
        (registration: ActionApprovalRegistration) => {
            if (!mountedRef.current) return;
            if (props.onApprovalPending) {
                props.onApprovalPending(registration);
                setError(null);
            } else {
                reportError(t('connect.waitingForApproval'));
            }
        },
        [mountedRef, props.onApprovalPending, reportError],
    );

    const update = React.useCallback(<K extends keyof ManagedOidcProviderDraft>(key: K, value: ManagedOidcProviderDraft[K]) => {
        setDraft((current) => ({ ...current, [key]: value }));
        setError(null);
        setValidation((current) => current?.field === key ? null : current);
        setTested(false);
    }, []);

    const reloadConflictedProvider = React.useCallback(() => {
        if (!provider) return;
        const next = managedOidcDraftFromProvider(provider);
        setDraft(next);
        setBaseline(next);
        setAppliedDraft(next);
        setDraftOrigin({ resourceId: provider.id, revision: provider.revision });
        setCreatedProvider((current) => current?.id === provider.id ? provider : null);
        setRevisionConflict(false);
        setError(null);
        setValidation(null);
        setTested(false);
    }, [provider]);

    const applyValidationSuccess = React.useCallback((validated: ManagedIdentityProviderV1) => {
        if (!mountedRef.current) return;
        setCreatedProvider(createdProvider ? validated : null);
        setDraftOrigin({ resourceId: validated.id, revision: validated.revision });
        setTested(true);
    }, [createdProvider, mountedRef]);

    const reportValidationFailure = React.useCallback((failure: ManagedIdentityProviderFailure) => {
        if (!mountedRef.current) return;
        if (failure.code === 'identity_provider_revision_conflict') {
            if (failure.current?.id === provider?.id && failure.current) setCreatedProvider(failure.current);
            setRevisionConflict(true);
            announceAccessibilityMessage(t('identityAdministration.settingsChangedElsewhere'));
            return;
        }
        setError(failure);
        announceAccessibilityMessage(identityAdministrationFailureMessage(failure.code, failure.code === 'identity_provider_invalid' ? undefined : failureContext));
    }, [failureContext, mountedRef, provider?.id]);

    const testConfiguration = React.useCallback(async () => {
        if (!provider || providerDirty || revisionConflict || operationInFlightRef.current !== null) return;
        const operationIdentity = Symbol('validate-managed-identity-provider');
        operationInFlightRef.current = operationIdentity;
        setTesting(true);
        setError(null);
        setTested(false);
        try {
            const input = {
                owner,
                id: provider.id,
                expectedRevision: draftOrigin?.resourceId === provider.id ? draftOrigin.revision : provider.revision,
                expectedSecurityRevision: provider.securityRevision,
            } as const;
            const result = await client.execute('identity.providers.validate', input, {
                onApprovalSucceeded: applyValidationSuccess,
                onApprovalFailed: (code, cause) => reportValidationFailure(cause
                    ? managedIdentityProviderFailure(homeDomainFailureFromActionFailure(cause, 'identity.providers.validate'))
                    : { code, retryable: false }),
            });
            if (result.kind === 'failed') {
                reportValidationFailure(result.failure);
                return;
            }
            if (result.kind === 'approval_pending') {
                reportApprovalPending(result.approval);
                return;
            }
            applyValidationSuccess(result.value);
        } catch {
            reportError(t('identityAdministration.error'));
        } finally {
            if (operationInFlightRef.current === operationIdentity) operationInFlightRef.current = null;
            setTesting(false);
        }
    }, [applyValidationSuccess, client, draftOrigin, owner, provider, providerDirty, reportApprovalPending, reportError, reportValidationFailure, revisionConflict]);

    const leave = React.useCallback((navigate: () => void) => {
        ignoreRef.current = true;
        navigate();
    }, []);

    const finishSavedProvider = React.useCallback(async (current: ManagedIdentityProviderV1): Promise<boolean> => {
        if (!mountedRef.current) return false;
        const committedDraft = managedOidcDraftFromProvider(current);
        setCreatedProvider(current);
        setDraft(committedDraft);
        setAppliedDraft(committedDraft);
        setBaseline(committedDraft);
        setDraftOrigin({ resourceId: current.id, revision: current.revision });
        let result: ManagedIdentityProviderSaveResult;
        try {
            result = await props.onSaved(current, { onApprovalFailed: reportSaveApprovalFailure, leave });
        } catch {
            setCommitPending(false);
            reportError(t('identityAdministration.error'));
            return false;
        }
        if (result.kind === 'approval_pending') {
            setCommitPending(true);
            return false;
        }
        if (result.kind === 'failed') {
            setCommitPending(false);
            reportFailure(result.code);
            return false;
        }
        setRevisionConflict(false);
        setCommitPending(false);
        setCreatedProvider(null);
        return true;
    }, [leave, mountedRef, props.onSaved, reportError, reportFailure, reportSaveApprovalFailure]);

    const replacementSecret = draft.clientSecret === appliedDraft?.clientSecret ? '' : draft.clientSecret;
    const replaceProviderSecret = React.useCallback(async (current: ManagedIdentityProviderV1, expectedRevision: number): Promise<boolean> => {
        const secret = await client.execute('identity.providers.secret.replace', {
            owner, id: current.id, expectedRevision, clientSecret: replacementSecret,
        }, {
            currentProvider: current.kind === 'oidc' ? current : undefined,
            onApprovalSucceeded: async (savedProvider) => {
                await finishSavedProvider(savedProvider);
            },
            onApprovalFailed: reportSaveApprovalFailure,
        });
        if (secret.kind === 'failed') {
            setCommitPending(false);
            if (secret.failure.code === 'identity_provider_revision_conflict') {
                setRevisionConflict(true);
                props.onRefreshRequested?.();
            }
            reportFailure(secret.failure.code);
            return false;
        }
        if (secret.kind === 'approval_pending') {
            setCommitPending(true);
            reportApprovalPending(secret.approval);
            return false;
        }
        return await finishSavedProvider(secret.value);
    }, [client, finishSavedProvider, owner, props.onRefreshRequested, replacementSecret, reportApprovalPending, reportFailure, reportSaveApprovalFailure]);

    const continueAfterProviderUpdate = React.useCallback(async (updated: ManagedIdentityProviderV1): Promise<boolean> => {
        if (!mountedRef.current) return false;
        if (!replacementSecret) return await finishSavedProvider(updated);

        // A retry starts from the committed configuration and keeps the unsaved secret.
        const committedDraft = managedOidcDraftFromProvider(updated);
        setCreatedProvider(updated);
        setDraftOrigin({ resourceId: updated.id, revision: updated.revision });
        setDraft({ ...committedDraft, clientSecret: replacementSecret });
        setBaseline(committedDraft);
        setAppliedDraft(committedDraft);
        return await replaceProviderSecret(updated, updated.revision);
    }, [finishSavedProvider, mountedRef, replaceProviderSecret, replacementSecret]);

    const save = React.useCallback(async () => {
        if (operationInFlightRef.current !== null || commitPending) return false;
        const nextValidation = validateManagedIdentityProviderDraft(draft, !provider);
        setValidation(nextValidation);
        if (nextValidation) {
            reportError(managedOidcValidationMessage(nextValidation));
            if (nextValidation.field === 'scopes' || nextValidation.field === 'loginClaim'
                || nextValidation.field === 'emailClaim' || nextValidation.field === 'groupsClaim') setAdvanced(true);
            const focusInvalidField = () => inputRefs[nextValidation.field]?.current?.focus();
            if (typeof globalThis.requestAnimationFrame === 'function') {
                globalThis.requestAnimationFrame(focusInvalidField);
            } else {
                setTimeout(focusInvalidField, 0);
            }
            return false;
        }
        const operationIdentity = Symbol('save-managed-identity-provider');
        operationInFlightRef.current = operationIdentity;
        setSaving(true);
        setError(null);
        try {
            if (!provider) {
                const createInput = {
                    owner,
                    displayName: draft.displayName.trim(),
                    config: managedOidcConfigFromDraft(draft),
                    clientSecret: draft.clientSecret,
                } as const;
                const createProvider: ManagedOidcCreate = props.createProvider
                    ?? ((providerClient, input, options) => providerClient.execute('identity.providers.create', input, options));
                const created = await createProvider(client, createInput, {
                    onApprovalSucceeded: async (savedProvider) => {
                        await finishSavedProvider(savedProvider);
                    },
                    onApprovalFailed: reportSaveApprovalFailure,
                });
                if (created.kind === 'failed') {
                    reportFailure(created.failure.code);
                    return false;
                }
                if (created.kind === 'approval_pending') {
                    setCommitPending(true);
                    reportApprovalPending(created.approval);
                    return false;
                }
                return await finishSavedProvider(created.value);
            }
            const expectedRevision = draftOrigin?.resourceId === provider.id ? draftOrigin.revision : provider.revision;
            if (JSON.stringify({ ...draft, clientSecret: '' }) !== JSON.stringify(appliedDraft && { ...appliedDraft, clientSecret: '' })) {
                const config = managedOidcConfigFromDraft(draft, provider);
                const reEnterSecret = replacementSecret && provider.kind === 'oidc' && provider.brokerCredential
                    && !sameOidcBrokerSignInBinding(provider.config, config);
                const updateInput = {
                    owner,
                    id: provider.id,
                    expectedRevision,
                    displayName: draft.displayName.trim(),
                    config,
                    ...(reEnterSecret ? { clientSecret: replacementSecret } : {}),
                } as const;
                const completeUpdate = async (savedProvider: ManagedIdentityProviderActionOutput<typeof MANAGED_IDENTITY_PROVIDER_UPDATE_ACTION_ID_V1>) => {
                    if (!reEnterSecret) return await continueAfterProviderUpdate(savedProvider);
                    if (!mountedRef.current) return false;
                    if (savedProvider.previousCredentialWithdrawal === 'unconfirmed') {
                        Modal.alert(t('common.warning'), t('identityAdministration.oidcPreviousCredentialWithdrawalUnconfirmed'));
                    }
                    return await finishSavedProvider(savedProvider);
                };
                const updated = await client.execute(MANAGED_IDENTITY_PROVIDER_UPDATE_ACTION_ID_V1, updateInput, {
                    currentProvider: provider.kind === 'oidc' ? provider : undefined,
                    onApprovalSucceeded: async (savedProvider) => {
                        await completeUpdate(savedProvider);
                    },
                    onApprovalFailed: reportSaveApprovalFailure,
                });
                if (updated.kind === 'failed') {
                    if (updated.failure.code === 'identity_provider_revision_conflict') {
                        setRevisionConflict(true);
                        props.onRefreshRequested?.();
                    }
                    reportFailure(updated.failure.code);
                    return false;
                }
                if (updated.kind === 'approval_pending') {
                    setCommitPending(true);
                    reportApprovalPending(updated.approval);
                    return false;
                }
                return await completeUpdate(updated.value);
            }
            if (replacementSecret) return await replaceProviderSecret(provider, expectedRevision);
            return await finishSavedProvider(provider);
        } catch {
            if (provider) {
                setCreatedProvider(provider);
                setCommitPending(true);
            }
            reportError(t('identityAdministration.error'));
            return false;
        } finally {
            if (operationInFlightRef.current === operationIdentity) operationInFlightRef.current = null;
            setSaving(false);
        }
    }, [appliedDraft, client, commitPending, continueAfterProviderUpdate, draft, draftOrigin, finishSavedProvider, mountedRef, owner, props.createProvider, props.onRefreshRequested, provider, replaceProviderSecret, replacementSecret, reportApprovalPending, reportError, reportFailure, reportSaveApprovalFailure]);

    useUnsavedChangesBeforeRemoveGuard({
        ignoreRef,
        isDirty: dirty,
        isDirtyRef: dirtyRef,
        requestDecision,
        onSave: save,
        continueOnSave: false,
        onContinue: (action) => { if (action) (navigation as { dispatch?: (value: unknown) => void }).dispatch?.(action); },
        tag: 'ManagedIdentityProviderEditorScreen.beforeRemove',
    });

    if (props.loading) {
        return <ItemGroup><SurfaceStateCard kind="loading" size="line" title={t('common.loading')} /></ItemGroup>;
    }
    const savedInService = provider?.kind === 'oidc' && Boolean(provider.brokerCredential);
    const secretService = !provider || savedInService ? readManagedOidcSecretService(props.scope, owner, draft.issuer) : undefined;
    if (!provider && secretService === null) {
        return <ItemGroup><SurfaceStateCard
            testID={`${props.testIdPrefix ?? 'identity-provider'}-secret-service-missing`}
            kind="warning"
            size="line"
            title={t('identityAdministration.oidcSecretServiceMissing')}
            reason={t('identityAdministration.oidcSecretServiceMissingHint')}
        /></ItemGroup>;
    }
    const secretInService = savedInService || Boolean(secretService);
    const callbackUrl = secretService ? secretService.callbackUrl : provider?.callbackUrl ?? null;
    const validationSignIn = validationFailure?.code === 'team_authentication_required' && ownerTeamId !== null
        ? presentTeamSignInRequired({
            code: validationFailure.code,
            serverId: props.scope.serverId,
            teamId: ownerTeamId,
            accepted: [],
            navigate: (href) => router.push(href),
        }) : null;
    const validationMessage = validationFailure
        ? validationSignIn?.message ?? identityAdministrationFailureMessage(validationFailure.code, validationFailure.code === 'identity_provider_invalid' ? undefined : failureContext)
        : typeof error === 'string' ? error : null;
    const validationRecovery = validationSignIn ? (
        <Item testID="identity-provider-validation-sign-in" title={validationSignIn.action.label} onPress={validationSignIn.action.onPress} showChevron={false} />
    ) : validationFailure?.retryable ? (
        <Item testID="identity-provider-validation-retry" title={t('common.retry')} disabled={saving || providerDirty || !props.mutationsAvailable} onPress={() => void testConfiguration()} showChevron={false} />
    ) : validationFailure?.code === 'identity_provider_not_found' ? (
        <Item
            testID="identity-provider-validation-sign-in-settings"
            title={t(ownerTeamId === null ? 'homeGovernance.signInProviders.title' : 'teams.tabs.authentication')}
            onPress={() => router.push(ownerTeamId === null
                ? homeAdministrationSignInProvidersPath(props.scope.serverId)
                : teamAuthenticationPath({ serverId: props.scope.serverId, teamId: ownerTeamId }))}
            showChevron={false}
        />
    ) : null;
    const refreshRetryable = props.refreshFailure?.retryable;
    // A finished save replaces the draft, so nothing can be typed that it would drop.
    const fieldsEditable = props.mutationsAvailable && !saving && !commitPending;
    return (
        <>
            {props.refreshFailure ? <AttentionBanner
                testID={`${props.testIdPrefix ?? 'identity-provider'}-refresh-failed`}
                title={t('identityAdministration.refreshFailed')}
                description={refreshRetryable
                    ? t('identityAdministration.refreshFailedHint')
                    : identityAdministrationFailureMessage(props.refreshFailure.code, props.owner.kind === 'home' ? 'managed_provider_read' : 'team_managed_provider_read')}
                announce="alert"
                action={props.onRefreshRequested && refreshRetryable ? { label: t('common.retry'), onPress: props.onRefreshRequested, testID: `${props.testIdPrefix ?? 'identity-provider'}-refresh-retry`, loading: props.refreshing, disabled: props.refreshing } : null}
            /> : null}
            <ManagedOidcProviderFields ownerKind={props.owner.kind} draft={draft} isEdit={isEdit} secretInService={secretInService} rulesOnPage={Boolean(props.additionalFields)} advanced={advanced} editable={fieldsEditable} onAdvancedChange={setAdvanced} onChange={update} inputRefs={inputRefs} validation={validation} testIdPrefix={props.testIdPrefix} />
            {callbackUrl || secretService ? (
                <ItemGroup description={t('identityAdministration.callbackUrlHint')}>
                    <SettingRow
                        setting={settings.settings.callbackUrl}
                        testID={`${props.testIdPrefix ?? 'identity-provider'}-callback-url`}
                        subtitle={callbackUrl ?? t('identityAdministration.oidcCallbackAfterIssuer')}
                        rightElement={<CopiedPill visible={copyFeedback.isCopied()} testID={`${props.testIdPrefix ?? 'identity-provider'}-callback-url-copied`} />}
                        onPress={callbackUrl ? () => void copyCallbackUrl(callbackUrl) : undefined}
                        showChevron={false}
                    />
                </ItemGroup>
            ) : null}
            {props.additionalFields?.(fieldsEditable, createdProvider)}
            {revisionConflict && provider ? <ItemGroup description={t('identityAdministration.settingsChangedElsewhere')}>{draftOrigin?.resourceId !== provider.id || provider.revision > draftOrigin.revision ? <Item testID="identity-provider-reload-conflict" title={t('common.refresh')} onPress={reloadConflictedProvider} showChevron={false} /> : props.onRefreshRequested ? <Item testID="identity-provider-refresh-conflict" title={t('common.refresh')} onPress={props.onRefreshRequested} showChevron={false} /> : null}</ItemGroup> : null}
            <ItemGroup description={validationMessage ?? undefined}>
                {validationRecovery}
                {provider && !(validationFailure?.retryable || validationSignIn)
                    ? <SettingAnchor setting={settings.settings.validate}><Item testID={`${props.testIdPrefix ?? 'identity-provider'}-test`} title={testing ? t('identityAdministration.validating') : t('identityAdministration.validate')} detail={tested ? t('identityAdministration.validated') : undefined} loading={testing} disabled={Boolean(validationFailure) || saving || testing || providerDirty || revisionConflict || !props.mutationsAvailable} onPress={() => void testConfiguration()} showChevron={false} /></SettingAnchor>
                    : null}
                <SettingAnchor setting={settings.settings.save}><Item testID={props.saveTestId ?? `${props.testIdPrefix ?? 'identity-provider'}-save`} title={saving ? t('identityAdministration.saving') : t('identityAdministration.save')} loading={saving} disabled={saving || commitPending || revisionConflict || !dirty || !props.mutationsAvailable} onPress={() => save()} showChevron={false} /></SettingAnchor>
            </ItemGroup>
        </>
    );
});

const HomeManagedOidcProviderEditorAdapter = React.memo(function HomeManagedOidcProviderEditorAdapter(props: Readonly<{
    context: HomeAdministrationContext;
    providerId?: string;
}>) {
    const router = useRouter();
    const onSaved = React.useCallback((saved: ManagedIdentityProviderV1, callbacks: ManagedIdentityProviderSaveCallbacks) => {
        callbacks.leave(() => router.replace(homeAdministrationIdentityProviderPath(props.context.scope.serverId, saved.id)));
        return { kind: 'completed' } as const;
    }, [props.context.scope.serverId, router]);
    return props.providerId
        ? <HomeManagedOidcProviderEdit context={props.context} providerId={props.providerId} onSaved={onSaved} />
        : <ManagedOidcProviderEditorContent
            scope={props.context.scope}
            owner={{ kind: 'home' }}
            provider={null}
            mutationsAvailable={props.context.mutationsAvailable}
            onApprovalPending={props.context.requestApproval}
            onSaved={onSaved}
        />;
});

function HomeManagedOidcProviderEdit(props: Readonly<{
    context: HomeAdministrationContext;
    providerId: string;
    onSaved: React.ComponentProps<typeof ManagedOidcProviderEditorContent>['onSaved'];
}>) {
    const providers = useManagedIdentityProviders(props.context.scope, { kind: 'home' }, props.context.requestApproval, props.providerId);
    const provider = providers.state.kind === 'ready'
        ? providers.state.items.find((item) => item.id === props.providerId && item.kind === 'oidc') ?? null
        : null;
    if (providers.state.kind === 'unavailable') {
        // The People page's failed-read row: a read that failed says what could not be read.
        return (
            <ItemGroup>
                <ItemLoadStateRows
                    testID="identity-provider-editor"
                    state={{
                        kind: 'failed',
                        reason: providers.state.failure.retryable
                            ? t('identityAdministration.companySignInReadFailed')
                            : identityAdministrationFailureMessage(providers.state.failure.code, 'managed_provider_read'),
                        onRetry: providers.state.failure.retryable ? providers.refresh : undefined,
                        homeServerIds: providers.state.failure.retryable ? [props.context.scope.serverId] : undefined,
                    }}
                />
            </ItemGroup>
        );
    }
    if (providers.state.kind === 'ready' && !provider) {
        return <ItemGroup><Item testID="identity-provider-missing" title={t('identityAdministration.errorMissing')} mode="info" showChevron={false} /></ItemGroup>;
    }
    return <ManagedOidcProviderEditorContent
        scope={props.context.scope}
        owner={{ kind: 'home' }}
        provider={provider}
        loading={providers.state.kind === 'loading'}
        refreshing={providers.state.kind === 'ready' && providers.state.refreshing}
        refreshFailure={providers.state.kind === 'ready' ? providers.state.failure : null}
        mutationsAvailable={props.context.mutationsAvailable}
        onApprovalPending={props.context.requestApproval}
        onRefreshRequested={providers.refresh}
        onSaved={props.onSaved}
    />;
}

export const ManagedIdentityProviderEditorScreen = React.memo(function ManagedIdentityProviderEditorScreen(props: Readonly<{
    serverId: string;
    providerId?: string;
}>) {
    return (
        <HomeAdministrationSection serverId={props.serverId} title={t(props.providerId ? 'identityAdministration.editTitle' : 'identityAdministration.createTitle')} description={t('homeGovernance.pages.identityProviderEditor')}>
            {(context) => context.projection.capabilities.manageAuthentication
                ? <HomeManagedOidcProviderEditorAdapter
                    key={`${serverAccountScopeKeySuffix(context.scope)}:${props.providerId ?? 'create'}`}
                    context={context}
                    providerId={props.providerId}
                />
                : <ItemGroup><Item title={t('homeGovernance.forbiddenTitle')} showChevron={false} /></ItemGroup>}
        </HomeAdministrationSection>
    );
});

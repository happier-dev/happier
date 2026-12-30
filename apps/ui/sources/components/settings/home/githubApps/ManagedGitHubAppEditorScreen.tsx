import * as React from 'react';
import { Platform } from 'react-native';
import { useUnistyles } from 'react-native-unistyles';
import { useNavigation, useRouter } from '@/components/appShell/workspace/destinationRoute';
import type {
    ManagedGitHubAppCreateOutputV1,
    ManagedGitHubAppManifestSetupStartOutputV1,
    ManagedGitHubAppRegistrationV1,
    ManagedGitHubAppUpdateOutputV1,
} from '@happier-dev/protocol/identity/githubApps';

import { announceAccessibilityMessage } from '@/components/ui/accessibility/announceAccessibilityMessage';
import {
    revisionedSettingsDraftTransition,
    type RevisionedSettingsDraftOrigin,
} from '@/components/settings/identity/revisionedSettingsDraft';
import { CopiedPill } from '@/components/ui/copy/CopiedPill';
import { useHappierCopyFeedback } from '@happier-dev/plugin-ui/presentation';
import { useClipboardWrite } from '@/hooks/ui/useClipboardWrite';
import { FieldTextInput } from '@/components/ui/forms/FieldTextInput';
import { SettingAnchor, SettingRow, SettingSection } from "@/components/settings/shell/SettingRow";
import { HOME_GITHUB_APP_EDITOR_SETTINGS, TEAM_GITHUB_APP_EDITOR_SETTINGS } from "@/components/settings/identity/identitySettings";
import { Icon } from '@/components/ui/icons/Icon';
import { Item } from '@/components/ui/lists/Item';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { ItemLoadStateRows } from '@/components/ui/lists/ItemLoadStateRows';
import { Modal } from '@/modal';
import { t } from '@/text';
import { useUnsavedChangesBeforeRemoveGuard } from '@/utils/navigation/useUnsavedChangesBeforeRemoveGuard';
import { promptUnsavedChangesAlert } from '@/utils/ui/promptUnsavedChangesAlert';
import { normalizeExternalHttpUrl, openExternalUrl } from '@/utils/url/openExternalUrl';
import { isDesktopHost } from '@/utils/platform/desktopHost';
import { openExternalAuthenticationUrl } from '@/auth/flows/openExternalAuthenticationUrl';
import { serverAccountScopeKeySuffix } from '@/sync/domains/scope/serverAccountScope';
import { readGitHubAppBrokerCallbackUrl, startGitHubAppBrokerManifest, type GitHubAppBrokerManifestAttempt } from '@/sync/ops/github/githubBrokerAdministration';
import type { ActionApprovalRegistration } from '@/components/approvals/actionApprovalContinuation';

import { HomeAdministrationSection } from '../governance/HomeAdministrationSection';
import type { HomeAdministrationContext } from '../governance/homeAdministrationContext';
import { useManagedGitHubApps, useManagedGitHubAppsClient } from './useManagedGitHubApps';
import { readGitHubAppBrokerFailure } from './managedGitHubAppsClient';
import { GitHubAppSetupReturnRows } from './GitHubAppSetupReturnRows';
import type { ManagedGitHubAppSurface } from './managedGitHubAppSurface';
import {
    GITHUB_APP_FIELDS_REQUIRED,
    GITHUB_MANIFEST_FIELDS_REQUIRED,
    ManagedGitHubAppFailureRecovery,
    managedGitHubAppFailureMessage,
} from './ManagedGitHubAppFailure';
import { homeManagedGitHubAppSurface } from './ManagedGitHubAppsSection';
import {
    consumePendingGitHubAppManifestSetup,
    recordPendingGitHubAppManifestSetup,
    type PendingGitHubAppManifestSetup,
} from './githubAppOAuthReturn';
import { subscribeAppStateChange } from '@/utils/runtime/isRuntimeActive';

type Draft = Readonly<{
    githubHost: string;
    githubAppId: string;
    githubClientId: string;
    githubAppSlug: string;
    githubOwnerLogin: string;
    clientSecret: string;
    privateKey: string;
    webhookSecret: string;
}>;

const EMPTY_DRAFT: Draft = Object.freeze({
    githubHost: 'https://github.com', githubAppId: '', githubClientId: '', githubAppSlug: '',
    githubOwnerLogin: '', clientSecret: '', privateKey: '', webhookSecret: '',
});

function hasUnsubmittedManifestChanges(current: string | null, submitted: string | null): boolean {
    return current !== null && current !== submitted;
}

/** The secrets this App already has and the person left empty: its keys can only be replaced together. */
function missingKeyNames(registration: ManagedGitHubAppRegistrationV1, draft: Draft): string[] {
    const { clientSecretConfigured, webhookSecretConfigured } = registration.secretHealth;
    return [
        clientSecretConfigured && !draft.clientSecret ? t('identityAdministration.clientSecret') : null,
        draft.privateKey ? null : t('identityAdministration.githubPrivateKey'),
        webhookSecretConfigured && !draft.webhookSecret ? t('identityAdministration.githubWebhookSecret') : null,
    ].filter(name => name !== null);
}

function draftFromRegistration(registration: ManagedGitHubAppRegistrationV1): Draft {
    return {
        githubHost: registration.githubHost,
        githubAppId: registration.githubAppId,
        githubClientId: registration.githubClientId,
        githubAppSlug: registration.githubAppSlug ?? '',
        githubOwnerLogin: registration.githubOwnerLogin ?? '',
        clientSecret: '', privateKey: '', webhookSecret: '',
    };
}

export function validateManagedGitHubAppDraft(draft: Draft, isCreate: boolean): 'required' | null {
    let hostIsHttps = false;
    try { hostIsHttps = new URL(draft.githubHost.trim()).protocol === 'https:'; } catch { hostIsHttps = false; }
    if (!hostIsHttps || !/^[1-9][0-9]*$/u.test(draft.githubAppId.trim()) || !draft.githubClientId.trim()) return 'required';
    if (isCreate && !draft.privateKey) return 'required';
    return null;
}

/**
 * Registering or editing one GitHub App, for whichever owner the enclosing
 * settings tree administers.
 *
 * Both setup routes live here on purpose: manifest-assisted registration is the
 * short path on github.com, and the manual fields are the only way to adopt an
 * enterprise-owned App or a GitHub Enterprise Server host. Splitting them would
 * give one concept two forms to keep in step.
 */
export const ManagedGitHubAppEditorContent = React.memo(function ManagedGitHubAppEditorContent(props: Readonly<{
    surface: ManagedGitHubAppSurface;
    manifestReturn: PendingGitHubAppManifestSetup;
    registrationId?: string;
}>) {
    const router = useRouter();
    const navigation = useNavigation();
    const { theme } = useUnistyles();
    const { owner, scope } = props.surface;
    const settings = owner.kind === "home" ? HOME_GITHUB_APP_EDITOR_SETTINGS : TEAM_GITHUB_APP_EDITOR_SETTINGS;
    const client = useManagedGitHubAppsClient(scope);
    const apps = useManagedGitHubApps(scope, owner, props.registrationId);
    const refreshApps = apps.refresh;
    const registration = props.registrationId && apps.state.kind === 'ready'
        ? apps.state.registrations.find((item) => item.id === props.registrationId) ?? null
        : null;
    const [draft, setDraft] = React.useState<Draft>(EMPTY_DRAFT);
    const [baseline, setBaseline] = React.useState<Draft>(EMPTY_DRAFT);
    const [draftOrigin, setDraftOrigin] = React.useState<RevisionedSettingsDraftOrigin | null>(null);
    const [revisionConflict, setRevisionConflict] = React.useState(false);
    const [saving, setSaving] = React.useState(false);
    const [error, setError] = React.useState<string | null>(null);
    const [approvalNotice, setApprovalNotice] = React.useState<string | null>(null);
    const [manifestAppName, setManifestAppName] = React.useState('');
    const [manifestOrganization, setManifestOrganization] = React.useState('');
    const [manifestForOrganization, setManifestForOrganization] = React.useState(false);
    const [brokerAttempt, setBrokerAttempt] = React.useState<GitHubAppBrokerManifestAttempt | null>(null);
    React.useEffect(() => () => brokerAttempt?.close(), [brokerAttempt]);
    // An App whose keys go to the private credential service returns there, and GitHub needs that address before the first save.
    const brokerCallbackUrl = React.useMemo(() => readGitHubAppBrokerCallbackUrl(scope, draft.githubHost), [draft.githubHost, scope]);
    const brokered = brokerCallbackUrl !== undefined;
    const draftDirty = JSON.stringify(draft) !== JSON.stringify(baseline);
    const manifestKey = manifestAppName.length > 0 || manifestOrganization.length > 0 || manifestForOrganization
        ? JSON.stringify([manifestAppName, manifestOrganization, manifestForOrganization])
        : null;
    const [submittedManifestKey, setSubmittedManifestKey] = React.useState<string | null>(null);
    const latestDraft = React.useRef({ draftDirty, manifestKey, submittedManifestKey });
    latestDraft.current = { draftDirty, manifestKey, submittedManifestKey };
    const manifestDirty = hasUnsubmittedManifestChanges(manifestKey, submittedManifestKey);
    const dirty = draftDirty || manifestDirty;
    // The two setup paths mutate the same registration owner. State supplies
    // presentation, while this ref prevents a second dispatch in the same
    // event frame before `saving` has rendered.
    const operationInFlightRef = React.useRef<symbol | null>(null);
    const dirtyRef = React.useRef(dirty);
    dirtyRef.current = dirty;
    const ignoreRef = React.useRef(false);
    React.useEffect(() => () => {
        operationInFlightRef.current = null;
    }, []);
    const reportApprovalPending = React.useCallback((approval: ActionApprovalRegistration) => {
        props.surface.onApprovalPending?.(approval);
        const message = t('connect.waitingForApproval');
        setError(null);
        setApprovalNotice(message);
        announceAccessibilityMessage(message);
    }, [props.surface.onApprovalPending]);
    const reportApprovalFailure = React.useCallback((code: string) => {
        setApprovalNotice(null);
        setError(code);
    }, []);
    const finishSave = React.useCallback((result: ManagedGitHubAppCreateOutputV1 | ManagedGitHubAppUpdateOutputV1) => {
        ignoreRef.current = true;
        router.replace(props.surface.routes.detail(result.registration.id));
    }, [props.surface.routes, router]);
    const adoptRegistration = React.useCallback(() => {
        if (!registration) return;
        const next = draftFromRegistration(registration);
        setDraft(next);
        setBaseline(next);
        setDraftOrigin({ resourceId: registration.id, revision: registration.revision });
        setRevisionConflict(false);
        setError(null);
    }, [registration]);
    React.useEffect(() => {
        if (!registration) return;
        const transition = revisionedSettingsDraftTransition({
            origin: draftOrigin,
            current: { resourceId: registration.id, revision: registration.revision },
            dirty: draftDirty,
        });
        if (transition === 'keep') return;
        if (transition === 'conflict') {
            setRevisionConflict(true);
            return;
        }
        adoptRegistration();
    }, [adoptRegistration, draftDirty, draftOrigin, registration]);
    React.useEffect(() => {
        const subscription = subscribeAppStateChange((nextState) => {
            if (nextState === 'active') return;
            setDraft((current) => current.clientSecret || current.privateKey || current.webhookSecret
                ? { ...current, clientSecret: '', privateKey: '', webhookSecret: '' }
                : current);
        });
        return subscription;
    }, []);
    const update = React.useCallback(<K extends keyof Draft>(key: K, value: Draft[K]) => {
        setDraft((current) => ({ ...current, [key]: value }));
        setError(null);
        setApprovalNotice(null);
    }, []);
    const save = React.useCallback(async (): Promise<boolean> => {
        if (operationInFlightRef.current !== null || revisionConflict || !props.surface.mutationsAvailable) return false;
        if (validateManagedGitHubAppDraft(draft, !props.registrationId)) {
            setError(GITHUB_APP_FIELDS_REQUIRED);
            return false;
        }
        const operationIdentity = Symbol('save-managed-github-app');
        operationInFlightRef.current = operationIdentity;
        setSaving(true);
        setError(null);
        setApprovalNotice(null);
        try {
            if (!registration) {
                const result = await client.execute('identity.githubApps.create', {
                    owner,
                    githubHost: draft.githubHost.trim(),
                    githubAppId: draft.githubAppId.trim(),
                    githubClientId: draft.githubClientId.trim(),
                    githubAppSlug: draft.githubAppSlug.trim() || null,
                    githubOwnerLogin: draft.githubOwnerLogin.trim() || null,
                    secrets: {
                        privateKey: draft.privateKey,
                        ...(draft.clientSecret ? { clientSecret: draft.clientSecret } : {}),
                        ...(draft.webhookSecret ? { webhookSecret: draft.webhookSecret } : {}),
                    },
                }, {
                    onApprovalSucceeded: finishSave,
                    onApprovalFailed: reportApprovalFailure,
                });
                if (result.kind === 'failed') { setError(result.failure.code); return false; }
                if (result.kind === 'approval_pending') { reportApprovalPending(result.approval); return false; }
                finishSave(result.value);
                return true;
            }
            const secrets = {
                ...(draft.clientSecret ? { clientSecret: draft.clientSecret } : {}),
                ...(draft.privateKey ? { privateKey: draft.privateKey } : {}),
                ...(draft.webhookSecret ? { webhookSecret: draft.webhookSecret } : {}),
            };
            const result = await client.execute('identity.githubApps.update', {
                owner, registrationId: registration.id,
                expectedRevision: draftOrigin?.resourceId === registration.id
                    ? draftOrigin.revision
                    : registration.revision,
                patch: {
                    githubClientId: draft.githubClientId.trim(),
                    githubAppSlug: draft.githubAppSlug.trim() || null,
                    githubOwnerLogin: draft.githubOwnerLogin.trim() || null,
                    ...(Object.keys(secrets).length > 0 ? { secrets } : {}),
                },
            }, {
                shownApp: { githubHost: draft.githubHost.trim(), githubAppId: draft.githubAppId.trim() },
                onApprovalSucceeded: finishSave,
                onApprovalFailed: reportApprovalFailure,
            });
            if (result.kind === 'failed') {
                setError(result.failure.code);
                if (result.failure.code === 'github_app_revision_conflict') {
                    setRevisionConflict(true);
                    void refreshApps();
                }
                return false;
            }
            if (result.kind === 'approval_pending') { reportApprovalPending(result.approval); return false; }
            finishSave(result.value);
            return true;
        } catch {
            setError(t('identityAdministration.error'));
            return false;
        } finally {
            if (operationInFlightRef.current === operationIdentity) operationInFlightRef.current = null;
            setSaving(false);
        }
    }, [client, draft, draftOrigin, finishSave, owner, props.registrationId, props.surface.mutationsAvailable, refreshApps, registration, reportApprovalFailure, reportApprovalPending, revisionConflict]);

    const finishManifestSetup = React.useCallback(async (
        result: ManagedGitHubAppManifestSetupStartOutputV1,
        submittedKey: string | null,
    ): Promise<boolean> => {
        recordPendingGitHubAppManifestSetup(props.manifestReturn);
        if (Platform.OS === 'web' && !isDesktopHost()) {
            const url = normalizeExternalHttpUrl(result.authorizeUrl);
            if (url) {
                const updateGuard = (accepted: string | null) => {
                    const current = latestDraft.current;
                    dirtyRef.current = current.draftDirty || hasUnsubmittedManifestChanges(current.manifestKey, accepted);
                };
                // The browser may ask about leaving during assign. Only the submitted fields are handled.
                updateGuard(submittedKey);
                try {
                    await openExternalAuthenticationUrl(url);
                    setSubmittedManifestKey(submittedKey);
                    return true;
                } catch {
                    updateGuard(latestDraft.current.submittedManifestKey);
                }
            }
        } else if (await openExternalUrl(result.authorizeUrl)) {
            setManifestAppName('');
            setManifestOrganization('');
            setManifestForOrganization(false);
            return true;
        }
        consumePendingGitHubAppManifestSetup();
        setError('github_manifest_setup_open_failed');
        return false;
    }, [props.manifestReturn]);

    const startManifestSetup = React.useCallback(async (): Promise<boolean> => {
        if (operationInFlightRef.current !== null || !props.surface.mutationsAvailable) return false;
        if (!manifestAppName.trim() || (manifestForOrganization && !manifestOrganization.trim())) {
            setError(GITHUB_MANIFEST_FIELDS_REQUIRED); return false;
        }
        const operationIdentity = Symbol('start-managed-github-app-manifest');
        operationInFlightRef.current = operationIdentity;
        setSaving(true); setError(null);
        setApprovalNotice(null);
        const setup = {
            owner, appName: manifestAppName.trim(),
            githubOwner: manifestForOrganization
                ? { kind: 'organization' as const, login: manifestOrganization.trim() }
                : { kind: 'account' as const },
        };
        try {
            let attempt: GitHubAppBrokerManifestAttempt | null = null;
            try {
                if (brokered) attempt = await startGitHubAppBrokerManifest({ scope, ...setup });
            } catch (error) {
                setError(readGitHubAppBrokerFailure(error).code);
                return false;
            }
            if (attempt) {
                if (operationInFlightRef.current !== operationIdentity) { attempt.close(); return false; }
                setBrokerAttempt(attempt);
                if (await openExternalUrl(attempt.startUrl)) return true;
                setError('github_manifest_setup_open_failed');
                return false;
            }
            const result = await client.execute('identity.githubApps.manifestSetup.start', setup, {
                onApprovalSucceeded: async (value) => { await finishManifestSetup(value, manifestKey); },
                onApprovalFailed: reportApprovalFailure,
            });
            if (result.kind === 'failed') { setError(result.failure.code); return false; }
            if (result.kind === 'approval_pending') { reportApprovalPending(result.approval); return false; }
            return await finishManifestSetup(result.value, manifestKey);
        } catch {
            setError(t('identityAdministration.error'));
            return false;
        } finally {
            if (operationInFlightRef.current === operationIdentity) operationInFlightRef.current = null;
            setSaving(false);
        }
    }, [brokered, client, finishManifestSetup, manifestAppName, manifestForOrganization, manifestKey, manifestOrganization, owner, props.surface.mutationsAvailable, reportApprovalFailure, reportApprovalPending, scope]);

    const finishBrokerSetup = React.useCallback(async (returnedUrl: string) => {
        if (!brokerAttempt || operationInFlightRef.current !== null) return;
        const operationIdentity = Symbol('finish-managed-github-app-manifest');
        operationInFlightRef.current = operationIdentity;
        setSaving(true); setError(null);
        try {
            const result = await client.execute('identity.githubApps.create', await brokerAttempt.complete(returnedUrl), {
                onApprovalSucceeded: finishSave,
                onApprovalFailed: reportApprovalFailure,
            });
            if (result.kind === 'failed') setError(result.failure.code);
            else if (result.kind === 'approval_pending') reportApprovalPending(result.approval);
            else finishSave(result.value);
        } catch (error) {
            setError(readGitHubAppBrokerFailure(error).code);
        } finally {
            if (operationInFlightRef.current === operationIdentity) operationInFlightRef.current = null;
            setBrokerAttempt(null);
            setSaving(false);
        }
    }, [brokerAttempt, client, finishSave, reportApprovalFailure, reportApprovalPending]);
    const reportOpenFailed = React.useCallback(() => setError('github_manifest_setup_open_failed'), []);

    const copyFeedback = useHappierCopyFeedback();
    const writeClipboard = useClipboardWrite(props.surface.scope);
    const copyCallbackUrl = React.useCallback(async (url: string) => {
        if (!await writeClipboard(url)) {
            await Modal.alertAsync(t('common.error'), t('items.failedToCopyToClipboard'));
            return;
        }
        copyFeedback.markCopied();
    }, [copyFeedback, writeClipboard]);

    const saveBeforeLeave = React.useCallback(
        async () => manifestDirty && !draftDirty ? await startManifestSetup() : await save(),
        [draftDirty, manifestDirty, save, startManifestSetup],
    );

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
    useUnsavedChangesBeforeRemoveGuard({
        ignoreRef,
        isDirty: dirty,
        isDirtyRef: dirtyRef,
        requestDecision,
        onSave: saveBeforeLeave,
        continueOnSave: false,
        onContinue: (action) => { if (action) (navigation as { dispatch?: (value: unknown) => void }).dispatch?.(action); },
        tag: 'ManagedGitHubAppEditorScreen.beforeRemove',
    });

    if (props.registrationId && apps.state.kind === 'loading') return <ItemGroup><ItemLoadStateRows testID="github-app-editor-loading" state={{ kind: 'loading' }} rows={2} accessibilityLabel={t('identityAdministration.githubAppEditTitle')} /></ItemGroup>;
    if (props.registrationId && apps.state.kind === 'unavailable') {
        // The People page's failed-read row: a read that failed says what could not be read.
        return (
            <ItemGroup>
                <ItemLoadStateRows
                    testID="github-app-editor"
                    state={{
                        kind: 'failed',
                        reason: t('identityAdministration.githubAppsReadFailed'),
                        onRetry: apps.state.failure.retryable ? refreshApps : undefined,
                        homeServerIds: [scope.serverId],
                    }}
                />
            </ItemGroup>
        );
    }
    if (props.registrationId && !registration) return <ItemGroup><Item testID="github-app-missing" title={t('identityAdministration.errorMissing')} mode="info" showChevron={false} /></ItemGroup>;
    const edit = Boolean(registration);
    const editable = props.surface.mutationsAvailable && !saving;
    // Manual setup is the only path that needs this: the manifest flow writes its
    // own `redirect_url`. The Home derives the value and never persists it, so it
    // is absent when the Home has no public server URL to derive one from.
    const callbackUrl = registration?.callbackUrl ?? brokerCallbackUrl ?? null;
    const missingKeys = error === 'github_app_not_configured' && registration ? missingKeyNames(registration, draft) : [];
    const errorMessage = missingKeys.length > 0
        ? t('identityAdministration.githubKeysMissing', { fields: missingKeys.join(', ') })
        : error ? managedGitHubAppFailureMessage(error) : undefined;
    return (
        <>
            {!edit ? <SettingSection section={settings.sectionRefs.setup}><ItemGroup title={t('identityAdministration.githubManifestSetup')} description={t('identityAdministration.githubManifestSetupSubtitle')}>
                {brokerAttempt ? <GitHubAppSetupReturnRows attempt={brokerAttempt} finishing={saving} onOpenFailed={reportOpenFailed} onReturn={finishBrokerSetup} onStartAgain={() => setBrokerAttempt(null)} /> : <>
                <SettingRow setting={settings.settings.manifestAppName} accessoryLayout="adaptive" showChevron={false} rightElement={<FieldTextInput testID="github-manifest-app-name" accessibilityLabel={t('identityAdministration.githubAppName')} value={manifestAppName} editable={editable} onChangeText={setManifestAppName} />} />
                <SettingRow setting={settings.settings.manifestForOrganization} testID="github-manifest-organization-toggle" selected={manifestForOrganization} disabled={!editable} onPress={() => setManifestForOrganization((value) => !value)} showChevron={false} />
                {manifestForOrganization ? <SettingRow setting={settings.settings.manifestOrganization} accessoryLayout="adaptive" showChevron={false} rightElement={<FieldTextInput testID="github-manifest-organization" accessibilityLabel={t('identityAdministration.githubOrganizationLogin')} value={manifestOrganization} editable={editable} autoCapitalize="none" onChangeText={setManifestOrganization} />} /> : null}
                <SettingAnchor setting={settings.settings.manifestSetup}><Item testID="github-manifest-start" title={saving ? t('identityAdministration.githubOpeningSetup') : t('identityAdministration.githubManifestSetup')} loading={saving} disabled={saving || !props.surface.mutationsAvailable} onPress={() => void startManifestSetup()} showChevron={false} /></SettingAnchor>
                </>}
            </ItemGroup></SettingSection> : null}
            <SettingSection section={settings.sectionRefs.configuration}><SettingAnchor setting={settings.settings.manualSetup}><ItemGroup title={edit ? t('identityAdministration.configuration') : t('identityAdministration.githubManualSetup')}>
                <SettingRow setting={settings.settings.githubHost} accessoryLayout="adaptive" showChevron={false} rightElement={<FieldTextInput testID="github-app-host" accessibilityLabel={t('identityAdministration.githubHost')} value={draft.githubHost} editable={!edit && editable} autoCapitalize="none" onChangeText={(value) => update('githubHost', value)} />} />
                <SettingRow setting={settings.settings.githubAppId} accessoryLayout="adaptive" showChevron={false} rightElement={<FieldTextInput testID="github-app-id" accessibilityLabel={t('identityAdministration.githubAppId')} value={draft.githubAppId} editable={!edit && editable} keyboardType="number-pad" onChangeText={(value) => update('githubAppId', value)} />} />
                <SettingRow setting={settings.settings.githubClientId} accessoryLayout="adaptive" showChevron={false} rightElement={<FieldTextInput testID="github-app-client-id" accessibilityLabel={t('identityAdministration.githubClientId')} value={draft.githubClientId} editable={editable} autoCapitalize="none" onChangeText={(value) => update('githubClientId', value)} />} />
                <SettingRow setting={settings.settings.githubAppSlug} accessoryLayout="adaptive" showChevron={false} rightElement={<FieldTextInput testID="github-app-slug" accessibilityLabel={t('identityAdministration.githubAppSlug')} value={draft.githubAppSlug} editable={editable} autoCapitalize="none" onChangeText={(value) => update('githubAppSlug', value)} />} />
                <SettingRow setting={settings.settings.githubOwnerLogin} accessoryLayout="adaptive" showChevron={false} rightElement={<FieldTextInput testID="github-app-owner" accessibilityLabel={t('identityAdministration.githubOwnerLogin')} value={draft.githubOwnerLogin} editable={editable} autoCapitalize="none" onChangeText={(value) => update('githubOwnerLogin', value)} />} />
            </ItemGroup></SettingAnchor></SettingSection>
            {callbackUrl ? (
                <ItemGroup description={t('identityAdministration.githubCallbackHint')}>
                    <SettingRow
                        setting={settings.settings.callbackUrl}
                        testID="github-app-callback-url"
                        subtitle={callbackUrl}
                        rightElement={copyFeedback.isCopied() ? <CopiedPill visible testID="github-app-callback-url-copied" /> : <Icon name="copy" size={16} color={theme.colors.text.secondary} />}
                        onPress={() => void copyCallbackUrl(callbackUrl)}
                        showChevron={false}
                    />
                </ItemGroup>
            ) : null}
            <ItemGroup title={t('teams.join.setupPage.keysTitle')} description={edit ? [t('identityAdministration.githubSecretsRetain'), brokered ? t('identityAdministration.githubKeysReplace') : null].filter(Boolean).join(' ') : undefined}>
                <SettingRow setting={settings.settings.clientSecret} accessoryLayout="adaptive" showChevron={false} rightElement={<FieldTextInput testID="github-app-client-secret" accessibilityLabel={t('identityAdministration.clientSecret')} value={draft.clientSecret} editable={editable} secureTextEntry autoCapitalize="none" onChangeText={(value) => update('clientSecret', value)} />} />
                <SettingRow setting={settings.settings.privateKey} accessoryLayout="stacked" showChevron={false} rightElement={<FieldTextInput testID="github-app-private-key" accessibilityLabel={t('identityAdministration.githubPrivateKey')} value={draft.privateKey} editable={editable} secretDocument={{ label: t('connectedServicesSettings.secretDocumentAdded') }} multiline autoCapitalize="none" onChangeText={(value) => update('privateKey', value)} />} />
                <SettingRow setting={settings.settings.webhookSecret} accessoryLayout="adaptive" showChevron={false} rightElement={<FieldTextInput testID="github-app-webhook-secret" accessibilityLabel={t('identityAdministration.githubWebhookSecret')} value={draft.webhookSecret} editable={editable} secureTextEntry autoCapitalize="none" onChangeText={(value) => update('webhookSecret', value)} />} />
            </ItemGroup>
            {revisionConflict && registration ? <ItemGroup description={t('identityAdministration.settingsChangedElsewhere')}>{draftOrigin?.resourceId !== registration.id || registration.revision > draftOrigin.revision
                ? <Item testID="github-app-reload-conflict" title={t('common.refresh')} disabled={saving || !props.surface.mutationsAvailable} onPress={adoptRegistration} showChevron={false} />
                : <Item testID="github-app-refresh-conflict" title={t('common.retry')} disabled={saving} onPress={refreshApps} showChevron={false} />}</ItemGroup> : null}
            <ItemGroup description={approvalNotice ?? errorMessage}>
                <SettingAnchor setting={settings.settings.save}><Item testID="github-app-save" title={saving ? t('identityAdministration.saving') : t('identityAdministration.save')} loading={saving} disabled={saving || revisionConflict || !dirty || !props.surface.mutationsAvailable} onPress={() => void save()} showChevron={false} /></SettingAnchor>
                {error ? <ManagedGitHubAppFailureRecovery code={error} surface={props.surface} /> : null}
            </ItemGroup>
        </>
    );
});

export const ManagedGitHubAppEditorScreen = React.memo(function ManagedGitHubAppEditorScreen(props: Readonly<{ serverId: string; registrationId?: string }>) {
    return <HomeAdministrationSection serverId={props.serverId} title={t(props.registrationId ? 'identityAdministration.githubAppEditTitle' : 'identityAdministration.githubAppCreateTitle')} description={t('homeGovernance.pages.githubAppEditor')}>{(context) => context.projection.capabilities.manageAuthentication ? <ManagedGitHubAppEditorContent key={`${serverAccountScopeKeySuffix(context.scope)}:${props.registrationId ?? 'create'}`} surface={homeManagedGitHubAppSurface(context)} manifestReturn={{ kind: 'home', serverId: context.scope.serverId }} {...(props.registrationId ? { registrationId: props.registrationId } : {})} /> : <ItemGroup><Item title={t('homeGovernance.forbiddenTitle')} showChevron={false} /></ItemGroup>}</HomeAdministrationSection>;
});

import { describe, expect, it } from 'vitest';
import { createProviderErrorV1 } from '@happier-dev/protocol/providers/errors';
import { DEFAULT_PROVIDER_CONNECTIONS_CATALOG_V1, ProviderConnectionsCatalogV1Schema } from '@happier-dev/protocol/providers/connections/connectionRowsV1';
import { SessionSpawnNewResultV1Schema } from '@happier-dev/protocol/sessions/creation/sessionSpawnNewResultV1';
import { SESSION_WORKSPACE_FAILURE_PREVIEWS, SessionRuntimeFailureCauseV1Schema } from '@happier-dev/protocol/sessions/control/runtimeIssueV1';
import { installReactNativeWebMock } from '@/dev/testkit/mocks/reactNative';
import { presentProviderError } from '@/providers/connection/errorPresentation';

installReactNativeWebMock();
const { SUPPORTED_LANGUAGE_CODES, preloadTranslations, setPreferredLanguageFromSettings, t } = await import('@/text');
const { resolveSessionSpawnNewActionFailureMessage, resolveSessionSpawnNewOperationFailureMessage, resolveSessionSpawnNewResultFailureMessage } = await import('./sessionSpawnFailurePresentation');
const { storage } = await import('@/sync/domains/state/storageStore');
const { applyProviderCatalogSnapshot, resetProviderCatalogSnapshotsForTests } = await import('@/sync/store/settings/providerCatalogSnapshot');
const { createPresentedFirstTurnSettlement } = await import('@/components/sessions/new/modules/presentedFirstTurnSettlement');

describe('Provider causes in Session-start failures', () => {
    it('names the missing Saved Secret and its Preset when rereading a failed start', async () => {
        const presetName = 'Unconfigured Preset';
        const requirementName = 'TOKEN';
        const operation = { result: JSON.parse(JSON.stringify({
            type: 'error', code: 'spawn_failed', retryable: false,
            providerError: {
                v: 1, code: 'provider_secret_missing', retryable: false, action: 'add_secret',
                sourceProfileId: 'unconfigured-preset', savedSecretReason: 'reference_missing',
                missingPresetSecret: { presetName, requirementName },
            },
        })) };
        try {
            for (const language of SUPPORTED_LANGUAGE_CODES) {
                await preloadTranslations(language);
                setPreferredLanguageFromSettings(language);
                const message = resolveSessionSpawnNewOperationFailureMessage(operation);
                expect(message, language).toContain(requirementName);
                expect(message, language).toContain(presetName);
                if (language === 'en') expect(message).toContain('start again');
            }
        } finally { setPreferredLanguageFromSettings('en'); }
    });
    it('keeps codes in string messages and only in Details for alert messages', async () => {
        await preloadTranslations('en');
        setPreferredLanguageFromSettings('en');
        const code = 'AGENT_START_FAILED';
        const result = SessionSpawnNewResultV1Schema.parse({ type: 'error', code: 'spawn_failed', retryable: false,
            launchError: { kind: 'launch_error', code, message: 'Session launch failed',
                failureCause: { phase: 'client_start', failureReason: 'unknown' } },
        });
        if (result.type !== 'error') throw new Error('Expected refusal');
        expect(resolveSessionSpawnNewResultFailureMessage(result)).toContain(code);
        expect(resolveSessionSpawnNewResultFailureMessage(result, undefined, 'details')).toBe(t('session.startFailure.phase.client_start'));
        const action = { ok: false as const, errorCode: 'spawn_failed', error: 'Session launch failed', details: result };
        expect(resolveSessionSpawnNewActionFailureMessage(action, 'details')).toBe(t('session.startFailure.phase.client_start'));
        expect(resolveSessionSpawnNewActionFailureMessage({ ok: false, errorCode: 'PRIVATE_CODE', error: 'PRIVATE_BODY' }, 'details'))
            .toBe(t('newSession.failedToStart'));
    });
    it('says in every language that Cursor needs the folder trusted and how to trust it', async () => {
        const code = 'cursor_workspace_trust_required';
        const result = SessionSpawnNewResultV1Schema.parse({ type: 'error', code: 'spawn_failed', retryable: false,
            launchError: { kind: 'launch_error', code, message: 'PRIVATE_NATIVE_BODY',
                failureCause: { code, phase: 'client_start', failureReason: 'unclassified_provider_error', retryable: false } },
        });
        if (result.type !== 'error') throw new Error('Expected trust refusal');
        for (const language of SUPPORTED_LANGUAGE_CODES) {
            await preloadTranslations(language);
            setPreferredLanguageFromSettings(language);
            const message = resolveSessionSpawnNewResultFailureMessage(result, undefined, 'details');
            expect(message, language).toContain('cursor-agent');
            expect(message, language).toContain('Trust this workspace');
            expect(message, language).not.toContain('PRIVATE_NATIVE_BODY');
        }
        setPreferredLanguageFromSettings('en');
    });
    it('says in every language that the computer of the person who shares the model could not open it', async () => {
        const refused = (phase: string) => {
            const result = SessionSpawnNewResultV1Schema.parse({ type: 'error', code: 'spawn_failed', retryable: true,
                launchError: { kind: 'launch_error', code: 'provider_endpoint_unavailable', message: 'PRIVATE_DAEMON_BODY',
                    failureCause: { phase: 'authentication', failureReason: 'unknown', providerErrorCode: 'plugin_packaged_runtime_binary_unavailable',
                        actionCause: { phase, errorClass: 'Error', errorCode: 'plugin_packaged_runtime_binary_unavailable', httpStatus: null } } } });
            if (result.type !== 'error') throw new Error('Expected refusal');
            return result;
        };
        const ada = { connectionName: 'Work pool', sharedBy: 'Ada', brokered: true };
        try {
            for (const language of SUPPORTED_LANGUAGE_CODES) {
                await preloadTranslations(language);
                setPreferredLanguageFromSettings(language);
                const say = (phase: string, shared: Parameters<typeof resolveSessionSpawnNewResultFailureMessage>[3]) =>
                    resolveSessionSpawnNewResultFailureMessage(refused(phase), undefined, 'details', shared);
                const general = say('providers.runtime_start', null);
                const named = say('providers.runtime_start', ada);
                const unnamed = say('providers.runtime_start', { ...ada, sharedBy: null });
                expect(named, language).toContain('Ada');
                expect(new Set([general, named, unnamed]).size, language).toBe(3);
                for (const sentence of [named, unnamed]) {
                    expect(sentence, language).not.toMatch(/PRIVATE_DAEMON_BODY|plugin_packaged|provider_endpoint|settingsProviders\.|undefined|null/);
                    expect(sentence, language).not.toContain(t('settingsProviders.errors.genericTitle'));
                }
                // The person's own computer failed, or the model never ran through the other computer: Ada is not blamed.
                expect(say('providers.team_credential.consumer_endpoint', ada), language).toBe(general);
                expect(say('providers.runtime_start', { ...ada, brokered: false }), language).toBe(general);
            }
        } finally { setPreferredLanguageFromSettings('en'); }
    });
    it.each([true, false])('names whom to ask when the shared connection is turned off (through their computer: %s)', brokered => {
        const result = SessionSpawnNewResultV1Schema.parse({ type: 'error', code: 'spawn_failed', retryable: false,
            launchError: { kind: 'launch_error', code: 'shared_connection_off', message: 'PRIVATE_DAEMON_BODY' } });
        if (result.type !== 'error') throw new Error('Expected refusal');
        expect(resolveSessionSpawnNewResultFailureMessage(result, undefined, 'details', { connectionName: 'Work pool', sharedBy: 'Ada', brokered }))
            .toBe('This shared connection is turned off. Ask Ada to turn it on.');
    });
    it('localizes each typed workspace refusal without exposing producer prose', async () => {
        for (const language of SUPPORTED_LANGUAGE_CODES) {
            await preloadTranslations(language);
            setPreferredLanguageFromSettings(language);
            for (const code of Object.keys(SESSION_WORKSPACE_FAILURE_PREVIEWS)) {
                const result = SessionSpawnNewResultV1Schema.parse({ type: 'error', code: 'spawn_failed', retryable: false,
                    launchError: { kind: 'launch_error', code, message: 'PRIVATE_WORKSPACE_PATH',
                        failureCause: { code, phase: 'workspace', failureReason: 'workspace_preparation_failed' } },
                });
                if (result.type !== 'error') throw new Error('Expected workspace refusal');
                const message = resolveSessionSpawnNewResultFailureMessage(result);
                expect(message, `${language}:${code}`).toContain(t('session.startFailure.phase.workspace'));
                expect(message.split(code), `${language}:${code}`).toHaveLength(2);
                expect(message).not.toContain('session.startFailure.');
                expect(message).not.toContain('PRIVATE_WORKSPACE_PATH');
            }
        }
        setPreferredLanguageFromSettings('en');
    });
    it('redacts daemon diagnostics in Profile refusals and early child exits', async () => {
        await preloadTranslations('en');
        const message = 'Permission denied: token=private-daemon-token';
        for (const launchError of [
            { kind: 'launch_error' as const, code: 'profile_launch_unavailable', message,
                profileRefusal: { profileId: 'default-profile', reason: 'profile_overlay_mismatch' as const } },
            { kind: 'launch_error' as const, code: 'CHILD_EXITED_BEFORE_WEBHOOK', message,
                childExit: { code: 1, signal: null } },
        ]) {
            const result = SessionSpawnNewResultV1Schema.parse({ type: 'error', code: 'spawn_failed', retryable: false, launchError });
            if (result.type !== 'error') throw new Error('Expected refusal');
            const presented = resolveSessionSpawnNewResultFailureMessage(result);
            expect(presented).toContain(launchError.code);
            expect(presented).toContain('Permission denied');
            expect(presented).not.toContain('private-daemon-token');
        }
    });
    it('translates every canonical launch phase in every locale', async () => {
        for (const language of SUPPORTED_LANGUAGE_CODES) {
            await preloadTranslations(language);
            setPreferredLanguageFromSettings(language);
            for (const phase of SessionRuntimeFailureCauseV1Schema.shape.phase.options) {
                const message = t(`session.startFailure.phase.${phase}`);
                expect(message, `${language}:${phase}`).not.toContain('session.startFailure.phase.');
                expect(resolveSessionSpawnNewResultFailureMessage({ type: 'error', code: 'spawn_failed', retryable: false,
                    launchError: { kind: 'launch_error', code: 'AGENT_START_FAILED', message: 'Session launch failed',
                        failureCause: { phase, failureReason: 'unknown' } },
                })).toContain(message);
            }
        }
        setPreferredLanguageFromSettings('en');
    });
    it('presents the typed reconnect reason in a direct Action refusal', async () => {
        await preloadTranslations('en');
        const code = 'connected_service_credential_reconnect_required';
        const refusal = SessionSpawnNewResultV1Schema.parse({ type: 'error', code: 'spawn_failed', retryable: false,
            launchError: { kind: 'launch_error', code, message: 'PRIVATE_NATIVE_DIAGNOSTIC' },
        });
        if (refusal.type !== 'error') throw new Error('Expected a launch refusal');
        const message = resolveSessionSpawnNewActionFailureMessage({ ok: false, errorCode: refusal.code,
            error: 'PRIVATE_NATIVE_DIAGNOSTIC', details: refusal });
        expect(message).toContain(code);
        expect(message).not.toContain('PRIVATE_NATIVE_DIAGNOSTIC');
    });

    it('presents the refused launch Profile and its typed reason with the Action request', async () => {
        await preloadTranslations('en');
        const profileId = 'foreign-default-profile';
        const result = SessionSpawnNewResultV1Schema.parse({ type: 'error', code: 'spawn_failed', retryable: false,
            launchError: { kind: 'launch_error', code: 'profile_launch_unavailable',
                message: `Preset '${profileId}' is not present in canonical account settings`,
                profileRefusal: { profileId, reason: 'profile_overlay_mismatch' },
            },
        });
        if (result.type !== 'error') throw new Error('Expected Profile refusal');
        const message = resolveSessionSpawnNewResultFailureMessage(result, 'profile-launch-request');
        expect(message).toContain(profileId);
        expect(message).toContain('profile_overlay_mismatch');
        expect(message).toContain('profile-launch-request');
        expect(message).not.toContain('invalid_input');
    });

    it.each(['connected_account_purpose_catalog_unavailable', 'connected_services_default_settings_invalid'] as const)(
        'presents the default-account refusal %s with its request identity', async code => {
            await preloadTranslations('en');
            const result = SessionSpawnNewResultV1Schema.parse({ type: 'error', code: 'spawn_failed', retryable: true,
                launchError: { kind: 'launch_error', code, message: code },
            });
            if (result.type !== 'error') throw new Error('Expected default-account refusal');
            const requestId = 'spawn-default-request';
            const message = resolveSessionSpawnNewResultFailureMessage(result, requestId);
            expect(message).toContain(code);
            expect(message).toContain(t('session.startFailure.requestId', { id: requestId }));
            expect(message).not.toContain('spawn_failed');
        },
    );

    it('says how to confirm the encryption change on the Machine', async () => {
        await preloadTranslations('de');
        setPreferredLanguageFromSettings('de');
        try {
            const message = resolveSessionSpawnNewResultFailureMessage({ type: 'error', code: 'spawn_failed', retryable: false,
                launchError: { kind: 'launch_error', code: 'account_mode_downgrade_unverified', message: 'English daemon sentence' } });
            const howTo = t('machineDetailPage.recovery.enrollmentOwner', { command: 'happier auth keep-encryption-keys' });
            expect(message).toContain(howTo);
            expect(resolveSessionSpawnNewActionFailureMessage({ ok: false, errorCode: 'account_mode_downgrade_unverified',
                error: 'account_mode_downgrade_unverified' })).toContain(howTo);
            expect(message).not.toContain('English daemon sentence');
        } finally { setPreferredLanguageFromSettings('en'); }
    });

    it.each(['WORKSPACE_SETUP_FAILED', 'Session launch failed', 'Permission denied: token=secret-value']) (
        'localizes the launch phase and redacts daemon explanation %s', async explanation => {
            await preloadTranslations('en');
            const code = 'WORKSPACE_SETUP_FAILED';
            const result = SessionSpawnNewResultV1Schema.parse({ type: 'error', code: 'spawn_failed', retryable: false,
                launchError: { kind: 'launch_error', code, message: explanation,
                    failureCause: { phase: 'client_start', failureReason: 'unknown' } },
            });
            if (result.type !== 'error') throw new Error('Expected refusal');
            const message = resolveSessionSpawnNewResultFailureMessage(result);
            expect(message).toContain("Couldn’t start the agent");
            expect(message?.split(code)).toHaveLength(2);
            expect(message).not.toContain('Session launch failed');
            expect(message).not.toContain('secret-value');
        },
    );

    it.each(['WORKSPACE_SETUP_FAILED', 'Session launch failed', 'Permission denied: token=secret-value'])(
        'filters the Provider explanation at the same owner: %s', async providerErrorMessage => {
            await preloadTranslations('en');
            const message = resolveSessionSpawnNewResultFailureMessage({ type: 'error', code: 'spawn_failed', retryable: false,
                launchError: { kind: 'launch_error', code: 'WORKSPACE_SETUP_FAILED', message: 'Session launch failed',
                    failureCause: { phase: 'client_start', failureReason: 'unknown', providerErrorMessage } },
            });
            expect(message).toContain('Couldn’t start the agent');
            expect(message.split('WORKSPACE_SETUP_FAILED')).toHaveLength(2);
            expect(message).not.toContain('Session launch failed');
            expect(message).not.toContain('secret-value');
        },
    );

    it('names a missing Session folder instead of the generic spawn failure', async () => {
        await preloadTranslations('en');
        const result = SessionSpawnNewResultV1Schema.parse({ type: 'error', code: 'spawn_failed', retryable: true,
            launchError: { kind: 'launch_error', code: 'SESSION_DIRECTORY_MISSING',
                message: 'The Session folder does not exist on the Machine. Choose another folder.' },
        });
        if (result.type !== 'error') throw new Error('Expected a missing-folder refusal');
        const message = resolveSessionSpawnNewResultFailureMessage(result);
        expect(message).toContain(t('errors.workspaceFolderMissing'));
        expect(message).not.toContain('spawn_failed');
    });

    it.each(['provider_authorization_changed', 'provider_secret_missing'] as const)(
        'retains %s through the strict spawn result and canonical Provider presenter', async code => {
            await preloadTranslations('en');
            const providerError = createProviderErrorV1(code, { connectionId: 'pc_gateway', machineId: 'machine-a' });
            const result = SessionSpawnNewResultV1Schema.parse({
                type: 'error', code: 'spawn_failed', retryable: providerError.retryable, providerError,
            });
            if (result.type !== 'error') throw new Error('Expected a spawn refusal');
            const presentation = presentProviderError(providerError);
            const message = resolveSessionSpawnNewResultFailureMessage(result);
            expect(message).toContain(t(presentation.titleKey));
            expect(message).toContain(t(presentation.descriptionKey));
            expect(message).not.toContain('spawn_failed');
            const settlements: unknown[] = [];
            const firstTurn = createPresentedFirstTurnSettlement({
                draftId: 'draft-a', readCanonicalOperation: () => null,
                write: (_presented, settlement) => { settlements.push(settlement); },
            });
            firstTurn.present({ sessionId: 'session-a', firstTurnLocalId: 'first-turn-a' });
            firstTurn.observe({ ok: true, result });
            firstTurn.settle({ final: false });
            expect(settlements).toEqual([{ state: 'failed', message, draftId: 'draft-a', failure: result }]);
        },
    );

    it('names in every language the connection whose key cannot be read, and who can help with a shared one', async () => {
        const scope = { serverId: 'unreadable-key-home', accountId: 'account-a' };
        const previousScope = storage.getState().settingsScope;
        storage.setState({ settingsScope: scope });
        applyProviderCatalogSnapshot(scope, { status: 'ready', revision: 1, catalog: ProviderConnectionsCatalogV1Schema.parse({
            ...DEFAULT_PROVIDER_CONNECTIONS_CATALOG_V1, connections: [{ v: 1, id: 'pc_work', createdAt: 1, updatedAt: 1, revision: 1, role: 'named',
                displayName: 'Work gateway', displayNameMode: 'custom',
                source: { kind: 'contribution', contributionKey: 'happier.provider.openai/openai' } }] }) }, true);
        const refused = (carrier: object) => {
            const result = SessionSpawnNewResultV1Schema.parse({ type: 'error', code: 'spawn_failed', retryable: true, ...carrier });
            if (result.type !== 'error') throw new Error('Expected a spawn refusal');
            return result;
        };
        const own = (connectionId: string) => refused({ providerError: createProviderErrorV1('provider_secret_unavailable', { connectionId }) });
        const shared = refused({ launchError: { kind: 'launch_error', code: 'provider_secret_unavailable', message: 'PRIVATE_DAEMON_BODY' } });
        try {
            for (const language of SUPPORTED_LANGUAGE_CODES) {
                await preloadTranslations(language);
                setPreferredLanguageFromSettings(language);
                const sentences = [resolveSessionSpawnNewResultFailureMessage(own('pc_work')),
                    resolveSessionSpawnNewResultFailureMessage(shared, undefined, 'details', { connectionName: 'Work gateway', sharedBy: 'Ada' }),
                    resolveSessionSpawnNewResultFailureMessage(shared, undefined, 'details', { connectionName: 'Work gateway', sharedBy: null })];
                expect(new Set(sentences).size, language).toBe(3);
                for (const sentence of sentences) {
                    expect(sentence, language).toContain('Work gateway');
                    expect(sentence, language).not.toMatch(/PRIVATE_DAEMON_BODY|settingsProviders\.|undefined|null/);
                }
                expect(sentences[1], language).toContain('Ada');
            }
            await preloadTranslations('en');
            setPreferredLanguageFromSettings('en');
            expect(resolveSessionSpawnNewResultFailureMessage(own('pc_work')))
                .toBe('The key of Work gateway can’t be read right now. Try again, or save the key again in Settings.');
            expect(resolveSessionSpawnNewResultFailureMessage(shared, undefined, 'details', { connectionName: 'Work gateway', sharedBy: 'Ada' }))
                .toBe('The key of Work gateway can’t be read right now. Try again, or ask Ada.');
            // A connection this device cannot name keeps the cause without inventing a name.
            expect(resolveSessionSpawnNewResultFailureMessage(own('pc_unknown'))).toContain(t('settingsProviders.errors.secretUnavailableDescription'));
        } finally {
            setPreferredLanguageFromSettings('en');
            storage.setState({ settingsScope: previousScope });
            resetProviderCatalogSnapshotsForTests();
        }
    });
});

import type { FeatureId } from '../../features/catalog.js';
import { getCanonicalFeatureId, getFeatureDependencies } from '../../features/catalog.js';

export type UiFeatureToggleServerVisibilityScope = 'main_selection' | 'runtime';

type FeaturePreferenceDefinition = Readonly<{
    settingsToggle?: Readonly<{
        showInSettings: boolean;
        isExperimental: boolean;
        defaultEnabled: boolean;
        serverVisibilityScope?: UiFeatureToggleServerVisibilityScope;
        titleKey: string;
        subtitleKey: string;
        /** Retain a released preference key when the public feature spelling changes. */
        preferenceKey?: string;
    }>;
    analytics?: Readonly<{
        trackPreference?: boolean;
        trackEffective?: boolean;
    }>;
}>;

export const UI_FEATURE_REGISTRY = {
    deployments: {
        settingsToggle: {
            showInSettings: true,
            isExperimental: false,
            defaultEnabled: true,
            titleKey: 'settingsFeatures.deployments',
            subtitleKey: 'settingsFeatures.featureOptOutSubtitle',
        },
    },
    bots: {
        settingsToggle: {
            showInSettings: true,
            isExperimental: false,
            defaultEnabled: true,
            titleKey: 'settingsFeatures.bots',
            subtitleKey: 'settingsFeatures.featureOptOutSubtitle',
        },
    },
    'artifacts.queryHints': {
        settingsToggle: undefined,
    },
    'account.publicProfiles': {
        settingsToggle: undefined,
    },
    'account.signInsChangeFeed': {
        settingsToggle: undefined,
    },
    communityIndex: { settingsToggle: undefined },
    automations: {
        settingsToggle: undefined,
    },
    workflows: {
        settingsToggle: {
            showInSettings: true,
            // The released key remains the one preference read/written by 0.2 and current clients.
            preferenceKey: 'automations',
            isExperimental: false,
            defaultEnabled: true,
            titleKey: 'settingsFeatures.expAutomations',
            subtitleKey: 'settingsFeatures.expAutomationsSubtitle',
        },
    },
    // A Home fact (its storage keyring), not a preference.
    'workflows.hostedEscrow': {
        settingsToggle: undefined,
    },
    'workflows.reviewOriginRun': {
        settingsToggle: undefined,
    },
    'execution.runs': {
        settingsToggle: {
            showInSettings: true,
            isExperimental: false,
            defaultEnabled: true,
            titleKey: 'settingsFeatures.expExecutionRuns',
            subtitleKey: 'settingsFeatures.expExecutionRunsSubtitle',
        },
    },
    'pets.companion': {
        settingsToggle: {
            showInSettings: true,
            isExperimental: false,
            defaultEnabled: true,
            serverVisibilityScope: 'main_selection',
            titleKey: 'settingsFeatures.expPetsCompanion',
            subtitleKey: 'settingsFeatures.expPetsCompanionSubtitle',
        },
    },
    'pets.sync': {
        settingsToggle: undefined,
    },
    'encryption.plaintextStorage': {
        settingsToggle: undefined,
    },
    'encryption.accountOptOut': {
        settingsToggle: undefined,
    },
    // Promoted (Voice Experience r1): Voice is a product surface, not an experiment; the switch in
    // Settings → Features stays the person's own way to turn it off. Voice Agent and Machine
    // speech also default on independently of Experiments (owner ruling 2026-10-15).
    voice: {
        settingsToggle: {
            showInSettings: true,
            isExperimental: false,
            defaultEnabled: true,
            titleKey: 'settingsFeatures.voice',
            subtitleKey: 'settingsFeatures.voiceSubtitle',
        },
    },
    'voice.happierVoice': {
        settingsToggle: undefined,
    },
    'voice.agent': {
        settingsToggle: {
            showInSettings: true,
            isExperimental: false,
            defaultEnabled: true,
            titleKey: 'settingsFeatures.expVoiceAgent',
            subtitleKey: 'settingsFeatures.expVoiceAgentSubtitle',
        },
    },
    'voice.daemonInference': {
        settingsToggle: {
            showInSettings: true,
            isExperimental: false,
            defaultEnabled: true,
            titleKey: 'settingsFeatures.expVoiceDaemonInference',
            subtitleKey: 'settingsFeatures.expVoiceDaemonInferenceSubtitle',
        },
    },
    'connectedServices.quotas': {
        settingsToggle: undefined,
    },
    'connectedServices.subscription': {
        settingsToggle: undefined,
    },
    'connectedServices.accountGroups': {
        settingsToggle: undefined,
    },
    'connectedServices.autoQuotaReset': { settingsToggle: undefined },
    'connectedServices.autoDisablePlanInvalid': { settingsToggle: undefined },
    'connectedServices.poolQuotaLimitSelection': { settingsToggle: undefined },
    'connectedServices.accountFallback': {
        settingsToggle: undefined,
    },
    'remoteHosts.management': {
        settingsToggle: undefined,
    },
    'remoteHosts.secretMaterial': {
        settingsToggle: undefined,
    },
    'updates.ota': {
        settingsToggle: undefined,
    },
    'sharing.session': {
        settingsToggle: undefined,
    },
    'sharing.sessionMinimumView': {
        settingsToggle: undefined,
    },
    'sharing.public': {
        settingsToggle: undefined,
    },
    'sharing.contentKeys': {
        settingsToggle: undefined,
    },
    'sharing.pendingQueueV2': {
        settingsToggle: undefined,
    },
    'sharing.pendingDeliveryState': {
        settingsToggle: undefined,
    },
    sessions: {
        settingsToggle: undefined,
    },
    'sessions.folders': {
        settingsToggle: undefined,
    },
    'sessions.handoff': {
        settingsToggle: undefined,
    },
    'sessions.agentSwitching': {
        settingsToggle: undefined,
    },
    'sessions.codeMode': {
        settingsToggle: undefined,
    },
    'sessions.drafts': {
        settingsToggle: undefined,
    },
    'sessions.ephemeralRunner': {
        settingsToggle: undefined,
    },
    'sessions.filteredListing': {
        settingsToggle: undefined,
    },
    'sessions.following': {
        settingsToggle: {
            showInSettings: true,
            isExperimental: false,
            defaultEnabled: true,
            titleKey: 'settingsFeatures.following',
            subtitleKey: 'settingsFeatures.featureOptOutSubtitle',
        },
    },
    'sessions.reactions': {
        settingsToggle: undefined,
    },
    'sessions.autonomousExchange': {
        settingsToggle: undefined,
    },
    'sessions.conversations': {
        settingsToggle: {
            showInSettings: true,
            isExperimental: false,
            defaultEnabled: true,
            titleKey: 'settingsFeatures.discussions',
            subtitleKey: 'settingsFeatures.featureOptOutSubtitle',
        },
    },
    'sessions.board': {
        settingsToggle: {
            showInSettings: true,
            isExperimental: false,
            defaultEnabled: true,
            titleKey: 'settingsFeatures.board',
            subtitleKey: 'settingsFeatures.featureOptOutSubtitle',
        },
    },
    'sessions.usageLimitRecovery': {
        settingsToggle: undefined,
    },
    teams: {
        settingsToggle: {
            showInSettings: true,
            isExperimental: false,
            defaultEnabled: true,
            titleKey: 'settingsFeatures.teams',
            subtitleKey: 'settingsFeatures.featureOptOutSubtitle',
        },
    },
    'teams.credentialResources': {
        settingsToggle: undefined,
    },
    'teams.credentialResources.externalApi': {
        settingsToggle: undefined,
    },
    machines: {
        settingsToggle: undefined,
    },
    'machines.restrictedChoice': {
        settingsToggle: undefined,
    },
    'machines.accessClassRead': {
        settingsToggle: undefined,
    },
    'machines.pools': {
        settingsToggle: undefined,
    },
    'machines.transfer': {
        settingsToggle: undefined,
    },
    'machines.transfer.directPeer': {
        settingsToggle: undefined,
    },
    'machines.transfer.serverRouted': {
        settingsToggle: undefined,
    },
    'machines.tunnel': {
        settingsToggle: undefined,
    },
    'machines.tunnel.directPeer': {
        settingsToggle: undefined,
    },
    'machines.tunnel.serverRouted': {
        settingsToggle: undefined,
    },
    'machines.liveStream': {
        settingsToggle: undefined,
    },
    'machines.liveStream.directPeer': {
        settingsToggle: undefined,
    },
    'machines.liveStream.serverRouted': {
        settingsToggle: undefined,
    },
    'machines.sessionHelperAccountLoans': {
        settingsToggle: undefined,
    },
    'machines.rpc': {
        settingsToggle: undefined,
    },
    'machines.rpc.directPeer': {
        settingsToggle: undefined,
    },
    'machines.peerMediation': {
        settingsToggle: undefined,
    },
    'machines.peerMediation.observability': {
        settingsToggle: undefined,
    },
    'happierCloud.recommendSignIn': { settingsToggle: undefined },
    'happierCloud.publishToCommunity': { settingsToggle: undefined },
    'happierCloud.hostLinks': { settingsToggle: undefined },
    'happierCloud.suggest': {
        settingsToggle: {
            showInSettings: true,
            isExperimental: false,
            defaultEnabled: true,
            serverVisibilityScope: 'runtime',
            titleKey: 'homeFeatures.happierCloud.suggest.title',
            subtitleKey: 'homeFeatures.happierCloud.suggest.description',
        },
    },
    'happierCloud.builtInContentServices': { settingsToggle: undefined },
    localServices: {
        settingsToggle: undefined,
    },
    'localServices.inventory': {
        settingsToggle: undefined,
    },
    'localServices.managed': {
        settingsToggle: undefined,
    },
    'localServices.launcher': {
        settingsToggle: undefined,
    },
    'localServices.actions': {
        settingsToggle: undefined,
    },
    'localServices.actions.terminate': {
        settingsToggle: undefined,
    },
    'localServices.preview': {
        settingsToggle: undefined,
    },
    'localServices.publicPreview': {
        settingsToggle: undefined,
    },
    'localServices.temporaryPreview': {
        settingsToggle: undefined,
    },
    'localServices.temporaryPreview.quickTunnel': {
        settingsToggle: undefined,
    },
    browser: {
        settingsToggle: {
            showInSettings: true,
            isExperimental: false,
            defaultEnabled: true,
            titleKey: 'settingsFeatures.browser',
            subtitleKey: 'settingsFeatures.featureOptOutSubtitle',
        },
    },
    'browser.viewTargets': {
        settingsToggle: undefined,
    },
    'browser.internal': {
        settingsToggle: undefined,
    },
    'browser.sidecar': {
        settingsToggle: undefined,
    },
    'browser.diagnostics': {
        settingsToggle: undefined,
    },
    'browser.context': {
        settingsToggle: undefined,
    },
    'browser.automation': {
        settingsToggle: undefined,
    },
    'browser.automation.injectedPage': {
        settingsToggle: undefined,
    },
    'browser.automation.eval': {
        settingsToggle: undefined,
    },
    'browser.recording': {
        settingsToggle: undefined,
    },
    'browser.recording.attachments': {
        settingsToggle: undefined,
    },
    plugins: {
        settingsToggle: undefined,
    },
    'plugins.webhooks': {
        settingsToggle: undefined,
    },
    'plugins.githubChannelsApp': {
        settingsToggle: undefined,
    },
    'plugins.ui': {
        settingsToggle: undefined,
    },
    'plugins.ui.hostedWeb': {
        settingsToggle: undefined,
    },
    'plugins.ui.reactNativeBundles': {
        settingsToggle: undefined,
    },
    devices: {
        settingsToggle: {
            showInSettings: true,
            isExperimental: false,
            defaultEnabled: true,
            titleKey: 'settingsFeatures.devices',
            subtitleKey: 'settingsFeatures.featureOptOutSubtitle',
        },
    },
    'devices.simulatorPreview': {
        settingsToggle: undefined,
    },
    'social.friends': {
        settingsToggle: undefined,
    },
    'inbox.global': {
        settingsToggle: undefined,
    },
    'actions.approvals': {
        settingsToggle: undefined,
    },
    'prompts.library': {
        settingsToggle: undefined,
    },
    'sessions.direct': {
        settingsToggle: {
            showInSettings: true,
            isExperimental: false,
            defaultEnabled: true,
            titleKey: 'settingsFeatures.expSessionsDirect',
            subtitleKey: 'settingsFeatures.expSessionsDirectSubtitle',
        },
    },
    providers: {
        settingsToggle: undefined,
    },
    'providers.localDiscovery': {
        settingsToggle: {
            showInSettings: true,
            isExperimental: false,
            defaultEnabled: true,
            titleKey: 'settingsFeatures.localDiscovery',
            subtitleKey: 'settingsFeatures.featureOptOutSubtitle',
        },
    },
    'providers.localModelManagement': {
        settingsToggle: undefined,
    },
    'agents.claude.unifiedTerminal': {
        settingsToggle: undefined,
    },
    'agents.claude.unifiedTerminal.tuiRuntimeControl': {
        settingsToggle: undefined,
    },
    'agents.goals': {
        settingsToggle: undefined,
    },
    'agents.codex.appServer.goals': {
        settingsToggle: undefined,
    },
    'agents.codex.appServer.plugins': {
        settingsToggle: undefined,
    },
    'agents.codex.appServer.structuredInput': {
        settingsToggle: undefined,
    },
    'agents.codex.appServer.permissionProfiles': {
        settingsToggle: undefined,
    },
    'auth.recovery.providerReset': {
        settingsToggle: undefined,
    },
    'auth.pairing.desktopQrMobileScan': {
        settingsToggle: undefined,
    },
    'auth.pairing.boundQrV2': {
        settingsToggle: undefined,
    },
    'auth.login.keyChallenge': {
        settingsToggle: undefined,
    },
    'auth.mtls': {
        settingsToggle: undefined,
    },
    'auth.ui.recoveryKeyReminder': {
        settingsToggle: undefined,
    },
    'e2ee.keylessAccounts': {
        settingsToggle: undefined,
    },
    'app.analytics': {
        settingsToggle: undefined,
    },
    'app.crashReports': {
        settingsToggle: undefined,
    },
    'app.ui.storeReviewPrompts': {
        settingsToggle: undefined,
    },
    'app.ui.sessionGettingStartedGuidance': {
        settingsToggle: undefined,
    },
    'app.ui.changelog': {
        settingsToggle: undefined,
    },
    'app.ui.releaseNotes': {
        settingsToggle: undefined,
    },
    // Deprecated first-launch showcase flag retained for compatibility with old feature payloads.
    'app.ui.onboardingShowcase': {
        settingsToggle: undefined,
    },
    'app.ui.liveActivities': {
        settingsToggle: {
            showInSettings: true,
            isExperimental: true,
            defaultEnabled: false,
            titleKey: 'settingsFeatures.expLiveActivities',
            subtitleKey: 'settingsFeatures.expLiveActivitiesSubtitle',
        },
    },
    'app.ui.homeScreenWidgets': {
        settingsToggle: {
            showInSettings: true,
            isExperimental: true,
            defaultEnabled: false,
            titleKey: 'settingsFeatures.expHomeScreenWidgets',
            subtitleKey: 'settingsFeatures.expHomeScreenWidgetsSubtitle',
        },
    },
    plans: { settingsToggle: undefined },
    // The Home's own fact (it sells a plan or Team seats): never a person-controlled preference.
    'plans.paid': { settingsToggle: undefined },
    supporter: { settingsToggle: undefined },
    bugReports: {
        settingsToggle: undefined,
    },
    'attachments.uploads': {
        settingsToggle: undefined,
    },
    'attachments.homeSessionPictures': { settingsToggle: undefined },
    'scm.writeOperations': {
        settingsToggle: {
            showInSettings: true,
            isExperimental: false,
            defaultEnabled: true,
            titleKey: 'settingsFeatures.expScmOperations',
            subtitleKey: 'settingsFeatures.expScmOperationsSubtitle',
        },
    },
    'files.reviewComments': {
        settingsToggle: {
            showInSettings: true,
            isExperimental: false,
            defaultEnabled: true,
            titleKey: 'settingsFeatures.expFilesReviewComments',
            subtitleKey: 'settingsFeatures.expFilesReviewCommentsSubtitle',
        },
    },
    'files.diffSyntaxHighlighting': {
        settingsToggle: {
            showInSettings: true,
            isExperimental: false,
            defaultEnabled: true,
            titleKey: 'settingsFeatures.expFilesDiffSyntaxHighlighting',
            subtitleKey: 'settingsFeatures.expFilesDiffSyntaxHighlightingSubtitle',
        },
    },
    'files.syntaxHighlighting.advanced': {
        settingsToggle: {
            showInSettings: true,
            isExperimental: false,
            defaultEnabled: true,
            titleKey: 'settingsFeatures.expFilesAdvancedSyntaxHighlighting',
            subtitleKey: 'settingsFeatures.expFilesAdvancedSyntaxHighlightingSubtitle',
        },
    },
    'memory.search': {
        settingsToggle: {
            showInSettings: true,
            isExperimental: false,
            defaultEnabled: true,
            titleKey: 'settingsFeatures.expMemorySearch',
            subtitleKey: 'settingsFeatures.expMemorySearchSubtitle',
        },
    },
    search: {
        settingsToggle: {
            showInSettings: true,
            isExperimental: false,
            defaultEnabled: true,
            titleKey: 'settingsFeatures.search',
            subtitleKey: 'settingsFeatures.featureOptOutSubtitle',
        },
    },
    'terminal.embeddedPty': {
        settingsToggle: {
            showInSettings: true,
            isExperimental: false,
            defaultEnabled: true,
            titleKey: 'settingsFeatures.expEmbeddedTerminal',
            subtitleKey: 'settingsFeatures.expEmbeddedTerminalSubtitle',
        },
    },
    'terminal.transport.byteStream': {
        settingsToggle: undefined,
    },
    'terminal.renderer.native': {
        settingsToggle: undefined,
    },
    'terminal.renderer.iosGhostty': {
        settingsToggle: undefined,
    },
    'terminal.renderer.androidTermux': {
        settingsToggle: undefined,
    },
    'files.editor': {
        settingsToggle: {
            showInSettings: true,
            isExperimental: false,
            defaultEnabled: true,
            titleKey: 'settingsFeatures.expFilesEditor',
            subtitleKey: 'settingsFeatures.expFilesEditorSubtitle',
        },
    },
    // Graduated (2026-11-08): Docs and Markdown fields open in the rich editor, with Raw beside it.
    'files.markdownRichEditor': {
        settingsToggle: {
            showInSettings: true,
            isExperimental: false,
            defaultEnabled: true,
            titleKey: 'settingsFeatures.expMarkdownRichEditor',
            subtitleKey: 'settingsFeatures.expMarkdownRichEditorSubtitle',
        },
    },
    'zen.navigation': {
        settingsToggle: {
            showInSettings: true,
            isExperimental: true,
            defaultEnabled: true,
            titleKey: 'settingsFeatures.expZen',
            subtitleKey: 'settingsFeatures.expZenSubtitle',
        },
    },
    // Home wire representation only: never a person-controlled preference.
    'usage.compactBatch': {
        settingsToggle: undefined,
    },
    'usage.reporting': {
        settingsToggle: {
            showInSettings: true,
            isExperimental: false,
            defaultEnabled: true,
            titleKey: 'settingsFeatures.expUsageReporting',
            subtitleKey: 'settingsFeatures.expUsageReportingSubtitle',
        },
    },
    'setup.relay.allowRelaySelection': {
        settingsToggle: undefined,
    },
    'setup.relay.allowHappierCloud': {
        settingsToggle: undefined,
    },
    'setup.relay.allowCustomRelayUrl': {
        settingsToggle: undefined,
    },
    'setup.relay.allowLocalRelayHost': {
        settingsToggle: undefined,
    },
    'setup.relay.allowRemoteSshRelayHost': {
        settingsToggle: undefined,
    },
    'setup.relayAccess.allowTailscale': {
        settingsToggle: undefined,
    },
    'setup.relayAccess.allowCloudflareTunnel': {
        settingsToggle: undefined,
    },
    'setup.machine.allowLocalMachineSetup': {
        settingsToggle: undefined,
    },
    'setup.machine.allowRemoteSshMachineSetup': {
        settingsToggle: undefined,
    },
    'setup.ssh.nativeTransport': {
        settingsToggle: undefined,
    },
    'setup.providers.allowProviderSetup': {
        settingsToggle: undefined,
    },
} as const satisfies Readonly<Record<FeatureId, FeaturePreferenceDefinition>>;
type TranslationKeyNoParams = Extract<(typeof UI_FEATURE_REGISTRY)[FeatureId], { settingsToggle: object }>['settingsToggle']['titleKey' | 'subtitleKey'];
export type UiFeatureDefinition = Omit<FeaturePreferenceDefinition, 'settingsToggle'> & Readonly<{
    settingsToggle?: Omit<NonNullable<FeaturePreferenceDefinition['settingsToggle']>, 'titleKey' | 'subtitleKey'> & Readonly<{ titleKey: TranslationKeyNoParams; subtitleKey: TranslationKeyNoParams }>;
}>;

export function getUiFeatureDefinition(featureId: FeatureId): UiFeatureDefinition {
    return UI_FEATURE_REGISTRY[getCanonicalFeatureId(featureId)];
}

type FeatureToggleSettings = Readonly<{
    experiments?: boolean | null | undefined;
    featureToggles?: Record<string, boolean> | null | undefined;
}>;

export type UiFeatureToggleDefinition = Readonly<{
    featureId: FeatureId;
    isExperimental: boolean;
    defaultEnabled: boolean;
    serverVisibilityScope: UiFeatureToggleServerVisibilityScope;
    titleKey: TranslationKeyNoParams;
    subtitleKey: TranslationKeyNoParams;
}>;

export function listUiFeatureToggleDefinitions(): ReadonlyArray<UiFeatureToggleDefinition> {
    const out: UiFeatureToggleDefinition[] = [];
    for (const [featureIdRaw, def] of Object.entries(UI_FEATURE_REGISTRY)) {
        const featureId = featureIdRaw as FeatureId;
        const toggle = def.settingsToggle as UiFeatureDefinition['settingsToggle'];
        if (!toggle?.showInSettings) continue;
        out.push({
            featureId,
            isExperimental: toggle.isExperimental,
            defaultEnabled: toggle.defaultEnabled,
            serverVisibilityScope: toggle.serverVisibilityScope ?? 'main_selection',
            titleKey: toggle.titleKey,
            subtitleKey: toggle.subtitleKey,
        });
    }
    return out;
}

export function resolveUiFeatureToggleEnabled<TSettings extends FeatureToggleSettings>(settings: TSettings, featureId: FeatureId): boolean {
    const def = getUiFeatureDefinition(featureId);
    const toggle = def.settingsToggle;
    if (!toggle) return true;

    if (toggle.isExperimental && settings.experiments !== true) return false;

    const map = settings.featureToggles && typeof settings.featureToggles === 'object'
        ? settings.featureToggles
        : null;
    const explicit = map?.[toggle.preferenceKey ?? getCanonicalFeatureId(featureId)];
    if (typeof explicit === 'boolean') return explicit;

    return toggle.defaultEnabled === true;
}

export function buildUiFeatureToggleDefaults(params: { experimentalOnly: boolean }): Record<string, boolean> {
    const defaults: Record<string, boolean> = {};
    for (const [featureIdRaw, def] of Object.entries(UI_FEATURE_REGISTRY)) {
        const featureId = featureIdRaw as FeatureId;
        const toggle = def.settingsToggle;
        if (!toggle?.showInSettings) continue;
        if (params.experimentalOnly && !toggle.isExperimental) continue;
        defaults['preferenceKey' in toggle ? toggle.preferenceKey : featureId] = toggle.defaultEnabled === true;
    }
    return defaults;
}

/** UI and declared Actions share the same cascading disable intent. */
export function buildUiFeatureToggleChange(settings: FeatureToggleSettings, featureId: FeatureId, enabled: boolean) {
    featureId = getCanonicalFeatureId(featureId);
    const preferenceKey = getUiFeatureDefinition(featureId).settingsToggle?.preferenceKey ?? featureId;
    const featureToggles: Record<string, boolean> = { ...settings.featureToggles, [preferenceKey]: enabled };
    if (!enabled) {
        const definitions = listUiFeatureToggleDefinitions();
        const queue: FeatureId[] = [featureId];
        const visited = new Set(queue);
        while (queue.length > 0) {
            const current = queue.shift()!;
            for (const definition of definitions) {
                if (visited.has(definition.featureId) || !getFeatureDependencies(definition.featureId).includes(current)) continue;
                visited.add(definition.featureId);
                featureToggles[definition.featureId] = false;
                queue.push(definition.featureId);
            }
        }
    }
    return { featureToggles };
}

/** Turning experiments on seeds the registry defaults, just as the rendered control does. */
export function buildUiFeatureExperimentsChange(settings: FeatureToggleSettings, enabled: boolean) {
    return { experiments: enabled, ...(enabled ? {
        featureToggles: { ...buildUiFeatureToggleDefaults({ experimentalOnly: true }), ...settings.featureToggles },
    } : {}) };
}

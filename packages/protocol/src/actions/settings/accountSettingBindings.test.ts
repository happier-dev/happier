import { describe, expect, it } from 'vitest';
import { accountSettingsParse } from '../../account/settings/accountSettings.js';
import { readPortableAccountSettingBindingV1, resolveTerminalHost, scmBackendDefaultDiffStorage, scmGitRoutingStorage } from './accountSettingBindings.js';
import { buildMachineTerminalHostSettingMutation, readMachineTerminalHostSetting } from './machineTerminalHostSetting.js';
import { prepareDefaultProviderStateSharingChangeV1, readProviderStateSharingRiskAgentIdsV1 } from './providerStateSharingMutations.js';
import { resolveUiFeatureToggleEnabled } from './featurePreferenceMutations.js';
import { readBuiltInSettingDeclarationV1, buildBuiltInAccountSettingMutationV1, parseBuiltInAccountSettingValueV1 } from './settingsDeclarations.js';

function binding(owner: string, ...options: string[]) {
    const result = readPortableAccountSettingBindingV1({ storage: { owner, options } });
    expect(result).not.toBeNull();
    return result!;
}

describe('portable coupled Account setting mutations', () => {
    it('resets a migrated commit-message choice through the runner preference alone', () => {
        const owner = binding('sourceControl.commitMessageAgent');
        const legacy = { favoriteMachines: ['neighbor'], scmCommitMessageGeneratorBackendId: 'codex' };
        expect(owner.read(accountSettingsParse(legacy))).toMatchObject({ modelSelection: { agentTargetKey: 'agent:happier.agent.codex/codex' } });
        const reset = owner.parse(owner.read(accountSettingsParse({})));
        if (!reset.success) throw new Error('reset value refused');
        expect(owner.mutate(accountSettingsParse(legacy), reset.value)).toEqual({
            scmCommitMessageGeneratorRunnerV1: null,
        });
        expect(accountSettingsParse(legacy)).not.toHaveProperty('scmCommitMessageGeneratorBackendId');
    });
    it('enables and updates one exact external auto-link source without replacing sibling policies or settings', () => {
        const declaration = readBuiltInSettingDeclarationV1('externalSessions.autoLinkSources');
        if (!declaration) throw new Error('Missing exact auto-link source declaration');
        const identity = { machineId: 'machine-1', qualifiedIdentity: { v: 1 as const,
            agent: { pluginId: 'happier.agent.codex', localId: 'codex' }, source: { kind: 'codexHome', contractVersion: 1 } },
            sourcePolicyId: `es-source-policy:v1:${'a'.repeat(64)}` };
        const sibling = { ...identity, machineId: 'machine-2', enabledAtMs: 2 };
        const settings = accountSettingsParse({ externalSessionsSettingsV1: { v: 1, keepPassivelyFollowingAfterRestart: true,
            autoLinkSourcePolicies: [sibling], futureNested: { revision: 2 } } });
        const policy = { ...identity, enabledAtMs: 10 };
        expect(parseBuiltInAccountSettingValueV1(declaration, policy)).toEqual({ success: true, value: policy });
        const enabled = buildBuiltInAccountSettingMutationV1(declaration, settings, policy);
        expect(enabled).toEqual({ externalSessionsSettingsV1: {
            ...settings.externalSessionsSettingsV1, autoLinkSourcePolicies: [sibling, policy],
        } });
        const latest = accountSettingsParse({ ...settings, ...enabled });
        const updated = { ...policy, enabledAtMs: 20 };
        expect(buildBuiltInAccountSettingMutationV1(declaration, latest, updated)).toEqual({ externalSessionsSettingsV1: {
            ...settings.externalSessionsSettingsV1, autoLinkSourcePolicies: [sibling, updated],
        } });
        expect(buildBuiltInAccountSettingMutationV1(declaration, latest, identity)).toEqual({ externalSessionsSettingsV1: {
            ...settings.externalSessionsSettingsV1, autoLinkSourcePolicies: [sibling],
        } });
        for (const invalid of [{ ...policy, enabledAtMs: -1 }, { ...policy, enabledAtMs: 1.5 },
            { ...policy, enabledAtMs: 'now' }, { ...policy, extra: true }]) {
            expect(parseBuiltInAccountSettingValueV1(declaration, invalid)).toEqual({ success: false });
            expect(buildBuiltInAccountSettingMutationV1(declaration, settings, invalid)).toBeNull();
        }
    });

    it('removes only the exact external auto-link source through its declared owner', () => {
        const declaration = readBuiltInSettingDeclarationV1('externalSessions.autoLinkSources');
        expect(declaration).not.toBeNull();
        if (!declaration) throw new Error('Missing exact auto-link source declaration');
        const owner = readPortableAccountSettingBindingV1(declaration);
        expect(owner).not.toBeNull();
        if (!owner) throw new Error('Missing source-policy owner');
        const identity = { machineId: 'machine-1', qualifiedIdentity: { v: 1 as const,
            agent: { pluginId: 'happier.agent.codex', localId: 'codex' }, source: { kind: 'codexHome', contractVersion: 1 } },
            sourcePolicyId: `es-source-policy:v1:${'a'.repeat(64)}` };
        const sibling = { ...identity, machineId: 'machine-2' };
        const settings = accountSettingsParse({ externalSessionsSettingsV1: { v: 1, keepPassivelyFollowingAfterRestart: true,
            autoLinkSourcePolicies: [{ ...identity, enabledAtMs: 1 }, { ...sibling, enabledAtMs: 2 }] } });
        expect(owner.parse(identity)).toEqual({ success: true, value: identity });
        expect(owner.mutate(settings, identity)).toEqual({ externalSessionsSettingsV1: {
            ...settings.externalSessionsSettingsV1, autoLinkSourcePolicies: [{ ...sibling, enabledAtMs: 2 }],
        } });
        const retained = {
            ...settings.externalSessionsSettingsV1,
            futureNested: { revision: 2 },
        };
        expect(buildBuiltInAccountSettingMutationV1(declaration, { externalSessionsSettingsV1: retained }, identity))
            .toEqual({ externalSessionsSettingsV1: {
                ...retained,
                autoLinkSourcePolicies: [{ ...sibling, enabledAtMs: 2 }],
            } });
        expect(owner.parse({ ...identity, sourcePolicyId: 'not-a-policy' }).success).toBe(false);
        expect(owner.parse({ ...identity, enabled: true }).success).toBe(false);
    });

    it('sets and clears one qualified pool pace target while preserving other existing targets', () => {
        const declaration = readBuiltInSettingDeclarationV1('session.providerLimits.poolPaceTarget');
        if (!declaration) throw new Error('Missing pool pace target declaration');
        const pool = { service: { pluginId: 'happier.agent.claude', localId: 'claude-subscription' }, groupId: 'work' };
        const scope = { kind: 'pool' as const, group: pool };
        const initial = accountSettingsParse({ usagePacingTargetsV1: [
            { id: 'personal', scope: { kind: 'personal' }, utilizationFraction: 0.9 },
            { id: 'work-daily', scope, meterId: 'daily', utilizationFraction: 0.5 },
            { id: 'other-provider', scope: { ...scope, group: {
                ...pool, service: { pluginId: 'happier.agent.codex', localId: 'codex-subscription' },
            } }, utilizationFraction: 0.4 },
        ] });
        const accountOwner = readPortableAccountSettingBindingV1(declaration);
        if (!accountOwner) throw new Error('Missing pool pace target owner');

        const intent = { group: pool, utilizationFraction: 0.75 };
        expect(parseBuiltInAccountSettingValueV1(declaration, intent)).toEqual({ success: true, value: intent });
        const delta = buildBuiltInAccountSettingMutationV1(declaration, initial, intent);
        const updated = accountSettingsParse({ ...initial, ...delta });
        expect(updated.usagePacingTargetsV1.slice(0, 3)).toEqual(initial.usagePacingTargetsV1);
        expect(accountOwner.read(updated)).toEqual([
            { group: { ...pool, service: { pluginId: 'happier.agent.codex', localId: 'codex-subscription' } }, utilizationFraction: 0.4 },
            intent,
        ]);
        const replaced = buildBuiltInAccountSettingMutationV1(declaration, updated, { ...intent, utilizationFraction: 1.2 });
        const latest = accountSettingsParse({ ...updated, ...replaced });
        expect(latest.usagePacingTargetsV1).toHaveLength(4);
        expect(latest.usagePacingTargetsV1.at(-1)).toMatchObject({ id: updated.usagePacingTargetsV1.at(-1)?.id, utilizationFraction: 1.2 });
        expect(buildBuiltInAccountSettingMutationV1(declaration, latest, { ...intent, utilizationFraction: null }))
            .toEqual({ usagePacingTargetsV1: initial.usagePacingTargetsV1 });
        expect(parseBuiltInAccountSettingValueV1(declaration, { ...intent, utilizationFraction: -0.1 })).toEqual({ success: false });
    });

    it('reads one effective target from repeated unmetered records at the same qualified pool', () => {
        const declaration = readBuiltInSettingDeclarationV1('session.providerLimits.poolPaceTarget')!;
        const owner = readPortableAccountSettingBindingV1(declaration)!;
        const group = { service: { pluginId: 'happier.agent.claude', localId: 'claude-subscription' }, groupId: 'team' };
        const scope = { kind: 'pool' as const, group };
        const initial = accountSettingsParse({ usagePacingTargetsV1: [
            { id: 'earlier', scope, utilizationFraction: 0.5 },
            { id: 'later', scope, utilizationFraction: 0.75 },
            { id: 'daily', scope, meterId: 'daily', utilizationFraction: 0.9 },
        ] });
        expect(initial.usagePacingTargetsV1).toHaveLength(3);
        expect(owner.read(initial)).toEqual([{ group, utilizationFraction: 0.75 }]);

        const value = { group, utilizationFraction: 0.6 };
        const updated = accountSettingsParse({ ...initial, ...owner.mutate(initial, value) });
        expect(updated.usagePacingTargetsV1).toHaveLength(2);
        expect(owner.read(updated)).toEqual([value]);
        expect(owner.mutate(initial, { group, utilizationFraction: null })).toEqual({
            usagePacingTargetsV1: [initial.usagePacingTargetsV1[2]],
        });
    });

    it('admits a custom notification quiet-hours schedule through the existing Account setting authority', () => {
        const owner = binding('accountNotificationStorageBinding', 'quietHours');
        const before = accountSettingsParse({ attentionDeliveryPolicyV1: { quietHours: { enabled: true, timezone: 'UTC',
            windows: [{ startLocalTime: '12:00', endLocalTime: '13:00' }] }, foregroundBehavior: 'off' } });
        const value = { enabled: true, timezone: 'Europe/Amsterdam', windows: [
            { startLocalTime: '21:30', endLocalTime: '06:45', days: ['mon', 'fri'] },
            { startLocalTime: '12:00', endLocalTime: '13:00', days: ['sun'] },
        ] };
        const parsed = owner.parse(value);
        expect(parsed.success).toBe(true);
        if (!parsed.success) throw new Error('Custom quiet hours must be admitted');
        expect(owner.mutate(before, parsed.value)?.attentionDeliveryPolicyV1).toEqual({
            ...before.attentionDeliveryPolicyV1, quietHours: value,
        });
        for (const bad of [
            { ...value, timezone: '' },
            { ...value, windows: [{ startLocalTime: '24:00', endLocalTime: '07:00' }] },
            { ...value, windows: [{ startLocalTime: '22:00', endLocalTime: '07:00', days: ['funday'] }] },
            { ...value, unexpected: true },
        ]) expect(owner.parse(bad).success).toBe(false);
        expect(owner.parse('nightly').success).toBe(true);
        expect(owner.parse('off').success).toBe(true);
    });

    it('rejects an unevaluable quiet-hours timezone at the declarative Account write boundary without changing historical reads', () => {
        const value = { enabled: true, timezone: 'Not/A_Timezone', windows: [
            { startLocalTime: '22:00', endLocalTime: '07:00', days: ['mon'] },
        ] };
        const historical = accountSettingsParse({ attentionDeliveryPolicyV1: { quietHours: value } });
        expect(historical.attentionDeliveryPolicyV1.quietHours).toEqual(value);
        const declaration = readBuiltInSettingDeclarationV1('notifications.quietHoursAccount');
        expect(declaration).toBeDefined();
        if (!declaration) throw new Error('The canonical quiet-hours declaration must be present');
        expect(buildBuiltInAccountSettingMutationV1(declaration, historical, value)).toBeNull();
    });

    it('writes one scalar layout and rejects the retired third layout', () => {
        const settings = accountSettingsParse({ sessionListLayoutV1: 'projects' });
        const declaration = readBuiltInSettingDeclarationV1('session.list.layout');
        expect(declaration).toBeDefined();
        if (!declaration) throw new Error('The canonical layout Action declaration must be present');
        expect(parseBuiltInAccountSettingValueV1(declaration, 'active_inactive')).toEqual({ success: false });
        expect(buildBuiltInAccountSettingMutationV1(declaration, settings, 'active_inactive')).toBeNull();
        const delta = buildBuiltInAccountSettingMutationV1(declaration, settings, 'recent_activity');
        expect(delta).toEqual({ sessionListLayoutV1: 'recent_activity' });
        expect(accountSettingsParse({ ...settings, ...delta }).sessionListLayoutV1).toBe('recent_activity');
        for (const anchor of ['session.layout', 'session.ordering', 'session.folderView', 'session.activeGrouping', 'session.attentionPromotion']) {
            expect(readBuiltInSettingDeclarationV1(anchor)).toBeNull();
        }
    });
    it.each(['collapsed', 'expanded'] as const)('rebases one %s tool detail choice and clears only its named override', kind => {
        const owner = binding('toolDetailOverrideStorage', kind);
        const key = kind === 'collapsed' ? 'toolViewDetailLevelByToolName' : 'toolViewExpandedDetailLevelByToolName';
        const before = accountSettingsParse({ toolViewDetailLevelByToolName: { Bash: 'summary', Read: 'summary' },
            toolViewExpandedDetailLevelByToolName: { Bash: 'summary', Read: 'summary' } });
        expect(owner.read(before)).toEqual({ Bash: 'summary', Read: 'summary' });
        const bash = { toolName: 'Bash', detailLevel: 'full' };
        expect(owner.parse(bash)).toEqual({ success: true, value: bash });
        const first = accountSettingsParse({ ...before, ...owner.mutate(before, bash) });
        const second = accountSettingsParse({ ...first, ...owner.mutate(first, { toolName: 'Read', detailLevel: 'full' }) });
        expect(second[key]).toEqual({ Bash: 'full', Read: 'full' });
        expect(owner.mutate(second, { toolName: 'Bash', detailLevel: 'default' })).toEqual({ [key]: { Read: 'full' } });
        const external = { toolName: 'mcp__acme__inspect', detailLevel: 'full' };
        expect(owner.parse(external)).toEqual({ success: true, value: external });
        for (const invalid of [{ Bash: 'full' }, { toolName: 1, detailLevel: 'full' },
            { toolName: 'Bash', detailLevel: 'unknown' }, { toolName: 'Bash', detailLevel: true },
            { toolName: 'Bash', detailLevel: 'full', extra: true }, { toolName: 'x'.repeat(1025), detailLevel: 'default' }]) {
            expect(owner.parse(invalid)).toEqual({ success: false });
        }
        if (kind === 'expanded') expect(owner.parse({ toolName: 'Bash', detailLevel: 'title' })).toEqual({ success: false });
    });
    it('admits external SCM routing and clears its qualified selection when choosing built-in Git', () => {
        const settings = accountSettingsParse({ scmGitRepoPreferredBackend: 'sapling', scmPushRejectPolicy: 'manual' });
        const external = scmGitRoutingStorage.parse('acme.scm/stacked');
        expect(external.success).toBe(true);
        if (!external.success) throw new Error('External SCM routing must be admitted');
        const selected = accountSettingsParse({ ...settings, ...scmGitRoutingStorage.mutate(settings, external.value) });
        expect(selected.scmGitRepoPreferredBackendQualifiedId).toBe('acme.scm/stacked');
        expect(scmGitRoutingStorage.read(selected)).toBe('acme.scm/stacked');
        const builtin = accountSettingsParse({ ...selected, ...scmGitRoutingStorage.mutate(selected, 'happier.scm.backend.git/git') });
        expect(builtin).toMatchObject({ scmGitRepoPreferredBackend: 'git', scmGitRepoPreferredBackendQualifiedId: null, scmPushRejectPolicy: 'manual' });
    });
    it('preserves an open backend id that matches an Object prototype property', () => {
        const settings = accountSettingsParse({ scmDefaultDiffModeByBackend: { neighbor: 'included' } });
        expect(scmBackendDefaultDiffStorage.mutate(settings, { backendId: 'constructor', mode: 'both' }))
            .toEqual({ scmDefaultDiffModeByBackend: { neighbor: 'included', constructor: 'both' } });
    });
    it.each(['git', 'happier.scm.backend.git/git'])('writes the canonical diff preference and removes its stale alias for %s', backendId => {
        const settings = accountSettingsParse({ scmDefaultDiffModeByBackend: {
            git: 'included', 'happier.scm.backend.git/git': 'pending', neighbor: 'both',
        } });
        const intent = scmBackendDefaultDiffStorage.parse({ backendId, mode: 'both' });
        expect(intent.success).toBe(true);
        if (!intent.success) throw new Error('Expected valid diff preference');
        const delta = scmBackendDefaultDiffStorage.mutate(settings, intent.value);
        expect(accountSettingsParse({ ...settings, ...delta }).scmDefaultDiffModeByBackend).toEqual({
            'happier.scm.backend.git/git': 'both', neighbor: 'both',
        });
    });
    it('prepares sharing through the portable owner and retires its replay with the captured context', async () => {
        const settings = accountSettingsParse({});
        const selected = binding('connectedServicesAgentSignIn.sharingState');
        expect('prepare' in selected).toBe(true);
        if (!('prepare' in selected) || typeof selected.prepare !== 'function') return;
        let current = true;
        const result = await selected.prepare(settings, false, {}, { isCurrent: () => current });
        expect(result.status).toBe('prepared');
        if (result.status !== 'prepared') return;
        expect(result.mutate(settings)?.connectedServicesProviderStateSharingSettingsV1?.defaults.stateMode).toBe('isolated');
        current = false;
        expect(result.mutate(settings)).toBeNull();
    });
    it('allows isolated state and preacknowledged sharing without manufacturing new consent', async () => {
        const current = accountSettingsParse({}).connectedServicesProviderStateSharingSettingsV1;
        const isolated = await prepareDefaultProviderStateSharingChangeV1(current, false, {});
        expect(isolated.status).toBe('prepared');
        if (isolated.status === 'prepared') expect(isolated.mutate(current)?.defaults.stateMode).toBe('isolated');
        const services = { readProviderStateSharingRiskAgentIds: () => ['codex'] };
        expect(await prepareDefaultProviderStateSharingChangeV1(current, true, services)).toEqual({ status: 'confirmation_required', agentIds: ['codex'] });
        const acknowledged = { ...current, acknowledgedRisksByAgentId: { codex: { sharedStatePrivacy: true as const } } };
        const shared = await prepareDefaultProviderStateSharingChangeV1(acknowledged, true, services);
        expect(shared.status).toBe('prepared');
        if (shared.status === 'prepared') expect(shared.mutate(acknowledged)?.defaults.stateMode).toBe('shared');
    });
    it('preserves CAS siblings after named risk consent and refuses a newly unacknowledged catalog risk', async () => {
        const current = accountSettingsParse({}).connectedServicesProviderStateSharingSettingsV1;
        let agents = [{ agentId: 'codex', capability: { state: { supported: true, modes: ['shared'], sharedStatePrivacyRiskAcknowledgementRequired: true } } }];
        let consented: readonly string[] = [];
        const prepared = await prepareDefaultProviderStateSharingChangeV1(current, true, {
            readProviderStateSharingRiskAgentIds: () => readProviderStateSharingRiskAgentIdsV1(agents),
            confirmProviderStateSharingRiskAgents: async ids => { consented = ids; return true; },
        });
        expect(consented).toEqual(['codex']);
        expect(prepared.status).toBe('prepared');
        if (prepared.status !== 'prepared') return;
        const latest = { ...current, defaults: { ...current.defaults, configMode: 'copied' as const },
            acknowledgedRisksByAgentId: { claude: { sharedStatePrivacy: true as const } } };
        expect(prepared.mutate(latest)).toEqual({ ...latest, defaults: { ...latest.defaults, stateMode: 'shared' },
            acknowledgedRisksByAgentId: { ...latest.acknowledgedRisksByAgentId, codex: { sharedStatePrivacy: true } } });
        agents = [...agents, { agentId: 'new-agent', capability: { state: { supported: true, modes: ['shared'], sharedStatePrivacyRiskAcknowledgementRequired: true } } }];
        expect(prepared.mutate(latest)).toBeNull();
    });
    it('preserves per-machine routing and profile favorites when editing account choices', () => {
        const settings = accountSettingsParse({ favoriteProfiles: ['work', '', 'personal'], peerMediationPreferencesV1: {
            v: 1, flows: {}, byMachineId: { laptop: { flows: { machine_rpc: { direct: 'enabled' } } } },
        } });
        const direct = binding('account.directConnections');
        expect(settings.peerMediationPreferencesV1.byMachineId.laptop?.flows.machine_rpc?.direct).toBe('enabled');
        expect(direct.mutate(settings, false)?.peerMediationPreferencesV1?.byMachineId).toEqual(settings.peerMediationPreferencesV1.byMachineId);
        expect(direct.parse('false').success).toBe(false);
        expect(binding('profiles.defaultEnvironment.showFirst').mutate(settings, true)).toEqual({ favoriteProfiles: ['work', 'personal', ''] });
    });
    it('seeds experiment defaults and cascades feature disables without discarding unrelated preferences', () => {
        const settings = accountSettingsParse({ featureToggles: { 'voice.agent': true, 'voice.daemonInference': true, custom: true } });
        expect(binding('featureToggle', 'voice').mutate(settings, false)?.featureToggles).toMatchObject({
            voice: false, 'voice.agent': false, 'voice.daemonInference': false, custom: true,
        });
        expect(binding('features.experimentalFeatures').mutate(settings, true)?.featureToggles).toMatchObject({
            'voice.agent': true, 'voice.daemonInference': true, 'zen.navigation': true, custom: true,
        });
    });
    it('restores explicit experimental choices and seeds only unset defaults when re-enabled', () => {
        const owner = binding('features.experimentalFeatures');
        const initial = accountSettingsParse({
            experiments: true,
            featureToggles: { 'app.ui.liveActivities': true, 'zen.navigation': false },
        });
        expect(resolveUiFeatureToggleEnabled(initial, 'app.ui.liveActivities')).toBe(true);
        const off = accountSettingsParse({ ...initial, ...owner.mutate(initial, false) });
        expect(resolveUiFeatureToggleEnabled(off, 'app.ui.liveActivities')).toBe(false);

        const reenabled = accountSettingsParse({ ...off, ...owner.mutate(off, true) });
        expect(resolveUiFeatureToggleEnabled(reenabled, 'app.ui.liveActivities')).toBe(true);
        expect(resolveUiFeatureToggleEnabled(reenabled, 'zen.navigation')).toBe(false);
        expect(reenabled.featureToggles['app.ui.homeScreenWidgets']).toBe(false);
    });
    it('leaves autonomous exchange transport support to the Home rather than an Account experiment toggle', () => {
        const settings = accountSettingsParse({ experiments: false });
        expect(resolveUiFeatureToggleEnabled(settings, 'sessions.autonomousExchange')).toBe(true);
        expect(readPortableAccountSettingBindingV1({ storage: {
            owner: 'featureToggle', options: ['sessions.autonomousExchange'],
        } })).toBeNull();
    });
    it.each(['voice.agent', 'voice.daemonInference'] as const)('defaults %s on and preserves explicit choices across Experiments changes', featureId => {
        const initial = accountSettingsParse({});
        expect(binding('featureToggle', featureId).read(initial)).toBe(true);
        for (const enabled of [false, true]) {
            const settings = accountSettingsParse({ featureToggles: { [featureId]: enabled, custom: true } });
            for (const experiments of [false, true]) {
                const changed = accountSettingsParse({ ...settings, ...binding('features.experimentalFeatures').mutate(settings, experiments) });
                expect(changed.featureToggles[featureId]).toBe(enabled);
                expect(changed.featureToggles.custom).toBe(true);
                expect(resolveUiFeatureToggleEnabled(changed, featureId)).toBe(enabled);
            }
        }
    });
    it('preserves custom glass opacity and solid surfaces when changing intensity', () => {
        const settings = accountSettingsParse({ glassBlurEnabled: true, glassSurfaceMaterials: {
            chrome: { blur: 'light', opacity: 0.3 }, sidebar: { blur: 'off', opacity: 1 },
            content: { blur: 'regular', opacity: 0.7 }, floating: { blur: 'strong', opacity: 0.2 },
        } });
        const glass = binding('glassIntensityStorageBinding');
        const delta = glass.mutate(settings, 'strong');
        expect(delta?.glassSurfaceMaterials?.chrome).toEqual({ blur: 'strong', opacity: 0.3 });
        expect(delta?.glassSurfaceMaterials?.sidebar).toEqual({ blur: 'off', opacity: 1 });
        expect(glass.parse('opaque').success).toBe(false);
    });
    it('changes the palette command preference without rewriting retired gates or another override', () => {
        const settings = accountSettingsParse({ commandPaletteEnabled: false,
            keyboardShortcutOverridesV1: { 'composer.focus': [{ binding: 'Alt+J' }] } });
        const command = binding('commandStorage', 'commandPalette.open');
        expect(command.read(settings)).toEqual({ enabled: true, binding: null });
        const delta = command.mutate(settings, { enabled: false, binding: 'Mod+P' });
        expect(delta).not.toHaveProperty('commandPaletteEnabled');
        expect(delta?.keyboardShortcutDisabledCommandIdsV1).toEqual(['commandPalette.open']);
        expect(delta?.keyboardShortcutOverridesV1).toEqual({ 'composer.focus': [{ binding: 'Alt+J' }], 'commandPalette.open': [{ binding: 'Mod+P' }] });
        expect(command.parse({ enabled: true, binding: 'Mod+', unknown: true }).success).toBe(false);
        expect(command.parse({ enabled: true, binding: 'Mod+' }).success).toBe(false);
    });
    it('toggles a command without rewriting its multiple platform-qualified bindings', () => {
        const settings = accountSettingsParse({ keyboardShortcutOverridesV1: {
            'commandPalette.open': [{ binding: 'Mod+K', platforms: ['macos'], allowInEditable: true },
                { binding: 'Ctrl+P', platforms: ['windows'], blockedSurfaces: ['native'] }],
            'composer.focus': [{ binding: 'Alt+J' }],
        } });
        const command = binding('commandStorage', 'commandPalette.open');
        const intent = command.parse({ enabled: false });
        expect(intent.success).toBe(true);
        if (!intent.success) throw new Error('Command toggles must not require a binding change');
        const delta = command.mutate(settings, intent.value);
        expect(accountSettingsParse({ ...settings, ...delta })).toMatchObject({
            keyboardShortcutDisabledCommandIdsV1: ['commandPalette.open'],
            keyboardShortcutOverridesV1: settings.keyboardShortcutOverridesV1,
        });
        expect(delta?.keyboardShortcutOverridesV1).toBeUndefined();
        const reset = command.mutate(settings, { enabled: true, binding: null });
        expect(reset?.keyboardShortcutOverridesV1).toEqual({ 'composer.focus': [{ binding: 'Alt+J' }] });
        expect(command.parse({ enabled: true, unsupported: true }).success).toBe(false);
    });
    it('resets one retention category without accepting an absolute allocation deadline', () => {
        const settings = accountSettingsParse({ machineRetentionDefaultsV1: { v: 1,
            local: { retention: { kind: 'until-delete' }, wakeOnAcceptedMessage: false },
            unknown: { retention: { kind: 'unused', afterMs: 60000, effect: 'stop' }, wakeOnAcceptedMessage: true },
        } });
        const retention = binding('categoryBinding', 'local');
        expect(retention.mutate(settings, null)?.machineRetentionDefaultsV1).toEqual({ v: 1, unknown: settings.machineRetentionDefaultsV1.unknown });
        expect(retention.parse({ retention: { kind: 'deadline', at: 100, effect: 'stop' }, wakeOnAcceptedMessage: false }).success).toBe(false);
    });
    it('retains shared-state choices when editing config and never bypasses consent', () => {
        const initial = accountSettingsParse({});
        const sharing = initial.connectedServicesProviderStateSharingSettingsV1;
        const settings = { ...initial, connectedServicesProviderStateSharingSettingsV1: {
            ...sharing, defaults: { ...sharing.defaults, stateMode: 'shared' as const },
        } };
        const config = binding('connectedServicesAgentSignIn.sharingConfig');
        expect(config.mutate(settings, 'copied')?.connectedServicesProviderStateSharingSettingsV1).toEqual({
            ...settings.connectedServicesProviderStateSharingSettingsV1,
            defaults: { ...settings.connectedServicesProviderStateSharingSettingsV1.defaults, configMode: 'copied' },
        });
        expect(binding('connectedServicesAgentSignIn.sharingState').mutate(settings, true)).toBeNull();
    });
    it('writes both terminal host projections and enforces the canonical agent-id string boundary', () => {
        const settings = accountSettingsParse({ sessionTerminalHost: 'legacy', sessionUseTmux: true });
        expect(binding('terminalHostStorage').read(settings)).toBe('tmux');
        expect(binding('terminalHostStorage').mutate(settings, 'zellij')).toEqual({ sessionTerminalHost: 'zellij', sessionUseTmux: false });
        expect(binding('sourceControl.commitMessageAgent').parse('x'.repeat(257)).success).toBe(false);
    });
    it.each(['herdr_core', 'agent_manager'] as const)('uses %s as a machine override and retains the account fallback', (host) => {
        const settings = accountSettingsParse({ sessionTerminalHost: 'herdr' });
        const patch = buildMachineTerminalHostSettingMutation(settings, 'target-machine', { host });
        expect(patch).not.toBeNull();
        const updated = accountSettingsParse({ ...settings, ...patch });
        expect(readMachineTerminalHostSetting(updated, 'target-machine').host).toBe(host);
        expect(resolveTerminalHost({ settings: updated, machineId: 'target-machine' })).toBe(host);
        expect(resolveTerminalHost({ settings: updated, machineId: 'other-machine' })).toBe('herdr');

        const reset = buildMachineTerminalHostSettingMutation(updated, 'target-machine', { host: null });
        expect(reset).not.toBeNull();
        const cleared = accountSettingsParse({ ...updated, ...reset });
        expect(readMachineTerminalHostSetting(cleared, 'target-machine').host).toBeNull();
        expect(resolveTerminalHost({ settings: cleared, machineId: 'target-machine' })).toBe('herdr');
    });
    it('keeps sibling prompt and recovery settings while editing their boolean controls', () => {
        const settings = accountSettingsParse({ codingPromptBehaviorV1: { responseOptions: 'agent', sessionTitleUpdates: 'initial' },
            usageLimitRecoverySettingsV1: { resumePromptMode: 'custom', customResumePrompt: 'Keep checking this job.' } });
        expect(settings.codingPromptBehaviorV1.sessionTitleUpdates).toBe('initial');
        expect(settings.usageLimitRecoverySettingsV1.customResumePrompt).toBe('Keep checking this job.');
        const response = binding('responseOptionsStorage');
        const delta = response.mutate(settings, false);
        expect(delta?.codingPromptBehaviorV1).toEqual({ ...settings.codingPromptBehaviorV1, responseOptions: 'disabled' });
        const recovery = binding('autoWaitStorage');
        expect(recovery.mutate(settings, true)?.usageLimitRecoverySettingsV1).toEqual({ ...settings.usageLimitRecoverySettingsV1, mode: 'auto_wait' });
        expect(recovery.parse('true').success).toBe(false);
    });
    it('keeps the other remote confirmation choice and rejects invalid input', () => {
        const settings = accountSettingsParse({ scmRemoteConfirmPolicy: 'push_only' });
        const pull = binding('remoteConfirmationStorage', 'pull');
        expect(pull.read(settings)).toBe(false);
        expect(pull.mutate(settings, true)).toEqual({ scmRemoteConfirmPolicy: 'always' });
        expect(pull.parse(1).success).toBe(false);
    });
    it('preserves hidden inline presentation and wizard siblings', () => {
        const settings = accountSettingsParse({ sessionThinkingInlinePresentation: 'full', newSessionWizardSectionPresentationV1: { machines: 'dropdown', models: 'list' } });
        expect(binding('thinkingDisplayStorageBinding').mutate(settings, 'hidden')).toEqual({ sessionThinkingDisplayMode: 'hidden' });
        expect(binding('presentationStorage', 'models').mutate(settings, 'auto')).toEqual({ newSessionWizardSectionPresentationV1: { machines: 'dropdown' } });
        expect(binding('thinkingDisplayStorageBinding').parse('inline').success).toBe(false);
    });
    it('replaces predecessor grouping intent and retires its mutation bindings', () => {
        const settings = accountSettingsParse({ sessionListOrderingModeV1: 'updated', sessionListInactiveGroupingV1: 'date' });
        const declaration = readBuiltInSettingDeclarationV1('session.list.layout');
        expect(declaration).not.toBeNull();
        if (!declaration) throw new Error('Missing canonical layout declaration');
        expect(buildBuiltInAccountSettingMutationV1(declaration, settings, 'projects')).toEqual({ sessionListLayoutV1: 'projects' });
        expect(readPortableAccountSettingBindingV1({ storage: { owner: 'sessionListLayoutStorageBinding' } })).toBeNull();
        expect(readPortableAccountSettingBindingV1({ storage: { owner: 'listChoiceStorage', options: ['sessionListFolderSortModeV1', 'folderSort'] } })).toBeNull();
    });
    it('normalizes gauge choice without rewriting the predecessor field', () => {
        const settings = accountSettingsParse({ sessionProviderUsageGaugeWindowMode: 'weekly' });
        const gauge = binding('gaugeWindowStorage');
        expect(gauge.read(settings)).toEqual(['weekly']);
        expect(gauge.parse(['daily', 'daily'])).toEqual({ success: true, value: ['daily'] });
        expect(gauge.mutate(settings, ['daily'])).toEqual({ sessionProviderUsageGaugeWindowModes: ['daily'] });
    });
    it('edits paired notification event leaves and keeps unrelated sounds and channels', () => {
        const initial = accountSettingsParse({});
        const push = initial.attentionDeliveryPolicyV1.channels.expo_push;
        const settings = { ...initial, attentionDeliveryPolicyV1: { ...initial.attentionDeliveryPolicyV1,
            channels: { ...initial.attentionDeliveryPolicyV1.channels, expo_push: { ...push,
                events: { ...push.events, permission_request: { ...push.events.permission_request, enabled: false } },
            } },
        } };
        const policy = settings.attentionDeliveryPolicyV1;
        const ready = binding('accountNotificationStorageBinding', 'ready');
        const edited = ready.mutate(settings, false)?.attentionDeliveryPolicyV1;
        expect(edited?.events.ready.enabled).toBe(false);
        expect(edited?.channels.expo_push.events.ready.enabled).toBe(false);
        expect(edited?.channels.expo_push.events.permission_request).toEqual(policy.channels.expo_push.events.permission_request);
        expect(edited?.sounds).toEqual(policy.sounds);
        expect(ready.parse('false').success).toBe(false);
        expect(binding('accountNotificationStorageBinding', 'quietHours').parse('custom').success).toBe(false);
    });
    it('stores the encrypted-only notification choice in the preview policy without touching its siblings', () => {
        const declaration = readBuiltInSettingDeclarationV1('accountSecurity.encryptedNotificationsOnly');
        if (!declaration) throw new Error('Missing encrypted-only notification declaration');
        expect(accountSettingsParse({}).attentionDeliveryPolicyV1.privacy.encryptedContentOnly).toBe(false);
        const settings = accountSettingsParse({ attentionDeliveryPolicyV1: { privacy: {
            defaultPreviewBehavior: 'include_preview', surfaces: { lock_screen: 'title_only' } } } });
        const owner = binding('accountNotificationStorageBinding', 'encryptedContentOnly');
        expect(owner.read(settings)).toBe(false);
        expect(parseBuiltInAccountSettingValueV1(declaration, 'true').success).toBe(false);
        const edited = buildBuiltInAccountSettingMutationV1(declaration, settings, true)?.attentionDeliveryPolicyV1;
        expect(edited?.privacy).toEqual({ defaultPreviewBehavior: 'include_preview', surfaces: { lock_screen: 'title_only' }, encryptedContentOnly: true });
        expect(edited?.channels).toEqual(settings.attentionDeliveryPolicyV1.channels);
        expect(owner.read({ ...settings, attentionDeliveryPolicyV1: edited! })).toBe(true);
        // A malformed stored value reads as off and keeps the preview choices beside it.
        const malformed = accountSettingsParse({ attentionDeliveryPolicyV1: { privacy: {
            defaultPreviewBehavior: 'include_preview', encryptedContentOnly: 'yes' } } });
        expect(malformed.attentionDeliveryPolicyV1.privacy).toMatchObject({ defaultPreviewBehavior: 'include_preview', encryptedContentOnly: false });
    });
    it('updates only the account-wide pace target while preserving per-meter targets', () => {
        const settings = accountSettingsParse({ usagePacingTargetsV1: [
            { id: 'specific', scope: { kind: 'personal' }, meterId: 'requests', utilizationFraction: 0.8 },
            { id: 'personal', scope: { kind: 'personal' }, utilizationFraction: 0.5 },
        ] });
        const pace = binding('personalPaceTargetStorage');
        expect(pace.mutate(settings, null)?.usagePacingTargetsV1).toEqual([settings.usagePacingTargetsV1[0]]);
        expect(pace.parse(-1).success).toBe(false);
    });
});

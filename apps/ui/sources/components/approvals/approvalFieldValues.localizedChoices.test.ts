import { afterAll, expect, it } from 'vitest';
import { getActionSpec } from '@happier-dev/protocol/actions/actionSpecs';
import { SKILL_CREATE_ACTION_ID_V1 } from '@happier-dev/protocol/prompts/library/skills/skillActionIdsV1';
import { skillFileFromBytesV1 } from '@happier-dev/protocol/prompts/library/skills/skillZipV1';
import { buildCustomProviderTemplate, createCustomProviderDraft } from '@/providers/authoring/state';
import { readBuiltinInputFieldTitle } from '@/text/builtinInputPrompts';
import { preloadTranslations, setPreferredLanguageFromSettings, t } from '@/text';
import { describeApprovalActionFields, describeApprovalRequestFields, formatFieldChoice } from './approvalFieldValues';

afterAll(() => setPreferredLanguageFromSettings('en'));

it('uses Settings vocabulary and preserves the exact pool identities in Technical details', async () => {
    await preloadTranslations('de');
    setPreferredLanguageFromSettings('de');
    const review = describeApprovalRequestFields({
        actionId: 'connectedServices.pools.create',
        actionArgs: {
            service: { pluginId: 'happier.agent.codex', localId: 'openai-codex' },
            group: {
                groupId: 'pool-literal', displayName: 'Name written by the requester',
                policy: {
                    strategy: 'expiry_first', recoveryMode: 'switch_or_wait', resumePromptMode: 'standard',
                    preTurnProbeMode: 'when_stale', preTurnProbeOrder: 'current_first_then_candidates',
                },
            },
        },
    });
    const entries = review.rows.flatMap(row => row.kind === 'value' ? row.entries ?? [] : []);
    expect(entries.filter(entry => entry.technical).map(entry => entry.value)).toEqual(expect.arrayContaining([
        'happier.agent.codex', 'openai-codex', 'pool-literal',
    ]));
    expect(entries.filter(entry => !entry.technical).map(entry => entry.value)).toEqual(expect.arrayContaining([
        'Name written by the requester',
        t('connectedServicesPool.strategyExpiryFirst'),
        t('connectedServices.detail.groupDetail.recoveryModeSwitchOrWaitSubtitle'),
        t('settingsSession.usageLimitRecovery.resumePromptStandardTitle'),
        t('actionPresentation.fieldLabels.Check when stale'),
        t('actionPresentation.fieldLabels.Current account first, then candidates'),
    ]));
});

it('reads pending Provider and Role choices in the language of their controls', async () => {
    await preloadTranslations('de');
    setPreferredLanguageFromSettings('de');
    expect(formatFieldChoice('manualModelPolicy', 'allowed')).toEqual({ label: t('settingsActions.modes.allowed') });
    expect(formatFieldChoice('runsAs', { kind: 'session' })).toEqual({ label: t('roles.settings.runsAsSession') });
    expect(formatFieldChoice('workspaceWrites', 'deny')).toEqual({ label: t('notifications.actions.deny') });
    expect(formatFieldChoice('workspaceWrites', 'ask')).toEqual({ label: 'Nach Rückfrage' });
    expect(formatFieldChoice('intent', 'review', 'execution.run.start')).toEqual({ label: t('runPage.intentTitles.review') });
    expect(formatFieldChoice('secondOpinion', 'off')).toEqual({ label: t('roles.settings.secondOpinionOff') });
    expect(formatFieldChoice('expectedRevision', 'absent', 'launch_profiles.create')).toEqual({ label: t('homeSettings.row.notSet') });
    expect(formatFieldChoice('displayName', 'off')).toBeNull();
});

it('resolves the reported technical and ordinary labels from existing German catalogs', async () => {
    await preloadTranslations('de');
    const labels = [
        'Artifact', 'Builtin', 'Can delegate to other roles', 'Content kind', 'Context', 'Create intent key',
        'Created at', 'Home id', 'Manual model policy', 'New pool', 'Pool id', 'Profile',
        'Reviewed revision', 'Size bytes', 'Unix mode', 'Updated at', 'Workflow trigger set', 'Workflow triggers',
    ];
    expect(labels.filter(label => !readBuiltinInputFieldTitle(label, 'de'))).toEqual([]);
});

it('omits text encoding while identifying a binary Skill attachment in pending and reopened reviews', async () => {
    await preloadTranslations('de');
    setPreferredLanguageFromSettings('de');
    const text = '# Review skill';
    const actionId = SKILL_CREATE_ACTION_ID_V1;
    const actionArgs = {
        name: 'review-skill',
        files: [
            skillFileFromBytesV1('SKILL.md', new TextEncoder().encode(text)),
            skillFileFromBytesV1('asset.bin', new Uint8Array([0xff, 0, 0xfe])),
        ],
    };
    const retained = getActionSpec(actionId).approvalPresentation?.projectInput?.(actionArgs);
    const readings = [
        describeApprovalActionFields({ actionId, actionArgs }),
        describeApprovalRequestFields({ actionId, actionArgs }),
        describeApprovalRequestFields({ actionId, actionArgs: retained, status: 'executed' }),
    ];
    for (const review of readings) {
        expect(review.unrepresentable).toBeNull();
        const entries = review.rows.flatMap(row => row.kind === 'value' ? row.entries ?? [] : []);
        expect(entries.map(entry => entry.value)).toEqual(expect.arrayContaining(['SKILL.md', text, 'asset.bin', t('files.binaryFile')]));
        expect(entries.filter(entry => entry.label === t('actionPresentation.fieldLabels.Content kind')).map(entry => entry.value))
            .toEqual([t('files.binaryFile')]);
    }
});

it('uses Polish Settings names for custom Provider choices while preserving an unnamed protocol', async () => {
    await preloadTranslations('pl');
    setPreferredLanguageFromSettings('pl');
    const template = buildCustomProviderTemplate({
        ...createCustomProviderDraft('openai-chat'), name: 'Review gateway', baseUrl: 'https://models.example.test/v1',
        requiresApiKey: false, catalog: 'manual',
    });
    const endpoints = template.endpointTemplates.map(endpoint => ({ ...endpoint, id: 'vendor-endpoint', protocol: 'vendor-protocol' }));
    const review = describeApprovalRequestFields({
        actionId: 'providers.connections.create_custom',
        actionArgs: {
            action: 'createCustom', connectionId: 'review-gateway',
            template: { ...template, endpointTemplates: [...template.endpointTemplates, ...endpoints] },
            savedSecretId: null, enable: false,
        },
    });
    expect(review.unrepresentable).toBeNull();
    const entries = review.rows.flatMap(row => row.kind === 'value' ? row.entries ?? [] : []);
    expect(entries.map(entry => entry.value)).toContain(t('settingsProviders.authoring.fetchModelsNo'));
    expect(entries.map(entry => entry.value)).not.toContain('manual');
    expect(review.rows.find(row => row.path === 'template.endpointTemplates.[].protocol')).toMatchObject({
        kind: 'value',
        value: [t('settingsProviders.authoring.protocol.openai-chat.title'), 'vendor-protocol'].join(', '),
    });
});

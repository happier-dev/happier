import { afterAll, expect, it } from 'vitest';
import { readBuiltinInputFieldTitle } from '@/text/builtinInputPrompts';
import { preloadTranslations, setPreferredLanguageFromSettings, t } from '@/text';
import { describeApprovalRequestFields, formatFieldChoice } from './approvalFieldValues';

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

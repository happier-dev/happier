import { describe, expect, it } from 'vitest';
import { getActionSpec, listActionSpecs } from '@happier-dev/protocol/actions/actionSpecs';
import { ACCOUNT_RECOVERY_KEY_ROTATE_ACTION_ID_V1 } from '@happier-dev/protocol/actions/accountLifecycleActionIdsV1';
import { API_TOKEN_FULL_GRANT_V1 } from '@happier-dev/protocol/auth/apiTokenGrant';
import { buildApprovalPreviewSummary } from '@happier-dev/protocol/actions/executor/approvalPreparation';
import { resolveActionSummary, resolveActionTitle } from './actionTitles';
import { getTranslationValue, preloadTranslations, setPreferredLanguageFromSettings, t } from '@/text';
import { zhHantApprovalSummaries } from './translations/actionTitles/zh-Hant';
import { SUPPORTED_LANGUAGE_CODES } from './_all';
import { resolveActionTitleKey } from './translations/actionTitleKeys';

describe('resolveActionTitle', () => {
    it.each(SUPPORTED_LANGUAGE_CODES)(
        'resolves every host Action to an authored title in %s',
        async (language) => {
            await preloadTranslations(language);
            const missing = listActionSpecs().flatMap(({ id }) => {
                const key = resolveActionTitleKey(id);
                const title = key ? getTranslationValue(key, language) : undefined;
                return typeof title === 'string' && title.trim() ? [] : [id];
            });
            expect(missing, `Missing Action titles: ${missing.slice(0, 10).join(', ')}`).toHaveLength(0);
        },
    );

    it('derives a title key for every canonical host Action', () => {
        const missing = listActionSpecs().filter(({ titleKey }) => !titleKey).map(({ id }) => id);
        expect(missing).toEqual([]);
    });

    it('capitalizes the product noun Session in host Action spec titles', () => {
        const lowercaseTitles = listActionSpecs()
            .filter(({ title }) => /\bsessions?\b/.test(title))
            .map(({ title }) => title);
        expect(lowercaseTitles).toEqual([]);
    });

    it('names the recovery-key approval with the UI name for the act the Security row starts (R3-18)', () => {
        const spec = getActionSpec(ACCOUNT_RECOVERY_KEY_ROTATE_ACTION_ID_V1);
        const title = resolveActionTitle(ACCOUNT_RECOVERY_KEY_ROTATE_ACTION_ID_V1, spec);
        expect(title).toBe(t('actionPresentation.titles.account_recoveryKey_rotate'));
    });
});

it('translates fixed Action approval consequences in every shipped language', async () => {
    // These Actions use the card's dedicated presentation or interpolate preview values.
    const formattedByCard = new Set([
        'artifact.public_link.create', 'providers.connections.delete', 'machines.presets.prepare',
        'machines.agents.install', 'widgets.fragment.create', 'teams.archive', 'account.signIns.revoke', 'account.signIns.revokeLegacy',
    ]);
    const gitOperations = ['merge', 'rebase', 'revert', 'cherry_pick'].map(operation => ({ operation }));
    const tokenId = '123e4567-e89b-42d3-a456-426614174000';
    const grant = { ...API_TOKEN_FULL_GRANT_V1, deployApproval: 'automatic' };
    const restore = { serverId: 'home', environmentId: 'env', targetLinkId: 'link', machineId: 'machine',
        installationId: 'installation', expectedRevision: 1, source: { kind: 'upload', transferId: 'transfer' } };
    const freshDatabase = { kind: 'freshDatabase', service: 'web', database: 'newdb' };
    const trigger = { kind: 'pluginEvent', defaultApprovalProfileId: null };
    const choices: Readonly<Record<string, readonly unknown[]>> = {
        'account.apiTokens.create': [{ tokenId, label: 'API token' }, { tokenId, label: 'API token', grant }],
        'account.apiTokens.update': [{ tokenId, grant }],
        'account.password.request': ['enroll', 'change', 'remove'].map(operation => ({ v: 1, operation })),
        'account.sessions.signOutEverywhere': [{}, { revokeApiTokens: true }],
        'deployments.backups.configure': [
            {}, ...['test', 'initializeAndSave', 'rekeyAndSave', 'markNotNeeded'].map(intent => ({ intent })), { termsAcceptance: {} },
        ],
        'deployments.backups.restore': [
            { ...restore, mode: 'prepare' }, { ...restore, mode: 'prepare', destination: freshDatabase },
            { ...restore, mode: 'confirm', prepareOperationId: 'prepared' },
            { ...restore, mode: 'confirm', prepareOperationId: 'prepared', destination: freshDatabase },
            { ...restore, mode: 'recover', operationId: 'restore' },
        ],
        'machines.guard.sessionCeiling.set': [{}, { machineId: 'machine', sessionId: 'session', bytes: null }],
        'machines.terminal.open': [{}, { launch: { kind: 'package_script' } }],
        'machines.terminal.restart': [{}, { launch: { kind: 'package_script' } }],
        'scm.branch.operation.abort': gitOperations,
        'scm.branch.operation.skip': gitOperations,
        'scm.commit.create': [{}, { mode: 'amend' }, { scope: { kind: 'all-pending' } }, { patches: [] }],
        'session.board.item.upsert': ['board', 'both', 'transcript'].flatMap(destination => [
            { destination }, { destination, expectedItemRevision: 'revision' },
        ]),
        'session.bot.set': [{ bot: null }, { pausedAt: null }, { pausedAt: 1 }],
        'workflow.definition.delete': [{}, { mayStillStart: true }],
        'workflow.trigger.add': [{}, { hostedDeliverySelection: {} }, { actionApproval: 'automatic', trigger, termsAcceptance: {} },
            { trigger: { ...trigger, enabled: false }, deployment: {} }],
        'workflow.trigger.update': [{}, { patch: { actionApproval: 'automatic', trigger: { ...trigger, enabled: false } } }],
        'workflow.trigger.remove': [{}, { mayStillStart: true }],
    };
    const sources = listActionSpecs().flatMap(spec => {
        if (spec.approval?.result === 'none' || formattedByCard.has(spec.id)) return [];
        return (choices[spec.id] ?? [{}]).flatMap(input => {
            const source = buildApprovalPreviewSummary(spec, input);
            // Widget operations that require named inputs use the selected surface as an empty-probe fallback.
            const widgetNeedsNames = spec.id.startsWith('widgets.')
                && !spec.id.startsWith('widgets.fragment.') && source.includes('the selected surface');
            return source === `${spec.title}.` || widgetNeedsNames ? [] : [{ id: spec.id, source }];
        });
    });
    try {
        for (const language of SUPPORTED_LANGUAGE_CODES.filter(code => code !== 'en')) {
            await preloadTranslations(language);
            setPreferredLanguageFromSettings(language);
            const missing = sources.filter(({ id, source }) => (
                resolveActionSummary(id, source) === source
                || (language === 'zh-Hant' && Object.hasOwn(getTranslationValue('actionPresentation.approvalSummaries', 'zh-Hans') ?? {}, source)
                    && !Object.hasOwn(zhHantApprovalSummaries, source))
            ));
            expect(missing.map(({ id }) => id), language).toEqual([]);
        }
    } finally {
        setPreferredLanguageFromSettings('en');
    }
});

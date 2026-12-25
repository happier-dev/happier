import { describe, expect, it } from 'vitest';
import { getActionSpec, listActionSpecs } from '@happier-dev/protocol/actions/actionSpecs';
import { ACCOUNT_RECOVERY_KEY_ROTATE_ACTION_ID_V1 } from '@happier-dev/protocol/actions/accountLifecycleActionIdsV1';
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
        'machines.agents.install', 'teams.archive', 'account.signIns.revoke', 'account.signIns.revokeLegacy',
        'session.board.item.upsert',
    ]);
    const gitOperations = ['merge', 'rebase', 'revert', 'cherry_pick'].map(operation => ({ operation }));
    const choices: Readonly<Record<string, readonly unknown[]>> = {
        'account.password.request': ['enroll', 'change', 'remove'].map(operation => ({ v: 1, operation })),
        'account.sessions.signOutEverywhere': [{}, { revokeApiTokens: true }],
        'deployments.backups.configure': [
            {}, ...['test', 'initializeAndSave', 'rekeyAndSave', 'markNotNeeded'].map(intent => ({ intent })), { termsAcceptance: {} },
        ],
        'machines.guard.sessionCeiling.set': [{}, { limits: null }],
        'machines.terminal.open': [{}, { launch: { kind: 'package_script' } }],
        'machines.terminal.restart': [{}, { launch: { kind: 'package_script' } }],
        'scm.branch.operation.abort': gitOperations,
        'scm.branch.operation.skip': gitOperations,
        'scm.commit.create': [{}, { mode: 'amend' }, { scope: { kind: 'all-pending' } }, { patches: [] }],
        'session.bot.set': [{ bot: null }, { pausedAt: null }, { pausedAt: 1 }],
        'workflow.definition.delete': [{}, { mayStillStart: true }],
        'workflow.trigger.remove': [{}, { mayStillStart: true }],
    };
    const sources = listActionSpecs().flatMap(spec => {
        // Widget prose draws names from validated inputs and the captured presentation.
        if (spec.approval?.result === 'none' || formattedByCard.has(spec.id) || spec.id.startsWith('widgets.')) return [];
        return (choices[spec.id] ?? [{}]).flatMap(input => {
            const source = buildApprovalPreviewSummary(spec, input);
            return source === `${spec.title}.` ? [] : [{ id: spec.id, source }];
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

import { describe, expect, it } from 'vitest';

import { PluginProjectedActionV2Schema } from '@happier-dev/protocol/daemon/contributionRegistryProjection';

import { getPreferredLanguage, preloadTranslationsForSettings, setPreferredLanguageFromSettings } from '@/text';
import { EMPTY_PLUGIN_UI_PROJECTION } from '@/sync/domains/plugins/ui/projection';
import { readContributedActionReviewV1 } from '@happier-dev/protocol/actions/contributedActionReviewV1';
import { prepareApprovalRequest, readContributedActionReview } from '@happier-dev/protocol/actions/executor/approvalPreparation';

import { projectedActionToDefinition } from './contributedActionDefinition';

describe('projectedActionToDefinition', () => {
    it.each(['Zellen ändern?', '{number} Zellen in {sheet} ändern?'])('keeps the authored question when placeholders differ (%s)', async (translation) => {
        const pluginId = 'acme.workbook';
        const action = PluginProjectedActionV2Schema.parse({
            pluginId, id: 'apply', occurrenceId: 'workbook-1', title: 'Change workbook',
            scopes: ['global'], surfaces: ['ui'], execution: { target: 'daemon' }, dangerLevel: 'destructive',
            confirmation: {
                title: 'Change these cells?',
                numberedTitle: { path: 'count', text: { key: 'numbered', fallback: 'Change {number} cells?' } },
                body: { key: 'body', fallback: 'It overwrites the cells.' },
            },
        });
        const projection = { ...EMPTY_PLUGIN_UI_PROJECTION, translationsByPluginId: { [pluginId]: {
            pluginId, id: 'translations', contributionKind: 'translations' as const, locales: ['de'],
            bundles: { de: { numbered: translation, body: 'Die Zellen werden überschrieben.' } },
        } } };
        const previous = getPreferredLanguage();
        await preloadTranslationsForSettings('de');
        setPreferredLanguageFromSettings('de');
        try {
            const input = { action: { pluginId, localId: action.id }, input: { count: 2 } };
            const prepared = await prepareApprovalRequest({ actionId: 'action.invoke', input, actionArgs: input,
                context: { surface: 'ui' },
                deps: { listContributedActionDefinitions: () => [projectedActionToDefinition(action, projection)] } });
            expect(readContributedActionReviewV1(prepared && 'preview' in prepared ? prepared.preview : null)).toMatchObject({
                confirmation: { title: 'Change 2 cells?', body: 'Die Zellen werden überschrieben.' }, destructive: true,
            });
        } finally { setPreferredLanguageFromSettings(previous); }
    });

    it('carries the question, the verb and the finality an Action declares, without its hidden operands', () => {
        const action = PluginProjectedActionV2Schema.parse({
            pluginId: 'acme.preview', id: 'clear', occurrenceId: 'occurrence-1', title: 'Clear preview', description: 'For agents only.',
            scopes: ['global'], surfaces: ['ui'], execution: { target: 'daemon' }, available: true, dangerLevel: 'destructive',
            confirmVerb: { key: 'acme.clear', fallback: 'Clear' }, irreversible: true, secretInputPaths: ['token'],
            confirmation: {
                title: { key: 'acme.clearQuestion', fallback: 'Clear this preview?' },
                body: { key: 'acme.clearBody', fallback: 'It stops loading for everybody.' },
                inputFields: [{ path: 'name', title: { key: 'acme.name', fallback: 'Preview' } }, { path: 'token', title: 'Token' }],
            },
        });

        const definition = projectedActionToDefinition(action, null);
        expect(definition).toMatchObject({ irreversible: true, sideEffectClass: 'danger' });
        const review = readContributedActionReview({ listContributedActionDefinitions: () => [definition] },
            { action: { pluginId: action.pluginId, localId: action.id }, input: { name: 'Quarterly report', token: 'hidden' } });
        expect(review?.presentation).toMatchObject({
            confirmVerb: 'Clear', destructive: true,
            confirmation: { title: 'Clear this preview?', body: 'It stops loading for everybody.' },
        });
        expect(review?.presentation.fields).toMatchObject([{ path: 'name', title: 'Preview' }]);
    });
});

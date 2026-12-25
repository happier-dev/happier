import { describeApprovalRequestFields, formatApprovalFieldValues, getApprovalFieldValues, projectTargetActionApprovalInput, projectTargetActionApprovalOperandRows } from '@happier-dev/protocol/actions/actionApprovalPresentation';
import { normalizePluginActionInputHintsV2, PluginActionContributionV2Schema, type PluginActionContributionV2 } from '@happier-dev/protocol';
import { resolvePluginLocalizedStringV2Text } from '@happier-dev/protocol/plugins/contributions/public-types';
import { createTriageSourceV1Fixture } from '@happier-dev/triage-protocol/testing/v1';
import { describe, expect, it } from 'vitest';

import { JIRA_ACTIONS } from '../../../jira/src/contracts.js';
import { PLUGIN_MANIFEST as JIRA_MANIFEST } from '../../../jira/src/manifest.js';
import { LINEAR_ACTIONS } from '../../../linear/src/contracts.js';
import { PLUGIN_MANIFEST as LINEAR_MANIFEST } from '../../../linear/src/manifest.js';
import { GITHUB_TRIAGE_ACTION_IDS_V1, PLUGIN_MANIFEST } from '../manifest.js';
import { GITHUB_TRIAGE_SOURCE_DESCRIPTOR_V1 } from './contribution.js';

function reviewFacts(action: PluginActionContributionV2, input: unknown) {
    const facts = (action.confirmation?.inputFields ?? []).flatMap(({ path, title }) => {
        const value = formatApprovalFieldValues(getApprovalFieldValues(input, path));
        return value === null ? [] : [[resolvePluginLocalizedStringV2Text(title), value]];
    });
    return Object.fromEntries(facts);
}

describe('Triage write approval facts', () => {
    it.each(['action.invoke', 'plugin_target_action'] as const)('does not use a caller-supplied repository label in %s review', (kind) => {
        const action = PluginActionContributionV2Schema.parse(
            PLUGIN_MANIFEST.contributes.actions?.find(({ id }) => id === GITHUB_TRIAGE_ACTION_IDS_V1.create),
        );
        const input = {
            v: 1, instance: createTriageSourceV1Fixture().configuredInstance,
            kindId: 'issue', fields: { scopeId: 'octo/example', title: 'Fix launch' },
        };
        const forgedLabel = 'Octo/Other';
        const forged = { ...input, fields: { ...input.fields, repositoryLabel: forgedLabel } };

        const describe = (requestInput: unknown) => kind === 'action.invoke'
            ? describeApprovalRequestFields({
                actionId: 'action.invoke',
                actionArgs: { action: { pluginId: PLUGIN_MANIFEST.id, localId: action.id }, input: requestInput },
                preview: { contributedAction: { title: 'Create issue',
                    fields: normalizePluginActionInputHintsV2(action.inputHints, action.inputSchema)?.fields ?? [],
                } },
            })
            : describeApprovalRequestFields({
                kind, input: requestInput, secretInputPaths: action.secretInputPaths ?? [],
                ...(action.confirmation?.inputFields === undefined ? {} : { inputFields: action.confirmation.inputFields }),
            });
        expect(describe(input).unrepresentable).toBeNull();
        const repositoryRow = describe(forged).rows.find(
            row => row.kind === 'value' && !row.technical && row.title === 'Repository',
        );
        expect(repositoryRow).toMatchObject({ value: 'octo/example' });
    });

    it('shows the repository, Account and supported issue fields in normal approval Details', () => {
        const action = PluginActionContributionV2Schema.parse(
            PLUGIN_MANIFEST.contributes.actions?.find(({ id }) => id === GITHUB_TRIAGE_ACTION_IDS_V1.create),
        );
        const createFields = GITHUB_TRIAGE_SOURCE_DESCRIPTOR_V1.kinds.find(kind => kind.id === 'issue')!.taskCapabilities!.createFields!;
        expect(action.confirmation?.inputFields?.map(fact => fact.path).sort()).toEqual([
            'instance.locator.displayLabel', ...createFields.map(field => `fields.${field}`),
        ].sort());
        const token = 'fixture-source-configuration';
        const input = {
            v: 1,
            instance: {
                ...createTriageSourceV1Fixture().configuredInstance,
                locator: { v: 1, displayLabel: 'Octo Release Account' },
                configuration: { v: 1, token },
            },
            kindId: 'issue',
            fields: { scopeId: 'octo/example', title: 'Fix launch', body: 'Steps to reproduce', assigneeIds: ['octocat'], labelIds: ['bug'] },
        };
        const presentation = describeApprovalRequestFields({
            actionId: 'action.invoke',
            actionArgs: { action: { pluginId: PLUGIN_MANIFEST.id, localId: action.id }, input },
            preview: {
                contributedAction: {
                    title: 'Create issue',
                    fields: action.confirmation?.inputFields?.map(({ path, title }) => ({
                        path, title: resolvePluginLocalizedStringV2Text(title),
                    })),
                },
            },
        });
        const normalRows = presentation.rows.filter(row => row.kind === 'value' && !row.technical);
        expect(Object.fromEntries(normalRows.map(row => [row.title, 'value' in row ? row.value : null]))).toEqual({
            Repository: 'octo/example',
            'Connected Account': 'Octo Release Account',
            Title: 'Fix launch',
            Description: 'Steps to reproduce',
        });
        expect(JSON.stringify(normalRows)).not.toContain(token);
    });

    it('names the selected issue state in the question and saved request', () => {
        const action = PluginActionContributionV2Schema.parse(
            PLUGIN_MANIFEST.contributes.actions?.find(({ id }) => id === GITHUB_TRIAGE_ACTION_IDS_V1.transition),
        );
        const input = {
            v: 1, instance: createTriageSourceV1Fixture().configuredInstance,
            localRef: { kindId: 'issue', scopeId: 'octo/example', entryId: 'opaque-entry' },
            transitionId: 'not_planned',
        };
        const secretInputPaths = action.secretInputPaths ?? [];
        const inputFields = action.confirmation?.inputFields ?? [];
        const reviewedInput = projectTargetActionApprovalInput(input, secretInputPaths);
        if (!reviewedInput) throw new Error('Expected reviewable input');

        expect(projectTargetActionApprovalOperandRows(reviewedInput, inputFields)).toContainEqual(
            expect.objectContaining({ title: 'New status', value: 'Not planned' }),
        );
        const saved = describeApprovalRequestFields({ kind: 'plugin_target_action', input, secretInputPaths, inputFields });
        expect(saved.rows).toContainEqual(
            expect.objectContaining({ title: 'New status', value: 'Not planned' }),
        );
    });

    it('shows the Jira issue key on a comment approval', () => {
        const action = PluginActionContributionV2Schema.parse(
            JIRA_MANIFEST.contributes.actions?.find(({ id }) => id === JIRA_ACTIONS.comment),
        );
        const input = { entry: { lastKnownLocator: { displayPath: 'OPS-42' } }, body: 'Deployment verified' };
        expect(reviewFacts(action, input)).toMatchObject({ Issue: 'OPS-42', Comment: 'Deployment verified' });
    });

    it('shows the Linear issue identifier on an edit approval', () => {
        const action = PluginActionContributionV2Schema.parse(
            LINEAR_MANIFEST.contributes.actions?.find(({ id }) => id === LINEAR_ACTIONS.edit),
        );
        const input = { lastKnownLocator: { displayPath: 'APP-21' }, fields: { title: 'Fix workspace launch' } };
        expect(reviewFacts(action, input)).toMatchObject({ Issue: 'APP-21', Title: 'Fix workspace launch' });
    });
});

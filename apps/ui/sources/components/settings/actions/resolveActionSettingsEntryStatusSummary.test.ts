import { describe, expect, it, vi } from 'vitest';
import { ActionsSettingsV1Schema } from '@happier-dev/protocol/actions/actionSettings';
import {
    listActionSettingsEntryStatusParts,
    resolveActionSettingsEntryStatusSummary,
    type ActionSettingsEntryStatusTarget,
} from './resolveActionSettingsEntryStatusSummary';
import { normalizeActionsSettings } from './normalizeActionsSettings';
import { getActionSettingsTargetDefinition } from './actionSettingsTargets';
import { listActionSettingsTargetDefinitions } from './actionSettingsTargetDefinitions';
import { buildActionSettingsEntries } from './buildActionSettingsEntries';
import { DEFAULT_ACTIONS_SETTINGS_V1 } from '@happier-dev/protocol/account/settings/accountSettings';

function target(
    id: ActionSettingsEntryStatusTarget['id'],
    state: ActionSettingsEntryStatusTarget['state'] = 'on',
    actionId: Parameters<typeof getActionSettingsTargetDefinition>[0] = 'review.start',
): ActionSettingsEntryStatusTarget {
    return {
        id,
        state,
        definition: getActionSettingsTargetDefinition(actionId, id),
    };
}

describe('resolveActionSettingsEntryStatusSummary', () => {
    it('does not reparse the admitted Account document for each visible Action status', () => {
        // QA A's measured document has 44 overrides. Keep the real policy and schema path;
        // the spy observes ingress work without replacing the schema implementation.
        const settings = normalizeActionsSettings({ v: 1, actions: Object.fromEntries(
            Array.from({ length: 44 }, (_, index) => [`qa.cost/actions/action-${index}`, {
                approvalRequiredSurfaces: ['agent'],
            }]),
        ) });
        const parse = vi.spyOn(ActionsSettingsV1Schema, 'safeParse');
        try {
            for (let index = 0; index < 44; index++) {
                const actionId = `qa.cost/actions/action-${index}` as const;
                const definitions = listActionSettingsTargetDefinitions({ surfaces: { agent: true }, placements: [] });
                const summary = resolveActionSettingsEntryStatusSummary({ settings, actionId,
                    targets: definitions.map(definition => ({ id: definition.id, definition, state: 'on' as const })),
                });
                expect(summary.askFirstCount).toBe(1);
            }
            expect(parse).toHaveBeenCalledTimes(0);
        } finally { parse.mockRestore(); }
    });
    it('describes effective approval by audience and declared danger, including an explicit integration waiver', () => {
        const actionId = 'acme.forge/actions/merge' as const;
        const definitions = listActionSettingsTargetDefinitions({
            surfaces: { ui: true, agent: true, mcp: true, api: true, plugin: true },
            placements: [],
            contributedAction: { dangerLevel: 'externalSideEffect' },
        });
        const settings = normalizeActionsSettings({ v: 1, actions: {}, approvalWaivedSurfaces: { [actionId]: ['plugin'] } });
        const summary = resolveActionSettingsEntryStatusSummary({ settings, actionId, targets: definitions.map((definition) => ({ id: definition.id, definition, state: 'on' })) });
        expect(summary).toMatchObject({
            audiences: [
                { audience: 'human', allowedCount: 0, askFirstCount: 1, offCount: 0 },
                { audience: 'agent', allowedCount: 0, askFirstCount: 1, offCount: 0 },
                { audience: 'integration', allowedCount: 1, askFirstCount: 2, offCount: 1, departed: true },
            ],
            danger: 'external',
        });
        expect(listActionSettingsEntryStatusParts(summary).map((part) => part.labelKey)).toEqual([
            // Only the audience set away from its defaults (the integration waiver) is named, once.
            'settingsActions.status.integrationAskFirst',
            'settingsActions.status.external',
        ]);
    });
    it('counts the in-app remote push as asking first when the Source Control preference asks, and as allowed when it does not', () => {
        const settings = normalizeActionsSettings({ v: 1, actions: {} });
        const targets = [target('contextual_ui', 'on', 'scm.remote.push')];
        const human = (scmRemoteConfirmPolicy: unknown) => resolveActionSettingsEntryStatusSummary({ settings, actionId: 'scm.remote.push', targets, scmRemoteConfirmPolicy })
            .audiences.find((audience) => audience.audience === 'human');
        expect(human('always')).toMatchObject({ askFirstCount: 1, allowedCount: 0 });
        expect(human('pull_only')).toMatchObject({ askFirstCount: 0, allowedCount: 1 });
    });
    it('counts allowed, ask-first, off, and unavailable target states from one action entry', () => {
        const settings = normalizeActionsSettings({
            v: 1,
            actions: {
                'review.start': {
                    enabledPlacements: [],
                    disabledPlacements: ['command_palette'],
                    disabledSurfaces: [],
                    approvalRequiredSurfaces: ['cli'],
                },
            },
        });

        expect(resolveActionSettingsEntryStatusSummary({
            settings,
            actionId: 'review.start',
            targets: [
                target('cli'),
                target('command_palette'),
                target('mcp', 'unavailable'),
            ],
        })).toMatchObject({
            allowedCount: 0,
            askFirstCount: 1,
            offCount: 1,
            unavailableCount: 1,
        });
    });

    it('counts an inherited default approval policy as enabled', () => {
        const settings = normalizeActionsSettings({ v: 1, actions: {} });

        expect(resolveActionSettingsEntryStatusSummary({
            settings,
            actionId: 'review.start',
            targets: [target('cli')],
        })).toMatchObject({
            allowedCount: 1,
            askFirstCount: 0,
            offCount: 0,
            unavailableCount: 0,
        });
    });

    /**
     * `session.responsibility.set` is a dangerous Action exposed on the in-app,
     * Agent, MCP and CLI surfaces. What a person does in the app or types at
     * their own command line is direct, while Agent and MCP retain confirmation; the summary reads that policy
     * answer rather than assuming every inherited default means allowed.
     */
    it('reports assignment as direct for the present user and ask-first for automation', () => {
        const settings = normalizeActionsSettings({ v: 1, actions: {} });

        expect(resolveActionSettingsEntryStatusSummary({
            settings,
            actionId: 'session.responsibility.set',
            targets: [
                target('contextual_ui', 'on', 'session.responsibility.set'),
                target('agent', 'on', 'session.responsibility.set'),
                target('mcp', 'on', 'session.responsibility.set'),
                target('cli', 'on', 'session.responsibility.set'),
            ],
        })).toMatchObject({
            allowedCount: 2,
            askFirstCount: 2,
            offCount: 0,
            unavailableCount: 0,
        });
    });

    it('omits unavailable targets from the user-facing compact status by default', () => {
        expect(listActionSettingsEntryStatusParts({
            allowedCount: 1,
            askFirstCount: 0,
            offCount: 1,
            unavailableCount: 6,
            audiences: [{ audience: 'integration', allowedCount: 1, askFirstCount: 0, offCount: 1, departed: true }],
            danger: null,
        })).toEqual([
            // A tie reads as the stricter state, once.
            { labelKey: 'settingsActions.status.integrationOff', partial: true },
        ]);
    });

    it('names each audience once per row, by the state most of its surfaces have', () => {
        expect(listActionSettingsEntryStatusParts({
            allowedCount: 3,
            askFirstCount: 2,
            offCount: 1,
            unavailableCount: 0,
            audiences: [
                { audience: 'agent', allowedCount: 0, askFirstCount: 1, offCount: 0, departed: true },
                { audience: 'integration', allowedCount: 3, askFirstCount: 1, offCount: 1, departed: true },
            ],
            danger: null,
        })).toEqual([
            { labelKey: 'settingsActions.status.agentAskFirst', partial: false },
            { labelKey: 'settingsActions.status.integrationAllowed', partial: true },
        ]);
    });
    it('says nothing about an audience left on its defaults', () => {
        expect(listActionSettingsEntryStatusParts({
            allowedCount: 1, askFirstCount: 1, offCount: 0, unavailableCount: 0,
            audiences: [
                { audience: 'human', allowedCount: 1, askFirstCount: 0, offCount: 0 },
                { audience: 'agent', allowedCount: 0, askFirstCount: 1, offCount: 0, departed: true },
            ],
            danger: null,
        })).toEqual([{ labelKey: 'settingsActions.status.agentAskFirst', partial: false }]);
    });
    it('names every caller of a profile’s rule whose callers differ, defaults included, but not the person’s own press', () => {
        expect(listActionSettingsEntryStatusParts({
            allowedCount: 2, askFirstCount: 2, offCount: 0, unavailableCount: 0,
            audiences: [
                { audience: 'human', allowedCount: 1, askFirstCount: 0, offCount: 0 },
                { audience: 'agent', allowedCount: 1, askFirstCount: 0, offCount: 0 },
                { audience: 'integration', allowedCount: 0, askFirstCount: 2, offCount: 0 },
            ],
            danger: null,
        }, 'callers').map(({ labelKey }) => labelKey)).toEqual(['settingsActions.status.agentAllowed', 'settingsActions.status.integrationAskFirst']);
    });
    it('uses a compact Ask first label only for a definite Agent answer', () => {
        const actionId = 'artifact.publish_from_file';
        const agent = target('agent', 'on', actionId);
        const mcp = target('mcp', 'on', actionId);
        const status = (settings: ReturnType<typeof normalizeActionsSettings>) => listActionSettingsEntryStatusParts(
            resolveActionSettingsEntryStatusSummary({ settings, actionId, targets: [agent, mcp] }),
            'callers',
        );

        expect(status(normalizeActionsSettings({ v: 1, actions: {} }))).toEqual([
            { labelKey: 'settingsActions.status.integrationAskFirst', partial: false },
        ]);
        expect(status(normalizeActionsSettings({ v: 1, actions: { [actionId]: { approvalRequiredSurfaces: ['agent'] } } }))).toEqual([
            { labelKey: 'settingsActions.status.agentAskFirst', partial: false },
            { labelKey: 'settingsActions.status.integrationAskFirst', partial: false },
        ]);
    });

    it('does not count an opt-in placement left at its default (off) as a change', () => {
        const settings = normalizeActionsSettings({ v: 1, actions: {} });
        const summary = resolveActionSettingsEntryStatusSummary({
            settings, actionId: 'review.start', targets: [target('agent_input_chips', 'on', 'review.start')],
        });
        expect(summary.audiences.every((audience) => audience.departed !== true)).toBe(true);
        expect(listActionSettingsEntryStatusParts(summary)).toEqual([]);
    });

    // WAVE-ACCEPT-1118D: a target that can't skip review asks first by default; an untouched row says nothing.
    it('reports no change on any Action left on its defaults, including targets that always ask first', () => {
        const entries = buildActionSettingsEntries({ query: '', settings: DEFAULT_ACTIONS_SETTINGS_V1,
            availability: { executionRunsEnabled: true, memorySearchEnabled: true, voiceEnabled: true,
                sessionHandoffEnabled: true, voiceShareDeviceInventory: true } });
        const changed = entries.filter((entry) => resolveActionSettingsEntryStatusSummary({
            settings: DEFAULT_ACTIONS_SETTINGS_V1, actionId: entry.actionId, targets: entry.targets,
        }).audiences.some((audience) => audience.departed === true)).map((entry) => entry.actionId);
        expect(entries.some((entry) => entry.actionId === 'browser.automation.answerDialog')).toBe(true);
        expect(changed).toEqual([]);
    });
});

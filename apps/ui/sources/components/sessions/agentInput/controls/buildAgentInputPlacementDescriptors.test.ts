import { describe, expect, it, vi } from 'vitest';
import { SIDE_QUESTION_START_ACTION_ID } from '@happier-dev/protocol/actions/actionIds';

import { AGENT_INPUT_CONTROL_REGISTRY } from './agentInputControlRegistry';
import { buildAgentInputPlacementCatalog, buildAgentInputPlacementCatalogGroups, buildAgentInputPlacementDescriptors, resolveAgentInputPlacementContext } from './buildAgentInputPlacementDescriptors';
import type { AgentInputExtraActionChip } from '../agentInputContracts';
import type { AgentInputPlacementDescriptor } from './agentInputControlTypes';
import { resolveAgentInputControlLines } from './resolveAgentInputControlLines';
import { buildConfiguredActionShortcutPlacementDefinitions } from '../sessionActions/agentInputActionShortcutPlacements';
import { getCapabilitiesActionChipPlacement } from '../../capabilities/capabilitiesActionChipPlacement';
import { getBrowserContextActionChipPlacement, getLinkedFilesActionChipPlacement } from '../definitions/agentInputActionChipPlacements';
import { getNewSessionCheckoutActionChipPlacement, getNewSessionSpaceActionChipPlacement, getNewSessionOrganizationActionChipPlacement } from '../../new/newSessionActionChipPlacements';
import { getExecutionRunStartChipDefinition } from '../../runs/launcher/executionRunStartChipPlacements';
import { AGENT_INPUT_COMPACT_CONTROL_IDS, getAgentInputFieldAccessoryPlacement } from './agentInputControlRegistry';

vi.mock('@/text', async () => {
    const { createTextModuleMock } = await import('@/dev/testkit/mocks/text');
    return createTextModuleMock();
});

describe('composer control catalog', () => {
    it('can show or hide Expressions and recovers a saved In + choice by showing it in the field', () => {
        const library = getAgentInputFieldAccessoryPlacement('promptLibrary');
        const live = buildAgentInputPlacementDescriptors({
            coreControls: [], chips: [], accessories: [getAgentInputFieldAccessoryPlacement('expression'), library],
        });
        const catalog = buildAgentInputPlacementCatalog();
        for (const controls of [live, catalog]) {
            expect(controls.find(control => control.id === 'expression')?.allowedPlacements).toEqual(['pinned', 'hidden']);
            const stale = resolveAgentInputControlLines({
                controls, preferences: { orderedIds: [], placements: { expression: 'overflow', promptLibrary: 'overflow' } },
            });
            expect(stale.accessories).toContain('expression');
            expect(stale.collapsed).toContain('promptLibrary');
            expect(stale.collapsed).not.toContain('expression');

            const hidden = resolveAgentInputControlLines({
                controls, preferences: { orderedIds: [], placements: { expression: 'hidden' } },
            });
            expect(hidden.hidden).toContain('expression');
            expect(hidden.accessories).not.toContain('expression');
        }
    });

    it('distinguishes run and step target controls and projects their own semantic glyphs', () => {
        const controls = buildAgentInputPlacementCatalogGroups().flatMap(group => group.descriptors);
        expect(controls.find(control => control.id === 'workflowTargets')).toMatchObject({
            title: 'navigationPlacement.workflowStepTargets', icon: 'crosshair',
        });
        expect(controls.find(control => control.id === 'workflowTargets:workflow-start-run-as')).toMatchObject({
            title: 'navigationPlacement.workflowRunTarget', icon: 'stack',
        });
        expect(controls.find(control => control.id === 'connectedServices:execution-run-start-route')).toMatchObject({
            title: 'agentInput.model.title', icon: 'sparkle',
        });
        expect(controls.find(control => control.id === 'engine:workflow-run-another-agent')).toMatchObject({
            title: 'agentInput.model.title', icon: 'sparkle',
        });
        expect(controls.find(control => control.id === 'sessionAccess:workflow-start-visibility')).toMatchObject({
            title: 'session.access.title', icon: 'users',
        });
        expect(controls.find(control => control.id === 'shortcuts:browser-context')).toMatchObject({
            title: 'actionFamilies.browser_context', icon: 'globe',
        });
        expect(controls.find(control => control.id === 'organization')).toMatchObject({
            title: 'sessionsList.sectionTitle', icon: 'list',
        });
        const route = getExecutionRunStartChipDefinition('route');
        expect(route.icon).toBe('path');
        expect(route.placement.icon).toBe('sparkle');
    });

    it('uses the existing Composer identity for customization context, not chip labels', () => {
        expect(resolveAgentInputPlacementContext('discussion')).toBe('discussion');
        expect(resolveAgentInputPlacementContext('workflowAuthoring')).toBe('workflow');
        expect(resolveAgentInputPlacementContext('newSession')).toBe('newSession');
        expect(resolveAgentInputPlacementContext('participantMessage')).toBe('session');
        expect(resolveAgentInputPlacementContext(undefined, true)).toBe('session');
        expect(resolveAgentInputPlacementContext()).toBe('newSession');
    });
    it('names controls independently of picker commands and current values', () => {
        expect(getAgentInputFieldAccessoryPlacement('promptLibrary').title).toBe('actionFamilies.prompt_library');
        expect(AGENT_INPUT_CONTROL_REGISTRY.find(control => control.id === 'linkedFiles')).toMatchObject({ titleKey: 'navigationPlacement.linkedFiles' });
        expect(getLinkedFilesActionChipPlacement().title).toBe('navigationPlacement.linkedFiles');
        expect(getBrowserContextActionChipPlacement().title).toBe('actionFamilies.browser_context');
        expect(getCapabilitiesActionChipPlacement().title).toBe('settingsAgents.capabilities');
        expect(getCapabilitiesActionChipPlacement({ scoped: true }).title).toBe('settingsAgents.capabilities');
        expect(AGENT_INPUT_CONTROL_REGISTRY.find(control => control.id === 'checkout')).toMatchObject({ titleKey: 'newSession.sessionType.worktree' });
        expect(AGENT_INPUT_CONTROL_REGISTRY.find(control => control.id === 'organization')).toMatchObject({ titleKey: 'sessionsList.sectionTitle' });
        expect(getNewSessionCheckoutActionChipPlacement().title).toBe('newSession.sessionType.worktree');
        expect(getNewSessionOrganizationActionChipPlacement('organization').title).toBe('sessionsList.sectionTitle');
        expect(getNewSessionOrganizationActionChipPlacement('tags').title).toBe('sessionTags.title');
        const reviewers = getExecutionRunStartChipDefinition('reviewersAdd');
        expect(reviewers.placement.title).toBe('runPage.review.reviewers');
        expect(reviewers.title).toBe('agentStart.chips.addReviewer');
    });

    it('excludes workflow-only controls from the ordinary session catalog and preview input', () => {
        const sessionIds = buildAgentInputPlacementCatalog({ context: 'session' }).map(control => control.id);
        expect(sessionIds).not.toContain('shortcuts:workflow-step-options');
        expect(sessionIds).not.toContain('machine:workflow-start-where');
    });
    it('puts listing controls in one menu group and joins the location row only when set', () => {
        for (const getPlacement of [getNewSessionSpaceActionChipPlacement,
            () => getNewSessionOrganizationActionChipPlacement('organization'),
            () => getNewSessionOrganizationActionChipPlacement('tags')]) {
            expect(getPlacement()).toMatchObject({ defaultPlacement: 'auto', hasContent: false, menu: { group: 'listing' } });
        }
        for (const id of ['organization', 'tags'] as const) {
            expect(getNewSessionOrganizationActionChipPlacement(id, { chosen: true })).toMatchObject({
                defaultPlacement: 'auto', hasContent: true, line: 'secondary',
            });
        }
        expect(getNewSessionSpaceActionChipPlacement({ chosen: true })).toMatchObject({
            defaultPlacement: 'auto', hasContent: true,
        });
    });

    it('keeps new-session listing and start controls in the composer order', () => {
        const catalog = buildAgentInputPlacementCatalog({ context: 'newSession' });
        const listingIds = catalog.filter(control => control.menu?.group === 'listing').map(control => control.id);
        expect(listingIds).toEqual(['organization:new-session-space', 'organization', 'tags']);
        const startControls = catalog.filter(control => control.menu?.group === 'start').map(control => control.controlId);
        expect(startControls).toEqual(['automation', 'resume']);
        // fPlus group 2: Runs through, Options, Capabilities, Approval profile, Session type.
        const controls = catalog.map(control => control.controlId);
        expect(controls.indexOf('options')).toBe(controls.indexOf('connectedServices') + 1);
        expect(buildAgentInputPlacementCatalog({ context: 'session' }).some(control => control.controlId === 'options')).toBe(false);
        expect(controls).toEqual(expect.arrayContaining(['capabilities', 'approvalProfile', 'storage']));
        expect(controls.indexOf('approvalProfile')).toBeGreaterThan(controls.indexOf('capabilities'));
        expect(controls.indexOf('approvalProfile')).toBeLessThan(controls.indexOf('storage'));
    });

    it('places Start as first on the new-session composer row on desktop and phone', () => {
        const coreControls = (['engine', 'permission', 'profile'] as const).map(id => ({ id }));
        for (const phone of [false, true]) {
            const row = buildAgentInputPlacementDescriptors({ coreControls, newSession: true, phone });
            expect(row[0]).toMatchObject({
                id: 'profile', title: 'newSession.wizardSection.startAs', defaultPlacement: 'pinned',
            });
        }
        const existing = buildAgentInputPlacementDescriptors({ coreControls });
        expect(existing.at(-1)).toMatchObject({
            id: 'profile', title: 'newSession.wizardSection.profile', defaultPlacement: 'overflow',
        });
    });

    it('declares placement defaults and locks at the canonical registry', () => {
        expect(AGENT_INPUT_CONTROL_REGISTRY.find(control => control.id === 'permission')).toMatchObject({
            defaultPlacement: 'pinned', allowedPlacements: ['pinned', 'overflow'],
        });
        expect(AGENT_INPUT_CONTROL_REGISTRY.find(control => control.id === 'files')).toMatchObject({
            defaultPlacement: 'overflow', allowedPlacements: ['overflow', 'hidden'],
        });
        expect(AGENT_INPUT_CONTROL_REGISTRY.find(control => control.id === 'checkout')).toMatchObject({
            defaultPlacement: 'pinned', phoneDefaultPlacement: 'overflow',
        });
        expect(AGENT_INPUT_CONTROL_REGISTRY.find(control => control.id === 'tags')).toMatchObject({ defaultPlacement: 'hidden' });
    });

    it('uses device defaults, location locks and field slots without changing identity', () => {
        const coreControls = (['checkout', 'path', 'resume', 'machine', 'permission', 'stop', 'actionMenu'] as const).map(id => ({ id, title: id }));
        const desktop = buildAgentInputPlacementDescriptors({ coreControls, newSession: true, accessories: [{ id: 'dictate', title: 'Dictate', pending: true }] });
        expect(desktop.map(control => control.id)).toEqual(['permission', 'machine', 'path', 'checkout', 'resume', 'dictate']);
        expect(desktop.find(control => control.id === 'path')?.allowedPlacements).toEqual(['pinned', 'overflow']);
        expect(desktop.find(control => control.id === 'checkout')?.defaultPlacement).toBe('pinned');
        expect(desktop.at(-1)).toMatchObject({ id: 'dictate', slot: 'fieldAccessory', defaultPlacement: 'pinned', pending: true });
        const phone = buildAgentInputPlacementDescriptors({ coreControls, phone: true });
        expect(phone.find(control => control.id === 'checkout')?.defaultPlacement).toBe('overflow');
        expect(phone.find(control => control.id === 'path')?.allowedPlacements).toBeUndefined();
    });

    it('keeps individual group members, admitted plugin order and explicit recipient context', () => {
        const chip = (controlId: AgentInputExtraActionChip['controlId'], id: string, defaultPlacement: 'pinned' | 'overflow' = 'overflow'): AgentInputExtraActionChip => ({
            key: id, controlId, placement: { id, title: id, defaultPlacement }, render: () => null,
        });
        const chips = [chip('plugin:control:fixture/second', 'plugin:control:fixture/second'), chip('recipient', 'recipient', 'pinned'), chip('delivery', 'delivery:first'), chip('delivery', 'delivery:second'), chip('plugin:action:fixture/first', 'plugin:action:fixture/first')];
        const descriptors = buildAgentInputPlacementDescriptors({ coreControls: [], chips });
        expect(descriptors.map(control => control.id)).toEqual(['recipient', 'delivery:first', 'delivery:second', 'plugin:control:fixture/second', 'plugin:action:fixture/first']);
        expect(descriptors[0].defaultPlacement).toBe('pinned');
        expect(buildAgentInputPlacementDescriptors({ coreControls: [], chips, containedControlIds: ['delivery'] }).map(control => control.id)).toEqual(['delivery:first', 'delivery:second']);
        expect(() => buildAgentInputPlacementDescriptors({ coreControls: [], chips: [chips[1], chips[1]] })).toThrow('Duplicate composer placement id');
    });

    // C89 visual acceptance P2: the compact ask box sits on a page about one Machine, which already fixes where it runs;
    // a Machine chip there only repeats the page (and clipped under the voice glyph on phones).
    it('keeps only the answering model in the compact ask box, never a Machine chip', () => {
        const descriptors = buildAgentInputPlacementDescriptors({
            coreControls: [{ id: 'engine' }, { id: 'machine' }, { id: 'path' }],
            containedControlIds: AGENT_INPUT_COMPACT_CONTROL_IDS,
        });
        expect(descriptors.map(control => control.id)).toEqual(['engine']);
    });

    it('exposes factory definitions to Settings without chip rendering or group placeholders', () => {
        const descriptors = buildAgentInputPlacementCatalog({ admittedDefinitions: [{ controlId: 'delivery', placement: { id: 'delivery:reset', title: 'Reset', pending: false } }] });
        expect(descriptors.find(control => control.id === 'delivery:reset')).toMatchObject({ controlId: 'delivery', defaultPlacement: 'overflow' });
        expect(descriptors.map(control => control.id)).not.toContain('delivery');
        expect(descriptors.map(control => control.id)).not.toContain('stop');
        expect(descriptors.filter(control => control.slot === 'fieldAccessory').map(control => control.id)).toEqual(['expression', 'promptLibrary', 'dictate']);
        expect(buildAgentInputPlacementDescriptors({ coreControls: [] })).toEqual([]);
    });

    it('lists Publish for a Session composer only, so it can be moved or hidden', () => {
        const publish = (context: 'session' | 'newSession') => buildAgentInputPlacementCatalog({ context })
            .find(control => control.id === 'shortcuts:publish');
        expect(publish('session')).toMatchObject({ controlId: 'shortcuts', defaultPlacement: 'overflow' });
        expect(publish('newSession')).toBeUndefined();
    });

    it('pins `@` beside "+" in a Discussion composer rather than folding it into the menu', () => {
        // Work-loop R3 detail:A and external-act: "+ @" lead every comment box's toolbar.
        expect(buildAgentInputPlacementCatalog({ context: 'discussion' })
            .find(control => control.id === 'shortcuts:mention')?.defaultPlacement).toBe('pinned');
    });

    it('groups known controls by their actual composer context, with no duplicate placement ids', () => {
        const groups = buildAgentInputPlacementCatalogGroups();
        expect(groups.map(group => group.id)).toEqual(['session', 'newSession', 'workflow', 'discussion', 'executionRun']);
        for (const group of groups) {
            expect(new Set(group.descriptors.map(control => control.id)).size).toBe(group.descriptors.length);
        }
        const ids = groups.flatMap(group => group.descriptors.map(control => control.id));
        expect(ids).toEqual(expect.arrayContaining([
            'shortcuts:mention',
            'shortcuts:browser-context',
            'shortcuts:session-source-context',
            'reviewComments:review-comments',
            'delivery:resetStart',
            'delivery:execution-run-requested-action',
            'delivery:execution-run-start-report',
            'sessionAccess:new-session-temporary-computer-team-access',
            'sessionAccess:workflow-start-visibility',
            'automation:new-session-triggers',
            'machine:workflow-start-where',
            'capabilities:session-capabilities',
            'connectedServices:new-session-connected-services-auth',
            'workflowRoles:execution-run-start-role',
            'reviewComments:execution-run-start-reviewers-add',
            'permission:execution-run-start-permissions',
            'connectedServices:execution-run-start-route',
            'providerOption:execution-run-start-advanced',
            'workflowTargets:workflow-start-run-as',
            'delivery:workflow-plan-report',
            'engine:workflow-run-another-agent',
            'machine:discussion-run-where',
        ]));
        const sessionIds = buildAgentInputPlacementCatalog({ context: 'session' }).map(control => control.id);
        expect(sessionIds).not.toContain('shortcuts:workflow-step-options');
        expect(sessionIds).not.toContain('machine:workflow-start-where');
        expect(sessionIds).not.toContain('automation:new-session-triggers');
        expect(sessionIds).not.toContain('shortcuts:mention');
        // 108dbd3d566 removed the obsolete workflow step-options placement.
        expect(buildAgentInputPlacementCatalog({ context: 'workflow' }).map(control => control.id)).not.toContain('shortcuts:workflow-step-options');
        expect(buildAgentInputPlacementCatalog({ context: 'discussion' }).map(control => control.id)).toContain('shortcuts:mention');
        const newSession = buildAgentInputPlacementCatalog({ context: 'newSession' });
        const executionIds = buildAgentInputPlacementCatalog({ context: 'executionRun' }).map(control => control.id);
        expect(executionIds).toContain('delivery:execution-run-start-report');
        expect(executionIds).toContain('reviewComments:execution-run-start-reviewers-add');
        expect(newSession.map(control => control.id)).not.toContain('delivery:execution-run-start-report');
        expect(newSession.map(control => control.id)).not.toContain('reviewComments:execution-run-start-reviewers-add');
        expect(newSession.map(control => control.id)).not.toContain('connectedServices');
        // The approval profile is a New Session setup choice in the chip row (UI refinements 21:36Z, lab composer P3).
        expect(newSession.find(control => control.id === 'approvalProfile')?.defaultPlacement).toBe('auto');
        expect(buildAgentInputPlacementCatalog({ context: 'session' }).map(control => control.id)).not.toContain('approvalProfile');
        expect(newSession.find(control => control.id === 'path')?.allowedPlacements).toEqual(['pinned', 'overflow']);
        // "Runs through" defaults to In + (plan P3 §3.4, lab Kdef; owner 11-07), one registry decision for a running Session and a new one.
        expect(buildAgentInputPlacementCatalog({ context: 'session' }).find(control => control.id === 'connectedServices')?.defaultPlacement).toBe('overflow');
        expect(newSession.find(control => control.id === 'connectedServices:new-session-connected-services-auth')?.defaultPlacement).toBe('overflow');
        expect(buildAgentInputPlacementCatalog().find(control => control.id === 'recipient')?.defaultPlacement).toBe('overflow');
        expect(buildAgentInputPlacementCatalog({ context: 'discussion' }).find(control => control.id === 'recipient')?.defaultPlacement).toBe('pinned');
    });

    it('overlays admitted and runtime descriptors by individual id while retaining static inventory and field slots', () => {
        const runtime: AgentInputPlacementDescriptor = {
            id: 'dictate', controlId: 'shortcuts', title: 'Recording', icon: 'microphone',
            line: 'primary', slot: 'fieldAccessory', defaultPlacement: 'pinned',
            allowedPlacements: ['pinned'], pending: true,
        };
        const controls = buildAgentInputPlacementCatalog({
            admittedDefinitions: [{ controlId: 'shortcuts', placement: { id: 'dictate', title: 'Dictation' } }],
            runtimeDescriptors: [runtime],
        });
        expect(controls.filter(control => control.id === 'dictate')).toEqual([runtime]);
        expect(controls.some(control => control.id === 'shortcuts:session-source-context')).toBe(true);
    });

    it('admits configured Action shortcuts only in their declared contexts without rebuilding their keys', () => {
        const definitions = buildConfiguredActionShortcutPlacementDefinitions(['session.fork', SIDE_QUESTION_START_ACTION_ID, 'review.start']);
        const groups = buildAgentInputPlacementCatalogGroups({ admittedDefinitions: definitions });
        const shortcuts = (context: 'session' | 'newSession') => groups.find(group => group.id === context)?.descriptors
            .map(control => control.id)
            .filter(id => id.startsWith('shortcuts:session-action:') || id.startsWith('shortcuts:new-session-action:'));
        expect(shortcuts('newSession')).toEqual(['shortcuts:new-session-action:review.start']);
        expect(shortcuts('session')).toEqual([
            'shortcuts:session-action:session.fork',
            `shortcuts:session-action:${SIDE_QUESTION_START_ACTION_ID}`,
            'shortcuts:session-action:review.start',
        ]);
    });

    it('deduplicates metadata per context and only overlays live facts in the opener context', () => {
        const runtime: AgentInputPlacementDescriptor = {
            id: 'recipient', controlId: 'recipient', title: 'Recipient', line: 'primary', slot: 'chip',
            defaultPlacement: 'pinned', pending: true,
        };
        const definition = { controlId: 'shortcuts' as const, placement: { id: 'fixture', title: 'Fixture' }, contexts: ['discussion'] as const };
        const groups = buildAgentInputPlacementCatalogGroups({
            admittedDefinitions: [definition, definition], runtimeDescriptors: [runtime], context: 'discussion',
        });
        expect(groups.find(group => group.id === 'discussion')?.descriptors.find(control => control.id === 'recipient')).toBe(runtime);
        expect(groups.find(group => group.id === 'session')?.descriptors.find(control => control.id === 'recipient')?.pending).toBe(false);
        expect(groups.filter(group => group.descriptors.some(control => control.id === 'fixture')).map(group => group.id)).toEqual(['discussion']);
    });
});

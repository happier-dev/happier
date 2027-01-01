import * as React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act } from 'react-test-renderer';

import { installSettingsViewCommonModuleMocks } from '@/components/settings/settingsViewTestHelpers';
import { renderScreen, standardCleanup } from '@/dev/testkit';
import { createManagedMachineSelectionDraft } from '@/sync/domains/state/newSessionManagedMachineDraft';
import { sealManagedMachinePresetContentV1 } from '@happier-dev/protocol/machines/managed/managedMachinePresetContentV1';
import type { NewSessionManagedMachineDraftModel } from '../newSessionScreenModelTypes';
import type { ActionOperationSnapshotV1 } from '@happier-dev/protocol/actions/operations/v1';
import { t } from '@/text';
import { buildNewSessionAuthoringDraftFromTempData } from '@/components/sessions/authoring/draft/sessionAuthoringDraftAdapters';
import type { SessionAuthoringDraft } from '@/components/sessions/authoring/draft/sessionAuthoringDraft';
import { buildQualifiedPluginContributionKey } from '@happier-dev/protocol/plugins/contributionIdentity';

installSettingsViewCommonModuleMocks({ text: async () => vi.importActual<typeof import('@/text')>('@/text') });
afterEach(() => standardCleanup());

import { buildNewSessionScreenVariantModel } from './buildNewSessionScreenVariantModel';
import { type ManagedRunPresentation } from '@/components/sessions/pending/ManagedRunTranscriptSurface';
import { NewSessionManagedRunSlot } from '@/components/sessions/new/components/NewSessionManagedRunSlot';

const selection = createManagedMachineSelectionDraft({
    selection: { kind: 'preset', homeId: 'home', id: 'preset', revision: 3 },
    receipt: {
        launch: { provider: { pluginId: 'custom.compute', localId: 'native' }, schemaVersion: 1,
            name: 'Guest', choices: {} },
        controller: { machineId: 'controller', installationId: 'installation' }, optionStatus: 'current',
        prerequisites: [], billing: { location: 'local', stoppedBilling: 'not-billed' },
        retentionCapabilities: { supportedIntents: ['start', 'stop', 'delete'] },
        retention: { kind: 'until-delete' }, wakeOnAcceptedMessage: false,
        preset: { id: 'preset', revision: 3, name: 'My guest' },
    },
});
const operation: ActionOperationSnapshotV1 = {
    version: 1, operationId: 'install', revision: 2, actionId: 'machines.managed.acquire',
    state: 'running', scope: { accountId: 'account', machineId: 'controller' },
    title: 'Create Guest', createdAt: 1, startedAt: 1, cancellation: 'supported',
    progress: { kind: 'phase', phase: 'native.boot', label: 'Waiting for guest SSH' },
};

function buildVariant(useEnhancedSessionWizard: boolean, managedMachineDraft: NewSessionManagedMachineDraftModel | undefined, extra: Readonly<Record<string, unknown>> = {}) {
    const ordinaryBadge = { key: 'ordinary', label: 'Ordinary status' };
    // Only the projection boundary is under test; unrelated form props are never rendered.
    const params = {
        useEnhancedSessionWizard, popoverBoundaryRef: React.createRef(),
        simplePanelProps: { statusBadges: [ordinaryBadge] }, checkoutCreationDraft: null,
        setCheckoutCreationDraft: () => {}, wizardLayoutProps: {}, wizardProfilesProps: {},
        wizardAgentProps: {}, wizardMachineProps: {}, wizardFooterProps: { statusBadges: [ordinaryBadge] },
        managedMachineDraft,
        ...extra,
    } as unknown as Parameters<typeof buildNewSessionScreenVariantModel>[0];
    const model = buildNewSessionScreenVariantModel(params);
    return model.variant === 'simple' ? model.simpleProps : model.wizardProps.footer;
}

/** The run as the composer slot draws it: the real surface, no status-row popover. */
function renderRun(run: ManagedRunPresentation | null | undefined, onSend?: () => void) {
    if (!run) throw new Error('expected a managed run');
    return renderScreen(React.createElement(NewSessionManagedRunSlot, { presentation: run, ...(onSend ? { onSend } : {}) }));
}

describe('buildNewSessionScreenVariantModel', () => {
    it.each([false, true])('presents deferred preset progress before private reviewed facts are available (wizard=%s)', async wizard => {
        const sealed = sealManagedMachinePresetContentV1({ presetId: 'preset', mode: 'plain',
            content: { v: 1, name: 'Deferred guest', launch: selection.receipt.launch } });
        const deferred = createManagedMachineSelectionDraft({
            deferredAuthorPreset: true,
            selection: { kind: 'preset', homeId: 'home', id: 'preset', revision: 3 },
            presetOrigin: { id: 'preset', homeId: 'home', revision: 3, name: 'Deferred guest',
                controller: { machineId: 'controller', installationId: 'installation' } },
            presetContentOverride: { content: sealed.content },
        });
        const run = buildVariant(wizard, { selection: deferred, acquisition: null,
            select: vi.fn(), retryInstallation: vi.fn(), progress: { kind: 'acquiring', managedId: 'paid', operation } }).managedRun;
        const screen = await renderRun(run);
        try {
            expect(screen.findByTestId('pendingMessages.managedRun.title')?.props.children)
                .toBe(t('managedMachines.creation.starting', { name: 'Deferred guest' }));
        } finally { await screen.unmount(); }
    });

    it.each([false, true])('discloses only the Team source selected by creation operands (wizard=%s)', (wizard) => {
        const selectedSource = { teamId: 'team-a', resourceId: 'shared-account', teamName: 'Studio', accountName: 'Build account' };
        const otherSource = { teamId: 'team-b', resourceId: 'other-account', teamName: 'Other team', accountName: 'Unused account' };
        const base = buildNewSessionAuthoringDraftFromTempData({
            directory: '/workspace',
            executionTarget: { kind: 'machine', target: { serverId: 'home-a', machineId: 'machine-a' } },
            agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.codex', localId: 'codex' } },
            permissionMode: 'default',
        });
        const teamBinding = { v: 1, slot: { kind: 'provider_model' }, resourceId: selectedSource.resourceId,
            expectedResourceRevision: 7, deliveryMode: 'brokered', teamId: selectedSource.teamId,
        } satisfies NonNullable<SessionAuthoringDraft['teamCredentialBindings']>[number];
        const presentation = { serverId: 'home-a', sources: [otherSource, selectedSource] };
        // The Team's key pays for the model; a connected account of the Team is only what the start uses.
        for (const [draft, says] of [
            [{ ...base, teamCredentialBindings: [teamBinding] }, 'actionConfirmations.spawnTeamCredentialPaidBy'],
            [{ ...base, connectedServices: { v: 2, bindingsByServiceId: {
                [buildQualifiedPluginContributionKey({ pluginId: 'example.accounts', localId: 'service' })]: {
                    source: 'team_resource', resourceId: selectedSource.resourceId, deliveryMode: 'brokered',
                },
            } } } satisfies SessionAuthoringDraft, 'actionConfirmations.spawnTeamCredentialSource'],
        ] as const) {
            const expected = t(says,
                { team: selectedSource.teamName, account: selectedSource.accountName });
            const props = buildVariant(wizard, undefined, { creationReview: {
                draft, serverId: 'home-a', teamCredentialPresentation: presentation,
            } });
            expect(props).toHaveProperty('creationReviewSummary', expected);
            expect(expected).toContain(selectedSource.teamName);
            expect(expected).toContain(selectedSource.accountName);
            expect(expected).not.toContain(otherSource.accountName);
        }
        for (const [draft, serverId] of [[base, 'home-a'], [{ ...base, teamCredentialBindings: [teamBinding] }, 'home-b']] as const) {
            const props = buildVariant(wizard, undefined, { creationReview: { draft, serverId, teamCredentialPresentation: presentation } });
            expect(props).toHaveProperty('creationReviewSummary', null);
        }
    });

    it('identifies who shared a personal credential in the Temporary computer start review', () => {
        const base = buildNewSessionAuthoringDraftFromTempData({
            directory: '/workspace',
            executionTarget: { kind: 'temporary_computer', serverId: 'home-a', artifactTarget: 'linux-x64', workspace: { kind: 'choose_on_endpoint' } },
            agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.codex', localId: 'codex' } },
            permissionMode: 'default',
        });
        const source = { teamId: null, resourceId: 'shared-account', teamName: 'Grace Hopper', accountName: '' };
        const draft: SessionAuthoringDraft = { ...base, teamCredentialBindings: [{
            v: 1, slot: { kind: 'provider_model' }, resourceId: source.resourceId,
            expectedResourceRevision: 7, deliveryMode: 'brokered', teamId: null,
        }] };
        expect(buildVariant(false, undefined, { creationReview: {
            draft, serverId: 'home-a', teamCredentialPresentation: { serverId: 'home-a', sources: [source] },
        } })).toHaveProperty('creationReviewSummary', t('session.sharing.sharedBy', { name: source.teamName }));
    });

    it.each([false, true])('says what a continued Session carries over (wizard=%s)', (wizard) => {
        expect(buildVariant(wizard, undefined, { carriedOver: 'The conversation comes along.' }))
            .toHaveProperty('creationReviewSummary', 'The conversation comes along.');
    });

    // Owner ruling 2026-12-05: a one-off's creation stands above the composer, never in a status-row popover.
    it.each([false, true])('mounts the run above the composer and leaves the status row to ordinary status (wizard=%s)', (wizard) => {
        const props = buildVariant(wizard, { selection, acquisition: { requestId: 'send', managedId: 'paid', selection: selection.selection },
            select: vi.fn(), retryInstallation: vi.fn(), progress: { kind: 'acquiring', managedId: 'paid', operation } });
        expect(props.statusBadges?.map(badge => badge.key)).toEqual(['ordinary']);
        expect(props.managedRun).toMatchObject({ kind: 'run', failure: null,
            title: t('managedMachines.creation.starting', { name: 'Guest' }) });
        expect(props.managedRun?.kind === 'run' && props.managedRun.steps.map(step => [step.id, step.state])).toEqual([
            ['create', 'running'], ['install', 'pending'], ['setup', 'pending'], ['ready', 'pending']]);
    });

    it('offers Cancel while it runs, and an unreachable controller stops claiming running work', async () => {
        const cancel = vi.fn();
        const draft: NewSessionManagedMachineDraftModel = {
            selection, acquisition: { requestId: 'send', managedId: 'paid', selection: selection.selection },
            select: vi.fn(), retryInstallation: vi.fn(), cancel, progress: { kind: 'acquiring', managedId: 'paid', operation },
        };
        const screen = await renderRun(buildVariant(false, draft).managedRun);
        try {
            expect(screen.findByTestId('pendingMessages.managedRun.retry')).toBeNull();
            await act(async () => screen.findByTestId('pendingMessages.managedRun.cancel')!.props.onPress());
            expect(cancel).toHaveBeenCalledOnce();
        } finally { await screen.unmount(); }
        const stale = buildVariant(false, { ...draft, progress: { kind: 'acquiring', managedId: 'paid', operation,
            operationObservation: 'unavailable' } }).managedRun;
        expect(stale?.kind === 'run' && stale.steps.some(step => step.state === 'running')).toBe(false);
    });

    it('tells a member how their Home can enable a refused Start', async () => {
        const run = buildVariant(false, { selection, acquisition: null, select: vi.fn(),
            progress: { kind: 'failed', code: 'home_sign_in_address_missing' } }).managedRun;
        const screen = await renderRun(run);
        try {
            expect(screen.getTextContent()).toContain(t('managedMachines.creation.homeSignInAddressMissing'));
            expect(screen.getTextContent()).toContain(t('managedMachines.creation.homeSignInAddressAdministrator'));
            expect(screen.getTextContent()).not.toContain(t('managedMachines.creation.homeNotGuestReachable'));
        } finally { await screen.unmount(); }
    });

    it('projects Set up after the machine joined from the durable stage', () => {
        const run = buildVariant(false, {
            selection, acquisition: { requestId: 'send', managedId: 'paid', selection: selection.selection },
            select: vi.fn(), retryInstallation: vi.fn(),
            progress: { kind: 'setup_pending', managedId: 'paid', machineId: 'guest', state: 'running',
                machineSetup: { setup: { scripts: [{ body: 'echo setup' }] }, state: 'running' } },
        }).managedRun;
        expect(run?.kind === 'run' && run.steps.map(step => [step.id, step.state])).toEqual([
            ['create', 'succeeded'], ['install', 'succeeded'], ['setup', 'running'], ['ready', 'pending']]);
    });

    it.each([
        ['nothing was created', { kind: 'failed', code: 'policy_denied_field' }],
        ['the install failed on a kept resource', { kind: 'failed', code: 'installation_failed', managedId: 'paid', retryInstallationAvailable: true }],
    ] as const)('sends the present draft on Retry when %s', async (_case, progress) => {
        const send = vi.fn();
        const run = buildVariant(true, { selection, acquisition: null, select: vi.fn(), retryCreation: 'send', progress }).managedRun;
        const screen = await renderRun(run, send);
        try { await act(async () => screen.findByTestId('pendingMessages.managedRun.retry')!.props.onPress()); }
        finally { await screen.unmount(); }
        expect(send).toHaveBeenCalledOnce();
    });

    it.each([
        ['nothing was created', { kind: 'failed', code: 'policy_denied_field' }, 'retryCreation'],
        ['the install failed on a kept resource', { kind: 'failed', code: 'installation_failed', managedId: 'paid',
            retryInstallationAvailable: true }, 'retryInstallation'],
        ['setup failed on the joined machine', { kind: 'failed', managedId: 'paid', code: 'setup_failed', retrySetupAvailable: true,
            machineSetup: { setup: { scripts: [{ body: 'echo setup' }] }, state: 'failed', errorCode: 'setup_failed' } }, 'retrySetup'],
    ] as const)('keeps the draft when %s: typed cause, Retry, Change machine, Edit settings and Cancel', async (_case, progress, retryOwner) => {
        const actions = { retryCreation: vi.fn(), retryInstallation: vi.fn(), retrySetup: vi.fn(),
            changeMachine: vi.fn(), editSettings: vi.fn(), cancel: vi.fn() };
        const run = buildVariant(true, { selection, acquisition: null, select: vi.fn(), ...actions,
            progress: progress as NewSessionManagedMachineDraftModel['progress'] }).managedRun;
        // The cause is a sentence; its code is said once, under Technical details.
        expect(run?.kind === 'run' && run.failure?.cause).not.toContain(progress.code);
        expect(run?.kind === 'run' && run.failure?.details).toBe(progress.code);
        const screen = await renderRun(run);
        try {
            // The machine did join when only its setup failed: the title says so, never that it could not start.
            expect(screen.findByTestId('pendingMessages.managedRun.title')?.props.children)
                .toBe(progress.code === 'setup_failed' ? t('managedMachines.creation.setupFailedTitle', { name: 'Guest' })
                    : t('managedMachines.creation.startFailed', { name: 'Guest' }));
            for (const id of ['retry', 'chooseAnother', 'editSettings', 'cancel']) {
                await act(async () => screen.findByTestId(`pendingMessages.managedRun.${id}`)!.props.onPress());
            }
        } finally { await screen.unmount(); }
        expect(actions[retryOwner]).toHaveBeenCalledOnce();
        for (const other of ['retryCreation', 'retryInstallation', 'retrySetup'] as const) {
            if (other !== retryOwner) expect(actions[other]).not.toHaveBeenCalled();
        }
        expect(actions.changeMachine).toHaveBeenCalledOnce();
        expect(actions.editSettings).toHaveBeenCalledOnce();
        expect(actions.cancel).toHaveBeenCalledOnce();
    });

    it.each([false, true])('draws nothing after retirement and keeps the ready line until the Session takes over (wizard=%s)', (wizard) => {
        const draft: NewSessionManagedMachineDraftModel = {
            selection, acquisition: null, select: vi.fn(), retryInstallation: vi.fn(), progress: { kind: 'idle' },
        };
        for (const managed of [draft, { ...draft, selection: null,
            progress: { kind: 'enrollment_pending' as const, managedId: 'paid' } }]) {
            const props = buildVariant(wizard, managed);
            expect(props.managedRun).toBeNull();
            expect(props.statusBadges?.map(badge => badge.key)).toEqual(['ordinary']);
        }
        expect(buildVariant(wizard, { ...draft, progress: { kind: 'ready', managedId: 'paid', machineId: 'guest' } }).managedRun)
            .toMatchObject({ kind: 'ready' });
    });

    it('preserves wizard section presentation and column settings in wizard props', () => {
        const sectionPresentation = {
            machines: 'dropdown',
            paths: 'dropdown',
        } as const;

        const model = buildNewSessionScreenVariantModel({
            useEnhancedSessionWizard: true,
            popoverBoundaryRef: { current: null },
            simplePanelProps: {},
            checkoutCreationDraft: null,
            setCheckoutCreationDraft: () => {},
            wizardLayoutProps: {},
            wizardSectionPresentation: sectionPresentation,
            wizardUseColumnLayout: true,
            wizardProfilesProps: {},
            wizardAgentProps: {},
            wizardMachineProps: {},
            wizardFooterProps: {},
        } as any);

        expect(model.variant).toBe('wizard');
        if (model.variant !== 'wizard') return;
        expect(model.wizardProps.sectionPresentation).toBe(sectionPresentation);
        expect(model.wizardProps.useColumnLayout).toBe(true);
    });

    it('opens a Bot draft in the ordinary composer even when the person prefers the wizard (lab b-new: no wizard)', () => {
        const model = buildNewSessionScreenVariantModel({
            useEnhancedSessionWizard: true,
            popoverBoundaryRef: { current: null },
            simplePanelProps: {},
            checkoutCreationDraft: null,
            setCheckoutCreationDraft: () => {},
            wizardLayoutProps: {},
            wizardProfilesProps: {},
            wizardAgentProps: {},
            wizardMachineProps: {},
            wizardFooterProps: {},
            botCreation: { nameStore: {}, onSessionNameChange: () => {} },
        } as any);
        expect(model.variant).toBe('simple');
        expect(model.botCreation).toBeDefined();
    });
});

import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { createMachineFixture, createRenderCommitCounter, renderScreen, standardCleanup, useRenderCommitCounter } from '@/dev/testkit';
import { formatSharedSavedSecretRefV1 } from '@happier-dev/protocol/account/settings/savedSecretReferenceV1';
import { SavedSecretCatalogEntryV1Schema } from '@happier-dev/protocol/account/settings/savedSecretCatalogV1';
import { AcpCatalogRecordV1Schema } from '@happier-dev/protocol/acp/catalog/catalogRowsV1';
import { applyAcpCatalogSnapshot } from '@/sync/store/settings/acpCatalogSnapshot';
import { applySavedSecretCatalogPage } from '@/sync/store/settings/savedSecretCatalogSnapshot';
import { getActionSpec } from '@happier-dev/protocol/actions/actionSpecs';
import { WorkflowTriggerSetV1Schema } from '@happier-dev/protocol/workflows/triggers/workflowTriggerActionsV1';
import { resolveActionTitle } from '@/text/actionTitles';
import { SelectionList } from '@/components/ui/selectionList';
import { DropdownMenu } from '@/components/ui/forms/dropdown/DropdownMenu';
import { storage } from '@/sync/domains/state/storage';
import { profileDefaults } from '@/sync/domains/profiles/profile';
import { authoringMemoryDefaults } from '@/sync/store/domains/authoringMemory';
import { createPlainArtifactHomeFixture } from '@/dev/testkit/harness/artifactStoreBoundary';
import { installNewSessionComponentsCommonModuleMocks } from '@/components/sessions/new/components/newSessionComponentsTestHelpers';

installNewSessionComponentsCommonModuleMocks({ text: async () => vi.importActual<typeof import('@/text')>('@/text') });
const { t } = await vi.importActual<typeof import('@/text')>('@/text');
// Only the portal/window measurement is replaced; Machine inventory, selection and path policy stay real.
vi.mock('@/components/ui/popover', async (importOriginal) =>
    (await import('@/dev/testkit/mocks/popover')).createInlinePopoverModuleMock(importOriginal));

const { TriggerRunsOnRow } = await import('./TriggerRunsOnRow');
const { useTriggerPresetCustody } = await import('./TriggerArmCustodyRow');
const { WorkflowTriggerSection } = await import('./WorkflowTriggerSection');
let home: Awaited<ReturnType<typeof createPlainArtifactHomeFixture>> | undefined;
const machines = ['studio', 'linux'].map((id) => createMachineFixture({ id, activeAt: Date.now() }));

beforeEach(async () => {
    home = await createPlainArtifactHomeFixture('https://triggers.test');
    storage.setState({
        machines: {},
        machineListByServerId: { [home.home.id]: [] },
        machineListStatusByServerId: { [home.home.id]: 'idle' },
        authoringMemory: { ...authoringMemoryDefaults, recentMachinePaths: [{ machineId: 'linux', path: '/repo/service' }] },
    });
    // Full Machine ingress admits the presence answer before picker subscriptions observe these rows.
    storage.getState().applyMachines(machines.map(machine => ({ ...machine, activeAt: Date.now() })), true,
        { sourceServerId: home.home.id, sourceAccountId: 'artifact-account' });
});
afterEach(async () => {
    await standardCleanup();
    await home?.dispose();
    home = undefined;
});

describe('trigger Runs on', () => {
    const words = (screen: Awaited<ReturnType<typeof renderScreen>>, testID: string) =>
        screen.findHostByTestId(testID)?.findAll(node => typeof node.type === 'string')
            .flatMap(node => node.children.filter((child): child is string => typeof child === 'string')).join('');

    it('says to save again in the Canvas schedule and its details when the kept Role or Workflow is older', async () => {
        if (!home) throw new Error('Expected a bound Home');
        const shared = createMachineFixture({ id: 'studio', accessClass: 'full', access: {
            custodian: { accountId: 'machine-owner', displayName: 'Machine owner' },
            role: 'use', resourceMode: 'plain', accessState: 'ready',
        } });
        storage.getState().applyMachines([shared], true, { sourceServerId: home.home.id, sourceAccountId: 'artifact-account' });
        const project = { machineId: shared.id, directory: '/repo' };
        const now = Date.now();
        const set = WorkflowTriggerSetV1Schema.parse({ automationId: 'harbor', revision: 6, enabled: true, health: 'available',
            project, placements: [project], armedWorkflowOutdated: true, armedRolesOutdated: true,
            context: { executionTarget: { kind: 'session' }, armedWorkflow: { bodyVersions: {}, rolesDigest: 'saved-role-version',
                holder: { kind: 'computer', accountId: 'machine-owner', machineId: shared.id, installationId: 'there' },
                savedWorkSettings: { savedAt: now, privateSettings: { member: { coordinationHelperQuietReport: { afterMinutes: 2 } } } } } },
            triggers: [{ id: 'timer', revision: 1, enabled: true, kind: 'schedule', createdAt: now, updatedAt: now,
                nextRunAt: now + 10_800_000, triggerDefinitionEnvelope: null,
                schedule: { kind: 'interval', everyMs: 10_800_000, scheduleExpr: null, timezone: null } }],
        });
        const render = (record: typeof set) => <WorkflowTriggerSection testIDPrefix="role-schedule" presentation="sentence"
            set={record} draft={{ adds: [], updates: {}, removes: [] }} onChangeDraft={vi.fn()} status="ready"
            onRetry={vi.fn()} whereTarget={project} whereSummary={null} inputs={[]} />;
        const warning = t('workflows.triggers.custody.roleChanged');
        const screen = await renderScreen(render(set));
        expect(screen.getTextContent()).toContain(warning);
        await screen.pressByTestIdAsync('role-schedule-sentence-trigger:saved:timer-detail');
        expect(words(screen, 'role-schedule-sentence-trigger:saved:timer-detail-step-io')).toContain(warning);
        // Both places show the same line, with the save that brings the new Role in.
        const places = ['role-schedule-trigger-saved-older', 'role-schedule-trigger:saved:timer-saved-older'];
        for (const testID of places) {
            expect(screen.findHostByTestId(testID)).not.toBeNull();
            expect(screen.findHostByTestId(`${testID}-action`)).not.toBeNull();
        }

        await screen.update(render({ ...set, armedRolesOutdated: undefined }));
        expect(screen.getTextContent()).not.toContain(warning);
        // Its start still holds the Workflow as it was: the reopened schedule says so in the same two places.
        const older = t('workflows.triggers.custody.olderVersion');
        for (const testID of places) {
            expect(words(screen, testID)).toContain(older);
            expect(screen.findHostByTestId(`${testID}-action`)).not.toBeNull();
        }
        await screen.update(render({ ...set, armedRolesOutdated: undefined, armedWorkflowOutdated: undefined }));
        // Up to date again: only whose choices its runs use is left to say.
        for (const testID of places) {
            expect(words(screen, testID)).not.toContain(older);
            expect(words(screen, testID)).toContain(t('workflows.triggers.custody.updateWorkSettings'));
        }
    });
    describe('the choices a schedule on a lent computer was saved with', () => {
        const settingsLine = 'kept-trigger-saved-older';
        async function renderKeptSchedule(options: Parameters<typeof keptSchedule>[0]) {
            return renderScreen(keptSchedule(options));
        }
        function keptSchedule(options: Readonly<{ savedAt?: number; roleChanged?: boolean; revision?: number; startEnded?: boolean }>) {
            if (!home) throw new Error('Expected a bound Home');
            const shared = createMachineFixture({ id: 'studio', accessClass: options.startEnded ? 'restricted' : 'full', access: {
                custodian: { accountId: 'machine-owner', displayName: 'Machine owner' },
                role: 'use', resourceMode: 'plain', accessState: 'ready',
            } });
            storage.getState().applyMachines([shared], true, { sourceServerId: home.home.id, sourceAccountId: 'artifact-account' });
            const project = { machineId: shared.id, directory: '/repo' };
            const now = Date.now();
            const set = WorkflowTriggerSetV1Schema.parse({ automationId: 'harbor', revision: options.revision ?? 6, enabled: true, health: 'available',
                project, placements: [project], ...(options.roleChanged ? { armedRolesOutdated: true } : {}),
                ...(options.startEnded ? { scheduleHolds: [{ triggerId: 'timer', reason: 'machine_restricted' }] } : {}),
                context: { executionTarget: { kind: 'session' }, armedWorkflow: { bodyVersions: {},
                    holder: { kind: 'computer', accountId: 'machine-owner', machineId: shared.id, installationId: 'there' },
                    ...(options.savedAt === undefined ? {} : { savedWorkSettings: { savedAt: options.savedAt, privateSettings: { member: { coordinationHelperQuietReport: { afterMinutes: 2 } } } } }) } },
                triggers: [{ id: 'timer', revision: 1, enabled: true, kind: 'schedule', createdAt: now, updatedAt: now,
                    nextRunAt: now + 10_800_000, triggerDefinitionEnvelope: null,
                    schedule: { kind: 'interval', everyMs: 10_800_000, scheduleExpr: null, timezone: null } }],
            });
            return <WorkflowTriggerSection testIDPrefix="kept" presentation="sentence"
                set={set} draft={{ adds: [], updates: {}, removes: [] }} onChangeDraft={vi.fn()} status="ready"
                onRetry={vi.fn()} whereTarget={project} whereSummary={null} inputs={[]} />;
        }
        it('names their day, with the year only when it is another one', async () => {
            const year = new Date().getFullYear();
            const thisYear = await renderKeptSchedule({ savedAt: new Date(year, 0, 2, 12).getTime() });
            expect(words(thisYear, settingsLine)).toContain('January');
            expect(words(thisYear, settingsLine)).not.toContain(String(year));
            const earlier = await renderKeptSchedule({ savedAt: new Date(year - 1, 0, 2, 12).getTime() });
            expect(words(earlier, settingsLine)).toContain(String(year - 1));
        });
        it('keeps the day and Update in place when updating fails, and says why beneath', async () => {
            const screen = await renderKeptSchedule({ savedAt: new Date(new Date().getFullYear(), 0, 2, 12).getTime() });
            const before = words(screen, settingsLine);
            expect(before).toContain(t('workflows.triggers.custody.updateWorkSettings'));
            expect(screen.findHostByTestId(`${settingsLine}-problem`)).toBeNull();
            // This Home serves no Workflow, so the save is refused.
            await screen.pressByTestIdAsync(`${settingsLine}-action`);
            await vi.waitFor(() => expect(words(screen, `${settingsLine}-problem`)).toBeTruthy());
            expect(words(screen, settingsLine)).toBe(before);
            // An ordinary save made a newer version, so the refusal of the older one is over.
            await act(async () => screen.update(keptSchedule({ savedAt: Date.now(), revision: 7 })));
            expect(screen.findHostByTestId(`${settingsLine}-problem`)).toBeNull();
        });
        it('offers one Save, by that name, while a Role is older too', async () => {
            const screen = await renderKeptSchedule({ savedAt: Date.now(), roleChanged: true });
            const shown = words(screen, settingsLine);
            expect(shown).toContain(t('workflows.triggers.custody.roleChanged'));
            expect(shown).toContain(t('common.save'));
            expect(shown).not.toContain(t('workflows.triggers.custody.updateWorkSettings'));
        });
        it.each([Date.now(), undefined])('asks for a Save once its Restricted computer has no start for it (choices saved: %s)', async savedAt => {
            const screen = await renderKeptSchedule({ savedAt, startEnded: true });
            const shown = words(screen, settingsLine);
            expect(shown).toContain(t('workflows.triggers.custody.refusals.rearmRequired'));
            expect(shown).toContain(t('common.save'));
            expect(shown).not.toContain(t('workflows.triggers.custody.updateWorkSettings'));
            // The press reaches the save; this Home serves no Workflow, so it is refused and says why.
            await screen.pressByTestIdAsync(`${settingsLine}-action`);
            await vi.waitFor(() => expect(words(screen, settingsLine)).not.toBe(shown));
        });
        it('asks for nothing while no choices are kept', async () => {
            const screen = await renderKeptSchedule({});
            expect(screen.findHostByTestId('kept-sentence-trigger:saved:timer-detail')).not.toBeNull();
            expect(screen.findHostByTestId(settingsLine)).toBeNull();
        });
    });
    it('offers Happier Cloud beside Machine for a supported source schedule', async () => {
        const target = { machineId: 'studio', directory: '/repo' };
        const onChange = vi.fn();
        function Harness() {
            const [selected, setSelected] = React.useState(false);
            return <TriggerRunsOnRow testID="data-view-runs-on" target={target} onChange={onChange}
                description="Where this trigger runs" cloudPlacement={{ selected, onChange: setSelected }} />;
        }
        const screen = await renderScreen(<Harness />);
        const placement = () => screen.findAllByType(DropdownMenu)
            .find(node => node.props.testID === 'data-view-runs-on-placement');
        expect(placement()?.props.items.map(({ id }: { id: string }) => id)).toEqual(['machine', 'cloud']);
        expect(screen.findAllByTestId('agent-input-machine-chip')).not.toHaveLength(0);
        await act(async () => placement()?.props.onSelect('cloud'));
        expect(placement()?.props.selectedId).toBe('cloud');
        expect(screen.findAllByTestId('agent-input-machine-chip')).toHaveLength(0);
        expect(onChange).not.toHaveBeenCalled();
    });
    it.each(['full', 'restricted', undefined] as const)('discloses trigger credential retention at the shared placement review used by Workflow and guided saves (%s access)', async accessClass => {
        const machine = createMachineFixture({ id: 'studio', accessClass, access: {
            custodian: { accountId: 'machine-owner', displayName: 'Machine owner' },
            role: 'use', resourceMode: 'plain', accessState: 'ready',
        } });
        if (!home) throw new Error('Expected a bound Home');
        storage.getState().applyMachines([machine], true,
            { sourceServerId: home.home.id, sourceAccountId: 'artifact-account' });
        const screen = await renderScreen(<TriggerRunsOnRow testID="shared-runs-on" target={{ machineId: machine.id, directory: '/repo' }}
            onChange={vi.fn()} description="Where this trigger runs" />);
        const shown = screen.getTextContent();
        const goesAlong = [t('machineRequester.fullSignIn', { machine: 'tester.local', retention: 'trigger' }),
            t('machineRequester.osVisibility', { owner: 'Machine owner', machine: 'tester.local' })];
        // A Restricted computer takes no Workflow, so nothing of the person goes there.
        for (const line of goesAlong) expect(shown.includes(line)).toBe(accessClass !== 'restricted');
        expect(shown.includes(t('errors.restrictedMachineOperationUnsupported'))).toBe(accessClass === 'restricted');
    });
    it.each(['field', 'value'] as const)('says that a replaced computer starts nothing until another one is chosen (%s)', async presentation => {
        if (!home) throw new Error('Expected a bound Home');
        const row = (machineId: string) => <TriggerRunsOnRow testID="replaced-runs-on" presentation={presentation}
            target={{ machineId, directory: '/repo' }} onChange={vi.fn()} description="Where this trigger runs" />;
        storage.getState().applyMachines([{ ...machines[0]!, replacedByMachineId: 'linux', replacedAt: Date.now() }, machines[1]!], true,
            { sourceServerId: home.home.id, sourceAccountId: 'artifact-account' });
        const screen = await renderScreen(row('studio'));
        expect(screen.getTextContent()).toContain(t('workflows.triggers.row.computerReplaced'));
        await screen.update(row('linux'));
        expect(screen.getTextContent()).not.toContain(t('workflows.triggers.row.computerReplaced'));
    });
    it('warns before saving Copy once to a known other-person computer', async () => {
        if (!home) throw new Error('Expected a bound Home');
        const receiver = createMachineFixture({ id: 'other-persons-computer', access: {
            custodian: { accountId: 'machine-owner', displayName: 'Machine owner' },
            role: 'use', resourceMode: 'plain', accessState: 'ready',
        } });
        storage.getState().applyMachines([receiver], true,
            { sourceServerId: home.home.id, sourceAccountId: 'artifact-account' });
        const target: NonNullable<React.ComponentProps<typeof TriggerRunsOnRow>['target']> = {
            machineId: receiver.id,
            directory: '/repo',
            sessionPlacement: {
                kind: 'machine', target: { serverId: home.home.id, machineId: receiver.id },
                projectFiles: { kind: 'copy_once' },
                projectFilesSource: { target: { serverId: home.home.id, machineId: 'source-computer' }, directory: '/source/repo' },
            },
        };
        const screen = await renderScreen(<TriggerRunsOnRow testID="copy-once-runs-on" target={target}
            onChange={vi.fn()} description="Where this trigger runs" copyOnceScheduleWarning />);

        expect(screen.getTextContent()).toContain(t('workflows.problem.projectFilesCopyUnavailable'));
    });
    it('does not show the Copy once warning outside a known schedule save', async () => {
        if (!home) throw new Error('Expected a bound Home');
        const receiver = createMachineFixture({ id: 'other-persons-computer', access: {
            custodian: { accountId: 'machine-owner', displayName: 'Machine owner' },
            role: 'use', resourceMode: 'plain', accessState: 'ready',
        } });
        storage.getState().applyMachines([receiver], true,
            { sourceServerId: home.home.id, sourceAccountId: 'artifact-account' });
        const target: NonNullable<React.ComponentProps<typeof TriggerRunsOnRow>['target']> = {
            machineId: receiver.id,
            directory: '/repo',
            sessionPlacement: {
                kind: 'machine', target: { serverId: home.home.id, machineId: receiver.id },
                projectFiles: { kind: 'copy_once' },
                projectFilesSource: { target: { serverId: home.home.id, machineId: 'source-computer' }, directory: '/source/repo' },
            },
        };
        const screen = await renderScreen(<TriggerRunsOnRow testID="copy-once-non-schedule-runs-on" target={target}
            onChange={vi.fn()} description="Where this trigger runs" />);

        expect(screen.getTextContent()).not.toContain(t('workflows.problem.projectFilesCopyUnavailable'));
    });
    it('does not warn when Copy once already opens the selected computer\'s folder', async () => {
        if (!home) throw new Error('Expected a bound Home');
        const receiver = createMachineFixture({ id: 'other-persons-computer', access: {
            custodian: { accountId: 'machine-owner', displayName: 'Machine owner' },
            role: 'use', resourceMode: 'plain', accessState: 'ready',
        } });
        storage.getState().applyMachines([receiver], true,
            { sourceServerId: home.home.id, sourceAccountId: 'artifact-account' });
        const target: NonNullable<React.ComponentProps<typeof TriggerRunsOnRow>['target']> = {
            machineId: receiver.id,
            directory: '/repo',
            sessionPlacement: {
                kind: 'machine', target: { serverId: home.home.id, machineId: receiver.id },
                projectFiles: { kind: 'copy_once' },
                projectFilesSource: { target: { serverId: home.home.id, machineId: receiver.id }, directory: '/source/repo' },
            },
        };
        const screen = await renderScreen(<TriggerRunsOnRow testID="copy-once-local-runs-on" target={target}
            onChange={vi.fn()} description="Where this trigger runs" copyOnceScheduleWarning />);

        expect(screen.getTextContent()).not.toContain(t('workflows.problem.projectFilesCopyUnavailable'));
    });
    it('says when the copy kept on another person\'s Machine is older than the Workflow, until the trigger is off', async () => {
        if (!home) throw new Error('Expected a bound Home');
        const shared = createMachineFixture({ id: 'studio', access: {
            custodian: { accountId: 'machine-owner', displayName: 'Machine owner' }, role: 'use', resourceMode: 'plain', accessState: 'ready' } });
        storage.getState().applyMachines([shared, machines[1]!], true, { sourceServerId: home.home.id, sourceAccountId: 'artifact-account' });
        const read = async (machineId: string, state: Omit<Parameters<typeof useTriggerPresetCustody>[0], 'target'>) => {
            const custody: { current: ReturnType<typeof useTriggerPresetCustody> } = { current: null };
            function Probe() {
                custody.current = useTriggerPresetCustody({ target: { machineId, directory: '/repo' }, ...state });
                return null;
            }
            await (await renderScreen(<Probe />)).unmount();
            return custody.current ? custody.current.description || custody.current.savedOlder?.notice : null;
        };
        expect(await read('studio', { outdated: true })).toBe(t('workflows.triggers.custody.olderVersion'));
        expect(await read('studio', {})).toBeNull();
        expect(await read('studio', { outdated: true, off: true })).toBeNull();
        expect(await read('linux', { outdated: true })).toBeNull();

        storage.getState().applyProfile({ ...profileDefaults, id: 'artifact-account' });
        // The same for an AI account that has been signed in to again since.
        const account = { service: { pluginId: 'happier.agent.claude', localId: 'anthropic' }, accountId: 'work' };
        const holder = { kind: 'computer' as const, accountId: 'machine-owner', machineId: 'studio', installationId: 'there', installationXWingPublicKey: 'key' };
        const savedSet = { enabled: true, placements: [{ machineId: 'studio', directory: '/repo' }], triggers: [] };
        const kept = (credentialRevision: string | null) => ({ ...savedSet,
            context: { armedWorkflow: { bodyVersions: {}, holder, accounts: [{ account, credentialRevision }] } } });
        expect(await read('studio', { kept: kept('csr_123456789ABCDEFGHJKMNPQRST') })).toBe(t('workflows.triggers.custody.olderAccounts'));
        expect(await read('studio', { kept: kept(null) })).toBeNull();
        // The saved copy names each step that can't work there once.
        const elsewhere = { ...kept(null), context: { armedWorkflow: { ...kept(null).context.armedWorkflow, failingSteps: [
            { kind: 'action' as const, actionId: 'session.message.send' as const, name: 'Tell my laptop' },
            { kind: 'action' as const, actionId: 'notifications.notify_me' as const }, { kind: 'action' as const, actionId: 'notifications.notify_me' as const }] } } };
        expect(await read('studio', { kept: elsewhere })).toBe(
            t('workflows.triggers.custody.failingSteps', { steps: `“Tell my laptop”, “${resolveActionTitle('notifications.notify_me', getActionSpec('notifications.notify_me'))}”` }));
        expect(await read('studio', { kept: elsewhere, off: true })).toBeNull();
        expect(await read('linux', { kept: elsewhere })).toBeNull();
        const missingRole = { ...kept(null), context: { armedWorkflow: { ...kept(null).context.armedWorkflow,
            failingSteps: [{ kind: 'step' as const, name: 'Review with my Role', roleUnavailable: true as const },
                { kind: 'step' as const, name: 'Check the release', roleUnavailable: true as const },
                { kind: 'step' as const, name: 'Send to my Session' }] } } };
        expect(await read('studio', { kept: missingRole })).toBe([
            t('workflows.triggers.custody.failingSteps', { steps: '“Send to my Session”' }),
            '“Review with my Role” and “Check the release”: the Role can’t be used on this computer.',
        ].join('\n'));
        expect(await read('studio', { kept: { ...kept(null), armedRolesOutdated: true }, outdated: true })).toBe(
            t('workflows.triggers.custody.roleChanged'));
        // And for the person's own Agent, or its saved key, that changed since.
        const scope = { serverId: home.home.id, accountId: 'artifact-account' };
        const mine = (updatedAt: number, revision: number) => ({ ...savedSet,
            context: { armedWorkflow: { bodyVersions: {}, holder, ownAgents: [{ definitionId: 'mine', updatedAt, secrets: [{ resourceId: 'mine-key', revision }] }] } } });
        expect(await read('studio', { kept: mine(1, 1) })).toBeNull();
        const ref = formatSharedSavedSecretRefV1('mine-key');
        applyAcpCatalogSnapshot(scope, { status: 'ready', revision: 1, record: AcpCatalogRecordV1Schema.parse({ v: 1, definitions: [{ id: 'mine', name: 'mine', title: 'Mine',
            launch: { kind: 'command', command: '/mine' }, env: { API_KEY: { t: 'savedSecret', secretId: ref } }, createdAt: 1, updatedAt: 2 }] }) }, true);
        applySavedSecretCatalogPage({ scope, observedAt: 1, entries: [SavedSecretCatalogEntryV1Schema.parse({ ref, source: 'shared_resource', relationship: 'owner',
            ownerAccountId: scope.accountId, name: 'Mine', kind: 'apiKey', revision: 2, materialStatus: 'ready',
            capabilities: { use: true, rename: true, rotate: true, manageAccess: true, delete: true } })] });
        expect(await read('studio', { kept: mine(2, 1) })).toBe(t('workflows.triggers.custody.olderAccounts'));
        expect(await read('studio', { kept: mine(1, 2) })).toBe(t('workflows.triggers.custody.olderAccounts'));
        expect(await read('studio', { kept: mine(2, 2) })).toBeNull();
    });
    it('says before the save that a run cannot start a machine only the person\'s devices can start', async () => {
        if (!home) throw new Error('Expected a bound Home');
        const oneOff = createMachineFixture({ id: 'studio', activeAt: Date.now(),
            managedInputRuntime: { nativeReady: true, wakeState: null, newSessionWake: { kind: 'unavailable', reason: 'no_controller' } } });
        storage.getState().applyMachines([oneOff], false, { sourceServerId: home.home.id, sourceAccountId: 'artifact-account' });
        const onChange = vi.fn();
        const chosen = await renderScreen(<TriggerRunsOnRow testID="trigger-runs-on" target={{ machineId: 'studio', directory: '/repo' }}
            onChange={onChange} description="Where this trigger runs" />);
        expect(chosen.getTextContent()).toContain(t('workflows.triggers.composerSentence.startsFromYourDevices'));
        await chosen.unmount();
        const other = await renderScreen(<TriggerRunsOnRow testID="trigger-runs-on" target={{ machineId: 'linux', directory: '/repo' }}
            onChange={onChange} description="Where this trigger runs" />);
        expect(other.getTextContent()).not.toContain(t('workflows.triggers.composerSentence.startsFromYourDevices'));
    });
    it('offers the Home Machine choices from New Session\'s Machine chip and chooses their canonical starting project', async () => {
        const onChange = vi.fn();
        const screen = await renderScreen(<TriggerRunsOnRow testID="trigger-runs-on" target={null}
            onChange={onChange} description="Where this trigger runs" />);
        expect(screen.findAllByType(SelectionList)).toHaveLength(0);
        // Machine and folder are two chips everywhere (owner 2026-11-12); no combined Where row opens a popover.
        expect(screen.findAllByTestId('trigger-runs-on-where-popover')).toHaveLength(0);
        await screen.pressByTestIdAsync('agent-input-machine-chip');
        const lists = screen.findAllByType(SelectionList);
        expect(lists).toHaveLength(1);
        const options = lists[0].props.rootStep.sections.flatMap((section: import('@/components/ui/selectionList').SelectionListSection) =>
            section.options);
        expect(options.map((option: import('@/components/ui/selectionList').SelectionListOption) => option.id).sort()).toEqual(['linux', 'studio']);
        const linux = options.find((option: import('@/components/ui/selectionList').SelectionListOption) => option.id === 'linux');
        expect(linux?.disabled).not.toBe(true);
        await act(async () => linux?.onSelect?.());
        expect(onChange).toHaveBeenCalledWith({ machineId: 'linux', directory: '/repo/service' });
    });

    it('does not re-render while closed when unrelated fleet Machines update', async () => {
        if (!home) throw new Error('Expected a bound Home');
        const counter = createRenderCommitCounter();
        const target = { machineId: 'studio', directory: '/repo' };
        const onChange = vi.fn();
        function Harness() {
            useRenderCommitCounter(counter);
            return <TriggerRunsOnRow testID="closed-runs-on" target={target} onChange={onChange} description="Where this trigger runs" />;
        }
        const screen = await renderScreen(<Harness />);
        try {
            counter.reset();
            let other = machines[1]!;
            for (let index = 1; index <= 10; index += 1) {
                other = {
                    ...other,
                    metadataVersion: other.metadataVersion + 1,
                    updatedAt: other.updatedAt + 1,
                    metadata: { ...other.metadata!, displayName: `Renamed Linux ${index}`, happyCliVersion: `0.3.${index}` },
                };
                await act(async () => storage.getState().applyMachines([other], false, {
                    sourceServerId: home!.home.id,
                    sourceAccountId: 'artifact-account',
                }));
            }
            expect(counter.read()).toEqual({ renders: 0, commits: 0 });
        } finally {
            await screen.unmount();
        }
    });
});

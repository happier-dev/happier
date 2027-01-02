import * as React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, renderScreen, standardCleanup } from '@/dev/testkit';
import { createDeploymentVolumeBackupSourceIdV1 } from '@happier-dev/deployments';
import { createDeploymentEnvironmentDetailV1 } from '@happier-dev/deployments/testing/v1';
import { DeploymentBackupConfigurationV1Schema } from '@happier-dev/deployments/contracts/v1';
import { HappyError } from '@/utils/errors/errors';
import { DeployOutcomeBanner } from './DeploymentEnvironmentDetail';
import { HappierInputField } from '@happier-dev/plugin-ui/presentation';
import { createHomeGovernanceHarness, installHomeGovernanceBoundaries } from '@/dev/testkit/harness/homeGovernanceHarness';
import { formatAutomationScheduleLabel } from '@/components/automations/list/automationListFormatting';
import { t } from '@/text';
import { ValueFieldSelect } from '@/components/ui/forms/ValueFieldSelect';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { ModalCardFooterActions } from '@/modal/components/card/ModalCardFooterActions';
import { BACKUP_VAULT_DESTINATION_REF_V1 } from '@happier-dev/protocol/plugins/contributions/backupDestinations';
import { HAPPIER_CLOUD_TERMS_VERSION } from '@happier-dev/protocol/auth/hostedTermsAcceptance';

vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
vi.mock('@/modal', async () => (await import('@/dev/testkit/mocks/modal')).createModalModuleMock().module);
vi.mock('@expo/vector-icons', async () => (await import('@/dev/testkit/mocks/icons')).createExpoVectorIconsMock());
vi.mock('expo-router', async () => (await import('@/dev/testkit/mocks/router')).createExpoRouterMock().module);

const homes = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(homes);
const { DeploymentBackupSetupSheet, preferredBackupDestination } = await import('./DeploymentBackupControls');
afterEach(standardCleanup);
/** Configure-mode props of the sheet (its props are a Configure | intent union). */
type ConfigureProps = Extract<React.ComponentProps<typeof DeploymentBackupSetupSheet>, { mode?: 'configure' }>;

const destination: React.ComponentProps<typeof DeploymentBackupSetupSheet>['destination'] = {
    id: 'com.acme.backups/archive', pluginId: 'com.acme.backups', pluginVersion: '1.0.0',
    definition: { id: 'archive', title: 'Archive', resticTransport: 's3', locality: 'offHost',
        // Optional here so the flows below reach Save; the required case has its own test.
        credentialRoles: [{ role: 'repositoryPassword', optional: true }], actions: {
            test: { kind: 'hostAction', actionId: 'deployments.backups.test' },
            open: { pluginId: 'com.acme.backups', localId: 'open' } },
        configSchema: { type: 'object', required: ['layout'], properties: { layout: { type: 'string', enum: ['legacy', 'modern'] } }, additionalProperties: false },
        fieldHints: { fields: [{ path: 'layout', title: { key: 'acme.layout', fallback: 'Archive layout' }, widget: 'select', required: true,
            options: [{ value: 'legacy', label: { key: 'acme.compatible', fallback: 'Compatible' } }, { value: 'modern', label: 'Current' }] }] } },
};

function environmentDetail() {
    return { ...createDeploymentEnvironmentDetailV1(), runtimeTargetLink: null, memberVersions: {}, secretRevisions: [], builtInUrls: [] };
}

/** Save asks the destination first, as the daemon does: Test answers what it found, the other presses save. */
const configured = async (draft: Parameters<ConfigureProps['configure']>[0], environmentId = 'env') => draft.intent === 'test'
    ? { kind: 'tested' as const, test: { kind: 'reachable' as const, repositoryId: 'a'.repeat(64) } }
    : { kind: 'configured' as const, environmentId, revision: 2, configuration: DeploymentBackupConfigurationV1Schema.parse(draft.configuration) };

describe('Backup destination setup fields', () => {
    it('releases Save when the Terms dialog closes and passes consent only after Continue', async () => {
        const serverId = await homes.addHome({ name: 'Hosted Home', serverUrl: 'https://api.happier.dev' });
        const otherServerId = await homes.addHome({ name: 'Self-hosted Home', serverUrl: 'https://self-hosted.example' });
        const path = '/v1/account/legal/terms-acceptance';
        homes.answer(serverId, `GET ${path}?context=backup_vault`, { body: { accepted: false } });
        homes.answer(serverId, `POST ${path}`, { body: { accepted: true } });
        const { Modal } = await import('@/modal');
        const showTerms = vi.mocked(Modal.show);
        showTerms.mockReturnValueOnce('first-terms').mockReturnValueOnce('second-terms');
        const baseDetail = environmentDetail();
        const detail = { ...baseDetail, environment: { ...baseDetail.environment, serverId } };
        const vault = { ...destination, pluginId: BACKUP_VAULT_DESTINATION_REF_V1.pluginId,
            definition: { ...destination.definition, id: BACKUP_VAULT_DESTINATION_REF_V1.localId } };
        const configure = vi.fn<ConfigureProps['configure']>(draft => configured(draft, detail.environment.id));
        const screen = await renderScreen(<DeploymentBackupSetupSheet detail={detail} destination={vault}
            sourceChoices={[{ kind: 'dump', sourceId: 'database', service: 'database', consistency: 'logical' }]}
            machine="Controller" review={{ pendingId: null, request() {}, open() {} }} configure={configure}
            onChanged={() => {}} onClose={() => {}} testID="setup" />);
        await act(async () => screen.findAllByType(HappierInputField).find(entry => entry.props.field.path === 'layout')!.props.onChange('modern'));
        await screen.pressByTestIdAsync('setup.save');
        await vi.waitFor(() => expect(showTerms).toHaveBeenCalledTimes(1));
        await act(async () => { showTerms.mock.calls[0]![0].onRequestClose?.(); });
        expect(configure).not.toHaveBeenCalled();
        await vi.waitFor(() => expect(screen.findAllByType(RoundButton)
            .find(button => button.props.testID === 'setup.save')?.props.disabled).toBe(false));
        await screen.pressByTestIdAsync('setup.save');
        await vi.waitFor(() => expect(showTerms).toHaveBeenCalledTimes(2));
        await act(async () => {
            const terms = showTerms.mock.calls[1]![0];
            (terms.props as { onDecision: (accepted: boolean) => void }).onDecision(true);
            terms.onRequestClose?.();
        });
        expect(configure).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
            termsAcceptance: { version: HAPPIER_CLOUD_TERMS_VERSION },
        }));
        expect(homes.requests.map(request => request.path).filter(value => value.includes(path))).toEqual([
            `${path}?context=backup_vault`,
            `${path}?context=backup_vault`,
        ]);
        expect(homes.requests.some(request => request.serverId === otherServerId && request.path.includes(path))).toBe(false);
    });
    it.each([
        { defaults: undefined, retention: { kind: 'keepEverything' as const } },
        { defaults: { values: { retainPreviousDeployments: 1, backupRetention: { kind: 'keep' as const, daily: 14 } },
            sources: { backupRetention: 'project' as const } }, retention: { kind: 'keep' as const, daily: 14 } },
    ])('renders descriptor fields and submits the captured first-configuration retention ($retention.kind)', async ({ defaults, retention }) => {
        const detail = environmentDetail();
        const configure = vi.fn<ConfigureProps['configure']>(draft => configured(draft, detail.environment.id));
        const screen = await renderScreen(<DeploymentBackupSetupSheet detail={detail} destination={destination}
            defaults={defaults}
            sourceChoices={[{ kind: 'dump', sourceId: 'database', service: 'database', consistency: 'logical' }]} machine="Controller"
            review={{ pendingId: null, request() {}, open() {} }} configure={configure} onChanged={() => {}}
            onClose={() => {}} testID="setup" />);
        const field = () => screen.findAllByType(HappierInputField).find(entry => entry.props.field.path === 'layout')!;
        expect(field().props.field.title).toBe('Archive layout');
        expect(field().props.options.map((entry: { label: string }) => entry.label)).toEqual(['Compatible', 'Current']);
        await act(async () => field().props.onChange('modern'));
        await screen.pressByTestIdAsync('setup.save');
        expect(configure).toHaveBeenCalledWith(expect.objectContaining({ intent: 'save',
            configuration: expect.objectContaining({ config: { layout: 'modern' }, retention }) }));
    });

    it('names the computer that runs the setup, not the one that controls the Environment', async () => {
        const base = environmentDetail();
        const link = createDeploymentEnvironmentDetailV1().targetLinks[0]!.targetLink;
        const detail = { ...base, environment: { ...base.environment, controllerMachineId: 'controller' },
            runtimeTargetLink: { ...link, members: [{ ...link.members[0]!, machineId: 'runtime' }] } };
        const screen = await renderScreen(<DeploymentBackupSetupSheet detail={detail} destination={destination}
            sourceChoices={[{ kind: 'dump', sourceId: 'database', service: 'database', consistency: 'logical' }]}
            machine="controller" machineName={id => `Computer ${id}`} review={{ pendingId: null, request() {}, open() {} }}
            configure={vi.fn()} onChanged={() => {}} onClose={() => {}} testID="setup" />);
        expect(screen.getTextContent()).toContain('Computer runtime');
        expect(screen.getTextContent()).not.toContain('controller');
    });

    it.each([null, { kind: 'cron' as const, scheduleExpr: '30 3 * * *', everyMs: null, timezone: 'Europe/Amsterdam' }])(
        'authors only the captured nonnull schedule after configuration settles (%j)', async schedule => {
            const detail = environmentDetail();
            const configure = vi.fn<ConfigureProps['configure']>(draft => configured(draft, detail.environment.id));
            const onSchedule = vi.fn<NonNullable<ConfigureProps['onSchedule']>>(async () => {});
            const screen = await renderScreen(<DeploymentBackupSetupSheet detail={detail} destination={destination}
                defaults={{ values: { retainPreviousDeployments: 1, backupSchedule: schedule }, sources: { backupSchedule: 'project' } }}
                sourceChoices={[{ kind: 'dump', sourceId: 'database', service: 'database', consistency: 'logical' }]}
                machine="Controller" review={{ pendingId: null, request() {}, open() {} }} configure={configure}
                onSchedule={onSchedule} onChanged={() => {}} onClose={() => {}} testID="setup" />);
            expect(screen.findByTestId('setup.schedule')).not.toBeNull();
            expect(screen.getTextContent()).toContain(schedule
                ? formatAutomationScheduleLabel({ schedule }) : t('projects.deployments.settingsSections.scheduleOff'));
            await act(async () => screen.findAllByType(HappierInputField).find(entry => entry.props.field.path === 'layout')!.props.onChange('modern'));
            await screen.pressByTestIdAsync('setup.save');
            if (schedule === null) expect(onSchedule).not.toHaveBeenCalled();
            else expect(onSchedule).toHaveBeenCalledWith(schedule);
        });

    it.each([
        { engine: 'postgres' as const, copied: ['dump', 'uploads'] },
        // An SQLite dump copies one file; whatever else the app keeps in its folder needs the folder's own copy.
        { engine: 'sqlite' as const, copied: ['dump', 'folder', 'uploads'] },
    ])('proposes a database dump without also stopping the database to copy its folder ($engine)', async ({ engine, copied }) => {
        const base = environmentDetail();
        const digest = `sha256:${'a'.repeat(64)}`;
        const detail = { ...base, content: { ...base.content, template: { services: ['database'],
            templateRef: { sourceId: 'apps', itemId: engine, version: '1', ref: { kind: 'content' as const, digest } },
            definition: { kind: 'stored' as const, contentRevision: 1, composeDigest: digest }, data: [{ engine, service: 'database' }] } } };
        const configure = vi.fn<ConfigureProps['configure']>(draft => configured(draft, detail.environment.id));
        const screen = await renderScreen(<DeploymentBackupSetupSheet detail={detail} destination={destination}
            sourceChoices={[{ kind: 'dump', sourceId: 'dump', service: 'database', consistency: 'logical' },
                { kind: 'volume', sourceId: 'folder', service: 'database', volume: 'folder', consistency: 'stopDuringCopy' },
                { kind: 'volume', sourceId: 'uploads', service: 'web', volume: 'uploads', consistency: 'stopDuringCopy' }]}
            machine="Controller" review={{ pendingId: null, request() {}, open() {} }} configure={configure}
            onChanged={() => {}} onClose={() => {}} testID="setup" />);
        expect(screen.findByTestId('setup.source.folder')).not.toBeNull();
        await act(async () => screen.findAllByType(HappierInputField).find(entry => entry.props.field.path === 'layout')!.props.onChange('modern'));
        await screen.pressByTestIdAsync('setup.save');
        expect(configure.mock.calls[0]![0].configuration.sources.map(source => source.sourceId)).toEqual(copied);
    });

    describe('provider presets', () => {
        const preset: typeof destination = { ...destination, id: 'com.acme.backups/archive-preset', definition: {
            ...destination.definition, id: 'archive-preset', title: 'Archive preset', fieldHints: { fields: [{
                ...destination.definition.fieldHints!.fields[0]!, defaultValue: 'modern' }] } } };
        const render = (props: Partial<ConfigureProps>, configure = vi.fn<
            ConfigureProps['configure']>(draft => configured(draft))) => renderScreen(
            <DeploymentBackupSetupSheet detail={environmentDetail()} destination={destination}
                sourceChoices={[{ kind: 'dump', sourceId: 'database', service: 'database', consistency: 'logical' }]} machine="Controller"
                review={{ pendingId: null, request() {}, open() {} }} configure={configure} onChanged={() => {}}
                onClose={() => {}} testID="setup" {...props} />);
        const layout = (screen: Awaited<ReturnType<typeof render>>) => screen.findAllByType(HappierInputField)
            .find(entry => entry.props.field.path === 'layout')!;

        it('shows the destination\u2019s own field in words when its text names a translation', async () => {
            const screen = await render({ destination: preset });
            expect(layout(screen).props.field).toMatchObject({ title: 'Archive layout',
                options: [{ label: 'Compatible' }, { label: 'Current' }] });
        });

        it('opens a preset destination with its descriptor defaults and saves them unchanged', async () => {
            const configure = vi.fn<ConfigureProps['configure']>(draft => configured(draft));
            const screen = await render({ destination: preset }, configure);
            expect(layout(screen).props.value).toBe('modern');
            await screen.pressByTestIdAsync('setup.save');
            expect(configure).toHaveBeenCalledWith(expect.objectContaining({
                configuration: expect.objectContaining({ config: { layout: 'modern' } }) }));
        });

        it('replaces the draft with the newly chosen preset defaults', async () => {
            const screen = await render({ destinations: [destination, preset] });
            expect(layout(screen).props.value).toBeUndefined();
            await act(async () => screen.findAllByType(ValueFieldSelect)
                .find(entry => entry.props.testID === 'setup.destination')!.props.onSelect(preset.id));
            expect(layout(screen).props.value).toBe('modern');
        });

        it('keeps authored values when reopening a saved draft', async () => {
            const screen = await renderScreen(<DeploymentBackupSetupSheet detail={environmentDetail()} destination={preset}
                sourceChoices={[{ kind: 'dump', sourceId: 'database', service: 'database', consistency: 'logical' }]} machine="Controller"
                mode="intent" onIntent={() => {}} onClose={() => {}} testID="setup" initialIntent={{ prefix: '', bindings: [],
                    configuration: { configRevision: 1, destinationRef: { pluginId: preset.pluginId, localId: preset.definition.id },
                        occurrenceId: preset.definition.id, config: { layout: 'legacy' },
                        sources: [{ kind: 'dump', sourceId: 'database', service: 'database', consistency: 'logical' }],
                        credentialBindings: [], retention: { kind: 'keepEverything' } } }} />);
            expect(layout(screen).props.value).toBe('legacy');
        });
    });

    it('names a linked database in the words of its page, not by its link id', async () => {
        const base = environmentDetail();
        const row = base.targetLinks[0]!;
        const linkId = row.targetLink.id;
        const detail = { ...base, targetLinks: [{ ...row, content: { v: 1 as const, data: { engine: 'postgres' as const, version: '17' } } }] };
        const screen = await renderScreen(<DeploymentBackupSetupSheet detail={detail} destination={destination}
            sourceChoices={[{ kind: 'dump', sourceId: 'managed', service: linkId, managedTargetLinkId: linkId, consistency: 'logical' }]}
            machine="Controller" review={{ pendingId: null, request() {}, open() {} }} configure={configured} onChanged={() => {}}
            onClose={() => {}} testID="setup" />);
        expect(screen.getTextContent()).toContain(t('projects.deployments.backupSourceDump', { service: 'PostgreSQL 17' }));
        expect(screen.getTextContent()).not.toContain(linkId);
    });

    describe('changing a configured backup', () => {
        const database = { kind: 'dump' as const, sourceId: 'database', service: 'database', consistency: 'logical' as const };
        const uploads = { kind: 'volume' as const, sourceId: 'uploads', service: 'web', volume: 'uploads', consistency: 'stopDuringCopy' as const };
        const offsite = { ...destination, id: 'com.acme.backups/offsite', definition: { ...destination.definition, id: 'offsite', title: 'Offsite',
            credentialRoles: [] } };
        async function open() {
            const detail = environmentDetail();
            const current = DeploymentBackupConfigurationV1Schema.parse({ configRevision: 4,
                destinationRef: { pluginId: destination.pluginId, localId: 'archive' }, occurrenceId: 'archive', config: { layout: 'legacy' },
                credentialBindings: [], sources: [database], ownership: { environmentId: detail.environment.id, prefix: 'owned' },
                retention: { kind: 'keep', daily: 7 } });
            const configure = vi.fn<ConfigureProps['configure']>(draft => configured(draft, detail.environment.id));
            const onSchedule = vi.fn<NonNullable<ConfigureProps['onSchedule']>>(async () => {});
            const onClose = vi.fn();
            const onConfigured = vi.fn(() => expect(onClose).toHaveBeenCalledOnce());
            const screen = await renderScreen(<DeploymentBackupSetupSheet detail={detail} destination={destination} current={current}
                destinations={[offsite, destination]} sourceChoices={[database, uploads]} machine="Controller"
                defaults={{ values: { retainPreviousDeployments: 1, backupRetention: { kind: 'keep', daily: 14 },
                    backupSchedule: { kind: 'cron', scheduleExpr: '30 3 * * *', everyMs: null, timezone: 'Europe/Amsterdam' } },
                    sources: { backupSchedule: 'project', backupRetention: 'project' } }}
                review={{ pendingId: null, request() {}, open() {} }} configure={configure} onSchedule={onSchedule}
                onChanged={() => {}} onClose={onClose} onConfigured={onConfigured} testID="setup" />);
            const layout = () => screen.findAllByType(HappierInputField).find(entry => entry.props.field.path === 'layout')!;
            const choose = (id: string) => act(async () => screen.findAllByType(ValueFieldSelect)
                .find(entry => entry.props.testID === 'setup.destination')!.props.onSelect(id));
            return { screen, current, configure, onSchedule, onClose, onConfigured, layout, choose };
        }

        it('opens on what is saved, not on the defaults, and leaves the nightly schedule to the one that exists', async () => {
            const { screen, current, configure, onSchedule, onClose, layout } = await open();
            expect(layout().props.value).toBe('legacy');
            expect(screen.findByTestId('setup.schedule')).toBeNull();
            expect(screen.findByTestId('setup.moved')).toBeNull();
            await screen.pressByTestIdAsync('setup.save');
            expect(configure).toHaveBeenLastCalledWith(expect.objectContaining({ intent: 'save',
                configuration: { ...current, configRevision: 4 } }));
            expect(onSchedule).not.toHaveBeenCalled();
            expect(onClose).toHaveBeenCalledOnce();
        });

        it.each(['database', 'volume'] as const)('selects only the requested missing %s alongside saved sources', async kind => {
            const detail = environmentDetail();
            const configure = vi.fn<ConfigureProps['configure']>(draft => configured(draft, detail.environment.id));
            const saved = DeploymentBackupConfigurationV1Schema.parse({ configRevision: 1, destinationRef: { pluginId: destination.pluginId,
                localId: destination.definition.id }, occurrenceId: destination.definition.id, config: { layout: 'legacy' }, credentialBindings: [],
                ownership: { environmentId: detail.environment.id, prefix: '' }, sources: kind === 'database' ? [uploads] : [database], retention: { kind: 'keepEverything' } });
            const own = { kind: 'volume' as const, sourceId: 'database-data', service: database.service, volume: 'database-data', consistency: 'stopDuringCopy' as const };
            const assets = { ...uploads, sourceId: createDeploymentVolumeBackupSourceIdV1(uploads.service, 'assets'), volume: 'assets' };
            const cache = { ...uploads, sourceId: createDeploymentVolumeBackupSourceIdV1(uploads.service, 'cache'), volume: 'cache' };
            const screen = await renderScreen(<DeploymentBackupSetupSheet detail={detail} destination={destination} current={saved}
                add={kind === 'database' ? [database.service] : []} {...(kind === 'volume' ? { addVolumeSourceIds: [assets.sourceId] } : {})}
                sourceChoices={[own, database, uploads, assets, cache]} machine="Controller"
                review={{ pendingId: null, request() {}, open() {} }} configure={configure} onChanged={() => {}} onClose={() => {}} testID="setup" />);
            await screen.pressByTestIdAsync('setup.save');
            expect(configure).toHaveBeenLastCalledWith(expect.objectContaining({ intent: 'save',
                configuration: expect.objectContaining({ sources: kind === 'database' ? [uploads, database] : [database, assets] }) }));
        });

        it('says where earlier backups stay only while the place is another one', async () => {
            const { screen, configure, onConfigured, layout, choose } = await open();
            await choose(offsite.id);
            expect(screen.findByTestId('setup.moved')).not.toBeNull();
            await choose(destination.id);
            // Back on the saved place, its saved values are back too.
            expect(layout().props.value).toBe('legacy');
            expect(screen.findByTestId('setup.moved')).toBeNull();
            await act(async () => layout().props.onChange('modern'));
            expect(screen.findByTestId('setup.moved')).not.toBeNull();
            await screen.pressByTestIdAsync('setup.save');
            expect(configure).toHaveBeenLastCalledWith(expect.objectContaining({ intent: 'save', configuration: expect.objectContaining({
                config: { layout: 'modern' }, retention: { kind: 'keep', daily: 7 }, sources: [database] }) }));
            expect(onConfigured).toHaveBeenCalledExactlyOnceWith(2);
        });
    });

    it('retries schedule authoring without replaying the settled Configure write', async () => {
        const detail = environmentDetail();
        const configure = vi.fn<ConfigureProps['configure']>(draft => configured(draft, detail.environment.id));
        const onSchedule = vi.fn<NonNullable<ConfigureProps['onSchedule']>>()
            .mockRejectedValueOnce(new HappyError('approval_stale', false, { code: 'approval_stale' })).mockResolvedValueOnce(undefined);
        const onClose = vi.fn();
        const onConfigured = vi.fn(() => expect(onClose).toHaveBeenCalledOnce());
        const screen = await renderScreen(<DeploymentBackupSetupSheet detail={detail} destination={destination}
            defaults={{ values: { retainPreviousDeployments: 1, backupSchedule: { kind: 'interval', everyMs: 86_400_000,
                scheduleExpr: null, timezone: null } }, sources: { backupSchedule: 'account' } }}
            sourceChoices={[{ kind: 'dump', sourceId: 'database', service: 'database', consistency: 'logical' }]}
            machine="Controller" review={{ pendingId: null, request() {}, open() {} }} configure={configure}
            onSchedule={onSchedule} onChanged={() => {}} onClose={onClose} onConfigured={onConfigured} testID="setup" />);
        await act(async () => screen.findAllByType(HappierInputField).find(entry => entry.props.field.path === 'layout')!.props.onChange('modern'));
        await screen.pressByTestIdAsync('setup.save');
        expect(onClose).not.toHaveBeenCalled();
        expect(onConfigured).not.toHaveBeenCalled();
        const banner = screen.findAllByType(DeployOutcomeBanner).find(entry => entry.props.controller.outcome.kind === 'refused');
        expect(banner).toBeDefined();
        await screen.pressByTestIdAsync('project-deployments.outcome.refused.other.action');
        expect(configure.mock.calls.map(([draft]) => draft.intent)).toEqual(['save']);
        expect(onSchedule).toHaveBeenCalledTimes(2);
        expect(onClose).toHaveBeenCalledOnce();
        expect(onConfigured).toHaveBeenCalledExactlyOnceWith(2);
    });

    it('turns Test, not Save, while it tests, and says what it found beside the buttons', async () => {
        let answer: ((value: Awaited<ReturnType<ConfigureProps['configure']>>) => void) | undefined;
        const configure = vi.fn<ConfigureProps['configure']>(() => new Promise(resolve => { answer = resolve; }));
        const screen = await renderScreen(<DeploymentBackupSetupSheet detail={environmentDetail()} destination={destination}
            sourceChoices={[{ kind: 'dump', sourceId: 'database', service: 'database', consistency: 'logical' }]}
            machine="Controller" review={{ pendingId: null, request() {}, open() {} }} configure={configure}
            onChanged={() => {}} onClose={() => {}} testID="setup" />);
        await act(async () => screen.findAllByType(HappierInputField).find(entry => entry.props.field.path === 'layout')!.props.onChange('modern'));
        const turning = (testID: string) => screen.findAllByType(RoundButton).find(entry => entry.props.testID === testID)?.props.loading === true;
        await screen.pressByTestIdAsync('setup.test');
        expect([turning('setup.test'), turning('setup.save')]).toEqual([true, false]);
        await act(async () => { answer?.({ kind: 'tested', test: { kind: 'failed', step: 'repository', reason: 'native_failed', nativeExitCode: 1,
            remedy: 'review_destination' } }); });
        const footer = screen.findAllByType(ModalCardFooterActions)[0]!;
        const line = t('projects.deployments.settingsSections.destinationNativeFailed');
        expect(footer.props.status).toBe(line);
        expect(screen.getTextContent().split(line)).toHaveLength(2);
        await screen.pressByTestIdAsync('setup.save');
        expect([turning('setup.test'), turning('setup.save')]).toEqual([false, true]);
        await screen.unmount();
    });

    it('offers to initialize a repository only after Test found none there (PAGE-ACCEPT-176 D20)', async () => {
        const detail = environmentDetail();
        const configure = vi.fn<ConfigureProps['configure']>(async draft => draft.intent === 'test'
            ? { kind: 'tested', test: { kind: 'failed', step: 'repository', reason: 'repository_missing', nativeExitCode: 10,
                remedy: 'review_destination' } }
            : { kind: 'configured', environmentId: detail.environment.id, revision: 2,
                configuration: DeploymentBackupConfigurationV1Schema.parse(draft.configuration) });
        const screen = await renderScreen(<DeploymentBackupSetupSheet detail={detail} destination={destination}
            sourceChoices={[{ kind: 'dump', sourceId: 'database', service: 'database', consistency: 'logical' }]}
            machine="Controller" review={{ pendingId: null, request() {}, open() {} }} configure={configure}
            onChanged={() => {}} onClose={() => {}} testID="setup" />);
        await act(async () => screen.findAllByType(HappierInputField).find(entry => entry.props.field.path === 'layout')!.props.onChange('modern'));
        expect(screen.findByTestId('setup.initialize')).toBeNull();
        // A bucket has no disk to read free space from.
        expect(screen.findByTestId('setup.capacityReview')).toBeNull();
        await screen.pressByTestIdAsync('setup.test');
        await screen.pressByTestIdAsync('setup.initialize');
        expect(configure).toHaveBeenLastCalledWith(expect.objectContaining({ intent: 'initializeAndSave' }));
    });

    it.each([
        { found: { kind: 'failed' as const, step: 'repository' as const, reason: 'repository_missing' as const, nativeExitCode: 10,
            remedy: 'review_destination' as const }, asked: ['save', 'initializeAndSave'], saved: true },
        { found: { kind: 'failed' as const, step: 'repository' as const, reason: 'repository_password_incorrect' as const, nativeExitCode: 12 as const,
            remedy: 'review_credentials' as const }, asked: ['save'], saved: false },
    ])('uses the Save result to decide whether to initialize ($found.reason)', async ({ found, asked, saved }) => {
        const configure = vi.fn<ConfigureProps['configure']>(async draft => draft.intent === 'initializeAndSave'
            ? configured(draft) : { kind: 'tested', test: found });
        const onChanged = vi.fn();
        const onClose = vi.fn();
        const screen = await renderScreen(<DeploymentBackupSetupSheet detail={environmentDetail()} destination={destination}
            sourceChoices={[{ kind: 'dump', sourceId: 'database', service: 'database', consistency: 'logical' }]}
            machine="Controller" review={{ pendingId: null, request() {}, open() {} }} configure={configure}
            onChanged={onChanged} onClose={onClose} testID="setup" />);
        await act(async () => screen.findAllByType(HappierInputField).find(entry => entry.props.field.path === 'layout')!.props.onChange('modern'));
        await screen.pressByTestIdAsync('setup.save');
        expect(configure.mock.calls.map(([draft]) => draft.intent)).toEqual(asked);
        expect(onChanged).toHaveBeenCalledTimes(saved ? 1 : 0);
        expect(onClose).toHaveBeenCalledTimes(saved ? 1 : 0);
        if (!saved) expect(screen.getTextContent()).toContain(t('projects.deployments.settingsSections.destinationPasswordIncorrect'));
    });

    it('waits on Save until a required credential is chosen, and says which one (R14-D6)', async () => {
        const required: typeof destination = { ...destination, definition: { ...destination.definition,
            credentialRoles: [{ role: 'repositoryPassword' }] } };
        const configure = vi.fn<ConfigureProps['configure']>();
        const screen = await renderScreen(<DeploymentBackupSetupSheet detail={environmentDetail()} destination={required}
            sourceChoices={[{ kind: 'dump', sourceId: 'database', service: 'database', consistency: 'logical' }]}
            machine="Controller" review={{ pendingId: null, request() {}, open() {} }} configure={configure}
            onChanged={() => {}} onClose={() => {}} testID="setup" />);
        await act(async () => screen.findAllByType(HappierInputField).find(entry => entry.props.field.path === 'layout')!.props.onChange('modern'));
        expect(screen.findAll(node => node.props.testID === 'setup.save' && node.props.disabled !== undefined)[0]?.props.disabled).toBe(true);
        expect(screen.getTextContent()).toContain(t('projects.deployments.settingsSections.setupNeedsCredential',
            { credential: t('projects.deployments.settingsSections.credentialRepositoryPassword') }));
        await screen.pressByTestIdAsync('setup.save');
        expect(configure).not.toHaveBeenCalled();
    });

    it('opens on the destination last used, else this Machine, never simply the first plugin', () => {
        const local: typeof destination = { ...destination, id: 'happier.backup.destinations/local', pluginId: 'happier.backup.destinations',
            definition: { ...destination.definition, id: 'local', locality: 'local' } };
        const sftp: typeof destination = { ...destination, id: 'happier.backup.destinations/sftp', pluginId: 'happier.backup.destinations',
            definition: { ...destination.definition, id: 'sftp' } };
        expect(preferredBackupDestination([destination, sftp, local], null)).toBe(local);
        expect(preferredBackupDestination([destination, sftp, local], { pluginId: sftp.pluginId, localId: 'sftp' })).toBe(sftp);
        expect(preferredBackupDestination([destination, sftp], undefined)).toBe(destination);
    });
});

// @vitest-environment jsdom
import {
    DEPLOYMENT_ENVIRONMENT_ANALYTICS_QUERY_ACTION_ID_V1, DEPLOYMENT_VERSION_LIST_ACTION_ID_V1, DEPLOYMENT_VERSION_SAVE_ACTION_ID_V1, DEPLOYMENT_VERSION_START_ACTION_ID_V1,
} from '@happier-dev/protocol/deployments/deploymentActionIdsV1';
import { DeploymentDomainHeaderV1Schema } from '@happier-dev/protocol/deployments/deploymentDomainHeaderV1';
import { DeploymentVersionStartInputV1Schema, type DeploymentVersionDraftV1, type DeploymentVersionReadableItemV1 } from '@happier-dev/protocol/deployments/deploymentVersionsV1';
import { PROJECT_SOURCE_READ_ACTION_ID_V1 } from '@happier-dev/protocol/actions/specs/projectSourcesActionIdsV1';
import { HOSTED_ANALYTICS_QUERY_PATH_V1, HostedAnalyticsQueryInputV1Schema } from '@happier-dev/protocol/deployments/hostedAnalyticsQueryV1';
import { createDeploymentEnvironmentHeaderV1 } from '@happier-dev/protocol/testing/deploymentHeaderFixturesV1';
import { DEPLOYMENT_ENVIRONMENT_ARTIFACT_KIND_V1 } from '@happier-dev/deployment-protocol/v1';
import { createDeploymentEnvironmentDetailV1 } from '@happier-dev/deployments/testing/v1';
import type { DeploymentReadTransportV1 } from '@happier-dev/deployments';
import * as React from 'react';
import { afterEach, describe, expect, it, onTestFinished, vi } from 'vitest';

import { act, renderScreen, standardCleanup } from '@/dev/testkit';
import { createHomeGovernanceHarness, installHomeGovernanceBoundaries, waitForHomeGovernance } from '@/dev/testkit/harness/homeGovernanceHarness';
import { preparePageEditorPage, preparePageEditorServing } from '@/sync/domains/browser/pageEdits/publication';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';

const transport = vi.hoisted(() => ({
    listEnvironments: vi.fn<DeploymentReadTransportV1['listEnvironments']>(),
    listDomains: vi.fn<NonNullable<DeploymentReadTransportV1['listDomains']>>(),
    openDraft: vi.fn(),
    prepareDraft: vi.fn(),
    execute: vi.fn(),
}));
vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
vi.mock('@/auth/context/AuthContext', () => ({ useAuth: () => ({ isAuthenticated: true, credentials: null }) }));
const modal = await vi.hoisted(async () => (await import('@/dev/testkit/mocks/modal')).createModalModuleMock({ renderCustomModals: true }));
vi.mock('@/modal', () => modal.module);
vi.mock('@/components/projects/deployments/deploymentReadTransport', async (importOriginal) => {
    const real = await importOriginal<typeof import('@/components/projects/deployments/deploymentReadTransport')>();
    return {
        ...real,
        createDeploymentReadTransport: (...args: Parameters<typeof real.createDeploymentReadTransport>) => ({
            ...real.createDeploymentReadTransport(...args), listEnvironments: transport.listEnvironments, listDomains: transport.listDomains,
        }),
        openDeploymentVersionContent: transport.openDraft,
        prepareDeploymentVersionContent: transport.prepareDraft,
    };
});
vi.mock('@/sync/ops/actions/frontDoorRuntimeActionExecutor', async (importOriginal) => {
    const real = await importOriginal<typeof import('@/sync/ops/actions/frontDoorRuntimeActionExecutor')>();
    return {
        ...real,
        createFrontDoorActionExecute: (...args: Parameters<typeof real.createFrontDoorActionExecute>) => {
            const execute = real.createFrontDoorActionExecute(...args);
            return Object.assign((...call: Parameters<typeof execute>) => call[0] === DEPLOYMENT_ENVIRONMENT_ANALYTICS_QUERY_ACTION_ID_V1
                ? execute(...call) : transport.execute(...call), {
                confirmed: execute.confirmed, prepare: execute.prepare,
            });
        },
    };
});
transport.listEnvironments.mockResolvedValue({ ok: false, failure: { code: 'not_found', retryable: false } });

const homes = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(homes);
const { captureLazyActionAccountContext } = await import('@/sync/ops/actions/actionAccountContext');
const { openPageEditor } = await import('./openPageEditor');
const { createPageEditorSlot, PageEditorChrome, PageEditorMount, PageEditorOverPage, presentSayFailure } = await import('./PageEditorHost');
const { Modal } = await import('@/modal');
const { t } = await import('@/text');
const { PageEditorSessionError } = await import('@/sync/domains/browser/pageEdits/sessionBinding');
type Handle = import('./PageEditorHost').PageEditorHandle;

afterEach(async () => {
    await act(async () => { modal.spies.hideAll(); });
    transport.execute.mockReset();
    transport.listDomains.mockReset();
    transport.openDraft.mockReset();
    transport.prepareDraft.mockReset();
    await standardCleanup();
    await homes.reset();
});

const lifetime: ServerAccountScopeLifetime = { scope: { serverId: 'home', accountId: 'requester' }, isCurrent: () => true, onRetire: () => ({ dispose() {} }) };
const view = {
    browserSessionId: 'managed', viewId: 'shop', navigationGeneration: 1, adapterKind: 'chromiumSidecar', engineKind: 'streamedSurface', platform: 'web',
    target: { kind: 'externalUrl', targetId: 'preview-target', url: 'https://site.test/shop' }, currentUrl: 'https://site.test/shop', pendingUrl: null,
} as const;

async function browser(owner = lifetime) {
    const slot = createPageEditorSlot();
    const handle = React.createRef<Handle>();
    const reported: unknown[] = [];
    const presentation = (currentView: NonNullable<React.ComponentProps<typeof PageEditorMount>['view']>) => <modal.module.ModalProvider>
        <PageEditorMount slot={slot} handleRef={handle} onEditingChange={(mode) => reported.push(mode)} view={currentView} lifetime={owner} title="Shop" compact={false} />
        <PageEditorChrome slot={slot} address={null} />
        <PageEditorOverPage slot={slot} />
    </modal.module.ModalProvider>;
    const screen = await renderScreen(presentation(view));
    return { screen, handle, reported, slot, navigate: (currentUrl: string) =>
        screen.update(presentation({ ...view, currentUrl, navigationGeneration: view.navigationGeneration + 1 })) };
}

describe('changing a page in the Browser', () => {
    it('leaves it at one window when New Session has said why nothing was sent', () => {
        const alert = vi.spyOn(Modal, 'alert').mockImplementation(() => {});
        presentSayFailure(new PageEditorSessionError('session_first_input_unaccepted', undefined, true));
        expect(alert).not.toHaveBeenCalled();
        presentSayFailure(new PageEditorSessionError('agent_unavailable'));
        expect(alert).toHaveBeenCalledOnce();
        alert.mockRestore();
    });

    it('uses the New Session refusal in the page editor window', async () => {
        const { t } = await import('@/text');
        const alert = vi.spyOn(Modal, 'alert').mockImplementation(() => {});
        onTestFinished(() => alert.mockRestore());
        const code = 'session_authoring_unavailable';
        const reason = t('machineDetailPage.isolation.outcome.offline', { machine: 'Work computer' });
        presentSayFailure(new PageEditorSessionError(code, { ok: false, errorCode: code, error: reason }));
        expect(alert).toHaveBeenCalledWith(t('pageEditor.notSent'), reason, expect.any(Array));
    });

    it('says why a page can’t be changed and leaves the Browser as it was', async () => {
        const { screen, handle, reported } = await browser();
        await act(async () => handle.current?.start('change'));
        expect(screen.findByTestId('page-editor.unavailable')).not.toBeNull();
        await screen.pressByTestIdAsync('page-editor.not-ready.close');
        expect(screen.findByTestId('page-editor.unavailable')).toBeNull();
        expect(reported).not.toContain('change');
    });

    it('puts the editor over the page that was opened for it and takes it away on close', async () => {
        const { screen, reported, slot, navigate } = await browser();
        await act(async () => { await openPageEditor({ projectSourceId: 'site', environmentId: 'production', address: view.currentUrl }, { lifetime, open: async (_target, { onOpened }) => {
            onOpened(view);
            return { ok: true, result: { v: 1, commandId: 'open', status: 'dispatched', adapterKind: 'chromiumSidecar', events: [], outcome: 'workspaceTab' } };
        } }); });
        expect(screen.findByTestId('page-editor.stage')).not.toBeNull();
        expect(reported.at(-1)).toBe('change');
        const wish = 'Make the signup button clearer';
        await act(async () => { slot.getSnapshot()?.editing?.screen.setWish(wish); });
        const signup = 'https://site.test/signup';
        await navigate(signup);
        expect(slot.getSnapshot()?.editing).toMatchObject({ active: { request: { address: signup } }, screen: { wish } });
        await screen.pressByTestIdAsync('page-editor.close');
        expect(screen.findByTestId('page-editor.stage')).toBeNull();
        expect(reported.at(-1)).toBeNull();
    });

    it.each(['everybody', 'turnedOff', 'never'] as const)('sends one counted Start with the edited page only after Start is pressed, and says who has it now (%s)', async (before) => {
        const serverUrl = 'https://comparison-home.test';
        const serverIdentityId = `srv_${'e'.repeat(32)}`;
        const accountId = lifetime.scope.accountId;
        const serverId = await homes.addHome({ serverUrl, serverIdentityId, accountId, currentAccount: true, accountEncryptionMode: 'plain', name: 'Shop Home' });
        const account = await captureLazyActionAccountContext(serverId);
        onTestFinished(() => account.dispose());
        const owner = account.accountLifetime;
        const key = 'shop-comparison', projectSourceId = 'shop-project', environmentId = 'production';
        const environment = createDeploymentEnvironmentHeaderV1({
            id: environmentId, serverId: serverIdentityId, projectSourceId,
            owner: { kind: 'account', accountId }, createdByAccountId: accountId, telemetryPlacement: 'hosted',
        });
        await account.createArtifactDocument({ artifactId: environment.contentArtifactId,
            header: { kind: DEPLOYMENT_ENVIRONMENT_ARTIFACT_KIND_V1, title: 'Production' },
            body: JSON.stringify(createDeploymentEnvironmentDetailV1({ environment }).content),
        });
        homes.answer(serverId, `/v1/deployments/environments/${environment.id}`, { body: { ok: true, environment, targetLinks: [] } });
        const analyticsReads = new Set<string>();
        homes.answer(serverId, `POST ${HOSTED_ANALYTICS_QUERY_PATH_V1}`, { select: raw => {
            const query = HostedAnalyticsQueryInputV1Schema.parse(raw);
            analyticsReads.add(query.operation);
            if (query.operation === 'names') return { body: { ok: true, result: { events: [{ name: 'signed_up', count: 10_000 }], hasMore: false } } };
            if (query.operation !== 'goalRate') throw new Error('Expected the goal rate');
            const { since, until, withinMs } = query.input;
            if (typeof since !== 'number' || typeof until !== 'number' || typeof withinMs !== 'number') throw new Error('Expected a bounded goal rate');
            return { body: { ok: true, result: { visitors: 100_000, reached: 10_000, keepsDays: 180, range: { since, until: until - withinMs } } } };
        } });
        const content = { artifactId: 'live-draft', headerVersion: 1, bodyVersion: 1 };
        const nextContent = { ...content, artifactId: 'updated-draft' };
        const entry = { id: 'headline', hidden: false, by: { kind: 'person' }, device: 'both', partKind: 'heading', partName: 'Heading',
            payload: { kind: 'text', target: { kind: 'id', id: 'heading', matchCount: 1 }, text: 'Live B' } } as const;
        const pageEditor: NonNullable<DeploymentVersionDraftV1['pageEditor']> = {
            pageAddress: view.currentUrl, where: 'thisPage', versions: [{ id: 'b', entries: [entry] }],
        };
        const links = { session: { id: 'authoring-session', title: 'Changes to the shop' } };
        const privateDraft: DeploymentVersionDraftV1 = { title: 'Shop', sentence: null, choices: [], pageEditor, links };
        const page = preparePageEditorPage({ homeUrl: serverUrl, environmentId, versionId: 'b', draft: { ...pageEditor, name: 'Shop' } });
        if (!page) throw new Error('Expected the live page');
        const domainId = 'public-domain';
        const { serving } = preparePageEditorServing({ pages: [page], versionId: 'b', domainId, current: null,
            audience: 'everybody', compareWithToday: false, share: null });
        const published: DeploymentVersionReadableItemV1 = { environmentId, environmentName: 'Production', key, production: true,
            mayChange: true, revision: 3, changedAtMs: 1, latestPublication: { revision: 3, publishedAtMs: 1, accountId },
            lastAskedOnDay: null, content, serving: { ...serving, test: null }, audience: { us: false, people: [], groups: [], share: 100 } };
        const live: DeploymentVersionReadableItemV1 = before === 'everybody' ? published
            : before === 'turnedOff' ? { ...published, serving: { ...serving, rules: serving.rules.map(rule => ({ ...rule, off: true })), test: null }, audience: { us: false, people: [], groups: [], share: 0 } }
                : { ...published, latestPublication: null, serving: null, audience: undefined };
        transport.openDraft.mockResolvedValue({ ok: true, content: privateDraft });
        transport.prepareDraft.mockImplementation(async (_lifetime, _source, _environment, draft) => {
            transport.openDraft.mockResolvedValue({ ok: true, content: draft });
            return { content: nextContent };
        });
        transport.listDomains.mockResolvedValue({ ok: true, value: { nextCursor: null, items: [{
            domain: DeploymentDomainHeaderV1Schema.parse({ v: 1, id: domainId, environmentId, targetLinkId: 'target',
                revision: 1, state: 'active', createdByAccountId: accountId, createdAtMs: 1, updatedAtMs: 1,
                contentArtifactId: 'domain-content', contentHeaderVersion: 1, contentBodyVersion: 1 }),
            title: 'Site', content: { hostname: 'site.test', target: { service: 'web', containerPort: 3000 } },
        }] } });
        const writes: [string, unknown][] = [];
        let row = live;
        transport.execute.mockImplementation(async (id, input) => {
            if (id === DEPLOYMENT_VERSION_LIST_ACTION_ID_V1) return { ok: true, result: { items: [row] } };
            if (id === PROJECT_SOURCE_READ_ACTION_ID_V1) return { ok: true, result: { ok: true, canManage: true,
                source: { id: projectSourceId, revision: 1, name: 'Shop', owner: { kind: 'account', accountId },
                    audience: [], createdByAccountId: accountId } } };
            if (id === DEPLOYMENT_VERSION_START_ACTION_ID_V1 || id === DEPLOYMENT_VERSION_SAVE_ACTION_ID_V1) {
                writes.push([id, input]);
                const revision = id === DEPLOYMENT_VERSION_START_ACTION_ID_V1 ? 5 : 4;
                row = { ...live, revision, content: nextContent, latestPublication: { revision, publishedAtMs: 2, accountId } };
                if (id === DEPLOYMENT_VERSION_START_ACTION_ID_V1) {
                    // Home keeps the original for everybody outside the test, so only the test itself serves the change.
                    const { shares, publication } = DeploymentVersionStartInputV1Schema.parse(input);
                    if (!publication) throw new Error('Expected the compared page');
                    row = { ...row, audience: { us: false, people: [], groups: [], share: 0 }, serving: { ...publication.serving,
                        test: { id: 'test', ruleId: 'original', round: 1, state: 'running', shares, startedAtMs: 2, newVisitorsUntilMs: null, resultOnMs: null, allocationRevision: revision, endedAtMs: null, keptVersionId: null } } };
                }
                return { ok: true, result: { environmentId, key, revision } };
            }
            return { ok: false, errorCode: 'not_found', error: 'not_found' };
        });
        const { screen, slot } = await browser(owner);
        await act(async () => { await openPageEditor({ key, projectSourceId, environmentId, address: view.currentUrl },
            { lifetime: owner, open: async (_target, { onOpened }) => {
                onOpened(view);
                return { ok: true, result: { v: 1, commandId: 'open', status: 'dispatched', adapterKind: 'chromiumSidecar', events: [], outcome: 'workspaceTab' } };
            } }); });
        const editor = () => slot.getSnapshot()?.editing?.active.editor;
        if (before === 'everybody') expect(editor()?.publishState).toMatchObject({ audience: 'everybody', revision: 3 });
        await act(async () => { editor()?.selectVersion('b'); editor()?.change({
            kind: 'put', entry: { ...entry, payload: { ...entry.payload, text: 'Edited B' } },
        }); });
        const compare = async () => {
            await screen.pressByTestIdAsync('page-editor.publish');
            await screen.pressByTestIdAsync('page-publish.audience.share');
            await act(async () => screen.findByTestId('page-publish.share')!.props.onChangeText('25'));
            await act(async () => screen.findByTestId('page-publish.compare')!.props.onValueChange(true));
            await screen.pressByTestIdAsync('page-publish.go');
        };

        await compare();
        expect(writes).toEqual([]);
        expect(modal.spies.show.mock.lastCall?.[0].chrome?.testID).toBe('visitor-start');
        const startWindow = modal.spies.show.mock.results.at(-1)?.value;
        if (!startWindow) throw new Error('Expected the Start window');
        await act(async () => Modal.hide(startWindow));
        expect(screen.findByTestId('visitor-start.start')).toBeNull();
        expect(writes).toEqual([]);

        await compare();
        await waitForHomeGovernance(async () => {
            await act(async () => {});
            expect(analyticsReads, screen.getTextContent()).toEqual(new Set(['names', 'goalRate']));
            expect(screen.findByTestId('visitor-start.start'), screen.getTextContent()).not.toBeNull();
        });
        if (screen.findByTestId('visitor-start.toLength') && screen.findByTestId('visitor-start.start')?.props.disabled) {
            await screen.pressByTestIdAsync('visitor-start.toLength');
            await screen.pressByTestIdAsync('visitor-start.weeks');
            await waitForHomeGovernance(() => expect(screen.findByTestId('dropdown-option-2')).not.toBeNull());
            await screen.pressByTestIdAsync('dropdown-option-2');
        }
        await waitForHomeGovernance(async () => {
            await act(async () => {});
            expect(screen.findByTestId('visitor-start.start')?.props.disabled, screen.getTextContent()).toBeFalsy();
        });
        expect(writes).toEqual([]);
        // Everybody has the page from before this edit, which the edited one replaces; turned off or never published, nobody has it.
        const audience = screen.getTextContent(screen.findByTestId('visitor-start.audience')!);
        expect(audience).toContain(t(before === 'everybody' ? 'visitorVersions.everybody' : before === 'turnedOff' ? 'visitorVersions.startOffNow' : 'visitorVersions.nobody'));
        expect(audience.includes(t('visitorVersions.startOffNow'))).toBe(before === 'turnedOff');
        expect(audience).toContain(t('visitorVersions.ofHundred', { count: 25 }));
        expect(audience).toContain(before === 'everybody' ? t('visitorVersions.fewerThanNow', { count: 75 }) : t('visitorVersions.moreThanNow', { count: 25 }));
        if (before !== 'everybody') return;
        await screen.pressByTestIdAsync('visitor-start.start');
        expect(writes).toEqual([[DEPLOYMENT_VERSION_START_ACTION_ID_V1, expect.objectContaining({
            serverId: serverIdentityId, key, environmentId, expectedRevision: 4,
            shares: [{ versionId: 'today', percent: 75 }, { versionId: 'b', percent: 25 }],
            counted: expect.objectContaining({
                kind: 'hosted', content: nextContent,
                comparison: expect.objectContaining({ goal: expect.objectContaining({ step: { event: 'signed_up' } }) }),
            }),
            publication: expect.objectContaining({ expectedRevision: 3, pageFiles: [expect.objectContaining({
                versionId: 'b', draft: expect.objectContaining({ revision: expect.objectContaining({
                    edits: [expect.objectContaining({ kind: 'text', text: 'Edited B' })],
                }) }),
            })] }),
        })]]);
        expect(DeploymentVersionStartInputV1Schema.safeParse(writes[0]?.[1]).success).toBe(true);
        expect(transport.prepareDraft.mock.calls[0]?.[3]).toMatchObject({ title: 'Shop', links, pageEditor: {
            versions: [{ id: 'b', entries: [{ payload: { text: 'Edited B' } }] }],
        } });
        await waitForHomeGovernance(async () => {
            await act(async () => {});
            expect(editor()?.publishState).toMatchObject({ audience: 'share', share: 25, revision: 5, changedSince: false });
        });
    });

});

it('keeps flag Publish after the browser reopens and the unpublished edit is closed and opened again', async () => {
    const { screen, handle, slot } = await browser();
    const request = { projectSourceId: 'site', environmentId: 'production', address: view.currentUrl, flag: true };
    const open = () => openPageEditor(request, { lifetime, open: async (_target, { onOpened }) => {
        onOpened({ ...view, reload: async () => null, setLiveRequestRules: async () => ({ ok: true, changed: false }) });
        return { ok: true, result: { v: 1, commandId: 'open', status: 'dispatched', adapterKind: 'chromiumSidecar', events: [], outcome: 'workspaceTab' } };
    } });
    await act(async () => { await open(); });
    await act(async () => {
        slot.getSnapshot()?.editing?.active.editor.change({ kind: 'put', entry: {
            id: 'buy-label', hidden: false, device: 'both', partKind: 'button', partName: 'Buy',
            payload: { kind: 'text', target: { kind: 'id', id: 'buy', matchCount: 1 }, text: 'Buy now' },
        } });
    });
    await act(async () => { await handle.current?.reopenPage(() => {}); });
    await screen.pressByTestIdAsync('page-editor.close');
    await act(async () => { await open(); });
    await screen.pressByTestIdAsync('page-editor.publish');
    expect(screen.findByTestId('page-publish.go')).not.toBeNull();
    expect(screen.findByTestId('page-publish.name')?.props.value).toBe('Shop');
    expect(screen.findByTestId('page-publish.audience.onlyUs')?.props.accessibilityState?.checked).toBe(true);
    await screen.pressByTestIdAsync('page-publish.audience.share');
    expect(screen.findByTestId('page-publish.share')?.props.value).toBe('10');
    expect(screen.findByTestId('page-publish.compare')?.props.value).toBe(false);
});

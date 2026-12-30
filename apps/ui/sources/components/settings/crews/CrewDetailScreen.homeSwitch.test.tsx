import React from 'react';
import { afterEach, expect, it, onTestFinished, vi } from 'vitest';
import { CREW_ARTIFACT_KIND_V1, deriveArtifactStoredKindV1 } from '@happier-dev/protocol/artifacts/artifactKindV1';
import { buildCrewArtifactHeaderV1 } from '@happier-dev/protocol/sessions/crews/crewArtifactV1';
import { ARTIFACT_PLAIN_DATA_KEY_MARKER, encodePlainArtifactStoredContent } from '@happier-dev/protocol/storage/artifactStoredContent';
import { roleInstructionsFromTextV1 } from '@happier-dev/protocol/prompts/roles/roleInstructionsV1';
import { roleArtifactSharingAdapterV1 } from '@happier-dev/protocol/prompts/roles/roleArtifactSharingV1';
import { act, renderScreen, standardCleanup } from '@/dev/testkit';
import { DropdownMenu } from '@/components/ui/forms/dropdown/DropdownMenu';
import { createPromptLibraryCatalogBoundary } from '@/dev/testkit/harness/promptLibraryCatalogBoundary';
import { installRealActionExecutorModuleLoader, serveActionHomes } from '@/dev/testkit/harness/actionHomesHttpHarness';
import { createArtifactStoreBoundary } from '@/dev/testkit/harness/artifactStoreBoundary';
import { createLockedArtifactHttpHandler } from '@/dev/testkit/harness/lockedArtifactBoundary';

import { publishHomeAccountChange } from '@/sync/runtime/orchestration/homeAccountChange';
import { t } from '@/text';

import { CrewDetailScreen } from './CrewDetailScreen';

vi.mock('expo-router', async () => (await import('@/dev/testkit/mocks/router')).createExpoRouterMock().module);
afterEach(standardCleanup);

it('discards an in-progress Crew edit when the same detail id opens on another Home', async () => {
    onTestFinished(await installRealActionExecutorModuleLoader());
    const crewId = 'delivery';
    const oldCrew = { name: 'Previous Crew', members: [] };
    const newCrew = { name: 'Current Crew', members: [] };
    const artifactStore = (accountId: string, crew: typeof oldCrew) => {
        const boundary = createArtifactStoreBoundary({ ownerAccountId: () => accountId, encryptionMode: 'plain' });
        boundary.replaceStoredRow({
            id: crewId, ownerAccountId: accountId, access: 'owner', publicAudience: 'none', encryptionMode: 'plain',
            dataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER, header: encodePlainArtifactStoredContent(buildCrewArtifactHeaderV1(crew)),
            body: encodePlainArtifactStoredContent({ body: JSON.stringify(crew) }),
            headerVersion: 1, bodyVersion: 1, seq: 1, createdAt: 1, updatedAt: 1,
        });
        return boundary;
    };
    const previous = artifactStore('previous-account', oldCrew);
    const current = artifactStore('current-account', newCrew);
    const served = await serveActionHomes({
        homes: [
            { key: 'current', serverUrl: 'https://crew-editor-current.test', accountId: 'current-account', currentAccount: true },
            { key: 'previous', serverUrl: 'https://crew-editor-previous.test', accountId: 'previous-account', currentAccount: true },
        ],
        route: request => (request.home === 'previous' ? previous : current).handle(request.path, {
            method: request.method, ...(request.body !== undefined ? { body: JSON.stringify(request.body) } : {}),
        }) ?? undefined,
    });
    onTestFinished(served.dispose);
    const screen = await renderScreen(<CrewDetailScreen serverId={served.homes.previous!.id} crewId={crewId} />);
    const name = () => screen.findByTestId('crew.name');
    await vi.waitFor(() => expect(name()?.props.value).toBe(oldCrew.name));
    await act(async () => name()?.props.onChangeText('Unsaved previous draft'));
    expect(name()?.props.value).toBe('Unsaved previous draft');
    const pendingBlur = name()?.props.onBlur;
    expect(typeof pendingBlur).toBe('function');

    await screen.update(<CrewDetailScreen serverId={served.homes.current!.id} crewId={crewId} />);
    await vi.waitFor(() => expect(name()?.props.value).toBe(newCrew.name));
    await act(async () => { await pendingBlur(); });
    expect(name()?.props.value).toBe(newCrew.name);
    const crewWrites = () => served.requests.filter(request => request.method === 'POST' && request.path === `/v1/artifacts/${crewId}`);
    expect(crewWrites()).toEqual([]);

    await act(async () => {
        name()?.props.onChangeText('Saved on the current Home');
    });
    await act(async () => name()?.props.onBlur());
    await vi.waitFor(() => expect(crewWrites().map(request => [request.home, request.accountId])).toEqual([['current', 'current-account']]));
    await vi.waitFor(() => expect(current.readPlainBody(crewId)).toBe(JSON.stringify({ ...newCrew, name: 'Saved on the current Home' })));
    expect(previous.readPlainBody(crewId)).toBe(JSON.stringify(oldCrew));
});


it('shows only Roles readable on the Team Crew Home before creation and on reopen', async () => {
    onTestFinished(await installRealActionExecutorModuleLoader());
    const addressed = createArtifactStoreBoundary({ ownerAccountId: () => 'team-member', encryptionMode: 'plain' });
    const focused = createArtifactStoreBoundary({ ownerAccountId: () => 'focused-account', encryptionMode: 'plain' });
    const addRole = (boundary: typeof addressed, id: string, name: string, ownerAccountId: string) => {
        const role = { name, instructions: roleInstructionsFromTextV1('Review the delivery.'), runsAs: { kind: 'session' },
            workspaceWrites: 'allow', secondOpinion: 'off', enabled: true };
        boundary.replaceStoredRow({
            id, ownerAccountId, access: 'owner', publicAudience: 'none', encryptionMode: 'plain',
            dataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER,
            kindHint: deriveArtifactStoredKindV1({ kind: roleArtifactSharingAdapterV1.kind }),
            header: encodePlainArtifactStoredContent({ kind: roleArtifactSharingAdapterV1.kind, title: name }),
            body: encodePlainArtifactStoredContent({ body: JSON.stringify(role) }),
            headerVersion: 1, bodyVersion: 1, seq: 1, createdAt: 1, updatedAt: 1,
        });
    };
    const teamRole = '11111111-1111-4111-8111-111111111111';
    const focusedRole = '22222222-2222-4222-8222-222222222222';
    const privateRole = '33333333-3333-4333-8333-333333333333';
    addRole(addressed, teamRole, 'Delivery reviewer', 'team-member');
    addRole(addressed, privateRole, 'Private reviewer', 'another-member');
    addRole(focused, focusedRole, 'Focused reviewer', 'focused-account');
    const promptLibraries = { addressed: createPromptLibraryCatalogBoundary(), focused: createPromptLibraryCatalogBoundary() };
    const served = await serveActionHomes({
        homes: [
            { key: 'addressed', serverUrl: 'https://crew-team-addressed.test', accountId: 'team-member', currentAccount: true },
            { key: 'focused', serverUrl: 'https://crew-team-focused.test', accountId: 'focused-account', currentAccount: true },
        ],
        route: async request => {
            const init = { method: request.method, ...(request.body !== undefined ? { body: JSON.stringify(request.body) } : {}) };
            const onAddressed = request.home === 'addressed';
            return await (onAddressed ? addressed : focused).handle(request.path + request.url.search, init)
                ?? await promptLibraries[onAddressed ? 'addressed' : 'focused'].handle(request.path, init) ?? undefined;
        },
    });
    onTestFinished(served.dispose);
    const serverId = served.homes.addressed!.id;
    const fromTeam = { serverId, teamId: 'delivery-team' };
    const screen = await renderScreen(<CrewDetailScreen serverId={serverId} crewId={null} fromTeam={fromTeam} />);
    const roleIds = () => screen.findAllByType(DropdownMenu).find(node => node.props.testID === 'crew.add.session.choose')
        ?.props.items.map((row: { id: string }) => row.id) ?? [];
    const assertRoles = async () => {
        await vi.waitFor(() => expect(roleIds()).toContain(teamRole));
        expect(roleIds()).not.toContain(focusedRole);
        expect(roleIds()).not.toContain(privateRole);
    };
    await assertRoles();
    await act(async () => screen.changeTextByTestId('crew.name', 'Team delivery'));
    await screen.pressByTestIdAsync('crew.create');
    const createdId = () => served.httpRequests.find(request =>
        request.home === 'addressed' && request.method === 'POST' && request.path === '/v1/artifacts'
        && (request.body as { owner?: { teamId?: string } } | undefined)?.owner?.teamId === fromTeam.teamId
    )?.body as { id: string } | undefined;
    await vi.waitFor(() => expect(createdId()?.id).toBeTruthy());
    await screen.update(<CrewDetailScreen serverId={serverId} crewId={createdId()!.id} fromTeam={fromTeam} />);
    await vi.waitFor(() => expect(screen.findByTestId('crew.name')?.props.value).toBe('Team delivery'));
    await assertRoles();
});

it('rereads an open Crew after its own or a coarse wake, and skips a different Crew', async () => {
    onTestFinished(await installRealActionExecutorModuleLoader());
    const accountId = 'owner';
    const crewId = 'delivery';
    const otherCrewId = 'release';
    const boundary = createArtifactStoreBoundary({ ownerAccountId: () => accountId, encryptionMode: 'plain' });
    const kind = deriveArtifactStoredKindV1({ kind: CREW_ARTIFACT_KIND_V1 });
    const putCrew = (id: string, name: string, revision: number) => {
        const crew = { name, members: [] };
        boundary.replaceStoredRow({
            id, ownerAccountId: accountId, access: 'owner', publicAudience: 'none', encryptionMode: 'plain',
            dataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER, kindHint: kind,
            header: encodePlainArtifactStoredContent(buildCrewArtifactHeaderV1(crew)),
            body: encodePlainArtifactStoredContent({ body: JSON.stringify(crew) }),
            headerVersion: revision, bodyVersion: revision, seq: revision, createdAt: 1, updatedAt: revision,
        });
    };
    putCrew(crewId, 'Delivery', 1);
    putCrew(otherCrewId, 'Release', 1);
    let temporarilyUnavailable = false;
    let locked: ReturnType<typeof createLockedArtifactHttpHandler> | null = null;
    const served = await serveActionHomes({
        homes: [{ key: 'current', serverUrl: 'https://crew-detail-wake.test', accountId, currentAccount: true }],
        route: request => {
            if (temporarilyUnavailable && request.method === 'GET' && request.path === `/v1/artifacts/${crewId}`) {
                return Response.json({ error: 'artifact_content_unavailable' }, { status: 503 });
            }
            const init = { method: request.method, ...(request.body !== undefined ? { body: JSON.stringify(request.body) } : {}) };
            return locked?.handle(request.path, init) ?? boundary.handle(request.path, init) ?? undefined;
        },
    });
    onTestFinished(served.dispose);
    const { id: serverId } = served.homes.current!;
    const screen = await renderScreen(<CrewDetailScreen serverId={serverId} crewId={crewId} />);
    const name = () => screen.findByTestId('crew.name')?.props.value;
    const detailReads = () => served.requests.filter(request =>
        request.method === 'GET' && request.path === `/v1/artifacts/${crewId}`).length;
    const wake = async (changedId: string) => {
        await act(async () => {
            publishHomeAccountChange(serverId, [changedId], {
                changeKinds: ['artifact'], artifactKinds: [kind], feedPageConsumed: true,
            });
        });
    };

    await vi.waitFor(() => expect(name()).toBe('Delivery'));
    expect(detailReads()).toBe(1);

    putCrew(otherCrewId, 'Release elsewhere', 2);
    await wake(otherCrewId);
    expect(detailReads()).toBe(1);

    putCrew(crewId, 'Delivery elsewhere', 2);
    await wake(crewId);
    await vi.waitFor(() => expect(name()).toBe('Delivery elsewhere'));
    expect(detailReads()).toBe(2);

    putCrew(crewId, 'Delivery recovered', 3);
    await act(async () => { publishHomeAccountChange(serverId, undefined, { source: 'snapshot' }); });
    await vi.waitFor(() => expect(name()).toBe('Delivery recovered'));
    expect(detailReads()).toBe(3);

    const draft = 'Unsaved delivery';
    await act(async () => screen.findByTestId('crew.name')?.props.onChangeText(draft));
    temporarilyUnavailable = true;
    await wake(crewId);
    await vi.waitFor(() => expect(detailReads()).toBe(4));
    expect(name()).toBe(draft);
    expect(screen.findByTestId('settings.crews.detail.state')).toBeNull();

    temporarilyUnavailable = false;
    locked = createLockedArtifactHttpHandler({ id: crewId, kindHint: CREW_ARTIFACT_KIND_V1 });
    await wake(crewId);
    await vi.waitFor(() => expect(screen.getTextContent()).toContain(t('artifacts.browser.locked.plainTitle')));
    expect(screen.findHostByTestId('settings.crews.detail.editor')?.props).toMatchObject({ accessibilityElementsHidden: true, importantForAccessibility: 'no-hide-descendants' });
    expect(boundary.readPlainBody(crewId)).toBe(JSON.stringify({ name: 'Delivery recovered', members: [] }));

    locked = null;
    await wake(crewId);
    await vi.waitFor(() => {
        expect(screen.findByTestId('settings.crews.detail.state')).toBeNull();
        expect(name()).toBe(draft);
    });
    await act(async () => screen.findByTestId('crew.name')?.props.onBlur());
    await vi.waitFor(() => expect(boundary.readPlainBody(crewId)).toBe(JSON.stringify({ name: draft, members: [] })));

    const removed = await boundary.handle(`/v1/artifacts/${crewId}`, { method: 'DELETE' });
    expect(removed?.ok).toBe(true);
    await wake(crewId);
    await vi.waitFor(() => {
        expect(name()).toBeUndefined();
        expect(screen.findByTestId('settings.crews.detail.state')).toBeTruthy();
        expect(screen.getTextContent()).toContain(t('artifacts.browser.locked.goneTitle'));
        expect(screen.getTextContent()).not.toContain(t('common.retry'));
    });
});

it.each([
    { reason: 'its share was withdrawn', refusal: { status: 403, body: { error: 'artifact_access_forbidden' } } },
    { reason: 'its Team asks for another sign-in', refusal: { status: 404, body: { error: 'Artifact not found', signInTeamId: 'delivery-team' } } },
])('closes an open shared Crew once $reason', async ({ refusal }) => {
    onTestFinished(await installRealActionExecutorModuleLoader());
    const crewId = 'delivery';
    const crew = { name: 'Delivery', members: [] };
    const boundary = createArtifactStoreBoundary({ ownerAccountId: () => 'colleague', encryptionMode: 'plain' });
    boundary.replaceStoredRow({
        id: crewId, ownerAccountId: 'crew-owner', access: 'owner', publicAudience: 'none', encryptionMode: 'plain',
        dataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER, kindHint: deriveArtifactStoredKindV1({ kind: CREW_ARTIFACT_KIND_V1 }),
        header: encodePlainArtifactStoredContent(buildCrewArtifactHeaderV1(crew)),
        body: encodePlainArtifactStoredContent({ body: JSON.stringify(crew) }),
        headerVersion: 1, bodyVersion: 1, seq: 1, createdAt: 1, updatedAt: 1,
    });
    boundary.seedAccountGrant(crewId, 'colleague', 'edit');
    let refused = false;
    const served = await serveActionHomes({
        homes: [{ key: 'current', serverUrl: 'https://crew-share-withdrawn.test', accountId: 'colleague', currentAccount: true }],
        route: request => refused && request.path === `/v1/artifacts/${crewId}`
            ? Response.json(refusal.body, { status: refusal.status })
            : boundary.handle(request.path, {
                method: request.method, ...(request.body !== undefined ? { body: JSON.stringify(request.body) } : {}),
            }) ?? undefined,
    });
    onTestFinished(served.dispose);
    const { id: serverId } = served.homes.current!;
    const screen = await renderScreen(<CrewDetailScreen serverId={serverId} crewId={crewId} />);
    await vi.waitFor(() => expect(screen.findByTestId('crew.name')?.props.value).toBe('Delivery'));

    refused = true;
    await act(async () => { publishHomeAccountChange(serverId, [crewId], { changeKinds: ['artifact'] }); });
    await vi.waitFor(() => expect(screen.findByTestId('settings.crews.detail.state')).toBeTruthy());
    expect(screen.findByTestId('crew.name')).toBeNull();
    expect(screen.getTextContent()).not.toContain('Delivery');
});

it('says why an Account with Home-managed storage cannot open a Team Crew, and opens it when the Home serves it', async () => {
    onTestFinished(await installRealActionExecutorModuleLoader());
    const accountId = 'new-member';
    const crewId = 'delivery';
    const kind = deriveArtifactStoredKindV1({ kind: CREW_ARTIFACT_KIND_V1 });
    const crew = { name: 'Delivery', members: [] };
    const boundary = createArtifactStoreBoundary({ ownerAccountId: () => accountId, encryptionMode: 'plain' });
    boundary.replaceStoredRow({
        id: crewId, ownerAccountId: accountId, access: 'owner', publicAudience: 'none', encryptionMode: 'plain',
        dataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER, kindHint: kind,
        header: encodePlainArtifactStoredContent(buildCrewArtifactHeaderV1(crew)),
        body: encodePlainArtifactStoredContent({ body: JSON.stringify(crew) }),
        headerVersion: 1, bodyVersion: 1, seq: 1, createdAt: 1, updatedAt: 1,
    });
    let locked: ReturnType<typeof createLockedArtifactHttpHandler> | null = createLockedArtifactHttpHandler({ id: crewId, kindHint: CREW_ARTIFACT_KIND_V1 });
    const served = await serveActionHomes({
        homes: [{ key: 'current', serverUrl: 'https://crew-waiting-for-key.test', accountId, currentAccount: true }],
        route: request => {
            const init = { method: request.method, ...(request.body !== undefined ? { body: JSON.stringify(request.body) } : {}) };
            return locked?.handle(request.path, init) ?? boundary.handle(request.path, init) ?? undefined;
        },
    });
    onTestFinished(served.dispose);
    const { id: serverId } = served.homes.current!;
    const screen = await renderScreen(<CrewDetailScreen serverId={serverId} crewId={crewId} />);

    await vi.waitFor(() => expect(screen.getTextContent()).toContain(t('artifacts.browser.locked.plainTitle')));
    expect(screen.getTextContent()).toContain(t('artifacts.browser.locked.plainBody'));

    locked = null;
    await act(async () => { publishHomeAccountChange(serverId, [crewId], { changeKinds: ['artifact'] }); });
    await vi.waitFor(() => expect(screen.findByTestId('crew.name')?.props.value).toBe('Delivery'));
    expect(screen.getTextContent()).not.toContain(t('artifacts.browser.locked.plainTitle'));
});

it('allows edits through the addressed Home’s work-depth limit and blocks deeper edits', async () => {
    onTestFinished(await installRealActionExecutorModuleLoader());
    const accountId = 'addressed-account';
    const crewId = 'delivery';
    const crew = { name: 'Delivery', members: [
        { rowId: 'builder', as: 'session' as const, label: 'Builder', job: '' },
        { rowId: 'check', as: 'subagent' as const, label: 'Check', job: '' },
        { rowId: 'review', as: 'session' as const, label: 'Review', job: '' },
    ] };
    const boundary = createArtifactStoreBoundary({ ownerAccountId: () => accountId, encryptionMode: 'plain' });
    boundary.replaceStoredRow({
        id: crewId, ownerAccountId: accountId, access: 'owner', publicAudience: 'none', encryptionMode: 'plain',
        dataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER, header: encodePlainArtifactStoredContent(buildCrewArtifactHeaderV1(crew)),
        body: encodePlainArtifactStoredContent({ body: JSON.stringify(crew) }),
        headerVersion: 1, bodyVersion: 1, seq: 1, createdAt: 1, updatedAt: 1,
    });
    const served = await serveActionHomes({
        homes: [
            { key: 'addressed', serverUrl: 'https://crew-depth-addressed.test', accountId, currentAccount: true, settings: { workDepthLimit: 2 } },
            { key: 'focused', serverUrl: 'https://crew-depth-focused.test', accountId: 'focused-account', currentAccount: true, settings: { workDepthLimit: 4 } },
        ],
        route: request => request.home === 'addressed' ? boundary.handle(request.path, {
            method: request.method, ...(request.body !== undefined ? { body: JSON.stringify(request.body) } : {}),
        }) ?? undefined : undefined,
    });
    onTestFinished(served.dispose);
    const screen = await renderScreen(<CrewDetailScreen serverId={served.homes.addressed!.id} crewId={crewId} />);
    await vi.waitFor(() => expect(screen.findByTestId('crew.name')?.props.value).toBe('Delivery'));

    async function key(rowId: string, value: string) {
        await act(async () => {
            const grip = screen.findAll(node => node.props.testID === `crew.row.${rowId}.grip` && typeof node.props.onKeyDown === 'function')[0];
            if (!grip) throw new Error(`Missing keyboard grip for ${rowId}`);
            grip.props.onKeyDown({ key: value, preventDefault() {}, stopPropagation() {} });
        });
    }
    const writes = () => served.httpRequests.filter(request => request.method === 'POST' && request.path === `/v1/artifacts/${crewId}`);
    await key('check', ' ');
    await key('check', 'ArrowRight');
    await key('check', ' ');
    await vi.waitFor(() => expect(JSON.parse(boundary.readPlainBody(crewId)!)).toMatchObject({
        members: [crew.members[0], { ...crew.members[1], parentRowId: 'builder' }, crew.members[2]],
    }));
    expect(writes().map(request => request.home)).toEqual(['addressed']);

    await key('builder', ' ');
    await key('builder', 'ArrowDown');
    await key('builder', 'ArrowRight');
    await key('builder', ' ');
    expect(screen.getTextContent()).toContain(t('crews.depthExceeded'));
    expect(writes().map(request => request.home)).toEqual(['addressed']);
});

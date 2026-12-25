import { afterEach, describe, expect, it, vi } from 'vitest';
import { PROMPT_LIBRARY_ROWS_ROUTE_V1, PromptLibraryCatalogKeyV1Schema } from '@happier-dev/protocol/prompts/library/promptLibraryRowsV1';
import { PROFILE_ROWS_ROUTE_V1 } from '@happier-dev/protocol/profiles/profileRecordV1';
import { convertProfilePromptStackToRoleInstructionsV1 } from '@happier-dev/protocol/prompts/roles/roleInstructionsV1';
import type { ResolvedRoleV1 } from '@happier-dev/protocol/prompts/roles/rolesV1';
import type { PromptStackEntryV1 } from '@happier-dev/protocol/prompts/library/promptStacksV1';
import type { PromptLibraryStoredArtifact } from '@happier-dev/protocol/prompts/library/promptLibraryActionOperations';
import { createPlainArtifactHomeFixture } from '@/dev/testkit/harness/artifactStoreBoundary';
import { storage } from '@/sync/domains/state/storage';
import { resolveUiVoicePromptStackBlocks } from './resolveUiVoicePromptStackBlocks';
import { captureLazyActionAccountContext } from '@/sync/ops/actions/actionAccountContext';
import { readPromptLibraryCatalogProjectionInContext } from '@/sync/api/account/apiPromptLibraryCatalog';
import { PROJECT_ACCOUNT_ROWS_ROUTE_V1 } from '@happier-dev/protocol/projects/projectAccountRowsV1';
import { createSessionFixture } from '@/dev/testkit/fixtures/sessionFixtures';
import { TokenStorage } from '@/auth/storage/tokenStorage';
import { PromptStackPreparationError } from '@happier-dev/protocol/prompts/library/resolvePromptStackSystemAppendBlocksV1';
import { createPlainProjectAccountRowListFixture } from '@/dev/testkit/fixtures/projectAccountRows';
import { createPromptLibraryCatalogBoundary } from '@/dev/testkit/harness/promptLibraryCatalogBoundary';

const entry = (id: string): PromptStackEntryV1 => ({ id, ref: { kind: 'doc', artifactId: id }, enabled: true, placement: 'system_append' });
const canonicalSessionMetadata = createSessionFixture().metadata;
if (!canonicalSessionMetadata) throw new Error('Expected canonical Session fixture metadata');
const fixtureSessionMetadata = { path: canonicalSessionMetadata.path, host: canonicalSessionMetadata.host };
const readArtifact = async (ref: { artifactId: string }): Promise<PromptLibraryStoredArtifact> => ({ id: ref.artifactId,
    revision: { headerVersion: 1, bodyVersion: 1 }, header: { v: 1, kind: 'prompt_doc.v2', title: ref.artifactId },
    body: JSON.stringify({ v: 1, markdown: ref.artifactId, createdAtMs: 1, updatedAtMs: 1 }) });

describe('qualified UI Voice prompt preparation', () => {
    let fixture: Awaited<ReturnType<typeof createPlainArtifactHomeFixture>> | undefined;
    afterEach(() => fixture?.dispose());

    it('records a closed outer refusal when a captured Account context has retired', async () => {
        fixture = await createPlainArtifactHomeFixture('https://private-disposed-voice.example');
        const account = await captureLazyActionAccountContext(fixture.home.id);
        await TokenStorage.removeCredentialsForServerUrl(fixture.home.serverUrl, { serverId: fixture.home.id });
        const logged = vi.spyOn(console, 'log').mockImplementation(() => {});
        try {
            await expect(resolveUiVoicePromptStackBlocks({ serverId: account.serverId, accountContext: account }))
                .rejects.toMatchObject({ status: 'preparation_pending', reason: 'unavailable' });
            expect(logged).toHaveBeenCalledWith('[voicePromptStack] preparation refused ' + JSON.stringify({
                step: 'prepare', code: 'action_account_scope_changed', errorClass: 'Error',
            }));
            expect(JSON.stringify(logged.mock.calls)).not.toContain('private');
        } finally { account.dispose(); logged.mockRestore(); }
    });

    it('composes explicit bound four-layer inputs without borrowing ambient Account settings', async () => {
        expect(await resolveUiVoicePromptStackBlocks({ accountEntries: [entry('account')], profileEntries: [entry('profile')],
            projectEntries: [entry('project')], sessionEntries: [entry('session')], readArtifact })).toEqual(['account', 'profile', 'project', 'session']);
    });

    it('prepares a plain Codex Session without a Project before local association hydration and recovers after an unavailable census', async () => {
        const catalog = createPromptLibraryCatalogBoundary();
        let projectStatus = 200;
        fixture = await createPlainArtifactHomeFixture('https://voice-no-project.example', { handleRequest: async (path, init) => {
            if (path === `${PROJECT_ACCOUNT_ROWS_ROUTE_V1}/list`) return Response.json(
                projectStatus === 200 ? createPlainProjectAccountRowListFixture() : { error: 'unavailable' },
                { status: projectStatus });
            return catalog.handle(path, init);
        } });
        const account = await captureLazyActionAccountContext(fixture.home.id);
        try {
            await account.createArtifactDocument({ artifactId: 'session', header: { v: 1, kind: 'prompt_doc.v2', title: 'Session' },
                body: JSON.stringify({ v: 1, markdown: 'session', createdAtMs: 1, updatedAtMs: 1 }) });
            const session = createSessionFixture({ id: 'plain-codex', serverId: account.serverId });
            if (!session.metadata) throw new Error('Expected canonical Session metadata');
            const metadata = { ...session.metadata, flavor: 'codex', work: { promptStack: [entry('session')] } };
            storage.setState({ sessions: { ...storage.getState().sessions, [session.id]: { ...session, metadata } } });
            storage.getState().activateProjectAccountRowsScope({ serverId: account.serverId, accountId: account.accountId });
            storage.getState().setProjectAccountRowsStatusForScope({ serverId: account.serverId, accountId: account.accountId }, 'loading');
            const input = { targetSessionAddress: { serverId: account.serverId, sessionId: session.id }, accountContext: account };
            expect(await resolveUiVoicePromptStackBlocks(input)).toEqual(['session']);
            // A missing HTTP fixture is unavailable evidence, not proof that no Project exists.
            projectStatus = 404;
            await expect(resolveUiVoicePromptStackBlocks(input)).rejects.toMatchObject({ status: 'preparation_pending', reason: 'unavailable' });
            projectStatus = 200;
            expect(await resolveUiVoicePromptStackBlocks(input)).toEqual(['session']);
            // Explicit, unresolved association markers still fail closed.
            storage.setState({ sessions: { ...storage.getState().sessions,
                [session.id]: { ...session, metadata: { ...metadata, workspaceId: 'not-yet-available', projectId: 'project' } } } });
            await expect(resolveUiVoicePromptStackBlocks(input)).rejects.toMatchObject({ status: 'preparation_pending', reason: 'unavailable' });
        } finally { account.dispose(); }
    });

    it('gives a Session a colleague shared the person’s own Voice prompts, and waits for one of their own that is not loaded', async () => {
        fixture = await createPlainArtifactHomeFixture('https://shared-voice-stack.example', { handleRequest: async path =>
            path === PROMPT_LIBRARY_ROWS_ROUTE_V1 ? Response.json({ status: 'listed', rows: PromptLibraryCatalogKeyV1Schema.options.map(key => ({ key, revision: 1,
                content: key === 'voice' ? { t: 'plain', v: { key, value: { v: 1, scope: { kind: 'voice' }, entries: [entry('my-voice')] } } } : null })) })
                : path === '/v2/account/settings' ? Response.json({ version: 1, content: { t: 'plain', v: {} } }) : null });
        const account = await captureLazyActionAccountContext(fixture.home.id);
        const previousSessions = storage.getState().sessions;
        try {
            for (const id of ['my-voice', 'colleagues']) await account.createArtifactDocument({ artifactId: id,
                header: { v: 1, kind: 'prompt_doc.v2', title: id }, body: JSON.stringify({ v: 1, markdown: id, createdAtMs: 1, updatedAtMs: 1 }) });
            const shared = { serverId: account.serverId, accessLevel: 'edit' as const, canApprovePermissions: false };
            storage.setState({ sessions: { ...previousSessions,
                current: createSessionFixture({ ...shared, id: 'current', metadataLayoutVersion: 1, metadata: { path: '', host: '' }, ownerMetadataView: null }),
                // An older shared Session still shows a guest everything its owner chose.
                older: createSessionFixture({ ...shared, id: 'older', metadata: { ...fixtureSessionMetadata, work: { promptStack: [entry('colleagues')] },
                    sessionRolesV1: { overrides: {}, sessionRoles: {}, notes: 'The colleague’s notes.' } } }),
                mine: createSessionFixture({ id: 'mine', serverId: account.serverId, metadataLayoutVersion: 1, metadata: { path: '', host: '' }, ownerMetadataView: null }) } });
            const prepare = (sessionId: string) => resolveUiVoicePromptStackBlocks({ accountContext: account,
                targetSessionAddress: { serverId: account.serverId, sessionId } });
            expect(await prepare('current')).toEqual(['my-voice']);
            expect(await prepare('older')).toEqual(['my-voice']);
            await expect(prepare('mine')).rejects.toMatchObject({ reason: 'unavailable' });
        } finally { storage.setState({ sessions: previousSessions }); account.dispose(); }
    });

    it('withdraws partial admitted document facts when the captured Account retires during a failed body read', async () => {
        let retireOnFailure = false;
        let retirementObserved = false;
        const response = (body: unknown, status = 200) => new Response(JSON.stringify(body), {
            status, headers: { 'content-type': 'application/json' },
        });
        fixture = await createPlainArtifactHomeFixture('https://voice-failed-inventory.example', { handleRequest: async (path, init) => {
            if (path === '/v1/artifacts/private-second' && (init?.method ?? 'GET') === 'GET' && retireOnFailure) {
                // Captured Action authority follows this Home's credentials,
                // independently of the focused Sync transport lifetime.
                if (!fixture) throw new Error('Expected Home fixture before retirement');
                expect(await TokenStorage.removeCredentialsForServerUrl(fixture.home.serverUrl,
                    { serverId: fixture.home.id })).toBe(true);
                retirementObserved = true;
                return response({ error: 'unavailable' }, 503);
            }
            if (path === '/v2/account/settings') return response({ version: 1, content: { t: 'plain', v: {} } });
            if (path === PROMPT_LIBRARY_ROWS_ROUTE_V1) return response({ status: 'listed', rows:
                PromptLibraryCatalogKeyV1Schema.options.map(key => ({ key, revision: 1,
                    content: key === 'voice' ? { t: 'plain', v: { key, value: { v: 1, scope: { kind: 'voice' },
                        entries: [entry('private-first'), { ...entry('private-second'), required: true }] } } } : null,
                })) });
            return null;
        } });
        const account = await captureLazyActionAccountContext(fixture.home.id);
        const logged = vi.spyOn(console, 'log').mockImplementation(() => {});
        try {
            for (const id of ['private-first', 'private-second']) await account.createArtifactDocument({ artifactId: id,
                header: { v: 1, kind: 'prompt_doc.v2', title: id },
                body: JSON.stringify({ v: 1, markdown: `Private ${id} content`, createdAtMs: 1, updatedAtMs: 1 }) });
            fixture.requests.splice(0);
            retireOnFailure = true;
            const error = await resolveUiVoicePromptStackBlocks({ serverId: account.serverId, accountContext: account,
                scope: { serverId: account.serverId, accountId: account.accountId } }).then(() => null, (reason: unknown) => reason);
            expect(fixture.requests).toContainEqual({ path: '/v1/artifacts/private-first', method: 'GET' });
            expect(retirementObserved).toBe(true);
            expect(account.accountLifetime.isCurrent()).toBe(false);
            expect(error).toBeInstanceOf(PromptStackPreparationError);
            expect(error).toMatchObject({ status: 'preparation_pending', reason: 'unavailable', admittedEntries: [] });
            expect(logged).toHaveBeenCalledWith('[voicePromptStack] preparation refused ' + JSON.stringify({
                step: 'resolve_currentness', code: 'action_account_scope_changed', errorClass: 'Error',
            }));
            expect(JSON.stringify(logged.mock.calls)).not.toContain('Private');
        } finally { account.dispose(); logged.mockRestore(); }
    });

    it('prepares bound Account, Role, Project and Session guidance without reopening the Preset', async () => {
        const response = (body: unknown) => new Response(JSON.stringify(body), { headers: { 'content-type': 'application/json' } });
        let serverId = '';
        let heldBody: Promise<void> | undefined;
        let bodyReached: (() => void) | undefined;
        const role: ResolvedRoleV1 = { roleId: 'converted-role', name: 'Bound', enabled: true,
            runsAs: { kind: 'session' }, secondOpinion: 'off', workspaceWrites: 'allow',
            instructions: convertProfilePromptStackToRoleInstructionsV1([entry('profile'), entry('suppressed')]) };
        fixture = await createPlainArtifactHomeFixture('https://bound-voice-stack.example', { handleRequest: async path => {
            if (path === '/v1/artifacts/session' && heldBody) { bodyReached?.(); await heldBody; }
            return path === '/v2/account/settings' ? response({ version: 1, content: { t: 'plain', v: {} } })
                : path === PROMPT_LIBRARY_ROWS_ROUTE_V1 ? response({ status: 'listed', rows: PromptLibraryCatalogKeyV1Schema.options.map(key => ({
                    key, revision: 1, content: key === 'voice' ? { t: 'plain', v: { key, value: { v: 1, scope: { kind: 'voice' }, entries: [entry('account'), entry('memory')] } } } : null,
                })) })
                                : path === `${PROJECT_ACCOUNT_ROWS_ROUTE_V1}/list` ? response({ status: 'listed', coverage: 'complete', rows: [
                                    { key: { kind: 'workspace-ref', serverId, id: 'checkout' }, revision: 1, content: { t: 'plain', v: {
                                        key: { kind: 'workspace-ref', serverId, id: 'checkout' }, value: { id: 'checkout', serverId, machineId: 'machine', rootPath: '/repo', projectKey: 'project', createdAtMs: 1 } } } },
                                    { key: { kind: 'project-organization', serverId, projectKey: 'project' }, revision: 1, content: { t: 'plain', v: {
                                        key: { kind: 'project-organization', serverId, projectKey: 'project' }, value: { promptStack: [entry('project')] } } } },
                                ] }) : null;
        } });
        serverId = fixture.home.id;
        const account = await captureLazyActionAccountContext(serverId);
        try {
            for (const id of ['account', 'profile', 'project', 'session', 'suppressed']) {
                await account.createArtifactDocument({ artifactId: id, header: { v: 1, kind: 'prompt_doc.v2', title: id },
                    body: JSON.stringify({ v: 1, markdown: id, createdAtMs: 1, updatedAtMs: 1 }) });
            }
            await account.createArtifactDocument({ artifactId: 'memory', header: { v: 1, kind: 'memory_doc.v1', title: 'Bound memory' },
                body: JSON.stringify({ v: 1, index: [{ id: 'fact', text: 'Remembered index', createdAtMs: 1, sourceSessionRef: null }],
                    topics: [{ title: 'Detail', summary: 'Topic summary', facts: [{ id: 'deep', text: 'PRIVATE TOPIC DETAIL', createdAtMs: 1, sourceSessionRef: null }] }] }) });
            // A retained Preset ID does not select the instructions of an already admitted Session.
            const metadata = { ...fixtureSessionMetadata, profileId: 'unavailable-preset', workspaceId: 'checkout', projectId: 'project', path: '/repo', machineId: 'machine',
                work: { memoryEnabled: false, promptStack: [entry('session')], disabledInheritedEntryIds: ['suppressed'],
                    sessionRolesV1: { roleId: role.roleId, overrides: {}, sessionRoles: { [role.roleId]: role }, notes: 'Bound conversational notes' } } };
            storage.setState({ sessions: { ...storage.getState().sessions,
                bound: createSessionFixture({ id: 'bound', serverId, metadata }),
                visible: createSessionFixture({ id: 'visible', serverId, metadata: { ...fixtureSessionMetadata, work: { promptStack: [entry('wrong-screen')] } } }),
            } });
            fixture.requests.splice(0);
            const input = { targetSessionAddress: { serverId, sessionId: 'bound' }, accountContext: account };
            const blocks = await resolveUiVoicePromptStackBlocks(input);
            expect(blocks.slice(0, 4)).toEqual(['account', 'profile', 'project', 'session']);
            expect(fixture.requests.some(request => request.path === PROFILE_ROWS_ROUTE_V1)).toBe(false);
            expect(blocks.join('\n')).toContain('Bound conversational notes');
            expect(blocks.join('\n')).not.toContain('wrong-screen');
            expect(blocks.join('\n')).not.toContain('suppressed');
            expect(fixture.requests.some(request => request.path === '/v1/artifacts/memory')).toBe(false);
            storage.setState({ sessions: { ...storage.getState().sessions,
                bound: createSessionFixture({ id: 'bound', serverId, metadata: { ...metadata, work: { ...metadata.work, memoryEnabled: true } } }),
            } });
            const enabled = (await resolveUiVoicePromptStackBlocks(input)).join('\n');
            expect(enabled).toContain('Remembered index');
            expect(enabled).toContain('Topic summary');
            expect(enabled).not.toContain('PRIVATE TOPIC DETAIL');
            // A same-id projection from another Home is not the admitted target.
            storage.setState({ sessions: { ...storage.getState().sessions,
                bound: createSessionFixture({ id: 'bound', serverId: 'another-home', metadata }),
            } });
            await expect(resolveUiVoicePromptStackBlocks(input)).rejects.toMatchObject({ status: 'preparation_pending', reason: 'unavailable' });
            storage.setState({ sessions: { ...storage.getState().sessions,
                bound: createSessionFixture({ id: 'bound', serverId, metadata }),
            } });
            let releaseBody!: () => void;
            heldBody = new Promise(resolve => { releaseBody = resolve; });
            const reached = new Promise<void>(resolve => { bodyReached = resolve; });
            const controller = new AbortController();
            const pending = resolveUiVoicePromptStackBlocks({ ...input, signal: controller.signal });
            const refused = expect(pending).rejects.toMatchObject({ name: 'AbortError' });
            await reached;
            controller.abort();
            releaseBody();
            await refused;
            heldBody = undefined;
            expect((await resolveUiVoicePromptStackBlocks(input)).slice(0, 4)).toEqual(['account', 'profile', 'project', 'session']);
        } finally { account.dispose(); }
    });

    it('reads current destination Voice entries rather than Settings and fails unavailable source admission closed', async () => {
        let selected = 'current-voice';
        let status = 200;
        const rawSettings = { promptStacksV1: { v: 1, surfaces: { voice: [entry('stale-voice')] } } };
        const response = (body: unknown, code = 200) => new Response(JSON.stringify(body), { status: code, headers: { 'content-type': 'application/json' } });
        fixture = await createPlainArtifactHomeFixture('https://voice-current-catalog.example', { handleRequest: async (path) =>
            path === '/v2/account/settings' ? response({ version: 5, content: { t: 'plain', v: rawSettings } })
                : path === PROMPT_LIBRARY_ROWS_ROUTE_V1 ? response({ status: 'listed', rows: [{ key: 'voice', revision: 2,
                    content: { t: 'plain', v: { key: 'voice', value: { v: 1, scope: { kind: 'voice' }, entries: [entry(selected)] } } } },
                    // Unrelated domains already have destination tombstones;
                    // this Voice read must not become their first import fixture.
                    ...PromptLibraryCatalogKeyV1Schema.options.filter(key => key !== 'voice').map(key => ({ key, revision: 1, content: null }))] }, status)
                    : null });
        const context = await captureLazyActionAccountContext(fixture.home.id);
        try {
            const projection = await readPromptLibraryCatalogProjectionInContext(context);
            expect(projection.catalog, JSON.stringify(fixture.requests)).toMatchObject({ status: 'ready' });
        } finally { context.dispose(); }
        const args = { serverId: fixture.home.id, readArtifact };
        expect(await resolveUiVoicePromptStackBlocks(args)).toEqual(['current-voice']);
        selected = 'next-voice';
        expect(await resolveUiVoicePromptStackBlocks(args)).toEqual(['next-voice']);
        status = 503;
        await expect(resolveUiVoicePromptStackBlocks(args)).rejects.toMatchObject({ status: 'preparation_pending', reason: 'unavailable' });
    });
});

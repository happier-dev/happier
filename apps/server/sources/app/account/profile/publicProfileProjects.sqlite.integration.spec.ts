import type { InjectOptions } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { DEFAULT_PUBLIC_PROFILE_POLICY_V1, PUBLIC_PROFILE_FIELDS_V1 } from '@happier-dev/protocol/account/publicProfile';
import { DEFAULT_PUBLIC_PROFILE_APPEARANCE_V1, PublicProfileMutationResultV1Schema, PublicProfileOwnerReadV1Schema,
    PublicProfileReadResultV1Schema } from '@happier-dev/protocol/account/publicProfilePublication';
import { bindPublicProfileActionPorts, executePublicProfileAction, preparePublicProfileAction } from '@happier-dev/protocol/actions/executor/publicProfileActions';
import { bindPublicProfilePreparedHttpRequestV1 } from '@happier-dev/protocol/actions/homeDomainActionFamily';
import { PublicProfileUpdateResultV1Schema } from '@happier-dev/protocol/account/publicProfileIntents';
import type { PublicProfilePreparationActionIdV1 } from '@happier-dev/protocol/account/publicProfileActionIds';
import type { ScmHostingRepositoryGetResponseV1 } from '@happier-dev/protocol/scm/repositoryClone';
import { db } from '@/storage/db';
import { createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';
import { withAuthenticatedTestApp } from '@/app/api/testkit/sqliteFastify';
import { registerAccountPublicProfileRoutes } from '@/app/api/routes/account/registerAccountPublicProfileRoutes';
import { registerPublicProfileReadRoutes } from '@/app/api/routes/account/registerPublicProfileReadRoutes';

const policy = structuredClone(DEFAULT_PUBLIC_PROFILE_POLICY_V1);
for (const field of PUBLIC_PROFILE_FIELDS_V1) policy.fields[field] = field === 'projects';
const query = { period: { relative: '90days' }, timeZoneOffsetMinutes: 0 };
const select = (name: string) => ({
    provider: { id: 'test/forge', kind: 'custom' as const, displayName: 'Forge', baseUrl: 'https://forge.test' },
    repository: { nameWithOwner: name }, protocol: 'https' as const,
});
const observation = (name: string): ScmHostingRepositoryGetResponseV1 => ({
    success: true, kind: 'public', repository: { label: name, url: 'https://forge.test/' + name },
});

describe('public-profile project visibility through Actions and SQLite routes', () => {
    let harness: LightSqliteHarness;
    beforeAll(async () => {
        harness = await createLightSqliteHarness({ tempDirPrefix: 'happier-profile-projects-', initFiles: true, env: {
            HAPPIER_PUBLIC_SERVER_URL: 'https://profiles.example', HAPPIER_PUBLIC_PROFILE_REPORT_URL: 'mailto:operator@example.test',
        } });
    }, 120_000);
    afterAll(async () => { await harness?.close(); });

    it.each(['refresh', 'resume'] as const)('withdraws a private project on %s and renews facts through a later outage', async operation => {
        const account = await db.account.create({ data: { publicKey: 'projects-' + operation, username: 'projects_' + operation } });
        const withdrawn = select('fixture/former');
        const alias = select('fixture/alias');
        const retained = select('fixture/current');
        const added = select('fixture/concurrent');
        const canonical = select('fixture/renamed');
        let visibility: 'public' | 'mixed' | 'renamed' | 'withdrawn_private' = 'public';
        let withdrawnReads = 0;
        let beforeRefreshWrite: (() => Promise<void>) | undefined;
        await withAuthenticatedTestApp(app => { registerAccountPublicProfileRoutes(app); registerPublicProfileReadRoutes(app); }, async app => {
            const headers = { 'x-test-user-id': account.id };
            const path = '/v1/account/public-profile';
            const context = { surface: 'ui', authority: 'present_user' } as const;
            const ports = bindPublicProfileActionPorts({
                assertCurrent: () => {},
                getRepository: async selector => {
                    const isWithdrawn = selector.repository.nameWithOwner === withdrawn.repository.nameWithOwner;
                    const isAlias = selector.repository.nameWithOwner === alias.repository.nameWithOwner;
                    if (isWithdrawn || isAlias) withdrawnReads++;
                    if (visibility === 'public') return observation(isAlias ? withdrawn.repository.nameWithOwner : selector.repository.nameWithOwner);
                    if (visibility === 'renamed') return observation(canonical.repository.nameWithOwner);
                    if (isWithdrawn) return { success: true, kind: 'private' };
                    return { success: true, kind: 'unknown' };
                },
                homeDomainAction: async args => {
                    if (args.actionId === 'account.public_profile.get') {
                        return PublicProfileOwnerReadV1Schema.parse((await app.inject({ url: path, headers })).json());
                    }
                    const request = bindPublicProfilePreparedHttpRequestV1(args.actionId, args.preparedRequest);
                    if (!request) throw new Error('Expected prepared HTTP request');
                    if (args.actionId === 'account.public_profile.refresh' && beforeRefreshWrite) {
                        const update = beforeRefreshWrite;
                        beforeRefreshWrite = undefined;
                        await update();
                    }
                    const reply = await app.inject({ method: request.method as InjectOptions['method'], url: request.path,
                        headers: { ...headers, 'content-type': 'application/json' }, payload: JSON.stringify(request.body) });
                    expect(reply.statusCode).toBe(200);
                    return PublicProfileMutationResultV1Schema.parse(reply.json());
                },
            });
            const apply = async (id: PublicProfilePreparationActionIdV1, input: unknown = {}) => {
                const prepared = await preparePublicProfileAction(id, input, ports, context);
                expect(prepared.kind).toBe('prepared');
                if (prepared.kind !== 'prepared') throw new Error('Expected prepared Action');
                const result = await executePublicProfileAction(prepared.effect, ports, context);
                expect(result.ok).toBe(true);
                if (!result.ok) throw new Error('Expected successful mutation');
                const schema = id === 'account.public_profile.update' ? PublicProfileUpdateResultV1Schema : PublicProfileMutationResultV1Schema;
                const updated = schema.parse(result.result);
                expect(updated.kind).toBe('updated');
                if (updated.kind !== 'updated' || !updated.record?.snapshot) throw new Error('Expected stored facts');
                return updated.record;
            };
            const readPublic = async () => {
                const reply = await app.inject('/v1/public/profiles/projects_' + operation);
                expect(reply.statusCode).toBe(200);
                const result = PublicProfileReadResultV1Schema.parse(reply.json());
                if (result.kind !== 'published') throw new Error('Expected public profile');
                return { view: result.view, body: reply.body };
            };
            await apply('account.public_profile.publish', { intent: 'publish', policy, query,
                metadataSelection: { projectSelections: [withdrawn, alias, retained] }, layout: { v: 1, items: [] },
                appearance: DEFAULT_PUBLIC_PROFILE_APPEARANCE_V1 });
            expect((await readPublic()).view.metadata.projects?.length).toBe(2);
            if (operation === 'resume') {
                const paused = await app.inject({ method: 'POST', url: path + '/pause', headers, payload: {} });
                expect(PublicProfileMutationResultV1Schema.parse(paused.json()).kind).toBe('updated');
            }
            visibility = 'mixed';
            if (operation === 'resume') {
                const expectedRepository = alias.repository.nameWithOwner;
                const blocked = await preparePublicProfileAction('account.public_profile.resume', {}, ports, context);
                const result = blocked.kind === 'settled' ? blocked.result : null;
                expect(result?.ok === false && result.errorCode === 'repository_unavailable', 'Resume returns the repository lookup refusal').toBe(true);
                expect(result?.ok === false && JSON.stringify(result.details ?? {}).includes(expectedRepository), 'the owner can identify the unchecked selection').toBe(true);
                const hidden = await app.inject('/v1/public/profiles/projects_' + operation);
                expect(PublicProfileReadResultV1Schema.parse(hidden.json()).kind).toBe('paused');
                withdrawnReads = 0;
                const updated = await apply('account.public_profile.update', { metadataSelection: { projectSelections: [withdrawn] } });
                expect(updated.state).toBe('paused');
                expect(updated.projectSelections.length).toBe(1);
                expect(withdrawnReads, 'removing selections while paused need not ask a forge').toBe(0);
                const resumed = await apply('account.public_profile.resume');
                expect(resumed.projectSelections.length, 'a confirmed private selection is removed on Resume').toBe(0);
                expect((await readPublic()).view.metadata.projects?.length).toBe(0);
                return;
            }
            const first = await apply('account.public_profile.refresh');
            expect(first.projectSelections.length, 'only one selector remains stored').toBe(1);
            const firstRead = await readPublic();
            expect(firstRead.body.includes(withdrawn.repository.nameWithOwner), 'withdrawn identity is absent').toBe(false);
            expect(firstRead.body.includes(retained.repository.nameWithOwner), 'unchecked public link remains during the outage').toBe(true);
            withdrawnReads = 0;
            const second = await apply('account.public_profile.refresh');
            expect(withdrawnReads, 'removed selector is never looked up again').toBe(0);
            expect(second.snapshot!.computedAtMs).toBeGreaterThan(first.snapshot!.computedAtMs);
            const secondRead = await readPublic();
            expect(secondRead.body.includes(withdrawn.repository.nameWithOwner), 'withdrawn identity stays absent').toBe(false);
            expect(secondRead.view.metadata.projects?.length).toBe(1);

            const html = await app.inject('/@projects_' + operation);
            expect(html.statusCode).toBe(200);
            expect(html.body.includes(withdrawn.repository.nameWithOwner), 'withdrawn identity is absent in HTML').toBe(false);

            visibility = 'renamed';
            beforeRefreshWrite = async () => {
                visibility = 'public';
                await apply('account.public_profile.update', { metadataSelection: { projectSelections: [retained, canonical] } });
            };
            const renamed = await apply('account.public_profile.refresh');
            expect(renamed.projectSelections.length, 'rename removes only the superseded selection').toBe(1);
            const renamedRead = await readPublic();
            expect(renamedRead.body.includes(canonical.repository.nameWithOwner), 'the newer canonical link survives').toBe(true);
            expect(renamedRead.body.includes(retained.repository.nameWithOwner), 'the superseded URL is absent').toBe(false);

            await apply('account.public_profile.refresh');
            expect((await readPublic()).view.metadata.projects?.length).toBe(1);
            const selected = await apply('account.public_profile.update', { metadataSelection: { projectSelections: [withdrawn] } });
            expect((await readPublic()).view.metadata.projects?.length).toBe(1);

            await apply('account.public_profile.update', { policy: { fields: { projects: false } } });
            visibility = 'withdrawn_private';
            withdrawnReads = 0;
            const undone = await apply('account.public_profile.update', { policy: { fields: { projects: true } },
                restoreMetadataSelection: { projectSelections: selected.projectSelections } });
            expect(withdrawnReads, 'Undo checks visibility again').toBe(1);
            expect(undone.projectSelections.length).toBe(0);
            expect((await readPublic()).body.includes(withdrawn.repository.nameWithOwner), 'Undo leaves the private identity absent').toBe(false);

            visibility = 'public';
            await apply('account.public_profile.update', { metadataSelection: { projectSelections: [withdrawn, retained] } });
            visibility = 'mixed';
            beforeRefreshWrite = async () => {
                visibility = 'public';
                await apply('account.public_profile.update', { metadataSelection: { projectSelections: [alias, retained, added] } });
            };
            const concurrent = await apply('account.public_profile.refresh');
            expect(concurrent.projectSelections.length, 'an unrelated newer selection survives the earlier refresh').toBe(2);
            const finalRead = await readPublic();
            expect(finalRead.body.includes(withdrawn.repository.nameWithOwner), 'a concurrent alias of the withdrawn URL is absent').toBe(false);
            expect(finalRead.view.metadata.projects?.length).toBe(2);
        });
    });
});

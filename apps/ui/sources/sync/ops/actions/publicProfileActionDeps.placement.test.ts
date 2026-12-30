import { afterEach, describe, expect, it } from 'vitest';
import { DEFAULT_PUBLIC_PROFILE_POLICY_V1, PUBLIC_PROFILE_FIELDS_V1 } from '@happier-dev/protocol/account/publicProfile';
import { DEFAULT_PUBLIC_PROFILE_APPEARANCE_V1, PublicProfileOwnerReadV1Schema } from '@happier-dev/protocol/account/publicProfilePublication';
import { preparePublicProfileAction, executePublicProfileAction } from '@happier-dev/protocol/actions/executor/publicProfileActions';
import type { ActionExecutorContext } from '@happier-dev/protocol/actions/executor/types';
import { normalizeUsageQuery } from '@happier-dev/protocol/inputs/usageQuery';
import { createPlainArtifactHomeFixture } from '@/dev/testkit/harness/artifactStoreBoundary';
import { createHydratedPlainMachineFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { storage } from '@/sync/domains/state/storage';
import { publicProfileMutationNotice } from '@/components/settings/account/publicProfile/publicProfileMutation';
import { t } from '@/text';
import { captureLazyActionAccountContext, type LazyActionAccountContext } from './actionAccountContext';
import { createUiPublicProfileActionPorts } from './publicProfileActionDeps';

let fixture: Awaited<ReturnType<typeof createPlainArtifactHomeFixture>> | undefined;
let account: LazyActionAccountContext | undefined;
afterEach(async () => {
    account?.dispose(); account = undefined;
    await fixture?.dispose(); fixture = undefined;
});

const policy = { ...DEFAULT_PUBLIC_PROFILE_POLICY_V1, fields: { ...DEFAULT_PUBLIC_PROFILE_POLICY_V1.fields } };
for (const field of PUBLIC_PROFILE_FIELDS_V1) policy.fields[field] = field === 'projects';
const query = normalizeUsageQuery({ period: { relative: '90days' } });
const layout = { v: 1, items: [] } as const;
const appearance = DEFAULT_PUBLIC_PROFILE_APPEARANCE_V1;
const select = (name: string) => ({
    provider: { id: 'example/forge', kind: 'custom' as const, displayName: 'Forge', baseUrl: 'https://forge.test' },
    repository: { nameWithOwner: `owner/${name}`, webUrl: `https://forge.test/owner/${name}` }, protocol: 'https' as const,
});
const visible = select('visible');
const hidden = select('formerly-visible');
const link = (selection: ReturnType<typeof select>) => ({ label: selection.repository.nameWithOwner, url: selection.repository.webUrl });

async function bind(state: 'published' | 'paused') {
    fixture = await createPlainArtifactHomeFixture('https://profile-scm-home.test', { accountId: 'owner' });
    account = await captureLazyActionAccountContext(fixture.home.id);
    const { serverId, accountId } = account;
    const machines = (...ids: string[]) => {
        storage.getState().applyMachines(ids.map(id => createHydratedPlainMachineFixture({ id, accountId,
            machine: { active: true, activeAt: Date.now() } })), true, { sourceServerId: serverId });
        storage.getState().markMachineListSettled(serverId);
    };
    const reopened = PublicProfileOwnerReadV1Schema.parse({ kind: 'ready', context: { handle: 'owner', identity: { name: 'Owner' },
        service: { displayName: 'Home', publicBaseUrl: 'https://profile-scm-home.test' }, urls: {
            page: 'https://profile-scm-home.test/@owner', json: 'https://profile-scm-home.test/@owner/json',
            badgeBase: 'https://profile-scm-home.test/@owner/badge', card: 'https://profile-scm-home.test/@owner/card.svg',
            og: 'https://profile-scm-home.test/@owner/og.png', report: 'mailto:operator@example.test',
        } }, record: { state, policy, query, appearance, layout, snapshot: null, updatedAtMs: 1, publishedAtMs: 1, restriction: null,
            metadata: { projects: [link(visible), link(hidden)] }, projectSelections: [visible, hidden],
        } });
    const asked: Array<{ machineId: string; selection: string }> = [];
    const writes: unknown[] = [];
    let fail = false;
    const ports = createUiPublicProfileActionPorts(account, async request => {
        if (request.actionId === 'account.public_profile.get') return reopened;
        writes.push(request.preparedRequest);
        return { kind: 'updated', record: null };
    }, { query: async () => { throw new Error('Unexpected Usage read'); } }, async (_action, { selector }, context) => {
        const target = context.externalActionTarget;
        if (target?.kind !== 'machine') throw new Error('Machine placement required');
        asked.push({ machineId: target.machineId, selection: selector.repository.nameWithOwner });
        if (selector.repository.nameWithOwner === visible.repository.nameWithOwner) machines('replacement');
        if (fail) return { ok: true, result: { success: false, kind: 'failed', code: 'repository_unavailable' } };
        return { ok: true, result: selector.repository.nameWithOwner === hidden.repository.nameWithOwner
            ? { success: true, kind: 'private' }
            : { success: true, kind: 'public', repository: { label: selector.repository.nameWithOwner, url: selector.repository.webUrl } } };
    });
    const context: ActionExecutorContext = { surface: 'ui', authority: 'present_user', serverId };
    return { ports, context, machines, asked, writes, failNext: () => { fail = true; }, recover: () => { fail = false; } };
}

const operations = [
    { operation: 'publish', state: 'published', input: { intent: 'publish', policy, query, appearance, layout,
        metadataSelection: { projectSelections: [visible, hidden] } } },
    { operation: 'update', state: 'published', input: { metadataSelection: { projectSelections: [visible, hidden] } } },
    { operation: 'refresh', state: 'published', input: {} },
    { operation: 'resume', state: 'paused', input: {} },
] as const;

describe('public-profile SCM placement through App preparation', () => {
    it.each(operations)('uses one explicit, Session, or source Machine for $operation and preserves the edition when no Machine can answer', async ({ operation, state, input }) => {
        const { ports, context, machines, asked, writes, failNext, recover } = await bind(state);
        const action = `account.public_profile.${operation}` as const;
        machines();
        const unavailable = await preparePublicProfileAction(action, input, ports, context);
        if (operation === 'refresh') expect(unavailable).toMatchObject({ kind: 'prepared' });
        else if (operation === 'resume') {
            expect(unavailable).toMatchObject({ kind: 'settled', result: { ok: false, errorCode: 'repository_unavailable' } });
        } else {
            expect(unavailable).toMatchObject({ kind: 'settled', result: { ok: false, errorCode: 'public_profile_preparation_unavailable',
                details: { reason: 'project_visibility_unavailable' } } });
        }
        expect(asked).toEqual([]);
        expect(writes).toEqual([]);
        for (const [machineId, placement] of [
            ['explicit', { externalActionTarget: { kind: 'machine', machineId: 'explicit' } }],
            ['session', { defaultSessionMachineId: 'session' }],
            ['source', {}],
        ] as const) {
            machines('source');
            asked.length = 0;
            const placed = { ...context, ...placement };
            const prepared = await preparePublicProfileAction(action, input, ports, placed);
            expect(prepared.kind).toBe('prepared');
            if (prepared.kind !== 'prepared') throw new Error('Expected prepared profile operation');
            expect(asked.map(call => call.machineId)).toEqual([machineId, machineId]);
            if (operation === 'refresh' || operation === 'resume') {
                const request = prepared.effect.request;
                if (request.operation !== 'refresh' && request.operation !== 'resume') throw new Error('Expected recheck request');
                expect(request.body.projectWithdrawals?.length).toBe(1);
                expect(request.body.projectWithdrawals?.[0] === link(hidden).url, 'only a previously published URL is withdrawn').toBe(true);
            } else {
                expect(prepared.effect).toMatchObject({ omittedPrivateProjectCount: 1, request: { body: {
                    metadata: { projects: [link(visible)] }, projectSelections: [visible],
                } } });
            }
            await expect(executePublicProfileAction(prepared.effect, ports, placed)).resolves.toMatchObject({ ok: true });
            expect(asked.every(call => call.machineId === machineId)).toBe(true);
        }
        expect(writes).toHaveLength(3);
        if (operation === 'publish' || operation === 'update') {
            const sent = JSON.stringify(writes);
            expect(sent.includes(hidden.repository.nameWithOwner), 'private repository is absent from publication').toBe(false);
        }
        failNext();
        machines('source');
        const failure = await preparePublicProfileAction(action, input, ports, context);
        if (operation === 'refresh') {
            expect(failure.kind).toBe('prepared');
            if (failure.kind === 'prepared') expect(failure.effect.request.body).not.toHaveProperty('projectWithdrawals');
        } else {
            expect(failure).toMatchObject({ kind: 'settled', result: { ok: false, errorCode: 'repository_unavailable' } });
            if (failure.kind === 'settled') {
                const notice = publicProfileMutationNotice(failure.result);
                if (operation === 'resume') {
                    expect(notice?.includes(visible.repository.nameWithOwner), 'the owner sees the unchecked repository').toBe(true);
                } else expect(notice).toBe(t('publicIdentity.profile.reasons.project_visibility_unavailable'));
            }
        }
        expect(writes).toHaveLength(3);
        recover();
        await expect(preparePublicProfileAction(action, input, ports, context)).resolves.toMatchObject({ kind: 'prepared' });
    });
});

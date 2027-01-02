import { describe, expect, it } from 'vitest';
import {
    decideDeploymentVersionV1, DeploymentVersionSaveInputV1Schema, DeploymentVersionServingV1Schema,
    DeploymentVersionTrustedAnswerInputV1Schema, resolveDeploymentVersionContinuedShareV1,
} from './deploymentVersionsV1';

describe('the Environment version decision', () => {
    it('admits only keys and group values that every deployment database can store', () => {
        const fits = '🟢'.repeat(191);
        const tooLong = fits + 'x';
        const save = { serverId: 'home', environmentId: 'production', key: fits,
            expectedRevision: null, keepOnPurpose: true };
        expect(DeploymentVersionSaveInputV1Schema.safeParse(save).success).toBe(true);
        expect.soft(DeploymentVersionSaveInputV1Schema.safeParse({ ...save, key: tooLong }).success).toBe(false);
        const visit = { path: '/', consent: 'refused', audience: { groups: [{ id: fits, name: fits }] } };
        expect(DeploymentVersionTrustedAnswerInputV1Schema.safeParse(visit).success).toBe(true);
        for (const field of ['id', 'name'] as const) {
            const audience = { groups: [{ id: fits, name: fits, [field]: tooLong }] };
            expect.soft(DeploymentVersionTrustedAnswerInputV1Schema.safeParse({ ...visit, audience }).success).toBe(false);
        }
    });

    it('uses app identity before group, then share before everyone even when rules arrive out of order', () => {
        const serving = DeploymentVersionServingV1Schema.parse({
            originalVersionId: 'original',
            versions: ['original', 'person', 'group', 'share', 'everyone'].map(id => ({
                id, value: { kind: 'text', text: id },
            })),
            rules: [
                { id: 'all', kind: 'everyone', off: false, versionId: 'everyone' },
                { id: 'rollout', kind: 'share', off: false, percent: 100, versionId: 'share' },
                { id: 'plan', kind: 'group', off: false, groupIds: ['paid'], versionId: 'group' },
                { id: 'early', kind: 'person', off: false, personIds: ['p1'], versionId: 'person' },
            ],
            allowedOrigins: [], test: null,
        });
        const row = { serving, key: 'checkout', revision: 3 };
        const visit = { path: '/pay', visitorId: 'v1', consent: 'refused', pins: [] } as const;
        const groups = [{ id: 'paid', name: 'Paid plan' }];
        expect(decideDeploymentVersionV1(row, { ...visit, pins: [] }, 10, { personId: 'p1', groups }))
            .toMatchObject({ versionId: 'person', reason: 'person', groupName: null });
        expect(decideDeploymentVersionV1(row, { ...visit, pins: [] }, 10, { personId: 'p2', groups }))
            .toMatchObject({ versionId: 'group', reason: 'group', groupName: 'Paid plan' });
        expect(decideDeploymentVersionV1(row, { ...visit, pins: [] }, 10))
            .toMatchObject({ versionId: 'share', reason: 'share', groupName: null });
    });

    it('requires both the selected Group and the kept visitor condition at the original rule priority', () => {
        const serving = DeploymentVersionServingV1Schema.parse({
            originalVersionId: 'original',
            versions: ['original', 'group', 'kept', 'prior'].map(id => ({ id, value: { kind: 'text', text: id } })),
            rules: [
                { id: 'prior', kind: 'group', groupIds: ['prior'], off: false, versionId: 'prior' },
                { id: 'kept', kind: 'group', groupIds: ['members'], off: false, versionId: 'kept',
                    within: { scopes: [{ visitors: { device: 'phones' } }] } },
                { id: 'group', kind: 'group', groupIds: ['members'], off: false, versionId: 'group' },
            ],
            allowedOrigins: [], test: null,
        });
        const answer = (device: 'phones' | 'computers', groups: string[]) =>
            decideDeploymentVersionV1({ serving, key: 'checkout', revision: 3 },
                { path: '/', consent: 'refused', pins: [], facts: { device } }, 10,
                { groups: groups.map(id => ({ id, name: id })) })?.versionId;
        expect([
            answer('phones', ['members']),
            answer('phones', []),
            answer('computers', ['members']),
            answer('phones', ['members', 'prior']),
        ]).toEqual(['kept', 'original', 'group', 'prior']);
    });

    it('preserves a partial rollout bucket when it is further restricted to members on phones', () => {
        const rollout = { id: 'sample', kind: 'share', off: false, percent: 35, versionId: 'rollout' };
        const serving = DeploymentVersionServingV1Schema.parse({
            originalVersionId: 'original',
            versions: ['original', 'rollout', 'kept'].map(id => ({ id, value: { kind: 'text', text: id } })),
            rules: [rollout],
            allowedOrigins: [], test: null,
        });
        const kept = DeploymentVersionServingV1Schema.parse({ ...serving, rules: [
            { ...rollout, id: 'kept', versionId: 'kept', within: { shareBucketId: rollout.id, scopes: [
                { groupIds: ['members'] }, { visitors: { device: 'phones' } },
            ] } },
            rollout,
        ] });
        const groups = [{ id: 'members', name: 'Members' }];
        const winners = new Set<string>();
        for (let i = 0; i < 100; i += 1) {
            const answer = (publication: typeof serving, device: 'phones' | 'computers', member: boolean) =>
                decideDeploymentVersionV1({ serving: publication, key: 'checkout', revision: 3 },
                    { path: '/', consent: 'allowed', visitorId: `visitor-${i}`, pins: [], facts: { device } },
                    10, { groups: member ? groups : [] })!.versionId;
            const original = answer(serving, 'phones', true);
            winners.add(original);
            expect(answer(kept, 'phones', true)).toBe(original === 'rollout' ? 'kept' : original);
            expect(answer(kept, 'computers', true)).toBe(original);
            expect(answer(kept, 'phones', false)).toBe(original);
        }
        expect(winners).toEqual(new Set(['original', 'rollout']));
    });

    it('does not continue a rollout through an everyone rule that can lose to an earlier scoped everyone rule', () => {
        const serving = DeploymentVersionServingV1Schema.parse({
            originalVersionId: 'original',
            versions: ['original', 'rollout', 'kept'].map(id => ({ id, value: { kind: 'text', text: id } })),
            rules: [
                { id: 'rollout', kind: 'share', off: false, percent: 30, versionId: 'rollout' },
                { id: 'first', kind: 'everyone', off: false, versionId: 'kept', within: { scopes: [{ groupIds: ['members'] }] } },
                { id: 'original', kind: 'everyone', off: false, versionId: 'original' },
            ],
            allowedOrigins: [], test: null,
        });
        const shares = [{ versionId: 'original', percent: 50 }, { versionId: 'rollout', percent: 50 }];
        expect(resolveDeploymentVersionContinuedShareV1(serving, 'original', shares)).toBeUndefined();
        expect(resolveDeploymentVersionContinuedShareV1({ ...serving, rules: serving.rules.filter(rule => rule.id !== 'first') },
            'original', shares)?.id).toBe('rollout');
    });

    it('preserves the selected rule outside a stopped test', () => {
        const serving = DeploymentVersionServingV1Schema.parse({
            originalVersionId: 'original',
            versions: [
                { id: 'original', value: { kind: 'number', number: 10 } },
                { id: 'rollout', value: { kind: 'number', number: 20 } },
            ],
            rules: [
                { id: 'share', kind: 'share', off: false, percent: 0, versionId: 'rollout' },
                { id: 'everyone', kind: 'everyone', off: false, versionId: 'rollout' },
            ],
            allowedOrigins: [],
            test: {
                id: 'test', ruleId: 'share', allocationRevision: 1, round: 1, startedAtMs: 1,
                state: 'stopped', shares: [{ versionId: 'original', percent: 50 }, { versionId: 'rollout', percent: 50 }],
                newVisitorsUntilMs: null, resultOnMs: null, keptVersionId: null, endedAtMs: 10,
            },
        });
        expect(decideDeploymentVersionV1({ serving, key: 'checkout', revision: 2 },
            { path: '/', consent: 'refused', pins: [] }, 15))
            .toMatchObject({ versionId: 'rollout', reason: 'everyone', groupName: null });
    });
});

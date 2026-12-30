import { describe, expect, it } from 'vitest';
import { decideDeploymentVersionV1, DeploymentVersionSetAudienceInputV1Schema, type DeploymentVersionDecisionAudienceV1, type DeploymentVersionRuleV1 } from '@happier-dev/protocol/deployments/deploymentVersionsV1';
import { projectDeploymentVersionAudienceRules } from './deploymentVersionAudienceRules';

const beta = { id: 'beta', name: 'Beta' };

function decide(rules: DeploymentVersionRuleV1[], audience: DeploymentVersionDecisionAudienceV1) {
    return decideDeploymentVersionV1({ key: 'pricing', revision: 1, serving: {
        originalVersionId: 'original', rules, allowedOrigins: [], test: null,
        versions: ['original', 'b', 'c'].map(id => ({ id, value: { kind: 'text', text: id } })),
    } }, { path: '/', consent: 'refused', pins: [] }, 1, audience)?.versionId;
}

describe('editing a partly disabled flag', () => {
    it.each([false, true])('preserves Beta for a visitor joining the newly added Partners audience (existing B rule: %s)', existingB => {
        const partners = { id: 'partners', name: 'Partners' };
        const early = { id: 'early', name: 'Early access' };
        const earlyRule: DeploymentVersionRuleV1 = { id: 'early', kind: 'group', versionId: 'b', off: false, groupIds: ['early'] };
        const existing: DeploymentVersionRuleV1[] = [
            ...(existingB ? [earlyRule] : []),
            { id: 'beta', kind: 'group', versionId: 'c', off: false, groupIds: ['beta'] },
            { id: 'rest', kind: 'everyone', versionId: 'original', off: false },
        ];
        const edited = projectDeploymentVersionAudienceRules(existing, 'b', {
            us: false, people: [], groups: existingB ? [early, beta, partners] : [beta, partners], share: 0,
        });
        expect(decide(existing, { groups: [beta, partners] })).toBe('c');
        expect(decide(edited, { groups: [beta, partners] })).toBe('c');
        expect(decide(edited, { groups: [partners] })).toBe('b');
    });

    it.each([false, true])('lets a new person override Beta and preserves an existing person rule (already named: %s)', alreadyNamed => {
        const nora = { id: 'nora', name: 'Nora' };
        const bea = { id: 'bea', name: 'Bea' };
        const existing: DeploymentVersionRuleV1[] = [
            { id: 'beta', kind: 'group', versionId: 'c', off: false, groupIds: [beta.id] },
            { id: 'people', kind: 'person', versionId: 'c', off: false, personIds: alreadyNamed ? [bea.id, nora.id] : [bea.id] },
            { id: 'rest', kind: 'everyone', versionId: 'original', off: false },
        ];
        const edited = projectDeploymentVersionAudienceRules(existing, 'b', {
            us: false, people: [bea, nora], groups: [beta], share: 0,
        });

        expect(decide(edited, { personId: nora.id, groups: [beta] })).toBe(alreadyNamed ? 'c' : 'b');
        expect(decide(edited, { personId: 'somebody-else', groups: [beta] })).toBe('c');
        if (alreadyNamed) {
            expect(edited).toEqual(existing);
        } else {
            expect(edited.map(rule => rule.id)).toEqual(['people', 'b:person', 'beta', 'rest']);
        }
    });

    it.each([true, false])('keeps C and resizes B, with C’s person retained: %s', keepPerson => {
        const groupRule = { id: 'group', kind: 'group', versionId: 'c', off: false, groupIds: ['beta'] } as const;
        const personRule = { id: 'person', kind: 'person', versionId: 'c', off: false, personIds: ['ada', 'bea'] } as const;
        const share = { id: 'rollout', kind: 'share', versionId: 'b', off: false, percent: 10 } as const;
        const original = { id: 'rest', kind: 'everyone', versionId: 'original', off: false } as const;
        const rules = projectDeploymentVersionAudienceRules([groupRule, { ...personRule, personIds: [...personRule.personIds] }, share, original].map(rule =>
            rule.kind === 'group' ? { ...rule, groupIds: [...rule.groupIds] } : rule), 'b', {
            us: false, people: (keepPerson ? ['ada', 'bea'] : ['ada']).map(id => ({ id, name: null })),
            groups: [{ id: 'beta', name: 'Beta' }], share: 50,
        });
        expect(rules).toEqual([groupRule, { ...personRule, personIds: keepPerson ? ['ada', 'bea'] : ['ada'] },
            { ...share, percent: 50 }, original]);
    });

    it('enables named selectors in priority order and keeps omitted selectors disabled with their saved version', () => {
        const rules = projectDeploymentVersionAudienceRules([
            { id: 'named', kind: 'person', versionId: 'old-change', off: true, personIds: ['returning', 'paused'] },
            { id: 'plan', kind: 'group', versionId: 'old-change', off: true, groupIds: ['paused-team'] },
            { id: 'rest', kind: 'everyone', versionId: 'original', off: false },
        ], 'new-change', { us: true, people: [{ id: 'returning', name: null }], groups: [], share: 30 });
        const parsed = DeploymentVersionSetAudienceInputV1Schema.parse({
            rules, serverId: 'home', environmentId: 'production', key: 'pricing', expectedRevision: 3,
        });
        expect(parsed.rules).toEqual([
            { id: 'new-change:team', kind: 'team', versionId: 'new-change', off: false },
            { id: 'named', kind: 'person', versionId: 'old-change', off: true, personIds: ['paused'] },
            { id: 'new-change:person', kind: 'person', versionId: 'new-change', off: false, personIds: ['returning'] },
            { id: 'plan', kind: 'group', versionId: 'old-change', off: true, groupIds: ['paused-team'] },
            { id: 'new-change:share', kind: 'share', versionId: 'new-change', off: false, percent: 30 },
            { id: 'rest', kind: 'everyone', versionId: 'original', off: false },
        ]);
    });

    it('replaces both disabled broad rules for B when a share is chosen', () => {
        const group: DeploymentVersionRuleV1 = { id: 'beta', kind: 'group', versionId: 'b', off: false, groupIds: ['beta'] };
        const kept: DeploymentVersionRuleV1[] = [
            { id: 'disabled-person', kind: 'person', versionId: 'b', off: true, personIds: ['ada'] },
            { id: 'disabled-group', kind: 'group', versionId: 'b', off: true, groupIds: ['partners'] },
            { id: 'other-everyone', kind: 'everyone', versionId: 'c', off: true },
            { id: 'other-share', kind: 'share', versionId: 'c', off: true, percent: 5 },
        ];
        const edited = projectDeploymentVersionAudienceRules([
            group, ...kept,
            { id: 'b-everyone', kind: 'everyone', versionId: 'b', off: true },
            { id: 'b-share', kind: 'share', versionId: 'b', off: true, percent: 20 },
        ], 'b', { us: false, people: [], groups: [beta], share: 10 });

        expect(edited).toHaveLength(6);
        expect(edited).toEqual(expect.arrayContaining([
            group, ...kept,
            expect.objectContaining({ kind: 'share', versionId: 'b', off: false, percent: 10 }),
        ]));
    });
});

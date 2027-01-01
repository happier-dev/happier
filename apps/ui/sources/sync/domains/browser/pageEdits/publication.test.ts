import { DeploymentVersionSaveInputV1Schema, type DeploymentVersionServingV1 } from '@happier-dev/protocol/deployments/deploymentVersionsV1';
import { describe, expect, it } from 'vitest';

import { preparePageEditorPages, preparePageEditorServing } from './publication';

const pages = preparePageEditorPages({
    homeUrl: 'https://home.example', environmentId: 'staging', versionId: 'a', compareWithToday: false,
    draft: { name: null, pageAddress: 'https://shop.example/checkout', where: 'thisPage', versions: [{ id: 'a', entries: [] }] },
});
if (!pages?.[0]) throw new Error('Expected the prepared test page');
const [page] = pages;
const current: DeploymentVersionServingV1 = {
    originalVersionId: 'today',
    test: null,
    allowedOrigins: [page.origin],
    versions: [
        { id: 'today', value: { kind: 'text', text: '' } },
        { id: 'old', value: { kind: 'page', address: 'https://home.example/old.json' } },
    ],
    rules: [
        { id: 'person-rule', versionId: 'old', off: true, kind: 'person', personIds: ['person-id'] },
        { id: 'group-rule', versionId: 'old', off: false, kind: 'group', groupIds: ['group-id'] },
        { id: 'share-rule', versionId: 'old', off: false, kind: 'share', percent: 35 },
    ],
};
const input = { pages, versionId: 'a', domainId: 'domain', current, compareWithToday: false, share: null } as const;

describe('page editor serving', () => {
    it('publishes the built-in address with its active deployment reference', () => {
        const { domainId: _domain, ...request } = input;
        const prepared = preparePageEditorServing({ ...request, audience: 'everybody', deploymentId: 'live-release' });
        const saved = DeploymentVersionSaveInputV1Schema.parse({
            serverId: 'home', environmentId: 'staging', key: 'checkout', expectedRevision: null, ...prepared,
        });
        expect(saved.originDomains).toEqual([{ origin: page.origin, deploymentId: 'live-release' }]);
    });

    it('retargets the existing rules, including their order, percentages and off rules, when the audience is unchanged', () => {
        const request = { ...input, audience: 'unchanged' as const };
        expect(preparePageEditorServing(request).serving.rules)
            .toEqual(current.rules.map(rule => ({ ...rule, versionId: 'a' })));
    });

    it('leaves everybody who gets the original with the original when the audience is unchanged', () => {
        // What a comparison leaves behind once 10 of 100 visitors are let in on the flag's page.
        const share = { id: 'share-rule', versionId: 'old', off: false, kind: 'share', percent: 10 } as const;
        const original = { id: 'today', versionId: 'today', off: false, kind: 'everyone' } as const;
        expect(preparePageEditorServing({ ...input, audience: 'unchanged', current: { ...current, rules: [share, original] } }).serving.rules)
            .toEqual([{ ...share, versionId: 'a' }, original]);
    });

    it('gives an explicit audience precedence over the existing rules', () => {
        const request = { ...input, audience: 'onlyUs' as const };
        expect(preparePageEditorServing(request).serving.rules)
            .toEqual([{ id: 'a:team', versionId: 'a', off: false, kind: 'team' }]);
    });

    it('preserves current comparison rules while their published targets remain and otherwise serves the original', () => {
        const request = { ...input, audience: 'everybody' as const, compareWithToday: true };
        const original = { id: 'original', versionId: 'today', off: false, kind: 'everyone' } as const;
        const rule = { ...original, id: 'existing', versionId: 'a' };
        const matching: DeploymentVersionServingV1 = { ...current,
            versions: [current.versions[0]!, { id: 'a', value: { kind: 'page', address: page.prepared.address } }],
            rules: [rule],
        };
        expect(preparePageEditorServing({ ...request, current: matching }).serving.rules).toEqual([rule]);
        const changedPage: DeploymentVersionServingV1 = { ...matching,
            versions: [current.versions[0]!, { id: 'a', value: { kind: 'page', address: 'https://home.example/previous.json' } }],
        };
        expect(preparePageEditorServing({ ...request, current: changedPage }).serving.rules)
            .toEqual([{ ...original, id: 'today' }]);
        expect(preparePageEditorServing(request).serving.rules)
            .toEqual([{ ...original, id: 'today' }]);
    });

    it('compares every version somebody made, and publishes just the open one otherwise', () => {
        const line = (id: 'a' | 'b' | 'c', text: string, hidden = false) => ({ id, entries: [{ id: `line-${id}`, hidden, device: 'both' as const, by: { kind: 'person' as const },
            partKind: null, partName: null, payload: { kind: 'css' as const, text } }] });
        const draft = { name: null, pageAddress: 'https://shop.example/checkout', where: 'thisPage' as const,
            versions: [line('a', 'h1{color:red}'), line('b', 'h1{color:blue}'), line('c', 'h1{color:green}', true)] };
        const scope = { homeUrl: 'https://home.example', environmentId: 'staging', versionId: 'a' as const, draft };
        const served = (compareWithToday: boolean) => preparePageEditorServing({ ...input, current: null, versionId: 'a', compareWithToday,
            audience: 'share', share: 50, pages: preparePageEditorPages({ ...scope, compareWithToday })! });
        const test = served(true);
        expect(test.serving.versions.map(({ id }) => id)).toEqual(['today', 'a', 'b']);
        expect(test.pageFiles.map(({ versionId }) => versionId)).toEqual(['a', 'b']);
        expect(served(false).serving.versions.map(({ id }) => id)).toEqual(['today', 'a']);
    });
});

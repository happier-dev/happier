import { describe, expect, it, vi } from 'vitest';
import { DESIGN_ACTION_IDS, DESIGN_PLUGIN_ID, DESIGN_STUDIO_ID } from '@happier-dev/plugins-design';
import type { ActionExecuteFailure } from '@happier-dev/protocol/actions/actionExecutionResult';

import { prepareDeploymentAnotherRound } from './useDeploymentAnotherRound';

const scope = { serverId: 'home', accountId: 'reader' };
const lifetime = { scope, isCurrent: () => true, onRetire: () => ({ dispose() {} }) };
const address = { projectSourceId: 'store', environmentId: 'production' };
const site = 'https://store.example/old-checkout';
const editAddress = 'https://home.example/immutable-edit.json';
const choice = { id: 'b', original: false, name: null, sentence: null, picture: null } as const;
const version = {
    key: 'checkout', environmentId: address.environmentId, mayChange: true, pageAddress: site,
    choices: [{ ...choice, value: { kind: 'page', address: editAddress } as const }],
};
const ref = { serverId: scope.serverId, artifactId: 'checkout-design' };
const revision = { headerVersion: 2, bodyVersion: 7 };
const drawing = {
    ...version, links: { session: { id: 'builder-session' }, designs: [{ versionId: 'b', ref, revision, frameId: 'judged' }] },
};
const visitorTest = {
    key: version.key, environment: { ...address, serverId: scope.serverId }, comparisonVersionId: 'b',
    reach: 'page', pageAddress: site,
};

describe('Another round', () => {
    it('opens the judged frame of the linked revision with the same test and comparison', async () => {
        const execute = vi.fn(async () => ({
            ok: true as const, result: { work: { frames: { first: {}, judged: {} } } },
        }));
        const openSurface = vi.fn(async () => ({ ok: true as const }));
        const prepared = prepareDeploymentAnotherRound({ lifetime, address, version: drawing, versionId: 'b' },
            { execute, openSurface, openPageEditor: vi.fn() });
        expect(prepared.kind).toBe('design');
        if (prepared.kind !== 'design') throw new Error('Expected Design opener');
        await expect(prepared.open()).resolves.toEqual({ ok: true });
        expect(execute).toHaveBeenCalledWith('action.invoke', {
            action: { pluginId: DESIGN_PLUGIN_ID, localId: DESIGN_ACTION_IDS.read }, input: { ref, revision },
        }, expect.objectContaining({ expectedAccountId: scope.accountId }));
        expect(openSurface).toHaveBeenCalledWith(expect.objectContaining({
            destination: { pluginId: DESIGN_PLUGIN_ID, localId: DESIGN_STUDIO_ID },
            input: { visitorImprovement: { sessionId: 'builder-session', revision, frameId: 'judged', visitorTest } },
        }), scope);
    });

    it('returns the original Design refusal without opening the page or the Design', async () => {
        const refusal: ActionExecuteFailure = {
            ok: false, errorCode: 'artifact_not_found', error: 'Unavailable',
            details: { artifactId: ref.artifactId }, requestId: 'design-read',
        };
        const openSurface = vi.fn(async () => ({ ok: true as const }));
        const openPageEditor = vi.fn();
        const prepared = prepareDeploymentAnotherRound({ lifetime, address, version: drawing, versionId: 'b' },
            { execute: async () => refusal, openSurface, openPageEditor });
        if (prepared.kind !== 'design') throw new Error('Expected Design opener');
        await expect(prepared.open()).resolves.toBe(refusal);
        expect(openSurface).not.toHaveBeenCalled();
        expect(openPageEditor).not.toHaveBeenCalled();
    });

    it('opens the chosen version with B as comparison and returns the ordinary opener’s answer', async () => {
        const answer = { kind: 'approvalNeeded', approvalId: 'open-page' } as const;
        const openPageEditor = vi.fn(async () => answer);
        const execute = vi.fn(async () => ({ ok: true as const, result: {} }));
        const prepared = prepareDeploymentAnotherRound({ lifetime, address, version: {
            ...version, choices: [{ ...choice, id: 'today', value: { kind: 'page', address: 'https://home.example/today.json' } },
                ...version.choices],
        }, versionId: 'b' }, { execute, openPageEditor });
        expect(prepared.kind).toBe('livePage');
        if (prepared.kind !== 'livePage') throw new Error('Expected page opener');
        await expect(prepared.open()).resolves.toBe(answer);
        expect(openPageEditor).toHaveBeenCalledWith({ ...address, address: site, from: { key: version.key, versionId: 'b' }, visitorTest });
        expect(execute).not.toHaveBeenCalled();
    });
});

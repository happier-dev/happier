import { describe, expect, it } from 'vitest';
import { buildEmbedParentGrantV1 } from './buildEmbedParentGrantV1.js';
import { EmbedConfigV1Schema } from './embedConfigV1.js';
import { applyComposerControlAcknowledgementV1, ComposerOptionsInputV1Schema, projectComposerOptionsInputV1 } from './embedSessionOptionsV1.js';

describe('bounded composer options projection', () => {
    it.each([
        { source: 'account_provider_connection' as const, providerConnectionId: 'pc_work', modelId: 'shared-model' },
        { source: 'team_resource' as const, teamId: 'team-design', resourceId: 'resource-model',
            expectedResourceRevision: 3, deliveryMode: 'vendor-native' as const, modelId: 'shared-model' },
    ])('retains the current $source choice in bounded options and control acknowledgement', ref => {
        const modelSelectionIntentV2 = { v: 2 as const, updatedAt: 12,
            ref: { ...ref, agentTargetKey: 'agent:happier.agent.codex/codex' } };
        expect(projectComposerOptionsInputV1({ modelSelectionIntentV2, path: '/private' }))
            .toEqual({ modelSelectionIntentV2 });
        expect(applyComposerControlAcknowledgementV1({ sessionId: 's', options: {}, actionId: 'session.model.set',
            result: { ok: true, sessionId: 's', status: 'intent_updated', updatedAt: 12,
                modelId: ref.modelId, selection: modelSelectionIntentV2 },
        })).toEqual({ modelSelectionIntentV2 });
        const options = { modelSelectionIntentV2 };
        expect(applyComposerControlAcknowledgementV1({ sessionId: 's', options, actionId: 'session.model.set',
            result: { ok: true, sessionId: 's', status: 'already_active', modelId: ref.modelId,
                activeSelection: { agentTargetKey: modelSelectionIntentV2.ref.agentTargetKey,
                    providerConnectionId: null, modelId: ref.modelId } },
        })).toBe(options);
    });
    it('retains current controls on another Session, failed or malformed acknowledgement and uses the armed active model', () => {
        const options = projectComposerOptionsInputV1({ permissionMode: 'read-only', permissionModeUpdatedAt: 10 });
        for (const result of [
            { ok: true, sessionId: 'other', permissionMode: 'default', updatedAt: 20 },
            { ok: false, sessionId: 's', permissionMode: 'default', updatedAt: 20 },
            { ok: true, sessionId: 's', permissionMode: 'invalid', updatedAt: 20 },
        ]) expect(applyComposerControlAcknowledgementV1({ sessionId: 's', options,
            actionId: 'session.permission_mode.set', result })).toBe(options);
        const activeSelection = { agentTargetKey: 'agent:happier.agent.codex/codex', providerConnectionId: null, modelId: 'active' };
        expect(applyComposerControlAcknowledgementV1({ sessionId: 's', options, actionId: 'session.model.set',
            result: { ok: true, sessionId: 's', modelId: 'requested', status: 'armed', activeSelection,
                requestedSelection: { ...activeSelection, modelId: 'requested' } },
        })).toEqual({ ...options, modelSelectionIntentV1: { v: 1, selection: activeSelection, updatedAt: 0 } });
    });
    it("leaves an Agent's own model picker to visitors who may change the model", () => {
        const select = (id: string, extra = {}) => ({ id, name: id, type: 'select', currentValue: 'a', options: [{ value: 'a', name: 'A' }], ...extra });
        const catalog = (configOptions: unknown[], extra = {}) => ({ v: 1, agentId: 'agent', updatedAt: 1, configOptions, ...extra });
        const overrides = (...ids: string[]) => ({ v: 1, updatedAt: 1, overrides: Object.fromEntries(ids.map(id => [id, { updatedAt: 1, value: 'a' }])) });
        const metadata = {
            sessionConfigOptionsV1: catalog([select('engine'), select('effort')], { modelConfigOptionId: 'engine' }),
            acpConfigOptionsV1: catalog([select('model'), select('picker', { category: 'model' }), select('effort')]),
            sessionConfigOptionOverridesV1: overrides('engine', 'effort'),
            acpConfigOptionOverridesV1: overrides('model', 'picker', 'effort'),
        };
        const config = EmbedConfigV1Schema.parse({ v: 1, ui: { attachments: true }, newChat: null, organization: { folderId: null, tagIds: [] }, style: null });
        const visitor = (changeModel: boolean) => projectComposerOptionsInputV1(metadata, buildEmbedParentGrantV1({
            send: true, approve: false, changeModel, models: null, permissionModes: null, sites: ['https://example.com'], create: null }, config));
        expect(visitor(true)).toEqual(metadata);
        expect(visitor(false)).toEqual({
            sessionConfigOptionsV1: catalog([select('effort')]), acpConfigOptionsV1: catalog([select('effort')]),
            sessionConfigOptionOverridesV1: overrides('effort'), acpConfigOptionOverridesV1: overrides('effort'),
        });
    });
    it('retains the saved model catalog when it includes older runner fields', () => {
        const model = { id: 'local/model', name: 'Local model' };
        const catalog = { v: 1, agentId: 'opencode', updatedAt: 1, currentModelId: model.id, availableModels: [model] };
        expect(projectComposerOptionsInputV1({
            sessionModelsV1: { ...catalog, provider: 'opencode' },
            permissionMode: 'read-only',
        })).toEqual({ sessionModelsV1: catalog, permissionMode: 'read-only' });
    });

    it('retains existing alias inputs without exporting the complete owner view', () => {
        const override = { v: 1, updatedAt: 10, overrides: { thinking: { value: true, updatedAt: 10 } } };
        const owner = projectComposerOptionsInputV1({
            path: '/private', machineId: 'private-machine', connectedServices: { secret: true },
            sessionConfigOptionOverridesV1: override, acpConfigOptionOverridesV1: override,
            modelOverrideV1: { v: 1, updatedAt: 10, modelId: 'chosen' },
        });
        expect(owner).toEqual({ sessionConfigOptionOverridesV1: override, acpConfigOptionOverridesV1: override,
            modelOverrideV1: { v: 1, updatedAt: 10, modelId: 'chosen' } });
        expect(ComposerOptionsInputV1Schema.safeParse({ ...owner, path: '/leak' }).success).toBe(false);
    });
});

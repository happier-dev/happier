import { PersonalSessionModelRefSchema } from '@happier-dev/protocol/providers/selection/v2';
import { describe, expect, it, vi } from 'vitest';
import { AgentSessionConfigurationSnapshotV1Schema } from '@happier-dev/protocol/runtime/agentSessionV1';
import { ProviderBoundModelRefSchema, buildBackendTargetKeyV2, readBackendTargetRefV2 } from '@happier-dev/protocol';

import { buildExecutionRunConfiguration, resolveExecutionRunChildSelection } from './openInputs';
import type { ExecutionRunAppliedParentSelection } from './openInputs';
import { decodeScmDiffSummaryModelOverride, encodeScmDiffSummaryModelOverride } from '@happier-dev/protocol/actions/settings/scmDiffSummarySettings';
import { projectExecutionRunResolvedSelection } from '@happier-dev/protocol/execution/runs/requestedConfiguration';
import { findCatalogEntry } from '@/agent/catalog/registry';
import { projectRetainedExecutionRunState, RetainedExecutionRunRecordSchema } from '../retainedState';
import { resolveExecutionRunResumeBackendOptions } from '../resolveExecutionRunResumeBackendOptions';

const codexTarget = { kind: 'builtInAgent', agentId: 'codex' } as const;
const claudeTarget = { kind: 'builtInAgent', agentId: 'claude' } as const;
const providerSelection = ProviderBoundModelRefSchema.parse({
    agentTargetKey: 'agent:happier.agent.codex/codex',
    providerConnectionId: 'pc_applied',
    modelId: 'applied-model',
});
const appliedParent: ExecutionRunAppliedParentSelection = {
    status: 'applied', backendTarget: codexTarget,
    modelId: 'applied-model', modelSelection: providerSelection,
    connectedServices: {
        v: 2, bindingsByServiceId: {
            'happier.agent.codex/openai-codex': {
                source: 'connected', selection: 'group', groupId: 'parent-pool', profileId: 'rotated-member',
            },
        },
    },
};

it('admits the runner model for an engine without retargeting the engine', () => {
    const runnerAgentTarget = { kind: 'agent' as const,
        identity: { pluginId: 'happier.agent.codex', localId: 'codex' } };
    const input = { backendTarget: { kind: 'builtInAgent' as const, agentId: 'deepsec' },
        runnerAgentTarget, modelSelection: providerSelection, modelId: providerSelection.modelId,
        connectedServices: null, lifecycle: 'independent' as const };
    expect(resolveExecutionRunChildSelection(input)).toMatchObject({ modelSelection: providerSelection });
    expect(buildExecutionRunConfiguration({ ...input, permissionMode: 'read_only', updatedAtMs: 1 }))
        .toMatchObject({ modelSelection: providerSelection, configuration: { model: { value: providerSelection.modelId } } });
    expect(input.backendTarget.agentId).toBe('deepsec');
});

it.each([null, { v: 2 as const, bindingsByServiceId: { 'happier.agent.codex/openai-codex': { source: 'native' as const } } }])(
    'keeps decoded own sign-in out of an applied parent pool (%j)', connectedServices => {
        const selector = decodeScmDiffSummaryModelOverride(encodeScmDiffSummaryModelOverride({
            backendTargetKey: providerSelection.agentTargetKey, modelId: 'gpt-6-luna', connectedServices,
        }));
        const resolved = resolveExecutionRunChildSelection({ backendTarget: codexTarget, lifecycle: 'attached',
            parent: appliedParent, modelId: selector?.modelId, modelSelection: PersonalSessionModelRefSchema.parse(selector?.modelSelection),
            connectedServices: selector?.connectedServices });
        expect(resolved).toMatchObject({ modelId: 'gpt-6-luna', connectedServices });
        expect(projectExecutionRunResolvedSelection({ ...resolved, source: resolved.selectionSource }))
            .toMatchObject({ modelId: 'gpt-6-luna', connectedServices });
        expect(resolved.connectedServices?.bindingsByServiceId['happier.agent.codex/openai-codex']).not.toMatchObject({ source: 'connected', selection: 'group' });
    });

it('delivers a native model keyed by the admitted installed Agent without requiring a global runner catalog', () => {
    const target = { kind: 'backend' as const, backendId: 'acme.snapshot/parent' };
    const selection = ProviderBoundModelRefSchema.parse({
        agentTargetKey: buildBackendTargetKeyV2(readBackendTargetRefV2(target)),
        providerConnectionId: null, modelId: 'parent-applied-model',
    });
    expect(buildExecutionRunConfiguration({ backendTarget: target, modelSelection: selection,
        permissionMode: 'read_only', updatedAtMs: 1 })).toMatchObject({
        modelSelection: selection, configuration: { model: { value: 'parent-applied-model' } },
    });
    expect(() => buildExecutionRunConfiguration({ backendTarget: { ...target, backendId: 'acme.snapshot/parent2' },
        modelSelection: selection, permissionMode: 'read_only', updatedAtMs: 1 })).toThrow();
});

it('resumes an explicitly selected Connected Account route after losing the Run host', () => {
    const modelSelection = {
        source: 'connected_account',
        purpose: { consumer: { pluginId: 'provider.test', localId: 'gateway' }, purpose: 'inference' },
        endpointTemplateId: 'messages', agentTargetKey: 'agent:happier.agent.claude/claude', modelId: 'anthropic/claude-sonnet',
    } as const;
    const resolved = resolveExecutionRunChildSelection({ backendTarget: claudeTarget, lifecycle: 'attached', modelSelection,
        parent: { status: 'unavailable' } });
    const state = projectRetainedExecutionRunState({
        runId: 'run-1', callId: 'call-1', sidechainId: 'sidechain-1', sessionId: 'session-1', depth: 0,
        backendTarget: claudeTarget, backendId: 'claude', intent: 'task', instructions: 'A task',
        permissionMode: 'read_only', retentionPolicy: 'resumable', runClass: 'bounded', ioMode: 'request_response',
        status: 'running', startedAtMs: 1,
        launch: { modelSelection: resolved.modelSelection, modelId: resolved.modelId, selectionSource: resolved.selectionSource },
    });
    const recovered = RetainedExecutionRunRecordSchema.parse(JSON.parse(JSON.stringify({ ownerPid: 1, state })));
    const resumed = resolveExecutionRunResumeBackendOptions({ run: recovered.state });
    expect(resumed).toMatchObject({ modelSelection, modelId: modelSelection.modelId });
    expect(buildExecutionRunConfiguration({ backendTarget: claudeTarget, ...resumed,
        permissionMode: 'read_only', updatedAtMs: 1 })).toMatchObject({ modelSelection });
    expect(projectExecutionRunResolvedSelection({ ...resolved, source: resolved.selectionSource })).toMatchObject({ modelSelection });
});

describe('resolveExecutionRunChildSelection', () => {
    it('inherits a supported Account through the captured child declaration absent from the global catalog', () => {
        const child = resolveExecutionRunChildSelection({
            backendTarget: { kind: 'backend', backendId: 'acme.snapshot/child' },
            agentCatalogEntry: findCatalogEntry('codex'),
            lifecycle: 'attached', modelId: 'child-model',
            parent: { ...appliedParent, modelSelection: { ...providerSelection, providerConnectionId: null } },
        });
        expect(child.connectedServices).toEqual({ v: 2, bindingsByServiceId: {
            'happier.agent.codex/openai-codex': { source: 'connected', selection: 'group', groupId: 'parent-pool' },
        } });
        expect(() => resolveExecutionRunChildSelection({
            backendTarget: { kind: 'backend', backendId: 'acme.snapshot/child' },
            agentCatalogEntry: null,
            lifecycle: 'attached', modelId: 'child-model',
            parent: { ...appliedParent, modelSelection: { ...providerSelection, providerConnectionId: null } },
        })).toThrow(expect.objectContaining({ code: 'execution_run_child_choice_required' }));
    });
    it.each([undefined, 'chosen/custom'] as const)('carries resolved child provenance into the native configuration for %s', modelId => {
        const child = resolveExecutionRunChildSelection({ backendTarget: claudeTarget, lifecycle: 'attached',
            parent: { ...appliedParent, connectedServices: null }, ...(modelId ? { modelId } : {}) });
        const opened = buildExecutionRunConfiguration({ backendTarget: claudeTarget, ...child,
            permissionMode: 'read_only', updatedAtMs: 999 });
        expect(opened.configuration.model).toMatchObject({ value: modelId ?? 'applied-model',
            selectionSource: modelId ? 'explicit' : 'inherited' });
        expect(child.inheritedFromDifferentAgent).toBe(true);
    });

    it('inherits omitted Connected authentication independently of an explicit native model reference', () => {
        const modelSelection = { ...providerSelection, providerConnectionId: null, modelId: 'chosen-model' };
        const resolved = resolveExecutionRunChildSelection({ backendTarget: codexTarget,
            lifecycle: 'attached', modelSelection, parent: appliedParent });
        expect(resolved).toMatchObject({ modelSelection, modelId: 'chosen-model', connectedServices: {
            v: 2, bindingsByServiceId: {
                'happier.agent.codex/openai-codex': { source: 'connected', selection: 'group', groupId: 'parent-pool' },
            },
        } });
        expect(resolved.connectedServices?.bindingsByServiceId['happier.agent.codex/openai-codex']).not.toHaveProperty('profileId');
        expect(() => resolveExecutionRunChildSelection({ backendTarget: claudeTarget, lifecycle: 'attached',
            modelSelection: { ...modelSelection, agentTargetKey: 'agent:happier.agent.claude/claude' }, parent: appliedParent }))
            .toThrow(expect.objectContaining({ code: 'execution_run_child_choice_required' }));
    });

    it('does not infer an attached child route from a chosen model when the parent is unavailable', () => {
        const request = { backendTarget: codexTarget, lifecycle: 'attached', parent: { status: 'unavailable' },
            modelId: 'chosen-model' } as const;
        expect(() => resolveExecutionRunChildSelection(request))
            .toThrow(expect.objectContaining({ code: 'execution_run_parent_selection_unavailable' }));
        expect(resolveExecutionRunChildSelection({ ...request, connectedServices: null })).toMatchObject({
            modelId: 'chosen-model', connectedServices: null, selectionSource: 'explicit',
        });
    });
    it('uses the child Agent Account default only after an explicit choice, without inheriting parent credentials', () => {
        const childDefault = ProviderBoundModelRefSchema.parse({ agentTargetKey: buildBackendTargetKeyV2(readBackendTargetRefV2(claudeTarget)),
            providerConnectionId: 'pc_child_default', modelId: 'default-model' });
        const result = resolveExecutionRunChildSelection({ backendTarget: claudeTarget, lifecycle: 'attached', parent: appliedParent,
            childSelection: 'agentDefault', agentDefaultSelection: childDefault });
        expect(result).toMatchObject({ modelSelection: childDefault, modelId: 'default-model', selectionSource: 'explicit' });
        expect(result.connectedServices).toBeUndefined();
        const nativeDefault = resolveExecutionRunChildSelection({ backendTarget: claudeTarget, lifecycle: 'attached', parent: appliedParent,
            childSelection: 'agentDefault', agentDefaultSelection: null });
        expect(buildExecutionRunConfiguration({ backendTarget: claudeTarget, ...nativeDefault,
            permissionMode: 'read_only', updatedAtMs: 999 }).configuration.model)
            .toEqual({ value: null, updatedAtMs: 0, selectionSource: 'explicit' });
    });
    it('returns actionable default/explicit choices when another Agent cannot inherit native routing', () => {
        try {
            resolveExecutionRunChildSelection({ backendTarget: claudeTarget, lifecycle: 'attached',
                parent: { ...appliedParent, modelSelection: { ...providerSelection, providerConnectionId: null } } });
            expect.fail('Expected choice-required refusal');
        } catch (error) {
            expect(error).toMatchObject({ code: 'execution_run_child_choice_required', details: { childChoice: {
                v: 1, agentTargetKey: buildBackendTargetKeyV2(readBackendTargetRefV2(claudeTarget)), parentRouteCompatibility: 'incompatible',
                options: ['agentDefault', 'explicitModel'],
            } } });
        }
    });
    it('inherits applied route and pool identity, never the selected pool member', () => {
        expect(resolveExecutionRunChildSelection({
            backendTarget: codexTarget, lifecycle: 'attached', parent: appliedParent,
        })).toMatchObject({
            modelId: 'applied-model', modelSelection: providerSelection, selectionSource: 'inherited',
            connectedServices: { v: 2, bindingsByServiceId: {
                'happier.agent.codex/openai-codex': { source: 'connected', selection: 'group', groupId: 'parent-pool' },
            } },
        });
        expect(resolveExecutionRunChildSelection({
            backendTarget: codexTarget, lifecycle: 'attached', parent: appliedParent,
        }).connectedServices?.bindingsByServiceId['happier.agent.codex/openai-codex']).not.toHaveProperty('profileId');
    });

    it('takes the Session’s effort only with the Session’s model on the same Agent', () => {
        const parent = { ...appliedParent, connectedServices: null, reasoningEffort: { optionId: 'reasoning_effort', value: 'low' } };
        const attached = { lifecycle: 'attached' as const, parent };
        expect(resolveExecutionRunChildSelection({ ...attached, backendTarget: codexTarget }))
            .toHaveProperty('reasoningEffort', parent.reasoningEffort);
        expect(resolveExecutionRunChildSelection({ ...attached, backendTarget: codexTarget, connectedServices: null }))
            .toHaveProperty('reasoningEffort', parent.reasoningEffort);
        expect(resolveExecutionRunChildSelection({ ...attached, backendTarget: codexTarget, modelId: 'override-model' }))
            .not.toHaveProperty('reasoningEffort');
        expect(resolveExecutionRunChildSelection({ ...attached, backendTarget: claudeTarget })).not.toHaveProperty('reasoningEffort');
    });

    describe('an attached Run with a native parent', () => {
        const service = 'happier.agent.codex/openai-codex';
        const parentPool = { v: 2 as const, bindingsByServiceId: {
            [service]: { source: 'connected' as const, selection: 'group' as const, groupId: 'parent-pool' },
        } };
        const namedPool = { v: 2 as const, bindingsByServiceId: {
            [service]: { source: 'connected' as const, selection: 'group' as const, groupId: 'work-pool' },
        } };
        const namedAccount = { v: 2 as const, bindingsByServiceId: {
            [service]: { source: 'connected' as const, selection: 'profile' as const, profileId: 'home' },
        } };
        const parent = { ...appliedParent, modelSelection: { ...providerSelection, providerConnectionId: null },
            reasoningEffort: { optionId: 'reasoning_effort', value: 'high' } };

        it.each([
            { label: 'omitted', connectedServices: undefined, expected: parentPool },
            { label: 'one Account', connectedServices: namedAccount, expected: namedAccount },
            { label: 'a different pool', connectedServices: namedPool, expected: namedPool },
            { label: 'the parent’s pool', connectedServices: parentPool, expected: parentPool },
        ])('keeps the same Agent’s model and Thinking when the route is $label', ({ connectedServices, expected }) => {
            expect(resolveExecutionRunChildSelection({
                backendTarget: codexTarget, lifecycle: 'attached', parent, connectedServices,
            })).toMatchObject({
                connectedServices: expected, modelId: 'applied-model', reasoningEffort: parent.reasoningEffort,
            });
        });

        it.each([
            { label: 'another Agent', backendTarget: claudeTarget, parent },
            { label: 'a still-starting parent', backendTarget: codexTarget, parent: { status: 'unavailable' as const } },
        ])('starts the named pool independently of the model on $label', (testCase) => {
            const resolved = resolveExecutionRunChildSelection({
                backendTarget: testCase.backendTarget, lifecycle: 'attached', parent: testCase.parent,
                connectedServices: namedPool,
            });
            expect(resolved.connectedServices).toEqual(namedPool);
            expect(resolved.modelId).toBeUndefined();
            expect(resolved.reasoningEffort).toBeUndefined();
        });
    });

    it('completes a partial explicit model using the applied source', () => {
        expect(resolveExecutionRunChildSelection({
            backendTarget: codexTarget, lifecycle: 'attached', parent: appliedParent, modelId: 'override-model',
        })).toMatchObject({ modelId: 'override-model', modelSelection: { ...providerSelection, modelId: 'override-model' }, selectionSource: 'explicit' });
    });

    it('honors explicit native without reading unavailable parent state', () => {
        expect(resolveExecutionRunChildSelection({
            backendTarget: codexTarget, lifecycle: 'attached', parent: { status: 'unavailable' },
            modelSelection: { ...providerSelection, providerConnectionId: null }, connectedServices: null,
        })).toMatchObject({ modelSelection: { ...providerSelection, providerConnectionId: null }, connectedServices: null, selectionSource: 'explicit' });
    });

    it('preserves explicit Workflow model null as native instead of inheriting the parent source', () => {
        const resolved = resolveExecutionRunChildSelection({
            backendTarget: codexTarget, lifecycle: 'attached', parent: appliedParent, modelSelection: null,
        });
        expect(resolved).toMatchObject({ selectionSource: 'explicit', inheritedFromDifferentAgent: false });
        expect(resolved.modelSelection).toBeUndefined();
        expect(resolved.modelId).toBeUndefined();
        expect(resolved.connectedServices).toBeUndefined();
    });

    it('explicit Workflow model null admits an explicit native model id without parent inheritance', () => {
        expect(resolveExecutionRunChildSelection({
            backendTarget: codexTarget, lifecycle: 'attached', parent: { status: 'unavailable' }, modelSelection: null, modelId: 'native-override',
        })).toMatchObject({ modelId: 'native-override', selectionSource: 'explicit' });
    });

    it('explicit native auth clears an inherited Provider route while retaining same-Agent model', () => {
        const resolved = resolveExecutionRunChildSelection({
            backendTarget: codexTarget, lifecycle: 'attached', parent: appliedParent, connectedServices: null,
        });
        expect(resolved).toMatchObject({ modelId: 'applied-model', connectedServices: null });
        const selection = resolved.modelSelection;
        expect(selection && 'providerConnectionId' in selection ? selection.providerConnectionId : null).toBeNull();
    });

    it.each(['independent', 'retained'] as const)('keeps %s choices independent of live parent edits', (lifecycle) => {
        const resolved = resolveExecutionRunChildSelection({ backendTarget: codexTarget, lifecycle, parent: appliedParent });
        expect(resolved.selectionSource).toBe(lifecycle);
        expect(resolved.modelSelection).toBeUndefined();
        expect(resolved.modelId).toBeUndefined();
        expect(resolved.connectedServices).toBeUndefined();
    });

    it.each(['independent', 'retained'] as const)('preserves actual explicit model inputs in a %s Run', lifecycle => {
        const teamCredentialModel = { kind: 'team_credential_provider_model' as const, resourceId: 'resource', teamId: 'team',
            expectedResourceRevision: 2, agentTargetKey: providerSelection.agentTargetKey, modelId: 'custom/team', deliveryMode: 'brokered' as const };
        for (const choice of [{ modelId: 'custom/native' }, { modelSelection: { ...providerSelection, modelId: 'custom/provider' } },
            { teamCredentialModel }]) {
            const resolved = resolveExecutionRunChildSelection({ backendTarget: codexTarget, lifecycle, ...choice });
            expect(resolved.selectionSource).toBe(lifecycle);
            expect(resolved).toHaveProperty('modelSelectionSource', 'explicit');
            expect(buildExecutionRunConfiguration({ backendTarget: codexTarget, ...resolved, permissionMode: 'read_only', updatedAtMs: 999 })
                .configuration.model).toMatchObject({ selectionSource: 'explicit', value: resolved.modelId });
        }
    });

    it('preserves explicit Account-default requests without inheriting a parent pool', () => {
        const resolved = resolveExecutionRunChildSelection({
            backendTarget: codexTarget, lifecycle: 'attached', parent: appliedParent,
            connectedServicesDefaultServiceIds: ['happier.agent.codex/openai-codex'],
        });
        expect(resolved.connectedServices).toBeUndefined();
        expect(resolved.modelSelection).toBeUndefined();
        expect(resolved.modelId).toBe('applied-model');
    });

    it.each([
        { backendTarget: codexTarget, parent: { status: 'unavailable' } as const, code: 'execution_run_parent_selection_unavailable' },
        { backendTarget: claudeTarget, parent: appliedParent, code: 'execution_run_child_choice_required' },
    ])('requires an applied or explicit model for Account-default auth ($code)', ({ backendTarget, parent, code }) => {
        expect(() => resolveExecutionRunChildSelection({
            backendTarget, lifecycle: 'attached', parent,
            connectedServicesDefaultServiceIds: ['happier.agent.codex/openai-codex'],
        })).toThrow(expect.objectContaining({ code }));
    });

    it('permits a complete explicit model and Account-default auth without a parent', () => {
        expect(resolveExecutionRunChildSelection({
            backendTarget: codexTarget, lifecycle: 'attached', modelId: 'native-model',
            connectedServicesDefaultServiceIds: ['happier.agent.codex/openai-codex'],
        })).toMatchObject({ modelId: 'native-model', selectionSource: 'explicit' });
    });

    it('refuses unavailable applied state instead of choosing defaults', () => {
        expect(() => resolveExecutionRunChildSelection({ backendTarget: codexTarget, lifecycle: 'attached', parent: { status: 'unavailable' } }))
            .toThrow(expect.objectContaining({ code: 'execution_run_parent_selection_unavailable' }));
    });

    it('requires a child choice when the applied read proves direct custody', () => {
        const parent = { status: 'unavailable', reason: 'direct_custody' } as const;
        expect(() => resolveExecutionRunChildSelection({
            backendTarget: codexTarget, lifecycle: 'attached', parent,
        }))
            .toThrow(expect.objectContaining({ code: 'execution_run_child_choice_required', details: {
                childChoice: expect.objectContaining({ parentRouteCompatibility: 'incompatible' }),
            } }));
        expect(() => resolveExecutionRunChildSelection({
            backendTarget: codexTarget, lifecycle: 'attached', parent, connectedServices: null,
        })).toThrow(expect.objectContaining({ code: 'execution_run_parent_selection_unavailable' }));
    });

    it('refuses an omitted model when only native auth is explicit and applied model is unavailable', () => {
        expect(() => resolveExecutionRunChildSelection({
            backendTarget: codexTarget, lifecycle: 'attached', parent: { status: 'unavailable' }, connectedServices: null,
        })).toThrow(expect.objectContaining({ code: 'execution_run_parent_selection_unavailable' }));
    });

    it('does not choose another Agent native default when only its auth route is explicit', () => {
        expect(() => resolveExecutionRunChildSelection({
            backendTarget: claudeTarget, lifecycle: 'attached', parent: appliedParent, connectedServices: null,
        })).toThrow(expect.objectContaining({ code: 'execution_run_child_choice_required' }));
    });

    it('rematches an inherited Provider model for canonical admission on another Agent', () => {
        expect(resolveExecutionRunChildSelection({ backendTarget: claudeTarget, lifecycle: 'attached', parent: { ...appliedParent, connectedServices: null } }))
            .toMatchObject({ modelSelection: { ...providerSelection, agentTargetKey: 'agent:happier.agent.claude/claude' }, inheritedFromDifferentAgent: true });
    });

    it('requires an explicit choice rather than reinterpret native model and pool across Agents', () => {
        expect(() => resolveExecutionRunChildSelection({
            backendTarget: claudeTarget, lifecycle: 'attached', parent: { ...appliedParent, modelSelection: { ...providerSelection, providerConnectionId: null } },
        })).toThrow(expect.objectContaining({ code: 'execution_run_child_choice_required' }));
    });

    it('inherits native sign-in model without resolving a different Account pool', () => {
        expect(resolveExecutionRunChildSelection({
            backendTarget: codexTarget, lifecycle: 'attached', parent: {
                ...appliedParent, modelSelection: { ...providerSelection, providerConnectionId: null }, connectedServices: null,
            },
        })).toMatchObject({ modelSelection: { ...providerSelection, providerConnectionId: null }, connectedServices: null });
    });

    it.each(['brokered', 'direct'] as const)('keeps Team %s inheritance under current child custody admission', (deliveryMode) => {
        const parent: ExecutionRunAppliedParentSelection = {
            status: 'applied', backendTarget: codexTarget, modelId: 'team-model', connectedServices: null,
            teamCredentialModel: { kind: 'team_credential_provider_model', resourceId: 'resource', teamId: 'team',
                expectedResourceRevision: 2, agentTargetKey: providerSelection.agentTargetKey, modelId: 'team-model', deliveryMode },
        };
        expect(resolveExecutionRunChildSelection({ backendTarget: codexTarget, lifecycle: 'attached', parent }))
            .toMatchObject({ selectionSource: 'inherited', teamCredentialModel: parent.status === 'applied' ? parent.teamCredentialModel : undefined });
        if (deliveryMode === 'direct') {
            expect(() => resolveExecutionRunChildSelection({ backendTarget: codexTarget, lifecycle: 'attached', parent, modelId: 'another-model' }))
                .toThrow(expect.objectContaining({ code: 'execution_run_child_choice_required' }));
            expect(() => resolveExecutionRunChildSelection({ backendTarget: claudeTarget, lifecycle: 'attached', parent }))
                .toThrow(expect.objectContaining({ code: 'execution_run_child_choice_required' }));
        }
    });

    it('keeps the brokered Team route for a same-Agent model override and projects out its Connected Service binding', () => {
        const teamCredentialModel = { kind: 'team_credential_provider_model' as const, resourceId: 'resource', teamId: 'team',
            expectedResourceRevision: 2, agentTargetKey: providerSelection.agentTargetKey, modelId: 'team-model', deliveryMode: 'brokered' as const };
        const supported = { source: 'connected', selection: 'group', groupId: 'parent-pool' } as const;
        const otherResource = { source: 'team_resource', resourceId: 'other-resource', deliveryMode: 'brokered' } as const;
        const input = {
            backendTarget: codexTarget, lifecycle: 'attached', agentCatalogEntry: findCatalogEntry('codex'),
            modelId: 'other-model',
            parent: { status: 'applied', backendTarget: codexTarget, modelId: 'team-model', teamCredentialModel,
                connectedServices: { v: 2, bindingsByServiceId: {
                    'happier.agent.muse/muse-account': { ...otherResource, resourceId: teamCredentialModel.resourceId },
                    'happier.agent.codex/openai-codex': supported,
                    'acme.provider/other': otherResource,
                } } },
        } as const;
        const child = resolveExecutionRunChildSelection(input);
        expect(child.modelId).toBe('other-model');
        expect(child.teamCredentialModel).toEqual({ ...teamCredentialModel, modelId: 'other-model' });
        expect(child.connectedServices?.bindingsByServiceId).toEqual({
            'happier.agent.codex/openai-codex': supported,
            'acme.provider/other': otherResource,
        });
    });

    it('rejects conflicting explicit target/model before inheritance', () => {
        expect(() => resolveExecutionRunChildSelection({ backendTarget: codexTarget, lifecycle: 'attached', modelSelection: providerSelection, modelId: 'different' }))
            .toThrow('does not match modelId');
    });

    it('rejects explicit native reset alongside an explicit Team model source', () => {
        expect(() => resolveExecutionRunChildSelection({
            backendTarget: codexTarget, lifecycle: 'attached', modelSelection: null,
            teamCredentialModel: { kind: 'team_credential_provider_model', resourceId: 'resource', teamId: 'team',
                expectedResourceRevision: 2, agentTargetKey: providerSelection.agentTargetKey, modelId: 'team-model', deliveryMode: 'brokered' },
        })).toThrow('conflicting Provider and Team model selections');
    });
});

describe('buildExecutionRunConfiguration', () => {
    it('parses the native opening configuration once with the complete Run restrictions', () => {
        const parse = vi.spyOn(AgentSessionConfigurationSnapshotV1Schema, 'parse');
        try {
            expect(buildExecutionRunConfiguration({
                backendTarget: claudeTarget, permissionMode: 'read-only',
                allowedTools: ['mcp__wilson-brief__*'], unlistedTools: 'deny',
                workspaceWrites: 'deny', nativeSandbox: 'off', updatedAtMs: 1,
            }).configuration).toMatchObject({
                allowedTools: ['mcp__wilson-brief__*'], unlistedTools: 'deny',
                workspaceWrites: 'deny', nativeSandbox: 'off', permissionIntent: { value: 'read-only' },
            });
            expect(parse).toHaveBeenCalledTimes(1);
        } finally {
            parse.mockRestore();
        }
    });

    it('keeps hands-off independent of the delegation permission ceiling', () => {
        expect(buildExecutionRunConfiguration({
            backendTarget: { kind: 'builtInAgent', agentId: 'codex' }, permissionMode: 'yolo',
            workspaceWrites: 'deny', updatedAtMs: 1,
        }).configuration).toMatchObject({ workspaceWrites: 'deny', permissionIntent: { value: 'yolo' } });
    });

    it('builds a bounded configuration snapshot for the canonical qualified Provider selection', () => {
        const agentTargetKey = buildBackendTargetKeyV2({
            kind: 'agent',
            identity: { pluginId: 'happier.agent.opencode', localId: 'opencode' },
        });
        expect(buildExecutionRunConfiguration({
            backendTarget: { kind: 'builtInAgent', agentId: 'opencode' },
            modelId: 'gpt-5.1-codex',
            modelSelection: ProviderBoundModelRefSchema.parse({
                agentTargetKey,
                providerConnectionId: 'pc_openai',
                modelId: 'gpt-5.1-codex',
            }),
            sessionConfigOptionOverrides: {
                v: 1,
                updatedAt: 7,
                overrides: {
                    reasoning_effort: { value: 'high', updatedAt: 7 },
                },
            },
            acpSessionModeId: 'plan',
            permissionMode: 'read_only',
            updatedAtMs: 11,
        })).toEqual({
            modelSelection: {
                agentTargetKey,
                providerConnectionId: 'pc_openai',
                modelId: 'gpt-5.1-codex',
            },
            configuration: {
                mode: { value: 'plan', updatedAtMs: 11 },
                model: { value: 'gpt-5.1-codex', updatedAtMs: 11, selectionSource: 'inherited' },
                permissionIntent: { value: 'read-only', updatedAtMs: 11 },
                options: {
                    reasoning_effort: { value: 'high', updatedAtMs: 7 },
                },
            },
        });
    });

    it.each([
        {
            label: 'Agent target',
            modelSelection: ProviderBoundModelRefSchema.parse({
                agentTargetKey: 'agent:happier.agent.claude/claude',
                providerConnectionId: 'pc_openai',
                modelId: 'gpt-5.1-codex',
            }),
            modelId: 'gpt-5.1-codex',
            message: 'does not target its backend',
        },
        {
            label: 'model',
            modelSelection: ProviderBoundModelRefSchema.parse({
                agentTargetKey: 'agent:happier.agent.codex/codex',
                providerConnectionId: 'pc_openai',
                modelId: 'gpt-5.1-codex',
            }),
            modelId: 'different-model',
            message: 'does not match modelId',
        },
    ])('rejects a split-brain $label before Provider authorization', ({
        modelSelection,
        modelId,
        message,
    }) => {
        expect(() => buildExecutionRunConfiguration({
            backendTarget: { kind: 'builtInAgent', agentId: 'codex' },
            modelSelection,
            modelId,
            permissionMode: 'default',
            updatedAtMs: 1,
        })).toThrow(message);
    });
});

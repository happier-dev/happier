import { describe, expect, it } from 'vitest';
import { SessionModelSelectionV1Schema } from '@happier-dev/protocol/providers/selection/v1';

import {
    RememberedEngineSelectionsByScopeV1Schema,
    readRememberedEngineSelection,
    upsertRememberedEngineSelection,
} from './rememberedEngineSelections';

const codexTarget = { kind: 'backend', backendId: 'codex', sourceKind: 'built_in' } as const;
const ohMyPiTarget = { kind: 'backend', backendId: 'ohMyPi', sourceKind: 'built_in' } as const;

describe('remembered engine selections', () => {
    it('normalizes the provenance-pinned remote-dev predecessor vector that omitted v', () => {
        // Provenance: ../remote-dev @ 8abe1fb5dcd4c066047df033d80769167555a90e,
        // apps/ui/sources/components/sessions/new/hooks/useNewSessionScreenModel.draftPersistence.test.tsx.
        // That released-predecessor shape had no `v` field and used the old
        // built-in Agent target key.
        const predecessor = {
            'default:agent:claude': {
                modelId: null,
                acpSessionModeId: 'plan',
                sessionConfigOptionOverrides: null,
                updatedAt: 1,
            },
        };

        expect(RememberedEngineSelectionsByScopeV1Schema.parse(predecessor)).toEqual({
            'default:agent:happier.agent.claude/claude': {
                v: 1,
                modelSelection: null,
                acpSessionModeId: 'plan',
                sessionConfigOptionOverrides: null,
                updatedAt: 1,
            },
        });
        expect(predecessor).toEqual({
            'default:agent:claude': {
                modelId: null,
                acpSessionModeId: 'plan',
                sessionConfigOptionOverrides: null,
                updatedAt: 1,
            },
        });
    });

    it('reads known remembered selection fields while dropping additive stored fields recursively', () => {
        const raw = {
            'server-a:agent:happier.agent.codex/codex': {
                v: 1,
                modelSelection: {
                    v: 1,
                    updatedAt: 42,
                    ref: {
                        agentTargetKey: 'agent:happier.agent.codex/codex',
                        providerConnectionId: null,
                        modelId: 'gpt-5.5',
                        futureReferenceField: true,
                    },
                    futureModelField: true,
                },
                updatedAt: 42,
                futureWriterField: true,
            },
        };

        expect(RememberedEngineSelectionsByScopeV1Schema.parse(raw)).toEqual({
            'server-a:agent:happier.agent.codex/codex': {
                v: 1,
                modelSelection: {
                    v: 1,
                    updatedAt: 42,
                    ref: {
                        agentTargetKey: 'agent:happier.agent.codex/codex',
                        providerConnectionId: null,
                        modelId: 'gpt-5.5',
                    },
                },
                updatedAt: 42,
            },
        });
        expect(raw['server-a:agent:happier.agent.codex/codex']).toHaveProperty('futureWriterField', true);
    });

    it('normalizes a legacy bare model to a native structured selection using the scoped target', () => {
        const parsed = RememberedEngineSelectionsByScopeV1Schema.parse({
            'server-a:agent:happier.agent.codex/codex': {
                v: 1,
                modelId: 'gpt-5.5',
                acpSessionModeId: null,
                sessionConfigOptionOverrides: null,
                updatedAt: 42,
            },
        });

        expect(parsed['server-a:agent:happier.agent.codex/codex']).toEqual({
            v: 1,
            modelSelection: {
                v: 1,
                updatedAt: 42,
                ref: {
                    agentTargetKey: 'agent:happier.agent.codex/codex',
                    providerConnectionId: null,
                    modelId: 'gpt-5.5',
                },
            },
            acpSessionModeId: null,
            sessionConfigOptionOverrides: null,
            updatedAt: 42,
        });
    });

    it('normalizes the legacy default sentinel to automatic rather than a literal model id', () => {
        const parsed = RememberedEngineSelectionsByScopeV1Schema.parse({
            'server-a:agent:happier.agent.codex/codex': { v: 1, modelId: 'default', updatedAt: 42 },
        });

        expect(parsed['server-a:agent:happier.agent.codex/codex']?.modelSelection).toBeNull();
    });

    it('recovers Gemini Automatic from a released last-used choice without losing other preferences', () => {
        const parsed = RememberedEngineSelectionsByScopeV1Schema.parse({
            'server-a:agent:gemini': { modelId: 'auto', acpSessionModeId: 'plan', sessionConfigOptionOverrides: null, updatedAt: 42 },
        });

        expect(parsed['server-a:agent:happier.agent.gemini/gemini'])
            .toMatchObject({ modelSelection: null, acpSessionModeId: 'plan', updatedAt: 42 });
    });

    it('writes an explicit model as a target-bound selection and automatic as null', () => {
        const explicit = upsertRememberedEngineSelection({
            selectionsByScope: {},
            serverId: 'server-a',
            backendTarget: codexTarget,
            selection: {
                modelSelection: {
                    v: 1,
                    updatedAt: 50,
                    ref: {
                        agentTargetKey: 'agent:happier.agent.codex/codex',
                        providerConnectionId: null,
                        modelId: 'gpt-5.5',
                    },
                },
            },
            updatedAt: 50,
        });
        expect(readRememberedEngineSelection({
            enabled: true,
            selectionsByScope: explicit,
            serverId: 'server-a',
            backendTarget: codexTarget,
        })?.modelSelection?.ref).toEqual({
            agentTargetKey: 'agent:happier.agent.codex/codex',
            providerConnectionId: null,
            modelId: 'gpt-5.5',
        });

        const automatic = upsertRememberedEngineSelection({
            selectionsByScope: explicit,
            serverId: 'server-a',
            backendTarget: codexTarget,
            selection: { modelSelection: null },
            updatedAt: 51,
        });
        expect(readRememberedEngineSelection({
            enabled: true,
            selectionsByScope: automatic,
            serverId: 'server-a',
            backendTarget: codexTarget,
        })?.modelSelection).toBeNull();
    });

    it.each([null, 'default'] as const)('round-trips native mode %s independently of automatic model selection', (acpSessionModeId) => {
        const written = upsertRememberedEngineSelection({
            selectionsByScope: {},
            serverId: 'server-a',
            backendTarget: codexTarget,
            selection: { modelSelection: null, acpSessionModeId },
            updatedAt: 52,
        });
        const restored = readRememberedEngineSelection({
            enabled: true,
            selectionsByScope: RememberedEngineSelectionsByScopeV1Schema.parse(written),
            serverId: 'server-a',
            backendTarget: codexTarget,
        });
        expect(restored?.acpSessionModeId).toBe(acpSessionModeId);
        expect(restored?.modelSelection).toBeNull();
    });

    it('remembers the full qualified Team model without converting it to a native selection', () => {
        const modelSelection = { v: 2 as const, updatedAt: 50, ref: { source: 'team_resource' as const,
            teamId: 'team-a', resourceId: 'resource-a', expectedResourceRevision: 7, deliveryMode: 'brokered' as const,
            agentTargetKey: 'agent:happier.agent.codex/codex', modelId: 'same' } };
        const written = upsertRememberedEngineSelection({ selectionsByScope: {}, serverId: 'server-a',
            backendTarget: codexTarget, selection: { modelSelection }, updatedAt: 50 });
        expect(readRememberedEngineSelection({ enabled: true, selectionsByScope: written, serverId: 'server-a',
            backendTarget: codexTarget })?.modelSelection).toEqual(modelSelection);
    });

    it('preserves provider connection identity and refuses a different target', () => {
        const modelSelection = SessionModelSelectionV1Schema.parse({
            v: 1,
            updatedAt: 50,
            ref: {
                agentTargetKey: 'agent:happier.agent.codex/codex',
                providerConnectionId: 'pc_01J00000000000000000000000',
                modelId: 'openai/gpt-5.5',
            },
        });
        const explicit = upsertRememberedEngineSelection({
            selectionsByScope: {},
            serverId: 'server-a',
            backendTarget: codexTarget,
            selection: { modelSelection },
            updatedAt: 50,
        });

        expect(readRememberedEngineSelection({
            enabled: true,
            selectionsByScope: explicit,
            serverId: 'server-a',
            backendTarget: codexTarget,
        })?.modelSelection).toEqual(modelSelection);

        expect(() => upsertRememberedEngineSelection({
            selectionsByScope: {},
            serverId: 'server-a',
            backendTarget: codexTarget,
            selection: {
                modelSelection: SessionModelSelectionV1Schema.parse({
                    ...modelSelection,
                    ref: { ...modelSelection.ref, agentTargetKey: 'agent:happier.agent.claude/claude' },
                }),
            },
            updatedAt: 50,
        })).toThrow(/target mismatch/i);
    });

  it('drops a legacy entry when its scope cannot prove the agent target', () => {
        const parsed = RememberedEngineSelectionsByScopeV1Schema.parse({
            'server-a:not-a-target': { v: 1, modelId: 'gpt-5.5', updatedAt: 42 },
        });
    expect(parsed).toEqual({});
  });

  it('migrates Oh My Pi selection and cache keys to the qualified Agent identity', () => {
    const parsed = RememberedEngineSelectionsByScopeV1Schema.parse({
      'server-a:backend:ohMyPi': {
        v: 1,
        modelId: 'anthropic/claude-sonnet-4-6',
        updatedAt: 42,
      },
    });

    expect(parsed).toEqual({
      'server-a:agent:happier.agent.ohmypi/ohmypi': {
        v: 1,
        modelSelection: {
          v: 1,
          updatedAt: 42,
          ref: {
            agentTargetKey: 'agent:happier.agent.ohmypi/ohmypi',
            providerConnectionId: null,
            modelId: 'anthropic/claude-sonnet-4-6',
          },
        },
        updatedAt: 42,
      },
    });

    const written = upsertRememberedEngineSelection({
      selectionsByScope: {},
      serverId: 'server-a',
      backendTarget: ohMyPiTarget,
      selection: {
        modelSelection: {
          v: 1,
          updatedAt: 43,
          ref: {
            agentTargetKey: 'agent:happier.agent.ohmypi/ohmypi',
            providerConnectionId: null,
            modelId: 'openai/gpt-5.5',
          },
        },
      },
      updatedAt: 43,
    });
    expect(Object.keys(written)).toEqual([
      'server-a:agent:happier.agent.ohmypi/ohmypi',
    ]);
    expect(JSON.stringify(written)).not.toContain('ohMyPi');
  });

  it('imports the predecessor Oh My Pi Agent cache key into the qualified identity', () => {
    expect(RememberedEngineSelectionsByScopeV1Schema.parse({
      'server-a:agent:ohMyPi': {
        v: 1,
        modelId: 'anthropic/claude-sonnet-4-6',
        updatedAt: 42,
      },
    })).toEqual({
      'server-a:agent:happier.agent.ohmypi/ohmypi': {
        v: 1,
        modelSelection: {
          v: 1,
          updatedAt: 42,
          ref: {
            agentTargetKey: 'agent:happier.agent.ohmypi/ohmypi',
            providerConnectionId: null,
            modelId: 'anthropic/claude-sonnet-4-6',
          },
        },
        updatedAt: 42,
      },
    });
  });
});

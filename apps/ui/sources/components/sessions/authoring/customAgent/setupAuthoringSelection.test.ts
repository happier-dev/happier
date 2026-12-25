import { describe, expect, it } from 'vitest';
import { roleEngineToSessionSelectionV1 } from '@happier-dev/protocol/prompts/roles/roleArtifactV1';

import { applySetupAuthoringSelection, EMPTY_SESSION_SETUP, readSetupAuthoringSelection, readSetupEngine } from './setupAuthoringSelection';

const codex = { agentTargetKey: 'agent:happier.agent.codex/codex', modelId: 'gpt-5', effort: 'high' } as const;
const claude = { agentTargetKey: 'agent:happier.agent.claude/claude' } as const;
const withCodex = () => applySetupAuthoringSelection(EMPTY_SESSION_SETUP, roleEngineToSessionSelectionV1(codex), 5);

describe('Setup authoring selection', () => {
    it('keeps a Role engine whole, effort included, when it seeds a Custom agent', () => {
        expect(readSetupEngine(withCodex())).toEqual(codex);
        const reopened = applySetupAuthoringSelection(withCodex(), readSetupAuthoringSelection(withCodex()), 9);
        expect(readSetupEngine(reopened)).toEqual(codex);
    });

    it('keeps the chosen permission when the Agent changes, and leaves accounts and effort behind', () => {
        const codexSetup = {
            ...applySetupAuthoringSelection(withCodex(), { permissionMode: 'read-only' }, 6),
            connectedAccounts: null, placement: 'automatic' as const,
        };
        expect(readSetupAuthoringSelection(codexSetup).permissionMode).toBe('read-only');
        const claudeSetup = applySetupAuthoringSelection(codexSetup, {
            agentTarget: roleEngineToSessionSelectionV1(claude).agentTarget, modelSelection: null, acpSessionModeId: undefined, sessionConfigOptionOverrides: undefined,
        }, 7);
        expect(claudeSetup).toEqual({
            preferredAgentTargetKey: claude.agentTargetKey, placement: 'automatic',
            defaultPermissionModeByTargetKey: { [claude.agentTargetKey]: 'read-only' }, defaultPersistenceModeByTargetKey: {},
        });
    });

    it('stores no configuration when nothing in it is set, so the row still inherits its parent\'s', () => {
        expect(applySetupAuthoringSelection(EMPTY_SESSION_SETUP, roleEngineToSessionSelectionV1(claude), 5)).not.toHaveProperty('configuration');
        expect(applySetupAuthoringSelection(withCodex(), { agentTarget: undefined }, 6)).toEqual(EMPTY_SESSION_SETUP);
    });
});

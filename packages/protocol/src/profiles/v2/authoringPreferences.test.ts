import { describe, expect, it } from 'vitest';

import { projectLaunchProfileAuthoringPreferencesV1, type LaunchProfileEditorSetupV1 } from './authoringPreferences.js';
import { SessionSetupBodyV1Schema } from '../../sessions/creation/sessionSetupBodyV1.js';

describe('Save as a Session preset', () => {
    it('prefills a deliberate No folder selection without a Machine selected', () => {
        expect(projectLaunchProfileAuthoringPreferencesV1({
            executionTarget: null,
            directoryIntent: { kind: 'managed' },
            editor: { authoredSetup: {}, authoredPlacement: true },
        })).toMatchObject({
            status: 'supported',
            editor: { changed: true, setup: { placement: { kind: 'managed' } } },
        });
    });

    it('attributes only a changed folder to the New session draft', () => {
        const originalMachine = { serverId: 'home', machineId: 'original' };
        const target = { serverId: 'home', machineId: 'chosen' };
        const baseline = { placement: { fixed: originalMachine, directory: '/original' } };
        const project = (path: string, authoredPlacement: boolean) => projectLaunchProfileAuthoringPreferencesV1({
            executionTarget: { kind: 'machine', target },
            directoryIntent: { kind: 'path', path },
            editor: { baseline, authoredSetup: {}, authoredPlacement },
        });

        expect(project('/chosen', true)).toMatchObject({
            status: 'supported',
            editor: { folderChanged: true, setup: { placement: { fixed: target, directory: '/chosen' } } },
        });
        expect(project('/original', true)).toMatchObject({ status: 'supported', editor: { folderChanged: false } });
        expect(project('/preview', false)).toMatchObject({
            status: 'supported', editor: { folderChanged: false, setup: { placement: baseline.placement } },
        });
    });

    it('opens a saveable Preset draft after an Agent change without carrying the old Agent’s model', () => {
        const originalAgent = 'agent:happier.agent.codex/codex';
        const newAgent = 'agent:happier.agent.claude/claude';
        const baseline = {
            preferredAgentTargetKey: originalAgent,
            preferredModelSelection: {
                v: 1,
                ref: { agentTargetKey: originalAgent, modelId: 'original-model', providerConnectionId: null },
                updatedAt: 1,
            },
        } satisfies LaunchProfileEditorSetupV1;
        const result = projectLaunchProfileAuthoringPreferencesV1({ editor: {
            baseline,
            authoredSetup: { preferredAgentTargetKey: newAgent },
        } });
        if (result.status !== 'supported' || !result.editor) throw new Error('Expected a Preset draft');
        expect(SessionSetupBodyV1Schema.parse(result.editor.setup)).toMatchObject({
            preferredAgentTargetKey: newAgent,
            preferredModelSelection: undefined,
        });
        expect(result.editor.changed).toBe(true);
    });

    it('retains authored mode and options without saving an existing provider Session address', () => {
        const configuration = {
            mode: { value: 'code', updatedAtMs: 1 },
            model: { value: null, updatedAtMs: 1 },
            permissionIntent: { value: null, updatedAtMs: 1 },
            options: { reasoning_effort: { value: 'high', updatedAtMs: 1 } },
        };
        const result = projectLaunchProfileAuthoringPreferencesV1({ editor: {
            authoredSetup: { configuration: { ...configuration,
                providerSessionResume: { kind: 'provider_session.v1', providerSessionId: 'original-remote-session' },
            } },
        } });
        if (result.status !== 'supported' || !result.editor) throw new Error('Expected a Preset draft');
        expect(SessionSetupBodyV1Schema.parse(result.editor.setup).configuration).toEqual(configuration);
    });

    it('attaches only deliberate changes, preserving explicit clears and inherited setup', () => {
        const baseline = {
            approvalProfileId: 'approved-profile',
            defaultPermissionModeByTargetKey: {},
            defaultPersistenceModeByTargetKey: {},
            placement: { fixed: { serverId: 'home', machineId: 'workstation' }, directory: '/repo' },
        };
        const selection = {
            approvalProfileId: null,
            preferredModelSelection: null,
        };
        expect(projectLaunchProfileAuthoringPreferencesV1({ editor: {
            baseline, authoredSetup: selection,
        } })).toMatchObject({
            status: 'supported',
            editor: { changed: true, setup: { ...baseline, ...selection } },
        });
        expect(projectLaunchProfileAuthoringPreferencesV1({
            executionTarget: { kind: 'machine', target: { serverId: 'home', machineId: 'preview' } },
            directoryIntent: { kind: 'path', path: '/default-preview-directory' },
            editor: { baseline, authoredSetup: { approvalProfileId: 'approved-profile' } },
        })).toMatchObject({ status: 'supported', editor: { changed: false, setup: baseline } });
    });
});

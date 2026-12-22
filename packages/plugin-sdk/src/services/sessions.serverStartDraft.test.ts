import { describe, expect, expectTypeOf, it } from 'vitest';

import type { SessionServerStartSpawnDraftV1 as ProtocolServerStartDraft } from '@happier-dev/protocol/sessions/creation/sessionSpawnNewInputV2';
import type { PluginActionInputById } from '../actions/actionTypeMap.generated.js';
import {
    projectSessionSpawnNewActionInputV2,
    SessionServerStartSpawnDraftV1Schema,
    type SessionServerStartSpawnDraftV1,
} from './sessions.js';

describe('SDK server-start author draft', () => {
    it('agrees with the canonical draft and refuses caller-owned birth facts', () => {
        expectTypeOf<SessionServerStartSpawnDraftV1>().toEqualTypeOf<ProtocolServerStartDraft>();
        const draft = {
            executionTarget: { serverId: 'server-1', machineId: 'machine-1' },
            directory: { kind: 'path', path: '/workspace' },
            agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.claude', localId: 'claude' } },
            organizationPlacement: { folderId: 'intake', tagIds: ['mail'] },
        } as const satisfies SessionServerStartSpawnDraftV1;
        expect(SessionServerStartSpawnDraftV1Schema.parse(draft)).toEqual(draft);
        expect(SessionServerStartSpawnDraftV1Schema.safeParse({
            ...draft, organizationPlacement: { sectionId: 'intake', tagIds: ['mail'] },
        }).success).toBe(false);
        for (const excluded of [
            { creationKey: 'author-key' },
            { initialInput: { text: 'hello' } },
            { environmentVariables: { SECRET: 'value' } },
            { attestedContext: { externalPrincipalId: 'forged', sourceMessageId: '<forged>' } },
        ]) {
            expect(SessionServerStartSpawnDraftV1Schema.safeParse({ ...draft, ...excluded }).success).toBe(false);
        }
    });

    it('projects initialTriggers with inline code and finish workflow blocks into session.spawn_new action input', () => {
        const draft: SessionServerStartSpawnDraftV1 = {
            executionTarget: { serverId: 'server-1', machineId: 'machine-1' },
            directory: { kind: 'path', path: '/workspace' },
            agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.claude', localId: 'claude' } },
            organizationPlacement: { folderId: 'intake', tagIds: ['mail'] },
            initialTriggers: [
                {
                    target: {
                        kind: 'inline',
                        definition: {
                            version: 1,
                            inputs: [],
                            defaults: {},
                            observationFingerprint: { kind: 'literal', value: 'obs-v1' },
                            blocks: [
                                {
                                    kind: 'code',
                                    id: 'check',
                                    code: 'return { actionable: false };',
                                    input: [],
                                },
                                {
                                    kind: 'finish',
                                    id: 'quiet_abstain',
                                    outcome: 'abstain',
                                },
                                {
                                    kind: 'finish',
                                    id: 'quiet_no_work',
                                    outcome: 'no_work',
                                },
                            ],
                        },
                    },
                    trigger: {
                        kind: 'schedule',
                        enabled: true,
                        schedule: {
                            kind: 'interval',
                            everyMs: 60_000,
                            scheduleExpr: null,
                            timezone: 'UTC',
                        },
                    },
                },
            ],
        };

        const parsed = SessionServerStartSpawnDraftV1Schema.parse(draft);
        const projected = projectSessionSpawnNewActionInputV2(parsed);
        expectTypeOf(projected).toMatchTypeOf<PluginActionInputById['session.spawn_new']>();
        expect(projected).toHaveProperty('organizationPlacement', { sectionId: 'intake', tagIds: ['mail'] });
        expect(projected).toHaveProperty('initialTriggers', parsed.initialTriggers);
    });
});

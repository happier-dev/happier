import { describe, expect, it } from 'vitest';

import { internalTaskLocalRefV1, INTERNAL_TASK_SOURCE_V1 } from '../tasks/entryRefV1.js';
import { projectAdmittedEventWorkflowSubjectV1, projectTriageEntryAutomationSubjectV1 } from './automationSubjectV1.js';

const serverId = 'home';
const pluginId = 'happier.scm.github';
const entry = { source: { pluginId, localId: 'github-forge' }, kindId: 'pull-request', collisionScope: 'github:42', entryId: '17' };

describe('admitted Event Workflow subject', () => {
    it('matches the same fully qualified PR across both Run birth paths and distinguishes repositories', () => {
        const project = (entryRef: typeof entry) => projectAdmittedEventWorkflowSubjectV1({
            serverId, pluginId, payload: { reviewTarget: { entryRef } }, subjects: [],
        });
        expect(project(entry)).toEqual(projectTriageEntryAutomationSubjectV1(serverId, entry));
        expect(project({ ...entry, collisionScope: 'github:92' })).not.toEqual(project(entry));
    });

    it('does not turn a bare PR number or another plugin reference into the published entry', () => {
        const project = (payload: unknown) => projectAdmittedEventWorkflowSubjectV1({ serverId, pluginId, payload, subjects: [] });
        expect(project({ reviewTarget: { repositoryId: '42', number: 17 } })).toBeUndefined();
        expect(project({ reviewTarget: { entryRef: { ...entry, source: { ...entry.source, pluginId: 'other.forge' } } } })).toBeUndefined();
    });

    it('uses the owner-qualified identity from the admitted Internal Task declaration', () => {
        const taskPluginId = INTERNAL_TASK_SOURCE_V1.pluginId;
        expect(projectAdmittedEventWorkflowSubjectV1({ serverId, pluginId: taskPluginId, payload: {}, subjects: [{
            role: 'operand', subject: { kind: 'plugin', serverId, pluginId: taskPluginId, subjectKindId: 'task',
                identity: { ownerAccountId: 'owner', taskId: 'task-1' } },
        }] })).toEqual(projectTriageEntryAutomationSubjectV1(serverId, {
            source: INTERNAL_TASK_SOURCE_V1, ...internalTaskLocalRefV1('task-1', 'owner'),
        }));
    });
});

import { describe, expect, it } from 'vitest';

import { createStoredReadSchema } from '../../json/storedReadSchema.js';
import { WorkflowStepSelectionV1Schema } from '../../workflows/workflowV1.js';
import { readSessionCreationCorrespondence, SessionCreationCorrespondenceV1ReadSchema } from '../creation/sessionCreationCorrespondenceV1.js';
import { deriveSessionCreationTagV1 } from '../creation/sessionCreationIdentityV1.js';
import { openSessionOwnerMetadataEnvelopeV1 } from './sessionMetadataEnvelopesV1.js';
import { createSessionOwnerMetadataV1 } from './sessionMetadataSchemasV1.js';

// Retained development data and released 0.2 Sessions store the Preset under profileId.
const sessionCreationTag = deriveSessionCreationTagV1({ callerCreationNamespace: 'user', creationKey: 'retained' });
const recipe = {
    execution: { machineId: 'machine', directory: { kind: 'path', path: '/work' } }, organization: { folderId: null, tagIds: [] },
    agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.codex', localId: 'codex' } },
    modelSelection: null, profileId: 'retained-preset', requestedPermissionMode: null, agentModeId: null, configuration: null,
    connectedServices: null, capabilitySelection: null, transcriptStorage: null, terminal: null,
    agentSessionStartupInstructionsMarkerV1: null, checkout: null,
};
const correspondence = { v: 1, sessionCreationTag, recipe };

describe('retained Preset field names', () => {
    it('opens owner metadata whose Session creation recipe names its Preset', () => {
        expect(SessionCreationCorrespondenceV1ReadSchema.safeParse(correspondence).success).toBe(true);
        expect(readSessionCreationCorrespondence({ sessionCreationCorrespondenceV1: correspondence })).not.toBeNull();
        const opened = openSessionOwnerMetadataEnvelopeV1({ accountMode: 'plain', envelope: { t: 'plain', v: {
            v: 1, workspace: { path: '/work', profileId: 'retained-preset' }, system: { sessionCreationCorrespondenceV1: correspondence },
        } } });
        expect(opened).toMatchObject({ ok: true });
        expect(JSON.stringify(opened)).toContain('retained-preset');
    });

    it('keeps the flat Session Preset when owner metadata is first created', () => {
        const created = createSessionOwnerMetadataV1({ metadata: { path: '/work', profileId: 'released-preset' } });
        expect(JSON.stringify(created)).toContain('released-preset');
        expect(JSON.stringify(created)).not.toContain('unsupported_owner_metadata');
    });

    it('keeps a stored Workflow step Preset', () => {
        const stored = createStoredReadSchema(WorkflowStepSelectionV1Schema).safeParse({ profileId: 'step-preset' });
        expect(stored.success && stored.data).toMatchObject({ profileId: 'step-preset' });
    });
});

import { describe, expect, it } from 'vitest';
import { OFFICE_ACTION_REFS } from '@happier-dev/plugins-document-previews/office-action-contract';
import { formatQualifiedPluginActionId } from '@happier-dev/protocol/plugins/actions/qualifiedActionId';
import { createToolCallMessageFixture } from '@/dev/testkit/fixtures/transcriptFixtures';
import { readTranscriptOfficeEditReference, readTranscriptToolResultCardKind } from './transcriptToolResultCardModel';

const source = { kind: 'workspaceFile', workspaceId: 'shop', machineId: 'computer', path: 'suppliers/prices.xlsx' };
const place = { format: 'xlsx', sheet: 'Prices', range: 'B6' };
const change = {
    changeId: 'a412e3c9-44f5-4db4-bf8a-6fd8a83a0188', source,
    before: { sha256: 'a'.repeat(64) }, after: { sha256: 'b'.repeat(64) },
    changes: [{ place, label: 'Unit price', before: 24, after: 19 }], consequences: [], notices: [],
};
const call = {
    ...createToolCallMessageFixture().tool, name: 'mcp__happier__action_execute', state: 'completed' as const,
    input: { actionId: formatQualifiedPluginActionId(OFFICE_ACTION_REFS.edit), input: {} },
    result: { content: [{ type: 'text', text: JSON.stringify({ ok: true, result: { kind: 'edited', change } }) }] },
};

describe('Office edit transcript result', () => {
    it.each([
        ['qualified', call.input],
        ['action.invoke', { actionId: 'action.invoke', input: { action: OFFICE_ACTION_REFS.edit, input: {} } }],
    ])('places a settled %s edit in the result row', (_form, input) => {
        const tool = { ...call, input };
        expect(readTranscriptToolResultCardKind(tool)).toBe('office-edit');
        expect(readTranscriptOfficeEditReference(tool)).toEqual({
            name: 'prices.xlsx', format: 'xlsx', sha256: change.after.sha256,
            resource: {
                kind: 'workspace_file', workspaceId: source.workspaceId, machineId: source.machineId, path: source.path,
                filePosition: { pluginId: OFFICE_ACTION_REFS.edit.pluginId, position: { place, sha256: change.after.sha256 } },
            },
        });
    });

    it('opens an edit of a kept file at the version it made, and shows none when the answer names no version', () => {
        const kept = (revision?: string) => ({ ...call, result: { ok: true, result: { kind: 'edited', change: { ...change,
            source: { kind: 'artifact', artifactId: 'letter', revision: '3' }, after: { sha256: change.after.sha256, ...(revision ? { revision } : {}) },
            changes: [{ place: { format: 'docx', paragraph: 4, text: 'New words' }, label: 'Paragraph', before: 'Old', after: 'New words' }] } } } });
        expect(readTranscriptToolResultCardKind(kept('3'))).toBe('office-edit');
        expect(readTranscriptOfficeEditReference(kept('3'))?.resource).toEqual({ kind: 'artifact', artifactId: 'letter', bodyVersion: 3,
            filePosition: { pluginId: OFFICE_ACTION_REFS.edit.pluginId,
                position: { place: { format: 'docx', paragraph: 4, text: 'New words' }, sha256: change.after.sha256 } } });
        expect(readTranscriptToolResultCardKind(kept())).toBeNull();
    });

    it('keeps a running call, a refusal, and a different action in their original tool rows', () => {
        expect(readTranscriptToolResultCardKind({ ...call, state: 'running' })).toBeNull();
        expect(readTranscriptToolResultCardKind({ ...call, result: { ok: false, errorCode: 'version_mismatch' } })).toBeNull();
        expect(readTranscriptToolResultCardKind({ ...call, input: { actionId: formatQualifiedPluginActionId(OFFICE_ACTION_REFS.inspect), input: {} } })).toBeNull();
    });
});

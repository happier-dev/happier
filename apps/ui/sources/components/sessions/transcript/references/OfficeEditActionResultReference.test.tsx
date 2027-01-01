import { createElement } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { OFFICE_ACTION_REFS } from '@happier-dev/plugins-document-previews/office-action-contract';
import { formatQualifiedPluginActionId } from '@happier-dev/protocol/plugins/actions/qualifiedActionId';

import { standardCleanup } from '@/dev/testkit';
import { createProviderSettingsAccountHarness } from '@/dev/testkit/harness/providerSettingsHarness';
import { createToolCallMessageFixture } from '@/dev/testkit/fixtures/transcriptFixtures';
import { createTestSessionTranscriptSource, renderWithSessionTranscriptSource } from '@/dev/testkit/sessionTranscriptSource';
import { t } from '@/text';
import { readFilePositionParam } from '@/utils/url/sessionFileDeepLink';
import OfficeEditActionResultReference from './OfficeEditActionResultReference';

const account = createProviderSettingsAccountHarness();
afterEach(async () => { await standardCleanup(); await account.reset(); });

const edits = [
    { artifactId: 'letter', revision: 2, place: { format: 'docx', paragraph: 2, text: 'First words' } },
    { artifactId: 'letter', revision: 3, place: { format: 'docx', paragraph: 3, text: 'Later words' } },
    { artifactId: 'deck', revision: 4, place: { format: 'pptx', slide: 1, shapeId: 'slide:1:257:shape:1', text: 'New title' } },
] as const;

const edit = ({ artifactId, revision, place }: (typeof edits)[number]) => ({ ...createToolCallMessageFixture().tool, state: 'completed' as const,
    name: 'mcp__happier__action_execute', input: { actionId: formatQualifiedPluginActionId(OFFICE_ACTION_REFS.edit), input: {} },
    result: { ok: true, result: { kind: 'edited', change: {
        changeId: 'a412e3c9-44f5-4db4-bf8a-6fd8a83a0188', source: { kind: 'artifact', artifactId, revision: String(revision) },
        before: { sha256: 'a'.repeat(64), revision: String(revision - 1) }, after: { sha256: String(revision).repeat(64), revision: String(revision) },
        changes: [{ place, label: 'Changed text', before: 'Before', after: place.text }],
        consequences: [], notices: [],
    } } } });

describe('the row of an edit in a kept Office file', () => {
    it.each(edits)('opens $artifactId version $revision of that edit at the place it changed', async (edition) => {
        const { artifactId, revision, place } = edition;
        const { serverId } = await account.restore({ machines: [], currentAccount: true });
        const navigate = vi.fn();
        const screen = await renderWithSessionTranscriptSource(
            createElement(OfficeEditActionResultReference, { tool: edit(edition), serverId, contentDemand: true }),
            { ...createTestSessionTranscriptSource({ serverId }), kind: 'app', navigate });
        expect(screen.getTextContent()).toContain(t('files.kind.office'));
        await vi.waitFor(() => expect(screen.findByTestId('transcript-office-edit')?.props.onPress).toBeTypeOf('function'));
        await screen.pressByTestIdAsync('transcript-office-edit');
        const opened = new URL(navigate.mock.lastCall?.[0], 'https://app.test');
        expect(opened.pathname).toBe(`/artifacts/${artifactId}`);
        expect(opened.searchParams.get('bodyVersion')).toBe(String(revision));
        expect(readFilePositionParam(opened.searchParams.get('filePosition'))?.position).toEqual({
            place, sha256: String(revision).repeat(64) });
    });
});

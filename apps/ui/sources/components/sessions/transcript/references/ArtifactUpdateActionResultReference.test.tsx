import { createElement } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { getActionSpec } from '@happier-dev/protocol/actions/actionSpecs';

import { standardCleanup } from '@/dev/testkit';
import { createProviderSettingsAccountHarness } from '@/dev/testkit/harness/providerSettingsHarness';
import { createToolCallMessageFixture } from '@/dev/testkit/fixtures/transcriptFixtures';
import { createTestSessionTranscriptSource, renderWithSessionTranscriptSource } from '@/dev/testkit/sessionTranscriptSource';
import { Modal } from '@/modal';
import { t } from '@/text';
import { TranscriptToolResultCard } from './TranscriptToolResultCard';

const account = createProviderSettingsAccountHarness();
afterEach(async () => { vi.restoreAllMocks(); await standardCleanup(); await account.reset(); });

const input = { artifactId: 'launch-announcement', expectedRevision: { headerVersion: 3, bodyVersion: 8 },
    header: { title: 'Launch announcement' }, body: 'Built with 40 teams.' };
const saved = { artifactId: 'launch-announcement', revision: { headerVersion: 3, bodyVersion: 9 } };
const tool = { ...createToolCallMessageFixture().tool, state: 'completed' as const,
    name: `mcp__happier__${getActionSpec('artifact.update').bindings?.mcpToolName}`, input };
const card = (result: unknown, serverId: string) => createElement(TranscriptToolResultCard,
    { tool: { ...tool, result }, serverId, mediaPreviewEnabled: false });

describe('a document the agent saved while its editor was closed', () => {
    it('names the saved version and opens its history on the version it replaced', async () => {
        const { serverId } = await account.restore({ machines: [], currentAccount: true });
        const show = vi.spyOn(Modal, 'show').mockReturnValue('history');
        const screen = await renderWithSessionTranscriptSource(card({ ok: true, result: saved }, serverId),
            { ...createTestSessionTranscriptSource({ serverId }), kind: 'app' });
        expect(screen.getTextContent()).toContain(t('session.transcriptLines.savedTo', { name: 'Launch announcement' }));
        expect(screen.getTextContent()).toContain(t('artifacts.browser.facts.version', { n: 9 }));
        await vi.waitFor(() => expect(screen.findByTestId('transcript-artifact-saved-history')).not.toBeNull());
        await screen.pressByTestIdAsync('transcript-artifact-saved-history');
        expect(show.mock.calls[0]?.[0]).toMatchObject({ props: { artifactId: 'launch-announcement', compareFromBodyVersion: 8 } });
    });

    it('claims nothing for a refused save', async () => {
        const screen = await renderWithSessionTranscriptSource(card({ ok: false, errorCode: 'version_mismatch' }, 'home'),
            createTestSessionTranscriptSource({ serverId: 'home' }));
        expect(screen.findByTestId('transcript-artifact-saved')).toBeNull();
    });
});

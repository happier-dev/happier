import { buildConfiguredAcpAgentSelectionV1 } from '@happier-dev/protocol/agents/executionTargetV1';
import { buildAcpConfiguredBackendV1 } from '@happier-dev/protocol/sessions/metadata/acpConfiguredBackendV1';
import { describe, expect, it } from 'vitest';

import { isAutomationSessionCandidate } from './isAutomationSessionCandidate';

const eligibleMetadata = {
    flavor: 'claude',
    claudeSessionId: 'claude-session-1',
    claudeTranscriptPath: '/tmp/claude-session-1.jsonl',
};

describe('isAutomationSessionCandidate', () => {
    it('accepts an ordinary user-facing resumable Session', () => {
        expect(isAutomationSessionCandidate({ metadata: eligibleMetadata }, {})).toBe(true);
    });

    it('offers a configured ACP Session for its matching definition', () => {
        const { flavor, runtimeDescriptorV1 } = buildConfiguredAcpAgentSelectionV1('review-agent');
        const acpConfiguredBackendV1 = buildAcpConfiguredBackendV1({ backendId: 'review-agent', title: 'Review Agent', updatedAt: 1 });
        expect(isAutomationSessionCandidate({ metadata: { flavor, runtimeDescriptorV1, acpConfiguredBackendV1 } }, {})).toBe(true);
    });

    it('rejects an archived Session even when it retains resumable Agent metadata', () => {
        expect(isAutomationSessionCandidate({ metadata: eligibleMetadata, archivedAt: 42 }, {})).toBe(false);
    });

    it('rejects a hidden system Session even when its Agent resume metadata is otherwise eligible', () => {
        expect(isAutomationSessionCandidate({
            metadata: {
                ...eligibleMetadata,
                systemSessionV1: { v: 1, key: 'voice_transcript_history', hidden: true },
            },
        }, {})).toBe(false);
    });

    it('rejects a visible Session that cannot actually resume for Automation execution', () => {
        expect(isAutomationSessionCandidate({
            metadata: { flavor: 'claude' },
        }, {})).toBe(false);
    });
});

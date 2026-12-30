import { createHash } from 'node:crypto';

import type { AgentMessage } from '@/agent/core/AgentMessage';
import type { SendAgentSessionMediaCommittedRequest } from '@/api/session/client/transcript/sessionMediaBridge';

import { extractAcpMediaContentBlocks } from '../../media/extractAcpMediaContentBlocks';
import type { MergedAcpToolResult } from '../types';

export class LegacyAcpSessionMediaPublisher {
    private readonly publishedFingerprints = new Set<string>();

    constructor(private readonly emit: (message: AgentMessage) => void) {}

    publish(result: MergedAcpToolResult, value: unknown, callKind: string | null): void {
        const source = callKind === 'mcp' || result.toolName.startsWith('mcp__') ? 'mcp-content' : 'tool-output';
        const extracted = extractAcpMediaContentBlocks(value, {
            originSource: source,
            toolCallId: result.toolCallId,
        });
        if (extracted.media.length > 0) {
            const fingerprint = createHash('sha256')
                .update(result.localId)
                .update('\0')
                .update(JSON.stringify(extracted.media))
                .digest('hex');
            if (!this.publishedFingerprints.has(fingerprint)) {
                this.publishedFingerprints.add(fingerprint);
                this.emit({
                    type: 'event',
                    name: 'session_media',
                    payload: {
                        localId: `acp-media-${result.localId}`,
                        role: 'output',
                        category: 'tool-artifact',
                        media: extracted.media,
                    } satisfies SendAgentSessionMediaCommittedRequest,
                });
            }
        }
        if (extracted.diagnostics.length > 0) {
            this.emit({
                type: 'event',
                name: 'session_media_diagnostics',
                payload: { diagnostics: extracted.diagnostics },
            });
        }
    }

    reset(): void {
        this.publishedFingerprints.clear();
    }

    get size(): number {
        return this.publishedFingerprints.size;
    }
}

import { describe, expect, it, vi } from 'vitest';

import { resolveProviderMessageMetaOverrides } from '@/sync/domains/messages/messageMetaProviders';

describe('resolveProviderMessageMetaOverrides provider failures', () => {
    it('keeps caller overrides but emits a sanitized diagnostic when provider overrides throw', () => {
        const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
        const passthrough = {
            happier: {
                kind: 'review_comments.v1',
                payload: { sessionId: 's1', comments: [] },
            },
        } as const;

        try {
            // Control: the real bundled descriptor builds reasoning metadata.
            expect(resolveProviderMessageMetaOverrides({
                agentId: 'claude',
                session: {
                    id: 's1',
                    metadata: {
                        sessionConfigOptionOverridesV1: {
                            v: 1,
                            updatedAt: 1,
                            overrides: { reasoning_effort: { value: 'HIGH', updatedAt: 1 } },
                        },
                    },
                },
                metaOverrides: passthrough,
            })).toMatchObject({ ...passthrough, reasoningEffort: 'high' });

            // Fault input to that same descriptor interpreter, rather than a
            // replacement registry decision or a fake buildOverrides function.
            const session = {
                id: 's1',
                metadata: {
                    get sessionConfigOptionOverridesV1() {
                        throw new Error('boom secret-token');
                    },
                },
            };
            expect(resolveProviderMessageMetaOverrides({
                agentId: 'claude',
                session,
                metaOverrides: passthrough,
            })).toEqual(passthrough);

            expect(errorSpy).toHaveBeenCalledWith(
                '[messageMetaProviders] provider message metadata overrides failed',
                {
                    agentId: 'claude',
                    errorName: 'Error',
                },
            );
        } finally {
            errorSpy.mockRestore();
        }
    });
});

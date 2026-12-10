import { describe, expect, it, vi } from 'vitest';

// Fail immediately if any cold-path entry statically pulls in the monolithic
// @happier-dev/protocol/actions/actionSpecs barrel (~100+ Zod spec modules) or
// the heavy front-door runtime executor at module import time.
vi.mock('@happier-dev/protocol/actions/actionSpecs', () => {
    throw new Error('W71_FORBIDDEN_EAGER_ACTION_SPECS_IMPORT');
});
vi.mock('@/sync/ops/actions/frontDoorRuntimeActionExecutor', () => {
    throw new Error('W71_FORBIDDEN_EAGER_FRONT_DOOR_EXECUTOR_IMPORT');
});

describe('W71 cold-import contract: no eager actionSpecs or frontDoorRuntimeActionExecutor', () => {
    it('imports pendingMessageEditAction without loading actionSpecs or front-door executor', async () => {
        const mod = await import('@/components/sessions/composer/pendingMessageEditAction');
        expect(typeof mod.executePendingMessageEditWithActionApproval).toBe('function');
    });

    it('imports openSavedReviewImport without loading actionSpecs or front-door executor', async () => {
        const mod = await import('@/components/reviews/list/openSavedReviewImport');
        expect(typeof mod.openSavedReviewImport).toBe('function');
    });
});

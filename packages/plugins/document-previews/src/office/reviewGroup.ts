import { createHash } from 'node:crypto';
import { readdir } from 'node:fs/promises';
import { join } from 'node:path';
import type { PluginInvocationContext } from '@happier-dev/plugin-sdk';
import { isPluginError, PluginError } from '@happier-dev/plugin-sdk/errors';
import type { OfficeSource } from './address.js';
import type { OfficeChangeRecord, OfficeEditResult, OfficeInspectResult, OfficeSettleResult } from './contracts.js';

export function answerReviewOrigin(context: PluginInvocationContext): Pick<OfficeChangeRecord, 'groupId' | 'groupOrder'> {
    const { agentCaller, requesterSessionId, requesterTurnId, invokedAtMs } = context;
    if (!agentCaller || !requesterSessionId || !requesterTurnId) return {};
    return {
        groupId: createHash('sha256').update(JSON.stringify([requesterSessionId, requesterTurnId])).digest('hex'),
        groupOrder: invokedAtMs,
    };
}

type Review = { directory: string; change: OfficeChangeRecord };
type Group = Extract<OfficeInspectResult, { kind: 'review_group' }>;
type Settlement = Extract<OfficeSettleResult, { kind: 'settled_group' }>;
type ReadChange = (directory: string) => Promise<OfficeChangeRecord>;
type OpenFile = { name: string; source: OfficeSource };

export async function readReviewGroup(
    base: string, groupId: string, context: PluginInvocationContext, readChange: ReadChange,
): Promise<Review[]> {
    if (context.surface !== 'ui' || context.agentCaller) throw new PluginError({ code: 'access_denied' });
    const files = await readdir(base, { withFileTypes: true }).catch((error: NodeJS.ErrnoException) => {
        if (error.code === 'ENOENT') return [];
        throw error;
    });
    const reviews: Review[] = [];
    for (const file of files) {
        context.signal.throwIfAborted();
        if (!file.isDirectory() || file.name.startsWith('staged-')) continue;
        const directory = join(base, file.name);
        try {
            const change = await readChange(directory);
            if (change.groupId === groupId) reviews.push({ directory, change });
        } catch (error) {
            if (!isPluginError(error) || error.code !== 'office_change_not_found') throw error;
        }
    }
    return reviews.sort((left, right) => (left.change.groupOrder ?? 0) - (right.change.groupOrder ?? 0)
        || left.change.changeId.localeCompare(right.change.changeId));
}

function fileFailureCode(error: unknown, signal: AbortSignal): string {
    signal.throwIfAborted();
    if (isPluginError(error)) return error.code;
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') return 'office_change_not_found';
    throw error;
}

export async function listReviewGroup<T extends OpenFile>(
    reviews: readonly Review[], signal: AbortSignal,
    sameFile: (left: OfficeSource, right: OfficeSource) => boolean,
    open: (source: OfficeSource) => Promise<T>,
    select: (review: Review, file: T) => Promise<OfficeChangeRecord>,
): Promise<Group> {
    const changes: Group['changes'][number][] = [];
    const unreadable: OfficeSource[] = [];
    for (const review of reviews) {
        signal.throwIfAborted();
        const { source } = review.change;
        if (unreadable.some(file => sameFile(file, source))) continue;
        try {
            const file = await open(source);
            const change = await select(review, file);
            for (const { place, label } of change.changes) {
                changes.push({ changeId: change.changeId, source: file.source, name: file.name, place, label });
            }
        } catch (error) {
            fileFailureCode(error, signal);
            unreadable.push(source);
        }
    }
    return {
        kind: 'review_group',
        changes: changes.filter(change => !unreadable.some(file => sameFile(file, change.source))),
        unreadableFileCount: unreadable.length,
    };
}

export async function settleReviewGroup<T extends OpenFile>(
    reviews: readonly Review[], kind: 'keep' | 'undo', signal: AbortSignal,
    sameFile: (left: OfficeSource, right: OfficeSource) => boolean,
    open: (source: OfficeSource) => Promise<T>,
    settle: (review: Review, file: T, checkVersion: boolean) => Promise<OfficeEditResult>,
): Promise<Settlement> {
    const batches: { source: OfficeSource; reviews: Review[] }[] = [];
    for (const review of reviews) {
        const { source } = review.change;
        const batch = batches.find(file => sameFile(file.source, source));
        if (batch) batch.reviews.push(review);
        else batches.push({ source, reviews: [review] });
    }
    const files: Settlement['files'][number][] = [];
    for (const batch of batches) {
        signal.throwIfAborted();
        let file: T | undefined;
        let previousPictureMayRemain: true | undefined;
        try {
            file = await open(batch.source);
            // Undo walks a file's own versions backwards. Each write admits the next version it needs.
            for (const [index, review] of batch.reviews.reverse().entries()) {
                signal.throwIfAborted();
                if (kind === 'undo' && index > 0) file = await open(batch.source);
                const result = await settle(review, file, kind === 'undo' || index === 0);
                if (result.kind === 'kept' && result.previousPictureMayRemain) previousPictureMayRemain = true;
            }
            files.push({ name: file.name, source: file.source, status: 'done', ...(previousPictureMayRemain ? { previousPictureMayRemain } : {}) });
        } catch (error) {
            const code = fileFailureCode(error, signal);
            const changed = code === 'hash_mismatch' || code === 'version_mismatch' || code === 'STALE_TARGET';
            files.push(file
                ? { name: file.name, source: file.source, status: changed ? 'changed_meanwhile' : 'not_reachable', code }
                : { status: 'not_reachable', code });
        }
    }
    return { kind: 'settled_group', files };
}

import { createHash, randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, rename, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { PluginInvocationContext } from '@happier-dev/plugin-sdk';
import { PluginError } from '@happier-dev/plugin-sdk/errors';

import type { DocumentHead, SaveResult } from './admittedDocument.js';
import type { OfficeEditorSource as OfficeSource } from './documentSource.js';
import type { ConnectedOfficeRecovery } from './recoveryContract.js';

export async function requesterDirectory(context: PluginInvocationContext): Promise<string> {
    const requester = context.requesterAccount;
    if (!requester) throw new PluginError({ code: 'office_requester_required' });
    const base = await context.services.fs.getPluginDataDirectory({ relativePath: 'office', signal: context.signal });
    return join(base, createHash('sha256').update(requester.accountId).digest('hex'));
}

async function stage(base: string): Promise<string> {
    await mkdir(base, { recursive: true, mode: 0o700 });
    return mkdtemp(join(base, 'staged-'));
}

export async function discardStage(context: PluginInvocationContext, path: string): Promise<boolean> {
    try {
        await rm(path, { force: true, recursive: true });
        return true;
    } catch {
        context.services.logger.warn('Office could not clean up private staged files');
        return false;
    }
}

export function sameOfficeFile(saved: OfficeSource, opened: OfficeSource): boolean {
    if (opened.kind === 'artifact') return saved.kind === 'artifact' && saved.artifactId === opened.artifactId;
    return opened.kind === 'workspaceFile' && saved.kind === 'workspaceFile' && saved.workspaceId === opened.workspaceId
        && saved.machineId === opened.machineId && saved.path === opened.path;
}

async function stageConnectedWrite(
    context: PluginInvocationContext, base: string, source: OfficeSource, opened: DocumentHead, bytes: Uint8Array,
    replaceFile: () => Promise<SaveResult>, review?: ConnectedOfficeRecovery['review'],
): Promise<SaveResult> {
    const directory = await stage(base);
    let retained = false;
    try {
        await writeFile(join(directory, 'recovery.bin'), bytes, { mode: 0o600 });
        const result = await replaceFile();
        if (result.ok) return result;
        try {
            const id = randomUUID();
            await writeFile(join(directory, 'recovery.json'), JSON.stringify({ source, opened, review }), { mode: 0o600 });
            // Publish the prepared bytes and their binding together.
            await rename(directory, join(base, `staged-${id}`));
            retained = true;
            return { ...result, recovery: { id } };
        } catch {
            context.services.logger.warn('Office could not retain the refused edit');
            return result;
        }
    } finally {
        if (!retained) await discardStage(context, directory);
    }
}

export async function bindConnectedDraftWriter(
    context: PluginInvocationContext, source: OfficeSource, opened: DocumentHead, review?: ConnectedOfficeRecovery['review'],
) {
    const base = await requesterDirectory(context);
    let retainedDraft: string | undefined;
    return async (bytes: Uint8Array, replace: () => Promise<SaveResult>) => {
        const outcome = await stageConnectedWrite(context, base, source, opened, bytes, replace, review);
        if (outcome.ok || outcome.recovery) {
            const previous = retainedDraft;
            retainedDraft = outcome.ok ? undefined : outcome.recovery?.id;
            if (previous) await discardStage(context, join(base, `staged-${previous}`));
        }
        return outcome;
    };
}

import { join } from 'node:path';
import { MAX_AUTOMATION_STORED_ENVELOPE_UTF8_BYTES } from '@happier-dev/protocol/automations/automationStoredContentEnvelopeV1';
import { parseWorkflowReadingReportV1 } from '@happier-dev/protocol/workflows/commandOutputV1';
import type { WorkflowReadingV1 } from '@happier-dev/protocol/workflows/workflowReadingV1';
import { readExecutionGitRevision } from '@/scm/readExecutionGitRevision';
import { logger } from '@/ui/logger';
import { currentWorkspaceSource } from '@/workspaces/source/workspaceSource';

export const PROJECT_SCRIPT_REPORT_PATH_ENV = 'HAPPIER_SCRIPT_REPORT_PATH';

async function readProjectScriptReport(path: string): Promise<WorkflowReadingV1> {
    try {
        const handle = await currentWorkspaceSource().open(path);
        try {
            const entry = await handle.stat();
            if (!entry.isFile()) return { kind: 'unavailable', reason: 'report_unreadable' };
            const limit = MAX_AUTOMATION_STORED_ENVELOPE_UTF8_BYTES;
            if (entry.size > limit) return { kind: 'unavailable', reason: 'truncated_report' };
            const bytes = Buffer.alloc(entry.size + 1);
            let length = 0;
            while (length < bytes.length) {
                const { bytesRead } = await handle.read(bytes, length, bytes.length - length, length);
                if (bytesRead === 0) break;
                length += bytesRead;
            }
            if (length > entry.size) return { kind: 'unavailable', reason: 'truncated_report' };
            try {
                return parseWorkflowReadingReportV1(new TextDecoder('utf-8', { fatal: true }).decode(bytes.subarray(0, length)));
            } catch {
                return { kind: 'unavailable', reason: 'malformed_report' };
            }
        } finally {
            await handle.close().catch(() => logger.warn('Project Script report handle cleanup failed'));
        }
    } catch (error) {
        return { kind: 'unavailable', reason: error instanceof Error && 'code' in error && error.code === 'ENOENT'
            ? 'missing_report' : 'report_unreadable' };
    }
}

async function cleanupProjectScriptReport(path: string): Promise<'failed' | undefined> {
    try {
        await currentWorkspaceSource().rm(path, { force: true });
        return undefined;
    } catch {
        logger.warn('Project Script report file cleanup failed');
        return 'failed';
    }
}

/** Only names generated for the active Script are accepted by the member effect. */
export function projectScriptReportPath(root: string, id: string): string {
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(id)) {
        throw new Error('Invalid Project Script report id');
    }
    return join(root, `.happier-script-report-${id}.json`);
}

export function createProjectScriptReportAccess(root: string, signal: AbortSignal) {
    return {
        readRevision: () => readExecutionGitRevision(root, signal),
        async settle(id: string, disposition: 'read' | 'command_failed' | 'omit') {
            const path = projectScriptReportPath(root, id);
            const reading = disposition === 'read' ? await readProjectScriptReport(path)
                : disposition === 'command_failed' ? { kind: 'unavailable' as const, reason: 'command_failed' as const } : undefined;
            const reportCleanup = await cleanupProjectScriptReport(path);
            return { reading, reportCleanup };
        },
    };
}

export type ProjectScriptReportAccess = ReturnType<typeof createProjectScriptReportAccess>;

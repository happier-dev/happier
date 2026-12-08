type RetentionOptions = Readonly<{ now?: number; dryRun?: boolean }>;
type RetentionResult = Readonly<{ removed: string[] }>;
export const EVIDENCE_RETENTION_MS: number;
export function sweepE2eRunLogs(root: string, options?: RetentionOptions): RetentionResult;
export function sweepProjectScratch(root: string, options?: RetentionOptions): RetentionResult;

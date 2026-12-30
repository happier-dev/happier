export class UnsupportedServerMigrationPredecessorError extends Error {}

export function readServerMigrationPredecessorMessage(error: unknown): string | undefined {
    return error instanceof UnsupportedServerMigrationPredecessorError ? error.message : undefined;
}

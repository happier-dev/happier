import { toNamespacedPath } from "node:path";

/** The Node SQLite VFS needs Windows namespaced paths for long database and WAL paths. */
export function resolveNodeSqliteOpenPath(path: string): string {
    return path && path !== ":memory:" ? toNamespacedPath(path) : path;
}

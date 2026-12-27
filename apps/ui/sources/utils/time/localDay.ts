export function startOfLocalDayMs(atMs: number): number {
    return new Date(atMs).setHours(0, 0, 0, 0);
}

/** Calendar midnight also accounts for daylight-saving changes. */
export function startOfNextLocalDayMs(atMs: number): number {
    return new Date(atMs).setHours(24, 0, 0, 0);
}

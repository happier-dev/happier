function splitFileName(fileName: string): { stem: string; ext: string } {
    const dot = fileName.lastIndexOf('.');
    if (dot <= 0 || dot === fileName.length - 1) {
        return { stem: fileName, ext: '' };
    }
    return { stem: fileName.slice(0, dot), ext: fileName.slice(dot) };
}

function withKeepBothSuffix(fileName: string, n: number): string {
    const { stem, ext } = splitFileName(fileName);
    if (!stem) return fileName;
    return `${stem} (${n})${ext}`;
}

export async function resolveKeepBothTargetPath(input: Readonly<{
    desiredPath: string;
    usedPaths?: ReadonlySet<string>;
    maxAttempts: number;
    pathExists: (path: string) => Promise<boolean>;
}>): Promise<string> {
    const desired = input.desiredPath.replace(/\/+$/g, '');
    if (!desired.trim()) return '';

    const usedPaths = new Set<string>(input.usedPaths ?? []);
    if (!usedPaths.has(desired) && !(await input.pathExists(desired))) {
        usedPaths.add(desired);
        return desired;
    }

    const basenameStart = Math.max(desired.lastIndexOf('/'), desired.lastIndexOf('\\')) + 1;
    const directoryPrefix = desired.slice(0, basenameStart);
    const base = desired.slice(basenameStart);

    for (let n = 1; n <= input.maxAttempts; n += 1) {
        const candidateBase = withKeepBothSuffix(base, n);
        const candidate = `${directoryPrefix}${candidateBase}`;
        if (usedPaths.has(candidate)) continue;
        if (!(await input.pathExists(candidate))) {
            usedPaths.add(candidate);
            return candidate;
        }
    }

    return desired;
}

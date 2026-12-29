export function normalizeAbsolutePath(path: string | null | undefined): string | null {
    const value = path ?? '';
    if (!value) return null;
    if (value.startsWith('/')) return value.replace(/\/+$/g, '') || '/';
    if (/^[A-Za-z]:[\\/]/.test(value)) {
        return value.replace(/[\\/]+$/g, '') + (/[A-Za-z]:$/.test(value) ? '\\' : '');
    }
    return null;
}

export function joinMachinePath(parentDirectoryPath: string, child: string): string {
    if (!child) return parentDirectoryPath;

    const normalizedAbsolute = normalizeAbsolutePath(child);
    if (normalizedAbsolute) return normalizedAbsolute;

    const leadingTrimmedChild = child.replace(/^[\\/]+/g, '');
    const isWindows = /^[A-Za-z]:[\\/]/.test(parentDirectoryPath) || parentDirectoryPath.includes('\\');
    if (isWindows) {
        const parentIsDriveRoot = /^[A-Za-z]:[\\/]?$/.test(parentDirectoryPath);
        if (parentIsDriveRoot) {
            const root = parentDirectoryPath.endsWith('\\') || parentDirectoryPath.endsWith('/')
                ? parentDirectoryPath
                : `${parentDirectoryPath}\\`;
            return normalizeAbsolutePath(`${root}${leadingTrimmedChild}`) ?? `${root}${leadingTrimmedChild}`;
        }
        const base = parentDirectoryPath.replace(/[\\/]+$/g, '');
        return normalizeAbsolutePath(`${base}\\${leadingTrimmedChild}`) ?? `${base}\\${leadingTrimmedChild}`;
    }

    if (parentDirectoryPath === '/') {
        return normalizeAbsolutePath(`/${leadingTrimmedChild}`) ?? `/${leadingTrimmedChild}`;
    }
    const base = parentDirectoryPath.replace(/\/+$/g, '');
    return normalizeAbsolutePath(`${base}/${leadingTrimmedChild}`) ?? `${base}/${leadingTrimmedChild}`;
}

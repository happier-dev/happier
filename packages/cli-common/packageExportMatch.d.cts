export function matchPackageExport(exports: unknown, subpath: string): { declaration: unknown; replacement?: string } | null;
export function substitutePackageExportTarget<T>(target: T, replacement: string | undefined): T | string;

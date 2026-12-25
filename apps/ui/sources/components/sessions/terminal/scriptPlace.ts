import { resolvePathRelativeToRoot } from '@/utils/path/resolvePathRelativeToRoot';

export function terminalFolderName(path: string | null | undefined): string | null {
    const trimmed = path?.replace(/[\\/]+$/, '') ?? '';
    if (!trimmed) return null;
    const index = Math.max(trimmed.lastIndexOf('/'), trimmed.lastIndexOf('\\'));
    return index >= 0 ? trimmed.slice(index + 1) || trimmed : trimmed;
}

/** Where a script lives: its path inside the session's folder, or that folder's own name for the root. */
export function describeScriptFolder(cwd: string | null | undefined, root: string | null | undefined): string | null {
    const relative = cwd && root ? resolvePathRelativeToRoot({ path: cwd, root, preservePathSpelling: true }) : null;
    return relative && relative !== '.' ? relative : terminalFolderName(cwd);
}

type PlacedScript = Readonly<{ title: string; command: string | null; folder: string | null }>;

/** A script's command, with its folder in front when it is outside the own folder or shares its name. */
export function describeScriptCommand(script: PlacedScript, scripts: readonly PlacedScript[], ownFolder: string | null): string {
    const command = script.command ?? script.title;
    const namesFolder = script.folder !== ownFolder || scripts.some((other) => other !== script && other.title === script.title);
    return namesFolder && script.folder ? `${script.folder} · ${command}` : command;
}

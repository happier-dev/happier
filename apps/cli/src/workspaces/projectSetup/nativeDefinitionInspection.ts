import { currentWorkspaceSource } from '@/workspaces/source/workspaceSource';
import { dirname, join, relative } from 'node:path';
import type { ProjectDefinitionDetectionV1, ProjectToolchainSelectionV1, ProjectNativeRefV1 } from '@happier-dev/protocol/workspaces/projectSetup/projectManifestV1';
import { isLiteralLoopbackHostname } from '@happier-dev/protocol/server/urls/loopbackHostname';
import { collectNativePackageDirectories, isNativeDefinitionRecord, parseNativePackage } from './nativePackageScripts';
import { readProjectDefinitionFile, type ProjectDefinitionFileRead } from './nativeDefinitionFiles';
import { parseNativeComposeSource } from './nativeComposeSource';
import { inspectProjectEnvironmentImport } from './projectDotenv';


export const NATIVE_PROJECT_DEFINITION_FILES = [
    'package.json', 'mise.toml', '.mise.toml', '.config/mise/config.toml',
    'Makefile', 'makefile', 'GNUmakefile', 'justfile', 'Justfile', '.justfile',
    'Taskfile.yml', 'Taskfile.yaml', 'Taskfile.dist.yml', 'Taskfile.dist.yaml',
    'turbo.json', 'Dockerfile', 'compose.yaml', 'compose.yml', 'docker-compose.yaml', 'docker-compose.yml',
    'Procfile', 'devbox.json', 'devenv.nix', '.flox/env/manifest.toml', 'flake.nix',
    '.devcontainer/devcontainer.json', '.devcontainer.json',
] as const;
type NativeTool = Extract<ProjectNativeRefV1, { kind: 'native' }>['tool'];
function literalName(name: string): boolean { return name.length > 0 && !/[\n\r\0]/.test(name); }

async function inspectStaticOutputDirectory(root: string): Promise<string | undefined> {
    const source = currentWorkspaceSource();
    const entries = await source.readdir(root).catch(() => undefined);
    if (!entries) return undefined;
    const directories = entries.filter(entry => entry.isDirectory() && !entry.name.startsWith('.')
        && entry.name !== 'node_modules').map(entry => entry.name);
    const actualRoot = directories.length > 0 ? await source.realpath(root).catch(() => undefined) : undefined;
    const candidates = await Promise.all(directories.map(async directory => ({
        directory, entry: await readProjectDefinitionFile(root, join(directory, 'index.html'), actualRoot !== undefined ? { actualRoot } : undefined),
    })));
    if (candidates.some(candidate => candidate.entry.kind === 'refused')) return undefined;
    const found = candidates.filter(candidate => candidate.entry.kind === 'read');
    return found.length === 1 ? found[0]?.directory : undefined;
}

export async function inspectProjectDefinitions(root: string, observation?: Readonly<{
    /** Package discovery from this same operation; contained-file reads stay fresh below. */
    packageDirectories?: readonly string[];
    preparationFacts?: boolean;
}>): Promise<ProjectDefinitionDetectionV1> {
    const files = new Set<string>(NATIVE_PROJECT_DEFINITION_FILES);
    for (const cwd of observation?.packageDirectories ?? await collectNativePackageDirectories(root)) files.add(relative(root, join(cwd, 'package.json')).replaceAll('\\', '/'));
    for (const entry of await currentWorkspaceSource().readdir(join(root, '.devcontainer')).catch(() => [])) {
        if (entry.isDirectory()) files.add(`.devcontainer/${entry.name}/devcontainer.json`);
    }
    const preparationFacts = observation?.preparationFacts === true;
    const [detection, example, staticOutputDirectory] = await Promise.all([
        inspectProjectDefinitionFiles(root, [...files].map(file => ({ file })), preparationFacts),
        preparationFacts ? inspectProjectEnvironmentImport(root) : undefined,
        preparationFacts ? inspectStaticOutputDirectory(root) : undefined,
    ]);
    if (example) detection.environmentExample = example.kind === 'environment' ? 'present'
        : example.kind === 'absent' ? 'absent' : 'unknown';
    if (staticOutputDirectory !== undefined) detection.staticOutputDirectory = staticOutputDirectory;
    return detection;
}

/** Selected references and discovery use the same parsers, including custom filenames. */
export async function inspectProjectDefinitionFiles(root: string, files: readonly Readonly<{ file: string; format?: NativeTool | 'nix_flake' | 'devcontainer' }>[],
    preparationFacts = false): Promise<ProjectDefinitionDetectionV1> {
    const actualRoot = files.length > 0 ? await currentWorkspaceSource().realpath(root).catch(() => undefined) : undefined;
    const readOptions = actualRoot !== undefined ? { actualRoot } : undefined;
    const definitions = await Promise.all(files.map(async definition => ({ ...definition, read: await readProjectDefinitionFile(root, definition.file, readOptions) })));
    return inspectDefinitionReads(root, definitions, preparationFacts);
}

/** Facts must come from the contained native-file boundary, never plugin-supplied paths or bytes. */
export async function inspectProjectDefinitionFacts(root: string, files: readonly Readonly<{ file: string; content: string; format: NativeTool | 'nix_flake' | 'devcontainer' }>[]): Promise<ProjectDefinitionDetectionV1> {
    return inspectDefinitionReads(root, files.map(definition => ({ ...definition, read: { kind: 'read', content: definition.content } })));
}

async function inspectDefinitionReads(root: string, files: readonly Readonly<{ file: string; format?: NativeTool | 'nix_flake' | 'devcontainer'; read: ProjectDefinitionFileRead }>[],
    preparationFacts = false): Promise<ProjectDefinitionDetectionV1> {
    const detection: ProjectDefinitionDetectionV1 = { entries: [], toolchains: [], devcontainers: [], coverage: 'complete', diagnostics: [], applications: [] };
    const healthPaths = preparationFacts ? new Set<string>() : null;
    const presence = (names: readonly string[]) => {
        const reads = names.map(name => files.find(file => file.file === name)?.read.kind);
        return reads.some(kind => kind === 'read') ? 'present' as const
            : reads.every(kind => kind === 'absent') ? 'absent' as const : 'unknown' as const;
    };
    detection.rootFiles = { dockerfile: presence(['Dockerfile']),
        compose: presence(NATIVE_PROJECT_DEFINITION_FILES.filter(file => /^(?:docker-)?compose\.ya?ml$/.test(file))) };
    const formatNames = { package_script: 'package.json', mise: 'mise.toml', make: 'Makefile', just: 'justfile', taskfile: 'Taskfile.yml', turbo: 'turbo.json', compose: 'compose.yml', procfile: 'Procfile', devbox: 'devbox.json', devenv: 'devenv.nix', flox: '.flox/env/manifest.toml', nix_flake: 'flake.nix', devcontainer: 'devcontainer.json' } as const;
    const diagnostic = (file: string, code: string) => {
        detection.coverage = 'partial';
        if (!detection.diagnostics.some((existing) => existing.file === file && existing.code === code)) detection.diagnostics.push({ file, code });
    };
    const add = (file: string, tool: NativeTool, target: string, usage: 'script' | 'service' = 'script') => {
        if (literalName(target)) detection.entries.push({ source: { kind: 'native', tool, file, target }, usage });
    };
    const toolchain = (file: string, tool: Extract<ProjectToolchainSelectionV1, { kind: 'toolchain' }>['tool']) => {
        detection.toolchains.push({ kind: 'toolchain', tool, configPath: file });
    };
    const named = (file: string, tool: NativeTool, value: unknown, usage: 'script' | 'service' = 'script') => {
        if (value === undefined) return;
        if (!isNativeDefinitionRecord(value)) { diagnostic(file, 'invalid_definition'); return; }
        for (const [target, definition] of Object.entries(value)) {
            if (definition !== null && (typeof definition === 'string' || Array.isArray(definition) || isNativeDefinitionRecord(definition))) add(file, tool, target, usage);
            else diagnostic(file, 'invalid_definition');
        }
    };
    // Native parsers read only declarations. They never invoke a tool, hook, shell or evaluator.
    for (const definition of files) {
        const file = definition.file;
        const format = definition.format ? formatNames[definition.format] : file;
        const read = definition.read;
        if (read.kind === 'absent') continue;
        if (read.kind === 'refused') { diagnostic(file, read.code); continue; }
        const content = read.content;
        try {
            if (format === 'package.json' || format.endsWith('/package.json')) {
                const pkg = parseNativePackage(content, join(root, dirname(file)));
                for (const target of Object.keys(pkg.scripts)) add(file, 'package_script', target);
                detection.applications!.push({ file, ...pkg.application,
                    build: pkg.scripts.build ? { kind: 'native', tool: 'package_script', file, target: 'build' } : null,
                    start: pkg.scripts.start ? { kind: 'native', tool: 'package_script', file, target: 'start' } : null });
            } else if (format.endsWith('mise.toml') || format === '.config/mise/config.toml') {
                const value: unknown = (await import('smol-toml')).parse(content);
                if (!isNativeDefinitionRecord(value)) throw new Error('invalid_definition');
                named(file, 'mise', value.tasks);
                toolchain(file, 'mise');
                if (isNativeDefinitionRecord(value.tools)) for (const [tool, selection] of Object.entries(value.tools)) {
                    const versions = Array.isArray(selection) ? selection : [selection];
                    for (const version of versions) {
                        const declared = typeof version === 'string' ? version : isNativeDefinitionRecord(version) && typeof version.version === 'string' ? version.version : undefined;
                        (detection.tools ??= []).push({ tool, file, ...(declared ? { requestedVersion: declared } : {}) });
                    }
                }
                if (isNativeDefinitionRecord(value.task_config) && value.task_config.includes !== undefined) diagnostic(file, 'unresolved_include');
            } else if (['Makefile', 'makefile', 'GNUmakefile'].includes(format)) {
                for (const line of content.split(/\r?\n/)) {
                    if (/^\s*(?:-?include|sinclude)\s/.test(line)) diagnostic(file, 'unresolved_include');
                    if (/^[\t#]/.test(line) || line.includes(':=') || line.includes('::=') || line.includes('?=') || line.includes('+=')) continue;
                    const match = line.match(/^([^\s:#][^:#]*):(?!=)/);
                    if (!match) continue;
                    for (const target of match[1].trim().split(/\s+/)) {
                        if (/[\$%*?=]/.test(target)) diagnostic(file, 'dynamic_definition');
                        else if (!target.startsWith('.')) add(file, 'make', target);
                    }
                }
            } else if (['justfile', 'Justfile', '.justfile'].includes(format)) {
                for (const line of content.split(/\r?\n/)) {
                    if (/^\s*(?:import|mod)\??\s/.test(line)) diagnostic(file, 'unresolved_include');
                    const match = line.match(/^@?([A-Za-z_][A-Za-z0-9_-]*)(?:\s+[^:=]+)?:([^=]|$)/);
                    if (match) add(file, 'just', match[1]);
                }
            } else if (/^Taskfile\.(?:dist\.)?ya?ml$/.test(format) || /^(?:docker-)?compose\.ya?ml$/.test(format)) {
                const value: unknown = format.startsWith('Taskfile')
                    ? await (async () => { const yaml = await import('yaml'); return { ...yaml.default, ...yaml }.parse(content); })()
                    : await parseNativeComposeSource(content);
                if (!isNativeDefinitionRecord(value)) throw new Error('invalid_definition');
                if (format.startsWith('Taskfile')) {
                    named(file, 'taskfile', value.tasks);
                    if (value.includes !== undefined) diagnostic(file, 'unresolved_include');
                } else {
                    named(file, 'compose', value.services, 'service');
                    if (value.include !== undefined || (isNativeDefinitionRecord(value.services) && Object.values(value.services).some((service) => isNativeDefinitionRecord(service) && service.extends !== undefined))) diagnostic(file, 'unresolved_include');
                    if (healthPaths && isNativeDefinitionRecord(value.services)) {
                        for (const service of Object.values(value.services)) {
                            const path = readDeclaredComposeHealthPath(service);
                            if (path) healthPaths.add(path);
                        }
                    }
                }
            } else if (format === 'Procfile') {
                for (const line of content.split(/\r?\n/)) {
                    if (!line.trim() || /^\s*#/.test(line)) continue;
                    const match = line.match(/^([A-Za-z0-9_-]+):\s*\S/);
                    if (match) add(file, 'procfile', match[1], 'service');
                    else diagnostic(file, 'invalid_definition');
                }
            } else if (format === 'turbo.json' || format === 'devbox.json' || format.endsWith('devcontainer.json') || format === '.devcontainer.json') {
                const value: unknown = format === 'devbox.json'
                    ? JSON.parse(content)
                    : (await import('json5')).default.parse(content);
                if (!isNativeDefinitionRecord(value)) throw new Error('invalid_definition');
                if (format === 'turbo.json') {
                    named(file, 'turbo', value.tasks ?? value.pipeline);
                    if (value.extends !== undefined) diagnostic(file, 'unresolved_include');
                } else if (format === 'devbox.json') {
                    toolchain(file, 'devbox');
                    if (isNativeDefinitionRecord(value.shell)) named(file, 'devbox', value.shell.scripts);
                    if (value.include !== undefined) diagnostic(file, 'unresolved_include');
                } else detection.devcontainers.push({ configPath: file });
            } else if (format === '.flox/env/manifest.toml') {
                const value: unknown = (await import('smol-toml')).parse(content);
                if (!isNativeDefinitionRecord(value)) throw new Error('invalid_definition');
                toolchain(file, 'flox');
                named(file, 'flox', value.services, 'service');
                named(file, 'flox', value.build);
                if (value.include !== undefined) diagnostic(file, 'unresolved_include');
            } else if (format === 'devenv.nix' || format === 'flake.nix') {
                toolchain(file, format === 'flake.nix' ? 'nix_flake' : 'devenv');
                if (format === 'devenv.nix') for (const target of staticDevenvScriptNames(content)) add(file, 'devenv', target);
                diagnostic(file, 'unevaluated_nix');
            }
        } catch { diagnostic(file, 'invalid_definition'); }
    }
    if (healthPaths?.size === 1) detection.healthPath = [...healthPaths][0];
    detection.observedAtMs = Date.now();
    return detection;
}

/** An exec-form local curl check names a path directly. Shell forms and interpolated arguments stay unknown. */
function readDeclaredComposeHealthPath(service: unknown): string | null {
    if (!isNativeDefinitionRecord(service) || !isNativeDefinitionRecord(service.healthcheck) || service.healthcheck.disable === true) return null;
    const test = service.healthcheck.test;
    if (!Array.isArray(test) || test[0] !== 'CMD' || test[1] !== 'curl') return null;
    const options: readonly unknown[] = test.slice(2, -1);
    if (!options.every((option) => typeof option === 'string' && /^(?:-[fsS]+|--(?:fail(?:-with-body)?|silent|show-error))$/u.test(option))) return null;
    const target: unknown = test.at(-1);
    if (typeof target !== 'string' || !/^https?:\/\/[\w.:[\]-]+\/[\w/-]*$/u.test(target)) return null;
    const url = URL.parse(target);
    return url && isLiteralLoopbackHostname(url.hostname) ? url.pathname : null;
}

/** Lex only enough Nix for literal dotted script attributes; string/comment bodies are never declarations. */
function staticDevenvScriptNames(content: string): string[] {
    const tokens: string[] = [];
    for (let index = 0; index < content.length;) {
        if (/\s/.test(content[index])) { index += 1; continue; }
        if (content[index] === '#') { const end = content.indexOf('\n', index); index = end < 0 ? content.length : end; continue; }
        if (content.startsWith('/*', index)) { const end = content.indexOf('*/', index + 2); index = end < 0 ? content.length : end + 2; continue; }
        if (content.startsWith("''", index)) { const end = content.indexOf("''", index + 2); tokens.push('<body>'); index = end < 0 ? content.length : end + 2; continue; }
        if (content[index] === '"') {
            let end = index + 1;
            while (end < content.length && (content[end] !== '"' || content[end - 1] === '\\')) end += 1;
            const value = content.slice(index + 1, end);
            tokens.push(value.includes('${') ? '<dynamic>' : value);
            index = end + 1; continue;
        }
        const name = content.slice(index).match(/^[A-Za-z_][A-Za-z0-9_'\-]*/)?.[0];
        if (name) { tokens.push(name); index += name.length; }
        else { tokens.push(content[index]); index += 1; }
    }
    const names = new Set<string>();
    const scriptAt = (index: number): boolean => {
        if (!literalName(tokens[index] ?? '') || tokens[index].startsWith('<')) return false;
        if (tokens[index + 1] === '.' && tokens[index + 2] === 'exec' && tokens[index + 3] === '=') return true;
        if (tokens[index + 1] !== '=' || tokens[index + 2] !== '{') return false;
        let depth = 1;
        for (let cursor = index + 3; cursor < tokens.length && depth > 0; cursor += 1) {
            if (depth === 1 && tokens[cursor] === 'exec' && tokens[cursor + 1] === '=') return true;
            if (tokens[cursor] === '{') depth += 1;
            if (tokens[cursor] === '}') depth -= 1;
        }
        return false;
    };
    for (let index = 0; index < tokens.length; index += 1) {
        if (tokens[index] !== 'scripts' || (index > 0 && !['{', ';'].includes(tokens[index - 1]))) continue;
        if (tokens[index + 1] === '.' && scriptAt(index + 2)) names.add(tokens[index + 2]);
        if (tokens[index + 1] === '=' && tokens[index + 2] === '{') {
            let depth = 1;
            for (let cursor = index + 3; cursor < tokens.length && depth > 0; cursor += 1) {
                if (depth === 1 && ['{', ';'].includes(tokens[cursor - 1]) && scriptAt(cursor)) names.add(tokens[cursor]);
                if (tokens[cursor] === '{') depth += 1;
                if (tokens[cursor] === '}') depth -= 1;
            }
        }
    }
    return [...names];
}

import { describe, expect, it, vi } from 'vitest';
import { cloudCodePickerSections } from './cloudCodePickerModel';

describe('cloud Code choices', () => {
    it('offers saved Projects, a chosen GitHub account, paste, and No folder in one picker', () => {
        const source = { provider: { id: 'github', kind: 'github' as const, displayName: 'GitHub', baseUrl: 'https://github.com' },
            repository: { nameWithOwner: 'acme/web' }, protocol: 'https' as const };
        const project = { id: 'web', label: 'Web', source, branch: 'main' };
        const repository = { id: 'api', label: 'acme/api', source: { ...source,
            repository: { nameWithOwner: 'acme/api' } }, branch: 'develop',
            gitAccount: { service: { pluginId: 'happier.scm.forge.github', localId: 'github-account' }, accountId: 'maya' } };
        const onSelectRepository = vi.fn();
        const onSelectFolder = vi.fn();
        const folder = { id: 'local', label: 'Storefront', subtitle: '/work/storefront',
            source: { target: { serverId: 'home', machineId: 'mac' }, directory: '/work/storefront' },
            workspaceRef: { id: 'local', serverId: 'home', machineId: 'mac', rootPath: '/work/storefront',
                label: 'Storefront', createdAtMs: 1 } };
        const onPasteAddress = vi.fn();
        const onSelectNoFolder = vi.fn();
        const sections = cloudCodePickerSections({ projects: [project], folders: [folder], githubAccounts: [{ accountLabel: 'Maya', repositories: [repository] }],
            labels: { projects: 'Projects', github: 'GitHub', address: 'Paste address', noFolder: 'No folder' },
            onSelectRepository, onSelectFolder, onPasteAddress, onSelectNoFolder });
        expect(sections.map(section => section.id)).toEqual(['projects', 'github:0', 'other-code']);
        const saved = sections[0];
        if (saved?.kind !== 'static') throw new Error('Projects section unavailable');
        saved.options[1]?.onSelect?.();
        expect(onSelectFolder).toHaveBeenCalledWith(folder);
        const github = sections[1];
        if (github?.kind !== 'static') throw new Error('GitHub section unavailable');
        github.options[0]?.onSelect?.();
        expect(onSelectRepository).toHaveBeenCalledWith(repository);
        const other = sections[2];
        if (other?.kind !== 'static') throw new Error('Other code section unavailable');
        other.options[0]?.onSelect?.();
        other.options[1]?.onSelect?.();
        expect(onPasteAddress).toHaveBeenCalledOnce();
        expect(onSelectNoFolder).toHaveBeenCalledOnce();
    });

    it('leads a new Dev Container with its project folder, then No folder', () => {
        const projectFolder = { label: "The container's project folder", onSelect: vi.fn() };
        const sections = cloudCodePickerSections({ projects: [], githubAccounts: [],
            labels: { projects: 'Projects', github: 'GitHub', address: 'Paste address', noFolder: 'No folder' },
            onSelectRepository: vi.fn(), onPasteAddress: vi.fn(), projectFolder, onSelectNoFolder: vi.fn() });
        expect(sections.map(section => section.kind === 'static' ? section.options.map(option => option.id) : []))
            .toEqual([['container-project-folder', 'no-folder'], [], ['paste-address']]);
    });
});

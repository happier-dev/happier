import { describe, expect, it } from 'vitest';
import { ProjectSourceRepositorySelectorV1Schema } from '@happier-dev/protocol/projects/sources/projectSourceV1';
import { describeProjectSourceRow, formatProjectSourceAddress, readRepositoryAddressName } from './projectSourceAddress';

describe('Source address presentation', () => {
    it.each([
        ['https://github.com/sissbruecker/linkding', 'linkding'],
        ['https://github.com/sissbruecker/linkding.git?tab=readme', 'linkding'],
        ['github.com/sissbruecker/linkding/tree/master', 'linkding'],
        ['git@github.com:sissbruecker/linkding.git', 'linkding'],
        ['git.acme.test:3000/tools/linkding', 'linkding'],
        ['sissbruecker/linkding', 'linkding'],
        ['linkding', null],
    ])('reads the repository name out of a pasted address (%s)', (address, name) => {
        expect(readRepositoryAddressName(address)).toBe(name);
    });
    // A row's title is already the name; without an address the line says so, and names a Team owner, so two
    // same-named Sources still read apart. Stale ref or folder values are never invented into it.
    it('describes a repository-less Source as Stored in Happier, not its name or stale ref and folder', () => {
        const source = { name: 'Production', defaultRef: 'old-main', subdir: 'old-folder' };
        expect(describeProjectSourceRow(source)).toBe('Stored in Happier');
    });
    it('tells a Team-owned repository-less Source apart from a same-named personal one', () => {
        const personal = describeProjectSourceRow({ owner: { kind: 'account', accountId: 'a' } });
        const team = describeProjectSourceRow({ owner: { kind: 'team', teamId: 't' } });
        expect(team).toBe('Stored in Happier · Owned by the Team');
        expect(personal).not.toBe(team);
    });
    // Same name, same owner, no repository: when the server says when each was added, the line says it.
    it('tells same-owner repository-less Sources apart by when they were added', () => {
        const owner = { kind: 'team', teamId: 't' } as const;
        const earlier = describeProjectSourceRow({ owner, createdAt: Date.UTC(2025, 2, 3, 12) });
        const later = describeProjectSourceRow({ owner, createdAt: Date.UTC(2025, 8, 21, 12) });
        expect(earlier).not.toBe(later);
        expect(earlier).toContain('Stored in Happier');
        expect(earlier).toContain('Owned by the Team');
    });
    // A list row speaks only what tells Sources apart: the whole repository is the quiet default (lab p-sources LIST,
    // "happier-dev/happier · v0.3"); a folder is named only when one is chosen.
    it.each([undefined, '.', './', ''])('leaves a whole-repository selection unsaid in a row (%j)', subdir => {
        const repository = ProjectSourceRepositorySelectorV1Schema.parse({
            provider: { id: 'github', kind: 'github', displayName: 'GitHub', baseUrl: 'https://github.com' },
            repository: { nameWithOwner: 'group/repo' }, protocol: 'https',
        });
        expect(describeProjectSourceRow({ repository, subdir })).toBe('group/repo');
    });
    it('shows the canonical deployment path and repository identity without transport authoring', () => {
        const repository = ProjectSourceRepositorySelectorV1Schema.parse({
            provider: { id: 'installed-forge/gitlab', kind: 'gitlab', displayName: 'Company GitLab', baseUrl: 'http://forge:8080/gitlab/' },
            repository: { nameWithOwner: 'group/repo' }, protocol: 'ssh',
        });
        expect(formatProjectSourceAddress(repository)).toBe('forge:8080/gitlab/group/repo');
        expect(describeProjectSourceRow({ repository, defaultRef: 'v0.3', subdir: 'apps/ios' })).toBe('group/repo · v0.3 · apps/ios');
    });
    // The Team a Source is shared with is the row's last fact, so a narrow rail shortens it before the name or the
    // repository; the title line keeps the whole name (L12 design review 11-19 F1). A named Team replaces the
    // unnamed "Owned by the Team".
    it('names the Team it is shared with after the repository facts', () => {
        const repository = ProjectSourceRepositorySelectorV1Schema.parse({
            provider: { id: 'github', kind: 'github', displayName: 'GitHub', baseUrl: 'https://github.com' },
            repository: { nameWithOwner: 'happier-dev/happier' }, protocol: 'https',
        });
        expect(describeProjectSourceRow({ repository, defaultRef: 'v0.3' }, { team: 'Acme' }))
            .toBe('happier-dev/happier · v0.3 · Shared with Acme');
        expect(describeProjectSourceRow({ owner: { kind: 'team', teamId: 't' } }, { team: 'Acme' }))
            .toBe('Stored in Happier · Shared with Acme');
    });
});

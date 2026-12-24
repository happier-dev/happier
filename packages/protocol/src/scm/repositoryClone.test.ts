import { describe, expect, it } from 'vitest';

import * as protocol from '../index.js';
import * as scm from './index.js';

type ZodLikeSchema<TValue = unknown> = {
  parse: (value: unknown) => TValue;
  safeParse: (value: unknown) => { success: boolean };
};

function readProtocolSchema<TValue = unknown>(name: string, entrypoint: object = protocol): ZodLikeSchema<TValue> {
  const value = (entrypoint as Record<string, unknown>)[name];
  expect(value).toMatchObject({
    parse: expect.any(Function),
    safeParse: expect.any(Function),
  });
  return value as ZodLikeSchema<TValue>;
}

describe('SCM repository clone protocol contracts', () => {
  it('keeps an address Git can clone when the text named the repository another way', () => {
    const provider = { id: 'azure', kind: 'azure-devops' as const, displayName: 'Azure DevOps', baseUrl: 'https://dev.azure.com/acme',
      nameWithOwner: 'acme/Shop/web', repositoryWebUrl: 'https://dev.azure.com/acme/Shop/_git/web' };
    const cloneUrl = (url: string) => {
      const resolved = scm.projectScmHostingRepositoryAddressV1({ kind: 'remote', url, protocol: 'https' }, provider);
      return resolved.kind === 'resolved' ? resolved.selector.repository.cloneUrl : resolved.kind;
    };
    expect(cloneUrl('https://dev.azure.com/acme/acme/Shop/web')).toBe('https://dev.azure.com/acme/Shop/_git/web');
    expect(cloneUrl('https://dev.azure.com/acme/Shop/_git/web.git')).toBe('https://dev.azure.com/acme/Shop/_git/web.git');
  });

  it('admits an exact commit or use-time latest stable on main for a fresh clone', () => {
    const request = { provider: { id: 'happier.scm.forge.github/github', kind: 'github', displayName: 'GitHub', baseUrl: 'https://github.com' },
      repository: { nameWithOwner: 'octocat/Hello-World' }, destinationParentPath: '/parent',
      destinationDirectoryName: 'checkout', protocol: 'https', confirmed: true, authorizationToken: 'clone-repository' };
    const initialCheckout = { branch: 'main', commit: '1'.repeat(40) };
    expect(scm.ScmRepositoryCloneInputSchema.safeParse({ ...request, initialCheckout }).success).toBe(true);
    expect(scm.ScmRepositoryCloneInputSchema.safeParse({ ...request, initialCheckout: { ...initialCheckout, branch: null } }).success).toBe(true);
    expect(scm.ScmRepositoryCloneInputSchema.safeParse({ ...request, initialCheckout: { branch: 'main', revision: 'latest-stable' } }).success).toBe(true);
    for (const invalid of [
      { branch: null, revision: 'latest-stable' },
      { branch: 'main', revision: 'latest-stable', commit: '1'.repeat(40) },
      { ...initialCheckout, commit: 'main' },
      { ...initialCheckout, commit: 'v1.0.0' },
      { ...initialCheckout, branch: 'feature' },
      { ...initialCheckout, force: true },
    ]) expect(scm.ScmRepositoryCloneInputSchema.safeParse({ ...request, initialCheckout: invalid }).success).toBe(false);
  });

  it('admits a saved Source locator without pretending its visibility has been discovered', () => {
    const selector = scm.ScmCredentialFreeRepositorySelectorV1Schema.parse({
      provider: { id: 'happier.scm.forge.github/github', kind: 'github', displayName: 'GitHub', baseUrl: 'https://github.com' },
      repository: { nameWithOwner: 'octocat/Hello-World', cloneUrl: 'https://github.com/octocat/Hello-World' }, protocol: 'https',
    });
    const parsed = scm.ScmRepositoryCloneInputSchema.parse({ ...selector, destinationParentPath: '/parent',
      destinationDirectoryName: 'checkout', confirmed: true, authorizationToken: 'clone-repository' });
    expect(parsed.repository.visibility).toBeUndefined();
    expect(parsed.provider.urlSafety).toEqual({ allowedSchemes: ['https:'] });
    expect(scm.ScmRepositoryCloneInputSchema.safeParse({ ...parsed,
      initialCheckout: { branch: 'feature/project-files' } }).success).toBe(true);
    expect(scm.ScmRepositoryCloneInputSchema.safeParse({ ...parsed,
      initialCheckout: { branch: '--upload-pack=unsafe' } }).success).toBe(false);
  });
  it('requires an explicit destination parent, safe child name, protocol preference, and user authorization', () => {
    const schema = readProtocolSchema<protocol.ScmRepositoryCloneInput>(
      'ScmRepositoryCloneInputSchema',
      scm,
    );
    expect(schema).toBe(protocol.ScmRepositoryCloneInputSchema);

    const parsed = schema.parse({
      provider: {
        id: 'github:github.com',
        kind: 'github',
        displayName: 'GitHub',
        baseUrl: 'https://github.com',
      },
      repository: {
        nameWithOwner: 'happier-dev/happier',
        webUrl: 'https://github.com/happier-dev/happier',
        visibility: 'public',
      },
      destinationParentPath: '/Users/example/Code',
      destinationDirectoryName: 'happier',
      protocol: 'auto',
      confirmed: true,
      authorizationToken: 'clone-repository',
    });

    expect(parsed.destinationParentPath).toBe('/Users/example/Code');
    expect(parsed.destinationDirectoryName).toBe('happier');
    expect(parsed.protocol).toBe('auto');
    expect(parsed.confirmed).toBe(true);
    expect(parsed.authorizationToken).toBe('clone-repository');

    expect(schema.safeParse({
      provider: parsed.provider,
      repository: parsed.repository,
      destinationParentPath: '~/Code',
      destinationDirectoryName: 'happier',
      protocol: 'https',
      confirmed: true,
      authorizationToken: 'clone-repository',
    }).success).toBe(false);

    expect(schema.safeParse({
      provider: parsed.provider,
      repository: parsed.repository,
      destinationParentPath: '/Users/example/Code',
      destinationDirectoryName: '../happier',
      protocol: 'https',
      confirmed: true,
      authorizationToken: 'clone-repository',
    }).success).toBe(false);

    expect(schema.safeParse({
      provider: parsed.provider,
      repository: parsed.repository,
      destinationParentPath: '/Users/example/Code',
      destinationDirectoryName: 'happier',
      protocol: 'https',
      confirmed: false,
      authorizationToken: 'clone-repository',
    }).success).toBe(false);
  });

  it('parses clone success responses with rediscovered SCM snapshot identity', () => {
    const schema = readProtocolSchema<protocol.ScmRepositoryCloneOutput>(
      'ScmRepositoryCloneOutputSchema',
    );

    const response = schema.parse({
      success: true,
      destinationPath: '/Users/example/Code/happier',
      cloneProtocol: 'https',
      cloneUrl: 'https://github.com/happier-dev/happier.git',
      repository: {
        provider: {
          id: 'github:github.com',
          kind: 'github',
          displayName: 'GitHub',
          baseUrl: 'https://github.com',
        },
        nameWithOwner: 'happier-dev/happier',
        webUrl: 'https://github.com/happier-dev/happier',
        cloneUrl: 'https://github.com/happier-dev/happier.git',
        sshUrl: 'git@github.com:happier-dev/happier.git',
        visibility: 'public',
        defaultBranch: 'main',
      },
      snapshot: {
        projectKey: 'git:/Users/example/Code/happier',
        fetchedAt: 1,
        repo: {
          isRepo: true,
          backendId: 'git',
          mode: '.git',
          rootPath: '/Users/example/Code/happier',
          remotes: [],
        },
        branch: {
          head: 'main',
          upstream: null,
          ahead: 0,
          behind: 0,
          detached: false,
        },
        capabilities: protocol.createScmCapabilities(),
        hasConflicts: false,
        entries: [],
        totals: {
          includedFiles: 0,
          pendingFiles: 0,
          untrackedFiles: 0,
          includedAdded: 0,
          includedRemoved: 0,
          pendingAdded: 0,
          pendingRemoved: 0,
        },
      },
    });

    expect(response.success).toBe(true);
    if (response.success) {
      expect(response.cloneProtocol).toBe('https');
      expect(response.snapshot?.repo.rootPath).toBe('/Users/example/Code/happier');
    }
  });
});

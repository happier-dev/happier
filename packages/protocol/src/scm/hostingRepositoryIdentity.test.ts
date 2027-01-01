import { describe, expect, expectTypeOf, it } from 'vitest';

import {
  buildScmHostingPullRequestWebUrl,
  matchScmHostingPullRequestWebUrl,
  normalizeScmHostingRepositoryIdentity,
  readScmHostingRepositoryIdentity,
  sameScmHostingRepositoryIdentity,
  type ScmHostingRepositoryIdentityV1,
} from './hostingRepositoryIdentity.js';

const GITHUB = Object.freeze({
  kind: 'github',
  baseUrl: 'https://github.com',
  nameWithOwner: 'acme/app',
});

describe('normalizeScmHostingRepositoryIdentity', () => {
  it('preserves a validated provider-kind literal while keeping untyped input broad', () => {
    const github = normalizeScmHostingRepositoryIdentity({
      kind: 'github',
      deployment: 'https://github.com',
      repository: 'Acme/App',
    });
    const broadInput: Readonly<{
      kind?: unknown;
      deployment?: unknown;
      repository?: unknown;
    }> = {
      kind: 'github',
      deployment: 'https://github.com',
      repository: 'Acme/App',
    };
    const broad = normalizeScmHostingRepositoryIdentity(broadInput);

    expectTypeOf(github).toEqualTypeOf<ScmHostingRepositoryIdentityV1<'github'> | null>();
    expectTypeOf(broad).toEqualTypeOf<ScmHostingRepositoryIdentityV1 | null>();
  });

  it('rejects a runtime provider kind outside the canonical vocabulary', () => {
    expect(normalizeScmHostingRepositoryIdentity({
      kind: 'gitea',
      deployment: 'https://forge.example',
      repository: 'acme/app',
    })).toBeNull();
  });

  it.each(['custom', 'unknown'] as const)(
    'preserves the %s provider kind and repository casing',
    (kind) => {
      expect(normalizeScmHostingRepositoryIdentity({
        kind,
        deployment: 'https://forge.example',
        repository: 'Acme/App',
      })).toEqual({
        kind,
        deployment: 'https://forge.example',
        repository: 'Acme/App',
      });
    },
  );
});

describe('readScmHostingRepositoryIdentity', () => {
  it('reads a joinable identity from a resolved hosting provider ref', () => {
    expect(readScmHostingRepositoryIdentity(GITHUB)).toEqual({
      kind: 'github',
      deployment: 'https://github.com',
      repository: 'acme/app',
    });
  });

  it('refuses a ref that never resolved a repository', () => {
    // A forge binding without `nameWithOwner` would otherwise produce a
    // deployment-only identity that matches every repository on that forge.
    expect(readScmHostingRepositoryIdentity({ ...GITHUB, nameWithOwner: undefined })).toBeNull();
    expect(readScmHostingRepositoryIdentity({ ...GITHUB, nameWithOwner: '   ' })).toBeNull();
    expect(readScmHostingRepositoryIdentity(null)).toBeNull();
  });

  it('refuses a ref whose base URL is unparseable or carries credentials', () => {
    expect(readScmHostingRepositoryIdentity({ ...GITHUB, baseUrl: 'not a url' })).toBeNull();
    expect(readScmHostingRepositoryIdentity({
      ...GITHUB,
      baseUrl: 'https://user:pass@forge.example',
    })).toBeNull();
  });

  it('keeps a self-managed deployment base path in the deployment half', () => {
    expect(readScmHostingRepositoryIdentity({
      kind: 'gitlab',
      baseUrl: 'https://forge.example/gitlab/',
      nameWithOwner: '/acme/team/app/',
    })).toEqual({
      kind: 'gitlab',
      deployment: 'https://forge.example/gitlab',
      repository: 'acme/team/app',
    });
  });

  it.each([
    ['github', 'Acme/App', 'acme/app'],
    ['gitlab', 'Acme/Team/App', 'acme/team/app'],
    ['bitbucket', 'Acme/App', 'acme/app'],
    ['azure-devops', 'AcmeOrg/Payments/Gateway', 'AcmeOrg/Payments/Gateway'],
  ] as const)('applies the %s repository addressing rule at the identity owner', (
    kind,
    repository,
    expectedRepository,
  ) => {
    expect(readScmHostingRepositoryIdentity({
      kind,
      baseUrl: kind === 'azure-devops'
        ? 'https://dev.azure.com/AcmeOrg'
        : `https://${kind}.example.com`,
      nameWithOwner: repository,
    })?.repository).toBe(expectedRepository);
  });
});

describe('buildScmHostingPullRequestWebUrl', () => {
  it.each([
    [{ kind: 'github', deployment: 'https://github.example', repository: 'acme/app' },
      'https://github.example/acme/app/pull/42'],
    [{ kind: 'gitlab', deployment: 'https://gitlab.example:9531/Group', repository: 'acme/team/app' },
      'https://gitlab.example:9531/Group/acme/team/app/-/merge_requests/42'],
    [{ kind: 'bitbucket', deployment: 'https://bitbucket.org', repository: 'acme/app' },
      'https://bitbucket.org/acme/app/pull-requests/42'],
    [{ kind: 'azure-devops', deployment: 'https://server.example:8443/tfs/Collection', repository: 'Collection/Team Space/Api%20' },
      'https://server.example:8443/tfs/Collection/Team%20Space/_git/Api%2520/pullrequest/42'],
  ] as const)('builds a browser route for $kind', (repository, url) => {
    expect(buildScmHostingPullRequestWebUrl(repository, 42)).toBe(url);
  });

  it('uses the explicit project within the same Azure deployment', () => {
    expect(buildScmHostingPullRequestWebUrl({
      kind: 'azure-devops',
      deployment: 'https://server.example/tfs/Collection',
      repository: 'Collection/Checkout/Repository',
    }, 7, 'Other/Target')).toBe('https://server.example/tfs/Collection/Other/_git/Target/pullrequest/7');
  });

  it.each(['../app', 'acme/..', 'acme//app', 'acme/app?query', 'acme/app#fragment', 'acme/a\\b'])(
    'rejects repository paths that would alter route structure: %s',
    (repository) => {
      expect(buildScmHostingPullRequestWebUrl({
        kind: 'gitlab', deployment: 'https://gitlab.example/base', repository,
      }, 42)).toBeNull();
    },
  );

  it('has no browser projection for unknown forges', () => {
    expect(buildScmHostingPullRequestWebUrl({
      kind: 'unknown', deployment: 'https://forge.example', repository: 'acme/app',
    }, 42)).toBeNull();
  });
});

describe('sameScmHostingRepositoryIdentity', () => {
  it('compares already-normalized repository identities exactly', () => {
    const left = readScmHostingRepositoryIdentity(GITHUB);
    const sameCanonicalRepository = readScmHostingRepositoryIdentity({
      kind: 'github',
      baseUrl: 'https://GitHub.com:443/',
      nameWithOwner: 'Acme/App',
    });
    const differentRepositoryBytes = {
      kind: 'github' as const,
      deployment: 'https://github.com',
      repository: 'Acme/App',
    };

    expect(sameScmHostingRepositoryIdentity(left, sameCanonicalRepository)).toBe(true);
    expect(sameScmHostingRepositoryIdentity(left, differentRepositoryBytes)).toBe(false);
  });

  it('separates a different repository, a different deployment and a different forge kind', () => {
    const left = readScmHostingRepositoryIdentity(GITHUB);
    expect(sameScmHostingRepositoryIdentity(
      left,
      readScmHostingRepositoryIdentity({ ...GITHUB, nameWithOwner: 'acme/other' }),
    )).toBe(false);
    expect(sameScmHostingRepositoryIdentity(
      left,
      readScmHostingRepositoryIdentity({ ...GITHUB, baseUrl: 'https://github.com:8443' }),
    )).toBe(false);
    expect(sameScmHostingRepositoryIdentity(
      left,
      readScmHostingRepositoryIdentity({ ...GITHUB, kind: 'gitlab' }),
    )).toBe(false);
  });

  it('separates two self-managed deployments that share an origin', () => {
    expect(sameScmHostingRepositoryIdentity(
      readScmHostingRepositoryIdentity({
        kind: 'gitlab',
        baseUrl: 'https://forge.example/gitlab',
        nameWithOwner: 'acme/app',
      }),
      readScmHostingRepositoryIdentity({
        kind: 'gitlab',
        baseUrl: 'https://forge.example/other',
        nameWithOwner: 'acme/app',
      }),
    )).toBe(false);
  });

  it('never matches an absent identity with itself', () => {
    expect(sameScmHostingRepositoryIdentity(null, null)).toBe(false);
  });
});

describe('matchScmHostingPullRequestWebUrl', () => {
  it.each([
    ['github', 'acme/app', 'https://github.com/Acme/App/pull/42'],
    ['gitlab', 'https://gitlab.example:9531/Group/acme/team/app', 'https://gitlab.example:9531/Group/acme/team/app/-/merge_requests/42'],
    ['gitlab', 'https://gitlab.example/Team%20Forge/acme/app', 'https://gitlab.example/Team%20Forge/acme/app/-/merge_requests/42'],
    ['bitbucket', 'acme/app', 'https://bitbucket.org/acme/app/pull-requests/42'],
    ['azure-devops', 'AcmeOrg/Team Space/Api%20', 'https://dev.azure.com/AcmeOrg/Team%20Space/_git/Api%2520/pullrequest/42'],
    ['azure-devops', 'Collection/Team Space/Api', 'https://server.example/tfs/Collection/Team%20Space/_git/Api/pullrequest/42'],
    ['azure-devops', 'acme/Api/Api', 'https://acme.visualstudio.com/_git/Api/pullrequest/42'],
  ])('reads the %s locator in %s', (providerId, repository, url) => {
    const locator = { providerId, repository, number: 42 };
    expect(matchScmHostingPullRequestWebUrl(locator, `${url}?view=1#detail`)).toBe(true);
    expect(matchScmHostingPullRequestWebUrl({ ...locator, number: 43 }, url)).toBe(false);
    expect(matchScmHostingPullRequestWebUrl({ ...locator, repository: `${repository}-other` }, url)).toBe(false);
  });

  it('distinguishes GitLab deployment and forge kind at the same pull request number', () => {
    const locator = { providerId: 'gitlab', repository: 'https://first.example/acme/app', number: 42 };
    expect(matchScmHostingPullRequestWebUrl(locator, 'https://second.example/acme/app/-/merge_requests/42')).toBe(false);
    expect(matchScmHostingPullRequestWebUrl(locator, 'https://first.example/acme/app/pull/42')).toBe(false);
    expect(matchScmHostingPullRequestWebUrl(locator, 'https://first.example/Acme/App/-/merge_requests/42')).toBeNull();
  });

  it('leaves unrecognized URLs and providers undecided', () => {
    const locator = { providerId: 'github', repository: 'acme/app', number: 42 };
    expect(matchScmHostingPullRequestWebUrl(locator, 'https://forge.example/acme/app/changes/42')).toBeNull();
    expect(matchScmHostingPullRequestWebUrl(locator, 'https://github.com/acme/a%2Fpp/pull/42')).toBeNull();
    expect(matchScmHostingPullRequestWebUrl({ ...locator, providerId: 'custom' }, 'https://github.com/acme/app/pull/42')).toBeNull();
  });
});

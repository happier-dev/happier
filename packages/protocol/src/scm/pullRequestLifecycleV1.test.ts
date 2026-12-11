import { expect, it } from 'vitest';
import { ScmHostingPullRequestLifecycleV1Schema } from './pullRequestLifecycleV1.js';

it('retains opaque provider author identities without inventing a login', () => {
    const occurrence = { id: '42', number: 42, action: 'opened', headSha: 'a'.repeat(40), headRef: 'feature', baseRef: 'main',
        baseRepository: { kind: 'bitbucket', deployment: 'https://bitbucket.org', repository: 'team/repo' }, headRepository: null,
        author: { id: '{12345678-1234-1234-1234-123456789012}', login: null, kind: 'unsupported' } };
    expect(ScmHostingPullRequestLifecycleV1Schema.parse(occurrence)).toEqual({ ...occurrence, authorAssociation: 'unknown' });
    expect(ScmHostingPullRequestLifecycleV1Schema.parse({ ...occurrence, author: { id: '123', login: 'octocat', kind: 'human' } }).author.login).toBe('octocat');
    expect(ScmHostingPullRequestLifecycleV1Schema.safeParse({ ...occurrence, author: { ...occurrence.author, id: '' } }).success).toBe(false);
});

it('accepts non-decimal opaque PR ids and non-40-hex commit ids in the neutral contract', () => {
    const base = {
        number: 12,
        action: 'opened' as const,
        headRef: 'feature/neutral',
        baseRef: 'main',
        baseRepository: { kind: 'gitlab', deployment: 'https://gitlab.example.com', repository: 'group/project' },
        headRepository: { kind: 'gitlab', deployment: 'https://gitlab.example.com', repository: 'group/project' },
        author: { id: 'user-uuid-1', login: 'alice', kind: 'human' as const },
    };
    const sha256 = 'b'.repeat(64);
    expect(ScmHostingPullRequestLifecycleV1Schema.parse({ ...base, id: 'gitlab:12345', headSha: sha256 })).toMatchObject({
        id: 'gitlab:12345',
        headSha: sha256,
        authorAssociation: 'unknown',
    });
    expect(ScmHostingPullRequestLifecycleV1Schema.parse({ ...base, id: 'pr-uuid-abc', headSha: 'jj:kntqzqwr' })).toMatchObject({
        id: 'pr-uuid-abc',
        headSha: 'jj:kntqzqwr',
    });
    expect(ScmHostingPullRequestLifecycleV1Schema.safeParse({ ...base, id: '', headSha: sha256 }).success).toBe(false);
    expect(ScmHostingPullRequestLifecycleV1Schema.safeParse({ ...base, id: 'gitlab:12345', headSha: '' }).success).toBe(false);
    expect(ScmHostingPullRequestLifecycleV1Schema.safeParse({ ...base, id: 'gitlab:12345', headSha: sha256, headRef: '' }).success).toBe(false);
});

it.each(['closed', 'merged'] as const)('accepts terminal %s facts with absent or null head metadata', action => {
    const base = {
        id: 'gitlab:12345',
        number: 12,
        action,
        baseRef: 'main',
        baseRepository: { kind: 'gitlab', deployment: 'https://gitlab.example.com', repository: 'group/project' },
        headRepository: null,
        author: { id: 'user-uuid-1', login: null, kind: 'unsupported' as const },
    };
    expect(ScmHostingPullRequestLifecycleV1Schema.parse(base)).toEqual({ ...base, authorAssociation: 'unknown' });
    expect(ScmHostingPullRequestLifecycleV1Schema.parse({ ...base, headSha: null, headRef: null })).toEqual({
        ...base,
        headSha: null,
        headRef: null,
        authorAssociation: 'unknown',
    });
});

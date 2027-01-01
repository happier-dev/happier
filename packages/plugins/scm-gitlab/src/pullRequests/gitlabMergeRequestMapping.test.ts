import type { ScmHostingProviderRef } from '@happier-dev/plugin-sdk/scm/hosting';
import { describe, expect, it } from 'vitest';

import { mapGitlabMergeRequest } from './gitlabMergeRequestMapping.js';

const provider: ScmHostingProviderRef = {
  id: 'scm.gitlab',
  kind: 'gitlab',
  displayName: 'GitLab',
  baseUrl: 'https://gitlab.com',
  nameWithOwner: 'happier-dev/mobile/app',
  urlSafety: { allowedSchemes: ['https:'] },
};

describe('GitLab merge request mapping', () => {
  it('maps GitLab MR fields to canonical pull request summary fields', async () => {
    expect(mapGitlabMergeRequest(provider, {
      iid: 17,
      id: 9917,
      title: 'Add GitLab MRs',
      web_url: 'https://gitlab.com/happier-dev/mobile/app/-/merge_requests/17',
      source_branch: 'feature/gitlab-mrs',
      target_branch: 'main',
      state: 'merged',
      created_at: '2026-10-01T12:00:00Z',
      merged_at: '2026-10-02T12:00:00Z',
      closed_at: null,
      diff_refs: { base_sha: 'base', head_sha: 'head' },
      merge_commit_sha: 'a'.repeat(40),
      description: 'body should not appear in summaries',
    })).toEqual({
      provider,
      number: 17,
      providerNativeId: '9917',
      title: 'Add GitLab MRs',
      url: 'https://gitlab.com/happier-dev/mobile/app/-/merge_requests/17',
      baseBranch: 'main',
      headBranch: 'feature/gitlab-mrs',
      state: 'merged',
      createdAtMs: Date.parse('2026-10-01T12:00:00Z'),
      mergedAtMs: Date.parse('2026-10-02T12:00:00Z'),
      baseSha: 'base',
      headSha: 'head',
      mergeCommitSha: 'a'.repeat(40),
    });
  });

  it('uses the actual squash commit when no merge commit exists and never substitutes the source head', () => {
    const raw = {
      iid: 17, title: 'Squashed MR', web_url: 'https://gitlab.com/happier-dev/mobile/app/-/merge_requests/17',
      source_branch: 'feature', target_branch: 'main', state: 'merged',
      diff_refs: { head_sha: 'c'.repeat(40) }, merge_commit_sha: null, squash_commit_sha: 'b'.repeat(40),
    };
    expect(mapGitlabMergeRequest(provider, raw)).toMatchObject({ headSha: 'c'.repeat(40), mergeCommitSha: 'b'.repeat(40) });
    expect(mapGitlabMergeRequest(provider, { ...raw, squash_commit_sha: null })).not.toHaveProperty('mergeCommitSha');
    expect(mapGitlabMergeRequest(provider, { ...raw, state: 'opened' })).not.toHaveProperty('mergeCommitSha');
  });

  it('names the head commit of a merge request GitLab has just created', () => {
    expect(mapGitlabMergeRequest(provider, {
      iid: 18, title: 'New MR', web_url: 'https://gitlab.com/happier-dev/mobile/app/-/merge_requests/18',
      source_branch: 'feature', target_branch: 'main', state: 'opened', diff_refs: null, sha: 'd'.repeat(40),
    })).toMatchObject({ headSha: 'd'.repeat(40) });
  });

  it('keeps native close time separate from absent merge time and omits invalid dates', () => {
    const mapped = mapGitlabMergeRequest(provider, {
      iid: 18,
      title: 'Closed MR',
      web_url: 'https://gitlab.com/happier-dev/mobile/app/-/merge_requests/18',
      source_branch: 'feature/closed',
      target_branch: 'main',
      state: 'closed',
      created_at: 'invalid',
      closed_at: '2026-10-02T12:00:00Z',
      merged_at: null,
    });
    expect(mapped).toMatchObject({ state: 'closed', closedAtMs: Date.parse('2026-10-02T12:00:00Z') });
    expect(mapped).not.toHaveProperty('createdAtMs');
    expect(mapped).not.toHaveProperty('mergedAtMs');
  });

  it('maps closed merged and unknown states without throwing', async () => {
    const basePayload = {
      iid: 18,
      title: 'Stateful MR',
      web_url: 'https://gitlab.com/happier-dev/mobile/app/-/merge_requests/18',
      source_branch: 'feature/state',
      target_branch: 'main',
    };

    expect(mapGitlabMergeRequest(provider, { ...basePayload, state: 'closed' })).toMatchObject({ state: 'closed' });
    expect(mapGitlabMergeRequest(provider, { ...basePayload, state: 'merged' })).toMatchObject({ state: 'merged' });
    expect(mapGitlabMergeRequest(provider, { ...basePayload, state: 'locked' })).toMatchObject({ state: 'unknown' });
  });

  it('maps same-project source repository identity for branch-context validation', async () => {
    expect(mapGitlabMergeRequest(provider, {
      iid: 20,
      id: 9920,
      title: 'Created GitLab MR',
      web_url: 'https://gitlab.com/happier-dev/mobile/app/-/merge_requests/20',
      source_branch: 'feature/gitlab-create',
      target_branch: 'main',
      source_project_id: 991,
      target_project_id: 991,
      state: 'opened',
    })).toMatchObject({
      headRepositoryNameWithOwner: 'happier-dev/mobile/app',
      isCrossRepository: false,
    });
  });

  it('returns null for invalid payloads and includes description only for detail mapping', async () => {
    expect(mapGitlabMergeRequest(provider, {
      iid: '17',
      title: 'Invalid MR',
      web_url: 'https://gitlab.com/happier-dev/mobile/app/-/merge_requests/17',
      source_branch: 'feature/gitlab-mrs',
      target_branch: 'main',
      state: 'opened',
    })).toBeNull();

    expect(mapGitlabMergeRequest(provider, {
      iid: 19,
      title: 'Detailed MR',
      web_url: 'https://gitlab.com/happier-dev/mobile/app/-/merge_requests/19',
      source_branch: 'feature/detail',
      target_branch: 'main',
      state: 'opened',
      description: 'detailed body',
    }, { includeDescription: true })).toMatchObject({
      description: 'detailed body',
    });
  });
});

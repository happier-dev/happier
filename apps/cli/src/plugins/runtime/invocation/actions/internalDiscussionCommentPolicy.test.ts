import { describe, expect, it, vi } from 'vitest';
import { GITHUB_TRIAGE_MUTATION_ACTION_IDS_V1, PLUGIN_MANIFEST as github } from '@happier-dev/plugins-scm-github/manifest';
import { BITBUCKET_TRIAGE_MUTATION_ACTION_IDS, manifest as bitbucket } from '@happier-dev/plugins-scm-bitbucket';
import { AZURE_DEVOPS_TRIAGE_MUTATION_ACTION_IDS, manifest as azure } from '@happier-dev/plugins-scm-azure-devops';
import { LINEAR_ACTIONS, LINEAR_PLUGIN_ID } from '@happier-dev/plugins-linear';
import { JIRA_ACTIONS, JIRA_PLUGIN_ID } from '@happier-dev/plugins-jira';
import { EXTERNAL_TASK_DISCUSSION_ID_PREFIX } from '@happier-dev/protocol/discussions/references';
import { blocksPublicProviderComment } from './internalDiscussionCommentPolicy';

// Each provider is its own package, and a build lacks one whose compile failed.
vi.mock('@happier-dev/plugins-scm-gitlab', () => { throw new Error('Cannot find package'); });

const discussionId = `${EXTERNAL_TASK_DISCUSSION_ID_PREFIX}1`;

describe('public provider comments from an internal Discussion', () => {
  it.each([
    [github.id, GITHUB_TRIAGE_MUTATION_ACTION_IDS_V1.issueComment],
    [bitbucket.id, BITBUCKET_TRIAGE_MUTATION_ACTION_IDS.createReviewComment],
    [azure.id, AZURE_DEVOPS_TRIAGE_MUTATION_ACTION_IDS.threadReply],
    [LINEAR_PLUGIN_ID, LINEAR_ACTIONS.comment],
    [JIRA_PLUGIN_ID, JIRA_ACTIONS.comment],
  ])('blocks %s while another provider is missing', async (pluginId, localId) => {
    await expect(blocksPublicProviderComment(discussionId, { pluginId, localId })).resolves.toBe(true);
    await expect(blocksPublicProviderComment(discussionId, { pluginId, localId: 'read-only' })).resolves.toBe(false);
  });

  it('leaves the Actions of any other plugin alone', async () => {
    await expect(blocksPublicProviderComment(discussionId, { pluginId: 'acme.notes', localId: 'comment' })).resolves.toBe(false);
  });
});

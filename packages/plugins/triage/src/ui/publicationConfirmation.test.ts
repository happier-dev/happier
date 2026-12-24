import { describe, expect, it } from 'vitest';
import { projectTargetActionApprovalInput, projectTargetActionApprovalOperandRows } from '@happier-dev/protocol/actions/actionApprovalPresentation';

import { AZURE_DEVOPS_PLUGIN } from '../../../scm-azure-devops/src/manifest.js';
import { BITBUCKET_PLUGIN } from '../../../scm-bitbucket/src/manifest.js';
import { GITHUB_PLUGIN } from '../../../scm-github/src/manifest.js';
import { GITLAB_PLUGIN } from '../../../scm-gitlab/src/manifest.js';

const VERDICT_PATH = 'publicationPlan.verdict.kind';

describe('the question before a review is published', () => {
  it.each([
    ['GitHub', GITHUB_PLUGIN], ['GitLab', GITLAB_PLUGIN], ['Azure DevOps', AZURE_DEVOPS_PLUGIN], ['Bitbucket', BITBUCKET_PLUGIN],
  ] as const)('names the verdict in the words of the Publish step on %s', (_forge, plugin) => {
    const fields = (plugin.manifest.contributes.actions ?? []).flatMap((action) =>
      action.confirmation?.inputFields?.some((field) => field.path === VERDICT_PATH) ? [action.confirmation.inputFields] : [])[0] ?? [];
    const shown = (kind: string) => projectTargetActionApprovalOperandRows(
      projectTargetActionApprovalInput({ publicationPlan: { verdict: { kind, body: 'Ready.' } } }, [])!, fields,
    ).find((row) => row.path === `input.${VERDICT_PATH}`)?.value;
    expect([shown('comment'), shown('approve'), shown('requestChanges')]).toEqual(['Comment', 'Approve', 'Request changes']);
  });
});

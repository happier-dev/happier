import { useEnvironmentName } from '@/components/projects/deployments/useEnvironmentName';
import { usePreferredLanguage } from '@/text/usePreferredLanguage';
import { readPluginEventTriggerApprovalEnvironmentId } from './approvalFieldValues';
import { readActionApprovalSubject } from './actionApprovalPresentation';
import { useApprovalReferenceReading, type ApprovalReferenceReading } from './approvalReferenceReading';
import { useIncomingDiscussionApprovalNames } from './useIncomingDiscussionApprovalNames';
import { useDeploymentEnvironmentDecision, useDeploymentRemovalProjectName } from './DeploymentReviewApprovalFacts';
import {
  readApprovalActionTitle,
  readApprovalArtifactTitleInput,
  resolveApprovalRequestTitle,
  type ApprovalRequestTitleInput,
} from './resolveApprovalRequestTitle';

export {
  readApprovalActionTitle,
  readApprovalArtifactTitleInput,
  resolveApprovalRequestTitle,
  type ApprovalRequestTitleInput,
};

export type ApprovalHomeAccountSubject = Readonly<{
  serverId: string;
  accountId: string;
  reading: ApprovalReferenceReading;
}>;

/** Row and page resolve the same declared subject through the same scoped reference reader. */
export function useApprovalRequestTitle(input: ApprovalRequestTitleInput, serverId: string | null) {
  usePreferredLanguage();
  const incomingDiscussionNames = useIncomingDiscussionApprovalNames(input, serverId);
  const reference = readActionApprovalSubject({ ...input, actionId: input.actionId ?? '' });
  const reading = useApprovalReferenceReading(reference, reference?.id ?? '', serverId);
  // A subject still being read is not a name yet; the title gains it once the read lands.
  const { name: triggerEnvironmentName } = useEnvironmentName(serverId, readPluginEventTriggerApprovalEnvironmentId(input));
  const environmentDecision = useDeploymentEnvironmentDecision(input, serverId)?.title ?? null;
  const removalProjectName = useDeploymentRemovalProjectName(input.preview, serverId);
  const title = resolveApprovalRequestTitle({ ...input, serverId, incomingDiscussionNames, triggerEnvironmentName, environmentDecision, removalProjectName,
      subject: reading.named && !reading.resolving ? reading.text : null });
  const homeAccountSubject: ApprovalHomeAccountSubject | undefined = reference?.kind === 'homeAccount' && serverId
    ? { serverId, accountId: reference.id, reading } : undefined;
  return { ...title, homeAccountSubject };
}

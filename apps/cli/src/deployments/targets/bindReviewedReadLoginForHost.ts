import { PluginError } from '@happier-dev/cli-common/plugins/errors';
import { isPluginError } from '@happier-dev/plugin-sdk/errors';
import type { ActionExecutorContext } from '@happier-dev/protocol';
import { DEPLOYMENT_BINDINGS_PREPARE_PHASE } from '../secrets/prepareDeploymentBindingsForHost';
import {
  invokeHostReviewedChildV1,
  type HostReviewedParentV1,
} from '@happier-dev/protocol/actions/executor/deploymentRoleChild';
import * as deploymentActions from '@happier-dev/protocol/deployments/deploymentActionIdsV1';
import { readDeploymentEnvironmentApprovalScopeV1 } from '@happier-dev/protocol/deployments/deploymentApprovalScopeV1';
import { DeploymentBindingsSetResultV1Schema } from '@happier-dev/protocol/deployments/deploymentActionsV1';
import {
  normalizeStrictJsonValue,
  sameStrictJsonValue,
} from '@happier-dev/protocol/json/strictJsonValue';

/** The Environment facts a reviewed read-login binding was approved against. */
export type ReviewedReadLoginBasisV1 = Readonly<{
  revision: number;
  controllerMachineId: string | null;
  targetLinkRevision: number;
  readOnlyBinding: unknown;
}>;

const refuse = (code: string): never => {
  throw new PluginError({ code });
};

/** Binds the reviewed read-only login through the admitted bindings child. */
export async function bindReviewedReadLoginForHost(
  input: Readonly<{
    parent: HostReviewedParentV1;
    context: ActionExecutorContext;
    executeChild: NonNullable<
      ActionExecutorContext['executeHostReviewedChildAction']
    >;
    environment: Parameters<
      typeof readDeploymentEnvironmentApprovalScopeV1
    >[0] &
      Readonly<{ serverId: string }>;
    targetLinkId: string;
    reviewed: ReviewedReadLoginBasisV1;
    secret: Readonly<{ ref: string; resourceRevision: number }>;
    signal: AbortSignal;
    readCurrent(): Promise<ReviewedReadLoginBasisV1>;
  }>,
): Promise<void> {
  const { parent, context, executeChild, environment, reviewed, signal } =
    input;
  const approval = readDeploymentEnvironmentApprovalScopeV1(environment);
  if ('ok' in approval)
    throw new PluginError({
      code: approval.errorCode,
      failureCause: approval.failureCause,
    });
  const bindAtRevision = async (expectedRevision: number) => {
    const result = await invokeHostReviewedChildV1({
      parent,
      context,
      environmentId: environment.id,
      ...(approval.scope ? { environmentApprovalScope: approval.scope } : {}),
      child: {
        action: deploymentActions.DEPLOYMENT_BINDINGS_SET_ACTION_ID_V1,
        role: deploymentActions.DEPLOYMENT_DATABASE_READ_ACCESS_BINDINGS_CHILD_ROLE_V1,
        input: normalizeStrictJsonValue({
          serverId: environment.serverId,
          environmentId: environment.id,
          expectedRevision,
          set: [
            {
              purpose: 'dataRole',
              targetLinkId: input.targetLinkId,
              role: 'readOnlyPassword',
              source: { kind: 'secret', ...input.secret },
            },
          ],
          remove: [],
        }),
      },
      execute: (value, childContext, actionId) =>
        executeChild(actionId, value, childContext),
    });
    if (!result.ok)
      throw new PluginError({
        code: result.errorCode,
        failureCause: result.failureCause,
      });
    const saved = DeploymentBindingsSetResultV1Schema.parse(result.result);
    if (!saved.ok) return refuse(saved.error);
  };
  try {
    await bindAtRevision(reviewed.revision);
  } catch (error) {
    signal.throwIfAborted();
    // Retry only a conflict the child refused in preparation, before it published its Environment
    // candidate under a fixed id. After publication a retry would get that stale candidate back and
    // commit it over another person's edit; that conflict goes to the person's recovery instead.
    if (
      !isPluginError(error) ||
      error.code !== 'deployment_conflict' ||
      error.data.failureCause?.phase !== DEPLOYMENT_BINDINGS_PREPARE_PHASE
    )
      throw error;
    const current = await input.readCurrent();
    // Retry the approved binding only while it still targets the same database.
    const { revision: _reviewedRevision, ...reviewedTarget } = reviewed;
    const { revision, ...currentTarget } = current;
    if (
      revision === reviewed.revision ||
      !sameStrictJsonValue(currentTarget, reviewedTarget)
    )
      throw error;
    await bindAtRevision(revision);
  }
}

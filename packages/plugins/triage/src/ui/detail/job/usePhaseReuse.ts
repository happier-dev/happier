import * as React from 'react';
import { PluginError } from '@happier-dev/plugin-sdk/errors';
import { isPluginActionApprovalRequestCreated } from '@happier-dev/plugin-sdk/actions';
import { INTERNAL_TASK_CREATE_ACTION_ID_V1, WORKFLOW_DEFINITION_CREATE_ACTION_ID_V1 } from '@happier-dev/plugin-sdk/protocol';
import { usePluginHostApi, usePluginTranslation, useSurfaceContext } from '@happier-dev/plugin-ui';
import { projectPluginActionRejectionV1, type PluginActionExecution } from '@happier-dev/plugin-ui/actionSettlement';
import { mintTriageOpaqueIdV1 } from '../../../opaqueId.js';
import { createPhaseReuseKeep, type PhaseReuseModel } from './phaseReuse.js';

export type PhaseReuseFailure = Extract<PluginActionExecution, { status: 'error' | 'outcomeUnknown' }>;

type Attempt = {
  model: PhaseReuseModel;
  keep: () => Promise<void>;
  status: 'idle' | 'saving' | 'failed' | 'kept';
  failure?: PhaseReuseFailure;
};

export function usePhaseReuse(phaseKey: string, stepName: string) {
  const host = usePluginHostApi();
  const text = usePluginTranslation();
  const { accountScope } = useSurfaceContext();
  const key = accountScope === undefined ? null : JSON.stringify([accountScope.serverId, accountScope.accountId, phaseKey]);
  const attempts = React.useRef(new Map<string, Attempt>());
  const [opened, setOpened] = React.useState<string | null>(null);
  const [, refresh] = React.useReducer((revision: number) => revision + 1, 0);
  const attempt = key !== null && key === opened ? attempts.current.get(key) : undefined;

  const open = (readModel: () => PhaseReuseModel | null) => {
    if (key === null) return;
    const existing = attempts.current.get(key);
    if (!existing || existing.status === 'idle') {
      const model = readModel();
      if (model === null) return;
      const { title, tasks } = model;
      const keep = createPhaseReuseKeep(mintTriageOpaqueIdV1(), async definitionId => {
        const result = await host.executeAction(WORKFLOW_DEFINITION_CREATE_ACTION_ID_V1, {
          definitionId, metadata: { title }, definition: {
            version: 1, inputs: [], defaults: {}, blocks: [{ kind: 'action', id: 'save-plan', name: stepName,
              actionId: INTERNAL_TASK_CREATE_ACTION_ID_V1, input: { plan: { kind: 'literal', value: { kind: 'workflow', title, tasks } } } }],
          },
        });
        if (isPluginActionApprovalRequestCreated(result)) throw new PluginError({ code: 'approval_required' });
      });
      attempts.current.set(key, { keep, model, status: 'idle' });
    }
    setOpened(key);
  };
  const close = () => {
    if (key !== null && attempt?.status === 'idle') attempts.current.delete(key);
    setOpened(null);
  };
  const keep = async () => {
    if (!attempt || attempt.status === 'saving' || attempt.status === 'kept') return;
    attempt.status = 'saving';
    attempt.failure = undefined;
    refresh();
    try {
      await attempt.keep();
      attempt.status = 'kept';
    } catch (error) {
      attempt.status = 'failed';
      const refusal = projectPluginActionRejectionV1(error, text);
      if (refusal.status === 'error' || refusal.status === 'outcomeUnknown') attempt.failure = refusal;
    } finally {
      refresh();
    }
  };
  return { open, close, keep, busy: attempt?.status === 'saving', kept: attempt?.status === 'kept',
    failure: attempt?.failure, model: attempt?.model ?? null };
}

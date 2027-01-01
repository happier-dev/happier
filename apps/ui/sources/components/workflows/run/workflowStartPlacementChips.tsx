import * as React from 'react';

import type { AgentInputExtraActionChip } from '@/components/sessions/agentInput/agentInputContracts';
import { createExecutionRunStartContentChip } from '@/components/sessions/runs/launcher/executionRunStartChips';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import type { Machine } from '@/sync/domains/state/storageTypes';
import type { WorkflowAuthoringTarget, WorkflowPoolProject } from '@/sync/domains/workflows/workflowProjectTarget';
import { t } from '@/text';
import {
  getWorkflowStartFolderChipPlacement,
  getWorkflowStartWhereChipPlacement,
} from '../workflowComposerControlPlacements';
import { WorkflowStartPlacementPicker } from '../editor/WorkflowProjectTargetControl';

/** The Machine chip's key: a composer that carries it already shows and changes where the start runs. */
export const WORKFLOW_START_WHERE_CHIP_KEY = 'workflow-start-where';
const WORKFLOW_START_FOLDER_CHIP_KEY = 'workflow-start-folder';

/**
 * A start composer's Machine chip and folder chip (owner 2026-11-12: two chips everywhere, as in New
 * Session), each opening New Session's picker with the workflow rules. With `onChange` they choose the
 * next start's place; without it they show a place already decided (an accepted Run) read-only.
 */
export function createWorkflowStartPlacementChips(
  params: Readonly<{
    target: WorkflowAuthoringTarget | null | undefined;
    /** The Machine Pool held for this start instead of `target`. */
    pool?: WorkflowPoolProject | null;
    machineName: string | null;
    machineHomeDir?: string | null;
    /** What the chips say: a saved cloud computer names itself, not the own computer beside it. */
    placeLabels: Readonly<{ machine: string | null; folder: string | null; projectFolder?: boolean }>;
    machines?: readonly Machine[];
    accountLifetime?: ServerAccountScopeLifetime | null;
    onChange?: (target: WorkflowAuthoringTarget) => void;
    /** The start can go to a Machine Pool, which picks the computer when the Run starts: the Machine chip offers them. */
    onChangePool?: (target: WorkflowPoolProject) => void;
    ownedMachinesOnly?: boolean;
    /** What the Machine chip says before a Machine is known; defaults to "Choose". */
    fallbackLabel?: string;
    testID: string;
    testIDPrefix: string;
  }>,
): readonly AgentInputExtraActionChip[] {
  const target = params.target ?? null;
  const shared = {
    purpose: 'workflow' as const,
    target,
    machineName: params.machineName,
    machineHomeDir: params.machineHomeDir ?? null,
    ...(params.machines === undefined ? {} : { machines: params.machines }),
    ...(params.accountLifetime === undefined
      ? {}
      : { accountLifetime: params.accountLifetime }),
    ...(params.onChange === undefined ? {} : { onChange: params.onChange }),
    ...(params.onChangePool === undefined ? {} : { onChangePool: params.onChangePool }),
    ...(params.pool ? { pool: params.pool } : {}),
    ...(params.placeLabels.projectFolder ? { projectFolder: { kind: 'project_folder' as const } } : {}),
    testIDPrefix: params.testIDPrefix,
  };
  const revision = JSON.stringify([
    target,
    params.pool ?? null,
    params.onChange !== undefined,
    params.machines?.length ?? null,
    params.ownedMachinesOnly === true,
    params.placeLabels.projectFolder === true,
  ]);
  // Until a Machine is set the folder chip waits in place, disabled, so nothing jumps (owner 2026-11-13).
  const folderLabel =
    target === null && !params.pool
      ? t('newSession.folder.chooseMachineFirst')
      : params.placeLabels.folder ?? t('newSession.folder.noFolder');
  const machine: AgentInputExtraActionChip = {
    ...createExecutionRunStartContentChip({
      key: WORKFLOW_START_WHERE_CHIP_KEY,
      controlId: 'machine',
      pending: true,
      icon: 'desktop',
      title: t('newSession.wizardSection.machine'),
      label:
        params.placeLabels.machine ??
        params.fallbackLabel ??
        t('workflows.page.where.choose'),
      testID: params.testID,
      disabled: params.onChange === undefined || params.machines === undefined,
      revision,
      renderContent: (args) => (
        <WorkflowStartPlacementPicker
          {...shared}
          picker="machine"
          ownedMachinesOnly={params.ownedMachinesOnly}
          args={args}
        />
      ),
    }),
    controlId: 'machine',
    placement: { ...getWorkflowStartWhereChipPlacement(), pending: true },
  };
  const folder: AgentInputExtraActionChip = {
    ...createExecutionRunStartContentChip({
      key: WORKFLOW_START_FOLDER_CHIP_KEY,
      controlId: 'path',
      pending: true,
      icon: 'folder',
      title: t('newSession.wizardSection.folder'),
      label: folderLabel,
      testID: `${params.testID}-folder`,
      disabled: params.onChange === undefined || target === null && !params.pool,
      revision,
      renderContent: (args) => (
        <WorkflowStartPlacementPicker {...shared} picker="folder" args={args} />
      ),
    }),
    controlId: 'path',
    placement: { ...getWorkflowStartFolderChipPlacement(), pending: true },
  };
  return [machine, folder];
}

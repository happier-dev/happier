import { readNonBlankOpaqueIdentifier } from '@happier-dev/protocol/strings/opaqueIdentifier';
import type { AgentAcpRuntimeDefinition } from '@happier-dev/plugin-sdk/agents/runtime';

import { asRecord } from '../../updates/content';
import type { AcpNativeChildUpdateContext, SessionUpdate } from '../../updates/types';

type Declaration = NonNullable<AgentAcpRuntimeDefinition['nativeChildActivity']>;

/** Project a declared metadata dialect onto the existing ACP tool and child transcript paths. */
export function createAcpNativeChildActivity(declaration: Declaration) {
  const { clientCapability, context, started, completed, stop } = declaration;
  const readContext = (update: unknown) => {
    const meta = asRecord(asRecord(update)?._meta);
    if (meta?.[started.metaKey] || meta?.[completed.metaKey]) return null;
    const childId = readNonBlankOpaqueIdentifier(asRecord(meta?.[context.metaKey])?.[context.childIdKey]);
    return childId === context.rootId ? null : childId;
  };
  return {
    clientCapabilities: {
      [clientCapability]: true as const,
      ...(stop ? { [stop.clientCapability]: true as const } : {}),
    },
    readContext,
    canStop(agentCapabilities: unknown) {
      return stop !== undefined && asRecord(asRecord(agentCapabilities)?._meta)?.[stop.clientCapability] === true;
    },
    stop,
    prepareToolUpdate(
      update: SessionUpdate,
      context: AcpNativeChildUpdateContext | undefined,
      isRunningChild: (id: string) => boolean,
    ): SessionUpdate | null {
      const meta = asRecord(update._meta);
      // Only a correlated native start can create a controllable child.
      const { nativeSubagent: _nativeSubagent, ...toolMetadata } = asRecord(update.toolMetadata) ?? {};
      const ordinaryUpdate = Object.hasOwn(update, 'toolMetadata') ? { ...update, toolMetadata } : update;
      const completion = asRecord(meta?.[completed.metaKey]);
      if (completion) {
        const childId = readNonBlankOpaqueIdentifier(completion[completed.childIdKey]);
        const success = completion[completed.successKey];
        if (!childId || childId !== update.toolCallId || typeof success !== 'boolean') return null;
        if (!context?.turnId && !isRunningChild(childId)) return null;
        const summary = completion[completed.summaryKey];
        return {
          ...ordinaryUpdate,
          status: success ? 'completed' : 'failed',
          ...(typeof summary === 'string' ? { rawOutput: { output: summary } } : {}),
        };
      }
      const start = asRecord(meta?.[started.metaKey]);
      if (start) {
        const childId = readNonBlankOpaqueIdentifier(start[started.childIdKey]);
        if (!childId || childId !== update.toolCallId) return null;
        const title = start[started.labelKey];
        const prompt = start[started.promptKey];
        return {
          ...update,
          status: 'in_progress',
          ...(typeof title === 'string' ? { title } : {}),
          ...(typeof prompt === 'string' ? { rawInput: { prompt } } : {}),
          toolMetadata: { ...toolMetadata, nativeSubagent: { kind: 'launch' } },
        };
      }
      const launchToolCallId = context?.launchToolCallId;
      if (launchToolCallId && !context?.turnId && !isRunningChild(launchToolCallId)) return null;
      return launchToolCallId
        ? { ...update, toolMetadata: { ...toolMetadata, nativeSubagent: { kind: 'childTool', launchToolCallId } } }
        : ordinaryUpdate;
    },
  };
}

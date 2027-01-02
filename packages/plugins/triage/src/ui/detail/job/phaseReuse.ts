import type { TriageEntryRefV1 } from '@happier-dev/triage-protocol/v1';
import { isInternalTaskReferenceV1 } from '../../../internalTasks/identity.js';
import { triageEntryRowKey } from '../../../projection/listWindow.js';
import { readTriageJobProgressPieces, type TriageJobModel } from './jobModel.js';
import { comparePhaseFinishTime, readFinishedPhaseMembers } from './phaseCameBackModel.js';

export function readPhaseReuse(model: TriageJobModel, phase = readFinishedPhaseMembers(model), options?: Readonly<{
  readIssue?: (ref: TriageEntryRefV1) => { designation: string | null } | undefined;
  personName?: (accountId: string) => string | undefined;
}>) {
  if (phase === null || model.readPhaseRecipe === undefined) return null;
  const members = phase.tasks.filter(task => task.state !== 'canceled').sort((left, right) =>
    Number(left.state !== 'completed') - Number(right.state !== 'completed') || comparePhaseFinishTime(left, right));
  if (members.length === 0) return null;
  const readRecipe = model.readPhaseRecipe;
  const ids = new Map(members.map(({ key }, index) => [key, `task-${index + 1}`]));
  const internalKeys = new Set(phase.members.map(({ key }) => key));
  const groups = new Map(model.phases.filter(({ task }) => task !== null).map(group => [group.key, group]));
  const agentCounts = new Map<string | undefined, { agent?: string; brandPluginId?: string; count: number }>();
  const people = new Map<string, { name: string | null; count: number }>();
  const issues = new Map<string, { source: string; label: string }>();
  let waitsLeftOut = 0;
  const tasks = members.map(({ key, blockers, outsideRef }) => {
    const { title, howTested, agent, completedBy } = readRecipe(key);
    const count = agentCounts.get(agent?.agent);
    if (count) count.count++;
    else agentCounts.set(agent?.agent, { ...agent, count: 1 });
    if (completedBy) {
      const current = people.get(completedBy.accountId);
      if (current) current.count++;
      else {
        const name = completedBy.name !== undefined ? completedBy.name : options?.personName?.(completedBy.accountId);
        if (name !== undefined) people.set(completedBy.accountId, { name, count: 1 });
      }
    }
    if (outsideRef?.kindId === 'issue') {
      const issueKey = triageEntryRowKey(outsideRef);
      if (!issues.has(issueKey)) {
        const label = options?.readIssue?.(outsideRef)?.designation;
        if (label) issues.set(issueKey, { source: outsideRef.source.pluginId, label });
      }
    }
    const seen = new Set<string>();
    const blockedBy = new Set<string>();
    let hasOutsideWait = false;
    for (const ref of blockers) {
      const blockerKey = triageEntryRowKey(ref);
      if (seen.has(blockerKey)) continue;
      seen.add(blockerKey);
      const id = ids.get(blockerKey);
      const group = groups.get(blockerKey);
      if (id !== undefined) {
        blockedBy.add(id);
      } else if (group !== undefined) {
        for (const piece of readTriageJobProgressPieces(group)) {
          const memberId = ids.get(piece.key);
          if (memberId !== undefined) blockedBy.add(memberId);
        }
      } else if (!internalKeys.has(blockerKey) && (isInternalTaskReferenceV1(ref) ? model.canReadPhaseBlocker?.(ref) : options?.readIssue?.(ref))) {
        hasOutsideWait = true;
      }
    }
    if (hasOutsideWait) waitsLeftOut++;
    return { id: ids.get(key)!, title,
      ...(howTested === undefined ? {} : { howTested }),
      ...(blockedBy.size === 0 ? {} : { blockedBy: [...blockedBy] }),
      ...(agent === undefined ? {} : { agent: { kind: 'backend' as const, backendId: agent.agent } }),
    };
  });
  return { title: readRecipe(model.root.key).title, tasks, waiting: tasks.filter(task => task.blockedBy !== undefined).length,
    agentCounts: [...agentCounts.values()],
    ...(people.size ? { people: [...people.values()] } : {}),
    ...(issues.size ? { issues: [...issues.values()] } : {}),
    ...(waitsLeftOut ? { waitsLeftOut } : {}),
  };
}

export type PhaseReuseModel = NonNullable<ReturnType<typeof readPhaseReuse>>;

export function createPhaseReuseKeep(definitionId: string, create: (id: string) => Promise<void>) {
  let created = false;
  let pending: Promise<void> | undefined;
  return () => pending ??= (async () => {
    if (!created) {
      await create(definitionId);
      created = true;
    }
  })().finally(() => { pending = undefined; });
}

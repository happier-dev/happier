import type { AutomationWorkerAssignmentsResponse } from './automationTypes';

type Assignment = AutomationWorkerAssignmentsResponse['assignments'][number];

export function createAutomationAssignmentCache() {
  let assignments = new Map<string, Assignment>();

  return {
    replace(nextAssignments: readonly Assignment[]): void {
      assignments = new Map(nextAssignments.map(row => [row.automationId, row]));
    },

    reconcile(automationId: string, assignment: Assignment | undefined): void {
      if (assignment) assignments.set(automationId, assignment);
      else assignments.delete(automationId);
    },

    get(automationId: string): Assignment | undefined {
      return assignments.get(automationId);
    },

    get size(): number {
      return assignments.size;
    },

    getAll(): Iterable<Assignment> {
      return assignments.values();
    },

    readResidency(): 'active' | 'settled' | 'unknown' {
      let unknown = false;
      for (const assignment of assignments.values()) {
        if (assignment.keepsMachineInUse === true) return 'active';
        if (assignment.keepsMachineInUse === undefined) unknown = true;
      }
      return unknown ? 'unknown' : 'settled';
    },
  };
}

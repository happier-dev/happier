/**
 * What a call does to the work, by the catalog's canonical tool name (`components/tools/catalog`): it reads,
 * edits, searches, runs something or looks something up. Everything else (questions, plans, subagents, MCP
 * tools) is `other`. The one owner for this classification: the call header leads a work call with its purpose
 * (`resolveToolHeaderTextPresentation`), and the Tool calls group digests its calls by it (#996).
 */
export type ToolWorkKind = 'read' | 'edit' | 'search' | 'run' | 'web' | 'other';

const TOOL_WORK_KIND_BY_NAME: Readonly<Record<string, ToolWorkKind>> = {
    Read: 'read', read: 'read', NotebookRead: 'read', LS: 'read',
    Edit: 'edit', MultiEdit: 'edit', Write: 'edit', Patch: 'edit', Diff: 'edit', NotebookEdit: 'edit', Delete: 'edit',
    Glob: 'search', Grep: 'search', CodeSearch: 'search',
    Bash: 'run', Script: 'run',
    WebFetch: 'web', WebSearch: 'web',
};

export function resolveToolWorkKind(normalizedToolName: string): ToolWorkKind {
    return TOOL_WORK_KIND_BY_NAME[normalizedToolName] ?? 'other';
}

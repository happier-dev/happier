import { join } from 'node:path';
import type { Kind } from './kit';
import type { ModelRequest, Step } from './model';
const OLD = Boolean(process.env.OLDGROK);
type Tool = NonNullable<Step['tool']>;
/** How each program calls its own tools, as its real tool list says (out/<kind>-tools.json). */
export const bashTool = (kind: Kind, command: string): Tool => kind === 'codex'
  ? { name: 'exec', input: `const r = await tools.exec_command({ cmd: ${JSON.stringify(command)} }); text(JSON.stringify(r));` }
  : kind === 'fx' ? { name: 'shell', input: { action: 'run', command } } : kind === 'goose' ? { name: 'shell', input: { command } }
  : { name: { claude: 'Bash', codebuddy: 'Bash', kimi: 'Bash', oc2: 'shell', qwen: 'run_shell_command', gemini: 'run_shell_command', grok: OLD ? 'run_terminal_command' : 'Shell' }[kind as string] ?? 'bash',
    input: kind === 'pi' || kind === 'omp' || kind === 'kimi' ? { command } : { command, description: 'Write a file', ...(kind === 'qwen' ? { is_background: false } : {}) } };
export const readTool = (kind: Kind, cwd: string): Tool => { const file = join(cwd, 'sample.txt'); return kind === 'codex' ? { name: 'exec', input: 'text("ok")' }
  : ({ claude: { name: 'Read', input: { file_path: file } }, codebuddy: { name: 'Read', input: { file_path: file } }, fx: { name: 'read_file', input: { path: file } }, goose: { name: 'tree', input: { path: cwd } }, pi: { name: 'read', input: { path: file } }, oc1: { name: 'read', input: { filePath: file } }, oc2: { name: 'read', input: { path: 'sample.txt' } },
    qwen: { name: 'read_file', input: { file_path: file } }, gemini: { name: 'read_file', input: { file_path: file } }, kimi: { name: 'Read', input: { path: file } }, copilot: { name: 'view', input: { path: file } },
    grok: OLD ? { name: 'read_file', input: { target_file: file } } : { name: 'Read', input: { path: file } }, omp: { name: 'read', input: { path: file } }, kilo: { name: 'read', input: { filePath: file } } } as Record<string, Tool>)[kind]!; };
export const childTool = (kind: Kind, background = false): Tool | null => { const prompt = 'CHILDTASK say the word'; const description = 'Look it up'; return ({
  claude: { name: 'Agent', input: { description, prompt, subagent_type: 'general-purpose', run_in_background: background } },
  codex: { name: 'spawn_agent', namespace: 'collaboration', input: { message: prompt, task_name: 'look', fork_turns: 'none' } },
  oc1: { name: 'task', input: { description, prompt, subagent_type: 'general', ...(background ? { background } : {}) } },
  oc2: { name: 'subagent', input: { description, prompt, agent: 'general', ...(background ? { background } : {}) } },
  kimi: { name: 'Agent', input: { description, prompt, run_in_background: background } }, codebuddy: { name: 'Agent', input: { description, prompt, subagent_type: 'general-purpose', run_in_background: background } }, goose: { name: 'delegate', input: { instructions: prompt, ...(background ? { async: true } : {}) } },
  copilot: { name: 'task', input: { description, prompt, name: 'look', agent_type: 'general-purpose', mode: background ? 'background' : 'sync' } },
  grok: OLD ? { name: 'spawn_subagent', input: { description, prompt, background } } : { name: 'Task', input: { description, prompt, subagent_type: 'generalPurpose', run_in_background: background } },
  omp: { name: 'task', input: { context: 'none', tasks: [{ id: 'look', name: 'look', description, assignment: prompt, prompt, task: prompt }] } },
  gemini: { name: 'invoke_agent', input: { agent_name: 'generalist', prompt } },
  kilo: { name: 'task', input: { description, prompt, subagent_type: 'general', ...(background ? { background } : {}) } },
} as Record<string, Tool>)[kind] ?? null; };
export const questionTool = (kind: Kind): Tool | null => { const options = [{ label: 'Preview', description: 'For the team' }, { label: 'Production', description: 'For everybody' }]; const question = 'Where should it go?';
  const claude = { questions: [{ question, header: 'Target', multiSelect: false, options }] }; return ({
  claude: { name: 'AskUserQuestion', input: claude }, kimi: { name: 'AskUserQuestion', input: { questions: [{ question, header: 'Target', multi_select: false, options }] } }, qwen: { name: 'ask_user_question', input: claude }, grok: OLD ? { name: 'ask_user_question', input: claude } : { name: 'AskQuestion', input: { title: 'Target', questions: [{ id: 'target', prompt: question, options: [{ id: 'preview', label: 'Preview' }, { id: 'production', label: 'Production' }] }] } },
  oc1: { name: 'question', input: { questions: [{ question, header: 'Target', options }] } }, oc2: { name: 'question', input: { questions: [{ question, header: 'Target', options }] } }, kilo: { name: 'question', input: { questions: [{ question, header: 'Target', options }] } },
  copilot: { name: 'ask_user', input: { message: question, requestedSchema: { type: 'object', properties: { target: { type: 'string', title: 'Target', enum: ['Preview', 'Production'] } }, required: ['target'] } } },
  codebuddy: { name: 'DeferExecuteTool', input: { toolName: 'AskUserQuestion', params: claude } }, fx: { name: 'ask_user_question', input: { questions: [{ question, options }] } },
  codex: { name: 'request_user_input_async', input: { questions: [{ title: question, options: ['Preview', 'Production'] }] } },
} as Record<string, Tool>)[kind] ?? null; };

const parts = (m: any): any[] => { const c = m?.content ?? m?.parts ?? []; return typeof c === 'string' ? [{ type: 'text', text: c }] : Array.isArray(c) ? c : [c]; };
/** Where the conversation stands, read from the request alone, so that retries and side requests don't disturb the script: the last of our marked messages, and what came after it. */
export function where(q: ModelRequest, mark = /MSG[A-Z]/g) {
  let last = ''; let tools = 0; let spoke = 0; const marks: string[] = [];
  for (const m of q.messages) {
    const tool = m.role === 'tool' || /_output$/.test(m.type ?? '') || parts(m).some(p => p?.type === 'tool_result' || p?.functionResponse);
    if (tool) { tools += 1; }
    if (m.role === 'assistant' || m.role === 'model') { spoke += 1; }
    if ((m.role === 'user' || m.role === undefined && m.type === 'message') && !tool || tool && parts(m).some(p => p?.type === 'text')) {
      const text = parts(m).filter(p => p?.type !== 'tool_result').map(p => p?.text ?? '').join('\n'); const found = [...text.matchAll(mark)].map(x => x[0]);
      if (found.length) { last = found.at(-1)!; marks.push(...found); if (!tool) { tools = 0; spoke = 0; } }
    }
  }
  const tail = JSON.stringify(q.messages.at(-1) ?? ''); const all = JSON.stringify(q.messages);
  return { last, tools, spoke, marks, tail, all };
}

/** Writes a file with the program's own file tool. */
export const writeTool = (kind: Kind, path: string, content = 'x\n'): Tool => ({
  claude: { name: 'Write', input: { file_path: path, content } }, codebuddy: { name: 'Write', input: { file_path: path, content } }, kimi: { name: 'Write', input: { path, content } }, copilot: { name: 'create', input: { path, file_text: content } },
  grok: { name: 'Write', input: { path, contents: content } }, omp: { name: 'write', input: { path, content } }, qwen: { name: 'write_file', input: { file_path: path, content } }, gemini: { name: 'write_file', input: { file_path: path, content } },
  kilo: { name: 'write', input: { filePath: path, content } }, fx: { name: 'write_file', input: { path, content } }, goose: { name: 'write', input: { path, content } }, oc1: { name: 'write', input: { filePath: path, content } }, pi: { name: 'write', input: { path, content } },
} as Record<string, Tool>)[kind]!;

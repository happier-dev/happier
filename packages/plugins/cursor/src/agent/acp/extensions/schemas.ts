export type SafeParseResult<T> =
  | Readonly<{ success: true; data: T }>
  | Readonly<{ success: false; error: Error }>;

type StrictSchema<T> = Readonly<{
  safeParse(value: unknown): SafeParseResult<T>;
  parse(value: unknown): T;
}>;

function createSchema<T>(parser: (value: unknown) => T | null, label: string): StrictSchema<T> {
  const safeParse = (value: unknown): SafeParseResult<T> => {
    const data = parser(value);
    return data === null
      ? { success: false, error: new Error(`Invalid ${label}`) }
      : { success: true, data };
  };
  return Object.freeze({
    safeParse,
    parse(value: unknown): T {
      const res = safeParse(value);
      if (!res.success) throw res.error;
      return res.data;
    },
  });
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

const OPAQUE_ID_MAX = 512;
const SHORT_TEXT_MAX = 16 * 1024;
const TASK_PROMPT_MAX = 64 * 1024;
const LONG_TEXT_MAX = 1024 * 1024;
const TODO_LIMIT = 2_000;
const QUESTION_LIMIT = 256;

function parseOpaqueId(value: unknown): string | null {
  if (typeof value !== 'string' || value.length < 1 || value.length > OPAQUE_ID_MAX || value.trim().length === 0) {
    return null;
  }
  return value;
}

function parseShortText(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (trimmed.length < 1 || trimmed.length > SHORT_TEXT_MAX) return null;
  return trimmed;
}

function parseOptionalShortText(value: unknown): string | undefined | null {
  if (value === undefined) return undefined;
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (trimmed.length > SHORT_TEXT_MAX) return null;
  return trimmed;
}

function parseOptionalExactShortText(value: unknown): string | undefined | null {
  if (value === undefined) return undefined;
  if (typeof value !== 'string' || value.length > SHORT_TEXT_MAX || value.trim().length === 0) return null;
  return value;
}

function parseOptionalLongText(value: unknown): string | undefined | null {
  if (value === undefined) return undefined;
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (trimmed.length > LONG_TEXT_MAX) return null;
  return trimmed;
}

export type CursorTodoInput = {
  id?: string;
  content?: string;
  title?: string;
  status?: string;
};

export type CursorUpdateTodosRequest = {
  toolCallId?: string;
  merge?: boolean;
  todos: CursorTodoInput[];
};

export type CursorQuestionOption = {
  id: string;
  label: string;
};

export type CursorQuestion = {
  id: string;
  prompt: string;
  options?: CursorQuestionOption[];
  allowMultiple?: boolean;
};

export type CursorAskQuestionRequest = {
  toolCallId?: string;
  title?: string;
  questions: CursorQuestion[];
};

export type CursorAskQuestionResponse = {
  outcome:
    | { outcome: 'answered'; answers: Array<{ questionId: string; selectedOptionIds: string[] }> }
    | { outcome: 'skipped'; reason?: string }
    | { outcome: 'cancelled' };
};

export type CursorPlanPhase = {
  name?: string;
  todos?: CursorTodoInput[];
};

export type CursorCreatePlanRequest = {
  toolCallId?: string;
  name?: string;
  overview?: string;
  isProject?: boolean;
  plan?: string;
  todos?: CursorTodoInput[];
  phases?: CursorPlanPhase[];
};

export type CursorCreatePlanResponse = {
  outcome:
    | { outcome: 'accepted'; planUri?: string }
    | { outcome: 'rejected'; reason?: string }
    | { outcome: 'cancelled' };
};

export type CursorTaskNotification = {
  toolCallId?: string;
  description?: string;
  prompt?: string;
  subagentType?: string | { custom: string };
  model?: string;
  agentId?: string;
  durationMs?: number;
};

export type CursorGenerateImageNotification = {
  toolCallId?: string;
  filePath?: string;
  description?: string;
  referenceImagePaths?: string[];
};

function parseTodo(value: unknown): CursorTodoInput | null {
  if (!isPlainRecord(value)) return null;
  let id: string | undefined;
  if (value.id !== undefined) {
    const parsed = parseOpaqueId(value.id);
    if (parsed === null) return null;
    id = parsed;
  }
  let content: string | undefined;
  if (value.content !== undefined) {
    const parsed = parseShortText(value.content);
    if (parsed === null) return null;
    content = parsed;
  }
  let title: string | undefined;
  if (value.title !== undefined) {
    const parsed = parseShortText(value.title);
    if (parsed === null) return null;
    title = parsed;
  }
  let status: string | undefined;
  if (value.status !== undefined) {
    if (typeof value.status !== 'string') return null;
    const trimmed = value.status.trim();
    if (trimmed.length < 1 || trimmed.length > 64) return null;
    status = trimmed;
  }
  if (content === undefined && title === undefined) return null;
  const out: CursorTodoInput = {};
  if (id !== undefined) out.id = id;
  if (content !== undefined) out.content = content;
  if (title !== undefined) out.title = title;
  if (status !== undefined) out.status = status;
  return out;
}

function parseTodoList(value: unknown): CursorTodoInput[] | null {
  if (!Array.isArray(value) || value.length > TODO_LIMIT) return null;
  const out: CursorTodoInput[] = [];
  for (const item of value) {
    const parsed = parseTodo(item);
    if (parsed === null) return null;
    out.push(parsed);
  }
  return out;
}

export const cursorOpaqueIdSchema: StrictSchema<string> = createSchema(parseOpaqueId, 'CursorOpaqueId');
export const cursorTodoSchema: StrictSchema<CursorTodoInput> = createSchema(parseTodo, 'CursorTodo');

export const cursorUpdateTodosRequestSchema: StrictSchema<CursorUpdateTodosRequest> = createSchema((value) => {
  if (!isPlainRecord(value)) return null;
  let toolCallId: string | undefined;
  if (value.toolCallId !== undefined) {
    const parsed = parseOpaqueId(value.toolCallId);
    if (parsed === null) return null;
    toolCallId = parsed;
  }
  if (value.merge !== undefined && typeof value.merge !== 'boolean') return null;
  const todos = parseTodoList(value.todos);
  if (todos === null) return null;
  const out: CursorUpdateTodosRequest = { todos };
  if (toolCallId !== undefined) out.toolCallId = toolCallId;
  if (value.merge !== undefined) out.merge = value.merge;
  return out;
}, 'CursorUpdateTodosRequest');

export const cursorAskQuestionRequestSchema: StrictSchema<CursorAskQuestionRequest> = createSchema((value) => {
  if (!isPlainRecord(value)) return null;
  let toolCallId: string | undefined;
  if (value.toolCallId !== undefined) {
    const parsed = parseOpaqueId(value.toolCallId);
    if (parsed === null) return null;
    toolCallId = parsed;
  }
  const title = parseOptionalShortText(value.title);
  if (title === null) return null;
  if (!Array.isArray(value.questions) || value.questions.length < 1 || value.questions.length > QUESTION_LIMIT) return null;
  const questions: CursorQuestion[] = [];
  for (const rawQ of value.questions) {
    if (!isPlainRecord(rawQ)) return null;
    const id = parseOpaqueId(rawQ.id);
    const prompt = parseShortText(rawQ.prompt);
    if (id === null || prompt === null) return null;
    let options: CursorQuestionOption[] | undefined;
    if (rawQ.options !== undefined) {
      if (!Array.isArray(rawQ.options) || rawQ.options.length > QUESTION_LIMIT) return null;
      options = [];
      for (const rawOpt of rawQ.options) {
        if (!isPlainRecord(rawOpt)) return null;
        const optId = parseOpaqueId(rawOpt.id);
        const optLabel = parseShortText(rawOpt.label);
        if (optId === null || optLabel === null) return null;
        options.push({ id: optId, label: optLabel });
      }
    }
    if (rawQ.allowMultiple !== undefined && typeof rawQ.allowMultiple !== 'boolean') return null;
    const q: CursorQuestion = { id, prompt };
    if (options !== undefined) q.options = options;
    if (rawQ.allowMultiple !== undefined) q.allowMultiple = rawQ.allowMultiple;
    questions.push(q);
  }
  const out: CursorAskQuestionRequest = { questions };
  if (toolCallId !== undefined) out.toolCallId = toolCallId;
  if (title !== undefined) out.title = title;
  return out;
}, 'CursorAskQuestionRequest');

export const cursorAskQuestionResponseSchema: StrictSchema<CursorAskQuestionResponse> = createSchema((value) => {
  if (!isPlainRecord(value) || !isPlainRecord(value.outcome)) return null;
  const outcome = value.outcome;
  if (outcome.outcome === 'answered') {
    if (!Array.isArray(outcome.answers) || outcome.answers.length > QUESTION_LIMIT) return null;
    const answers: Array<{ questionId: string; selectedOptionIds: string[] }> = [];
    for (const rawAnswer of outcome.answers) {
      if (!isPlainRecord(rawAnswer)) return null;
      const questionId = parseOpaqueId(rawAnswer.questionId);
      if (questionId === null || !Array.isArray(rawAnswer.selectedOptionIds) || rawAnswer.selectedOptionIds.length > QUESTION_LIMIT) return null;
      const selectedOptionIds: string[] = [];
      for (const optId of rawAnswer.selectedOptionIds) {
        if (typeof optId !== 'string' || optId.length < 1 || optId.length > SHORT_TEXT_MAX || optId.trim().length === 0) return null;
        selectedOptionIds.push(optId);
      }
      answers.push({ questionId, selectedOptionIds });
    }
    return { outcome: { outcome: 'answered', answers } };
  }
  if (outcome.outcome === 'skipped') {
    const reason = parseOptionalShortText(outcome.reason);
    if (reason === null) return null;
    return { outcome: reason === undefined ? { outcome: 'skipped' } : { outcome: 'skipped', reason } };
  }
  if (outcome.outcome === 'cancelled') {
    return { outcome: { outcome: 'cancelled' } };
  }
  return null;
}, 'CursorAskQuestionResponse');

export const cursorCreatePlanRequestSchema: StrictSchema<CursorCreatePlanRequest> = createSchema((value) => {
  if (!isPlainRecord(value)) return null;
  let toolCallId: string | undefined;
  if (value.toolCallId !== undefined) {
    const parsed = parseOpaqueId(value.toolCallId);
    if (parsed === null) return null;
    toolCallId = parsed;
  }
  const name = parseOptionalShortText(value.name);
  if (name === null) return null;
  const overview = parseOptionalLongText(value.overview);
  if (overview === null) return null;
  if (value.isProject !== undefined && typeof value.isProject !== 'boolean') return null;
  const plan = parseOptionalLongText(value.plan);
  if (plan === null) return null;
  let todos: CursorTodoInput[] | undefined;
  if (value.todos !== undefined) {
    const parsed = parseTodoList(value.todos);
    if (parsed === null) return null;
    todos = parsed;
  }
  let phases: CursorPlanPhase[] | undefined;
  if (value.phases !== undefined) {
    if (!Array.isArray(value.phases) || value.phases.length > QUESTION_LIMIT) return null;
    phases = [];
    for (const rawPhase of value.phases) {
      if (!isPlainRecord(rawPhase)) return null;
      const phaseName = parseOptionalShortText(rawPhase.name);
      if (phaseName === null) return null;
      let phaseTodos: CursorTodoInput[] | undefined;
      if (rawPhase.todos !== undefined) {
        const parsed = parseTodoList(rawPhase.todos);
        if (parsed === null) return null;
        phaseTodos = parsed;
      }
      const phase: CursorPlanPhase = {};
      if (phaseName !== undefined) phase.name = phaseName;
      if (phaseTodos !== undefined) phase.todos = phaseTodos;
      phases.push(phase);
    }
  }
  const totalTodos = (todos?.length ?? 0)
    + (phases ?? []).reduce((count, phase) => count + (phase.todos?.length ?? 0), 0);
  if (totalTodos > TODO_LIMIT) return null;
  const out: CursorCreatePlanRequest = {};
  if (toolCallId !== undefined) out.toolCallId = toolCallId;
  if (name !== undefined) out.name = name;
  if (overview !== undefined) out.overview = overview;
  if (value.isProject !== undefined) out.isProject = value.isProject;
  if (plan !== undefined) out.plan = plan;
  if (todos !== undefined) out.todos = todos;
  if (phases !== undefined) out.phases = phases;
  return out;
}, 'CursorCreatePlanRequest');

export const cursorCreatePlanResponseSchema: StrictSchema<CursorCreatePlanResponse> = createSchema((value) => {
  if (!isPlainRecord(value) || !isPlainRecord(value.outcome)) return null;
  const outcome = value.outcome;
  if (outcome.outcome === 'accepted') {
    let planUri: string | undefined;
    if (outcome.planUri !== undefined) {
      if (typeof outcome.planUri !== 'string' || outcome.planUri.length > SHORT_TEXT_MAX) return null;
      try {
        new URL(outcome.planUri);
      } catch {
        return null;
      }
      planUri = outcome.planUri;
    }
    return { outcome: planUri === undefined ? { outcome: 'accepted' } : { outcome: 'accepted', planUri } };
  }
  if (outcome.outcome === 'rejected') {
    const reason = parseOptionalShortText(outcome.reason);
    if (reason === null) return null;
    return { outcome: reason === undefined ? { outcome: 'rejected' } : { outcome: 'rejected', reason } };
  }
  if (outcome.outcome === 'cancelled') {
    return { outcome: { outcome: 'cancelled' } };
  }
  return null;
}, 'CursorCreatePlanResponse');

export const cursorTaskNotificationSchema: StrictSchema<CursorTaskNotification> = createSchema((value) => {
  if (!isPlainRecord(value)) return null;
  let toolCallId: string | undefined;
  if (value.toolCallId !== undefined) {
    const parsed = parseOpaqueId(value.toolCallId);
    if (parsed === null) return null;
    toolCallId = parsed;
  }
  const description = parseOptionalShortText(value.description);
  if (description === null) return null;
  let prompt: string | undefined;
  if (value.prompt !== undefined) {
    if (typeof value.prompt !== 'string' || value.prompt.length > TASK_PROMPT_MAX) return null;
    prompt = value.prompt;
  }
  let subagentType: string | { custom: string } | undefined;
  if (value.subagentType !== undefined) {
    if (typeof value.subagentType === 'string') {
      if (value.subagentType.length > SHORT_TEXT_MAX) return null;
      subagentType = value.subagentType;
    } else if (isPlainRecord(value.subagentType) && typeof value.subagentType.custom === 'string' && value.subagentType.custom.length <= SHORT_TEXT_MAX) {
      subagentType = { custom: value.subagentType.custom };
    } else {
      return null;
    }
  }
  const model = parseOptionalExactShortText(value.model);
  if (model === null) return null;
  let agentId: string | undefined;
  if (value.agentId !== undefined) {
    const parsed = parseOpaqueId(value.agentId);
    if (parsed === null) return null;
    agentId = parsed;
  }
  let durationMs: number | undefined;
  if (value.durationMs !== undefined) {
    if (typeof value.durationMs !== 'number' || !Number.isFinite(value.durationMs) || value.durationMs < 0 || value.durationMs > 2_592_000_000) {
      return null;
    }
    durationMs = value.durationMs;
  }
  const out: CursorTaskNotification = {};
  if (toolCallId !== undefined) out.toolCallId = toolCallId;
  if (description !== undefined) out.description = description;
  if (prompt !== undefined) out.prompt = prompt;
  if (subagentType !== undefined) out.subagentType = subagentType;
  if (model !== undefined) out.model = model;
  if (agentId !== undefined) out.agentId = agentId;
  if (durationMs !== undefined) out.durationMs = durationMs;
  return out;
}, 'CursorTaskNotification');

export const cursorGenerateImageNotificationSchema: StrictSchema<CursorGenerateImageNotification> = createSchema((value) => {
  if (!isPlainRecord(value)) return null;
  let toolCallId: string | undefined;
  if (value.toolCallId !== undefined) {
    const parsed = parseOpaqueId(value.toolCallId);
    if (parsed === null) return null;
    toolCallId = parsed;
  }
  let filePath: string | undefined;
  if (value.filePath !== undefined) {
    if (typeof value.filePath !== 'string' || value.filePath.length > SHORT_TEXT_MAX) return null;
    filePath = value.filePath;
  }
  let description: string | undefined;
  if (value.description !== undefined) {
    if (typeof value.description !== 'string' || value.description.length > LONG_TEXT_MAX) return null;
    description = value.description;
  }
  let referenceImagePaths: string[] | undefined;
  if (value.referenceImagePaths !== undefined) {
    if (!Array.isArray(value.referenceImagePaths) || value.referenceImagePaths.length > 64) return null;
    referenceImagePaths = [];
    for (const item of value.referenceImagePaths) {
      if (typeof item !== 'string' || item.length > SHORT_TEXT_MAX) return null;
      referenceImagePaths.push(item);
    }
  }
  const out: CursorGenerateImageNotification = {};
  if (toolCallId !== undefined) out.toolCallId = toolCallId;
  if (filePath !== undefined) out.filePath = filePath;
  if (description !== undefined) out.description = description;
  if (referenceImagePaths !== undefined) out.referenceImagePaths = referenceImagePaths;
  return out;
}, 'CursorGenerateImageNotification');

import type { AgentAcpRuntimeDefinition } from '@happier-dev/plugin-sdk/agents/runtime';
import type { JsonValue } from '@happier-dev/plugin-sdk';

const GROK_PROMPT_CHECKPOINT_KIND = 'grok_prompt_index';
const GROK_FORK_METHODS = Object.freeze([
  'x.ai/session/fork',
  '_x.ai/session/fork',
] as const);
const GROK_REWIND_NAMESPACES = Object.freeze([
  Object.freeze({
    points: 'x.ai/rewind/points',
    execute: 'x.ai/rewind/execute',
  }),
  Object.freeze({
    points: '_x.ai/rewind/points',
    execute: '_x.ai/rewind/execute',
  }),
] as const);

type RecordLike = Readonly<Record<string, unknown>>;
type GrokPromptCheckpoint = Readonly<{
  kind: typeof GROK_PROMPT_CHECKPOINT_KIND;
  promptIndex: number;
}>;

function record(value: unknown): RecordLike | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? value as RecordLike
    : null;
}

function readPromptIndex(value: unknown): number | null {
  return Number.isSafeInteger(value) && (value as number) >= 0 ? value as number : null;
}

function readCheckpoint(value: unknown): GrokPromptCheckpoint | null {
  const checkpoint = record(value);
  if (checkpoint?.kind !== GROK_PROMPT_CHECKPOINT_KIND) return null;
  const promptIndex = readPromptIndex(checkpoint.promptIndex);
  return promptIndex === null
    ? null
    : Object.freeze({ kind: GROK_PROMPT_CHECKPOINT_KIND, promptIndex });
}

export function projectGrokUserMessageProviderCheckpoint(input: JsonValue): JsonValue | null {
  const promptIndex = readPromptIndex(record(record(input)?._meta)?.promptIndex);
  return promptIndex === null
    ? null
    : Object.freeze({ kind: GROK_PROMPT_CHECKPOINT_KIND, promptIndex });
}

type GrokForkInput = Readonly<{
  sourceProviderSessionId: string;
  sourceCwd: string;
  newCwd: string;
  providerCheckpoint?: JsonValue;
}>;

type History = NonNullable<AgentAcpRuntimeDefinition['history']>;

const rewind: NonNullable<History['rewind']> = {
  modes: ['conversation_only'],
  async prepare({ sessionId, checkpoint, affectedCheckpoints, requestExtension }) {
    const target = readCheckpoint(checkpoint);
    const indexes = affectedCheckpoints.map(value => readCheckpoint(value)?.promptIndex);
    if (!target || indexes.includes(undefined) || new Set(indexes).size !== indexes.length) return null;
    const [current, legacy] = GROK_REWIND_NAMESPACES;
    let executeMethod: string | undefined;
    await requestExtension([current.points, legacy.points], { sessionId }, {
      onMethodResolved(method) {
        executeMethod = GROK_REWIND_NAMESPACES.find(candidate => candidate.points === method)?.execute;
      },
    });
    if (!executeMethod) return 'unsupported';
    return {
      methods: [executeMethod],
      params: { sessionId, targetPromptIndex: target.promptIndex, force: true, mode: 'conversation_only' },
    };
  },
  readReceipt(response) {
    const success = record(response)?.success;
    return typeof success === 'boolean' ? { applied: success } : null;
  },
};

export const GROK_ACP_HISTORY: History = Object.freeze({
  projectUserMessageProviderCheckpoint: projectGrokUserMessageProviderCheckpoint,
  rewind,
  fork: Object.freeze({
    methods: GROK_FORK_METHODS,
    buildParams({ sourceProviderSessionId, sourceCwd, newCwd, providerCheckpoint }: GrokForkInput) {
      if (providerCheckpoint === undefined) {
        return Object.freeze({
          sourceSessionId: sourceProviderSessionId,
          sourceCwd,
          newCwd,
        });
      }
      const checkpoint = readCheckpoint(providerCheckpoint);
      if (!checkpoint) {
        throw new Error('Grok exact-turn fork requires an attested prompt index');
      }
      return Object.freeze({
        sourceSessionId: sourceProviderSessionId,
        sourceCwd,
        newCwd,
        targetPromptIndex: checkpoint.promptIndex,
      });
    },
    readProviderSessionId(response: JsonValue) {
      // Grok minted the forked session id and Happier hands it straight back,
      // so padding is part of those bytes: presence only, no re-canonicalizing.
      const newSessionId = record(response)?.newSessionId;
      return typeof newSessionId === 'string' && newSessionId.trim().length > 0
        ? newSessionId
        : null;
    },
  }),
});

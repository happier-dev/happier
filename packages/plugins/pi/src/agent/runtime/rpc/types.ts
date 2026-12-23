export type PiPermissionMode = string | undefined;

export type PiRpcImage = Readonly<{ type: 'image'; data: string; mimeType: string }>;

export type PiRpcCommand =
  | { id: string; type: 'prompt'; message: string; streamingBehavior?: 'steer' | 'followUp'; images?: PiRpcImage[] }
  | { id: string; type: 'compact'; customInstructions?: string }
  | { id: string; type: 'steer'; message: string }
  | { id: string; type: 'clear_queue' }
  | { id: string; type: 'abort' }
  | { id: string; type: 'new_session' }
  | { id: string; type: 'clone' }
  | { id: string; type: 'get_state' }
  | { id: string; type: 'get_session_stats' }
  | { id: string; type: 'get_available_models' }
  | { id: string; type: 'set_model'; provider: string; modelId: string }
  | { id: string; type: 'set_thinking_level'; level: string }
  | { id: string; type: 'get_commands' };

export type PiRpcCommandWithoutId =
  PiRpcCommand extends infer TCommand
    ? TCommand extends { id: string }
      ? Omit<TCommand, 'id'>
      : never
    : never;

export type PiRpcResponse = Readonly<{
  id?: string;
  type: 'response';
  command: string;
  success: boolean;
  data?: unknown;
  error?: string;
}>;

export type PiRpcStateData = Readonly<{
  sessionId?: string;
  sessionFile?: string;
  isStreaming?: boolean;
  isCompacting?: boolean;
  thinkingLevel?: string;
  model?: Readonly<{ id?: string; provider?: string; name?: string }> | null;
}>;

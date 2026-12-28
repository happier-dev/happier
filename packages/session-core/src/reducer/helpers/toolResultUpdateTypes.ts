import type { SessionMessageToolOutputAvailability } from '@happier-dev/protocol/sessions/messages/sessionStoredMessageContent';

export type ToolResultPermissionsUpdate = {
  date: number;
  result: 'approved' | 'denied' | 'canceled';
  mode?: string;
  allowedTools?: string[];
  decision?:
    | 'approved'
    | 'approved_for_session'
    | 'approved_execpolicy_amendment'
    | 'denied'
    | 'abort';
};

export type ToolResultUpdate = {
  tool_use_id: string;
  content: unknown;
  is_error: boolean;
  permissions?: ToolResultPermissionsUpdate;
  seq?: number;
  toolOutputAvailability?: SessionMessageToolOutputAvailability;
  sourceMessageId?: string;
  rowUpdatedAt?: number;
  isAuthoritativeUpdate?: boolean;
};


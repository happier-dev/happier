import {
  SESSION_LIST_ACTION_ID_V1,
  SESSION_MESSAGE_SEND_ACTION_ID_V1,
  SESSION_SPAWN_NEW_ACTION_ID_V1,
  SESSION_STATUS_GET_ACTION_ID_V1,
  SESSION_STOP_ACTION_ID_V1,
} from '@happier-dev/protocol/actions/actionIds';
import { z } from 'zod/mini';

export function isExactLocalSessionControl(actionId: string): boolean {
  return actionId === SESSION_STATUS_GET_ACTION_ID_V1 || actionId === SESSION_STOP_ACTION_ID_V1;
}

export function isLocalSessionControl(actionId: string): boolean {
  return actionId === SESSION_LIST_ACTION_ID_V1 || isExactLocalSessionControl(actionId);
}

export function requiresHomeForLocalSessionControl(actionId: string): boolean {
  return actionId === SESSION_MESSAGE_SEND_ACTION_ID_V1 || actionId === SESSION_SPAWN_NEW_ACTION_ID_V1;
}

export function describeUnreachableHome(homeUrl: string): string {
  return `Home ${new URL(homeUrl).host} could not be reached.`;
}

const LocalSessionControlReadSchema = z.object({
  notice: z.string(),
  localSessions: z.array(z.object({ id: z.string(), active: z.literal(true) })),
});

export function readLocalSessionControlResult(result: unknown): z.infer<typeof LocalSessionControlReadSchema> | null {
  const parsed = LocalSessionControlReadSchema.safeParse(result);
  return parsed.success ? parsed.data : null;
}

import { executeSocialScheduledPostActionV1 } from '@happier-dev/protocol/growth/socialScheduledPostClientV1';
import type { ActionExecutorContext, ActionExecutorDeps } from '@happier-dev/protocol/actions/executor/types';

import { createExternalActionHeaderRefusalError } from '@/api/externalActionHeaderRefusal';

type HttpRequest = Readonly<{ method: string; path: string; body?: unknown }>;

/** Host-only body transport; admitted requester headers are minted for this exact request. */
export function createCliCloudSocialPostAction(deps: Readonly<{
  home: string;
  admit: (context: ActionExecutorContext) => Promise<unknown | null>;
  resolveHeaders: (context: ActionExecutorContext, actionId: string, request: HttpRequest) => Promise<Readonly<Record<string, string>> | null>;
  fetchImpl: (url: string, init?: RequestInit) => Promise<Response>;
}>): NonNullable<ActionExecutorDeps['cloudSocialPostAction']> {
  return async args => {
    const denied = await deps.admit(args.context);
    if (denied) return denied;
    return executeSocialScheduledPostActionV1({ actionId: args.actionId, input: args.input,
      transfer: args.context.cloudSocialPost,
      request: async request => {
        const headers = await deps.resolveHeaders(args.context, args.actionId, request);
        if (headers === null) throw createExternalActionHeaderRefusalError();
        const response = await deps.fetchImpl(new URL(request.path, deps.home).toString(), {
          method: request.method,
          headers: { ...Object.fromEntries(Object.entries(headers)),
            ...(request.body ? { 'Content-Type': 'application/json' } : {}) },
          ...(request.body ? { body: JSON.stringify(request.body) } : {}),
          ...(args.signal ? { signal: args.signal } : {}),
        });
        let body: unknown;
        try { body = await response.json(); } catch { body = null; }
        return { status: response.status, body };
      },
    });
  };
}

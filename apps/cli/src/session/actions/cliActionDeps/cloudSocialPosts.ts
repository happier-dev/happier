import { executeSocialScheduledPostActionV1 } from '@happier-dev/protocol/growth/socialScheduledPostClientV1';
import type { ActionExecutorContext, ActionExecutorDeps } from '@happier-dev/protocol/actions/executor/types';

import credentialAxios from '@/api/client/credentialAxios';
import { normalizeServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { createExternalActionHeaderRefusalError } from '@/api/externalActionHeaderRefusal';

type HttpRequest = Readonly<{ method: string; path: string; body?: unknown }>;

/** Host-only body transport; admitted requester headers are minted for this exact request. */
export function createCliCloudSocialPostAction(deps: Readonly<{
  home: string;
  admit: (context: ActionExecutorContext) => Promise<unknown | null>;
  resolveHeaders: (context: ActionExecutorContext, actionId: string, request: HttpRequest) => Promise<Readonly<Record<string, string>> | null>;
}>): NonNullable<ActionExecutorDeps['cloudSocialPostAction']> {
  return async args => {
    const denied = await deps.admit(args.context);
    if (denied) return denied;
    return executeSocialScheduledPostActionV1({ actionId: args.actionId, input: args.input,
      transfer: args.context.cloudSocialPost,
      request: async request => {
        const headers = await deps.resolveHeaders(args.context, args.actionId, request);
        if (headers === null) throw createExternalActionHeaderRefusalError();
        const response = await credentialAxios.request<unknown>({
          url: `${normalizeServerHttpBaseUrl(deps.home)}${request.path}`, method: request.method, headers,
          ...(request.body ? { data: request.body } : {}),
          ...(args.signal ? { signal: args.signal } : {}),
          validateStatus: () => true,
        });
        return { status: response.status, body: response.data };
      },
    });
  };
}

import { SOCIAL_SCHEDULED_POST_ACTION_IDS_V1, SOCIAL_SCHEDULED_POST_ACTION_V1 } from '../../growth/actionIdsSocialPostsV1.js';
import { SOCIAL_SCHEDULED_POST_METADATA_TRANSPORT_V1, SocialScheduledPostActionInputSchemasV1, SocialScheduledPostActionOutputSchemasV1 } from '../../growth/socialScheduledPostActionsV1.js';
import { lazyActionSpecArray } from '../lazyActionSpecValue.js';
import type { PreNormalizedActionSpec } from './definition.js';

const copy = {
  [SOCIAL_SCHEDULED_POST_ACTION_V1.create]: ['Save Cloud scheduled post', 'Save a new Cloud Social post with its publishing schedule.'],
  [SOCIAL_SCHEDULED_POST_ACTION_V1.get]: ['Read Cloud scheduled post', 'See the selected Cloud Social post and its schedule.'],
  [SOCIAL_SCHEDULED_POST_ACTION_V1.list]: ['List Cloud scheduled posts', 'See Social posts scheduled on this Cloud Home.'],
  [SOCIAL_SCHEDULED_POST_ACTION_V1.put]: ['Update Cloud scheduled post', 'Edit the selected Cloud Social post or its schedule.'],
  [SOCIAL_SCHEDULED_POST_ACTION_V1.delete]: ['Delete Cloud scheduled post', 'Delete the selected Cloud scheduled Social post.'],
} as const;

/** Payload transfer is in-process; these declarations contain metadata only. */
export const SOCIAL_SCHEDULED_POST_ACTION_SPECS_V1: readonly (PreNormalizedActionSpec & Readonly<{
  requiredAuthority: 'account_automation';
}>)[] = lazyActionSpecArray(() => SOCIAL_SCHEDULED_POST_ACTION_IDS_V1.map(id => {
  const read = id === SOCIAL_SCHEDULED_POST_ACTION_V1.get || id === SOCIAL_SCHEDULED_POST_ACTION_V1.list;
  const mountedHostedUiDirect = id === SOCIAL_SCHEDULED_POST_ACTION_V1.put || id === SOCIAL_SCHEDULED_POST_ACTION_V1.delete;
  return {
    id,
    title: copy[id][0],
    inputHints: { description: copy[id][1], fields: [] },
    description: 'Manage a Cloud scheduled Social post on its authenticated Home.',
    safety: read ? 'safe' as const : 'danger' as const,
    sideEffectClass: read ? 'read' as const : 'write' as const, changesAccount: !read,
    requiredAuthority: 'account_automation' as const,
    executionPlacement: 'account' as const,
    approval: { result: 'required' as const },
    approvalPolicy: { uiConfirmation: 'direct' as const, ...(mountedHostedUiDirect ? { mountedHostedUiDirect } : {}) },
    placements: [],
    bindings: { rpcMethod: id, mcpToolName: id.replaceAll('.', '_') },
    ...(read ? { serverTransport: SOCIAL_SCHEDULED_POST_METADATA_TRANSPORT_V1[id] } : {}),
    surfaces: { ui: true, cli: true, rpc: true, agent: true, mcp: true, voice: false },
    inputSchema: SocialScheduledPostActionInputSchemasV1[id],
    outputSchema: SocialScheduledPostActionOutputSchemasV1[id],
  };
}));

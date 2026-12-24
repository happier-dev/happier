import * as React from 'react';
import {
  PullRequestPreviewSection,
  Stack,
  Text,
  type PluginTranslate,
  type PullRequestPreviewChild,
} from '@happier-dev/plugin-ui';

/** Fills the shared English fallbacks the way the host's translator does, so the specimen reads as shipped. */
const text: PluginTranslate = (_key, fallback, params) =>
  (fallback ?? '').replace(/\{(\w+)\}/g, (match, name: string) =>
    String(params?.[name] ?? match),
  );

const HEAD = '7f3e2b14c09d';
const PULL_REQUEST = { number: '142', branch: 'keep-cart-sign-in' } as const;
const preview = (
  environmentId: string,
  state: Extract<PullRequestPreviewChild, { kind: 'preview' }>['state'],
  extra: Partial<Extract<PullRequestPreviewChild, { kind: 'preview' }>> = {},
): PullRequestPreviewChild => ({
  kind: 'preview',
  environmentId,
  deploymentId: `${environmentId}-receipt`,
  operation: 'deploy',
  servingSha: HEAD,
  state,
  targetUrl:
    state === 'ready'
      ? `https://pr-142${environmentId === 'web' ? '' : `-${environmentId}`}.preview.happier.dev`
      : null,
  ...(state === 'ready'
    ? {
        machineName: 'vps-1',
        health: 'healthy' as const,
        services: environmentId === 'web' ? ['web', 'worker', 'postgres'] : [environmentId],
      }
    : {}),
  ...extra,
});

/** PR Overview's Preview step states (Plan 44 §6, lab d5d/pr, d5d/gone), drawn by the public presenter at static props. */
const STATES: readonly Readonly<{
  id: string;
  title: string;
  closed: boolean;
  previews: readonly PullRequestPreviewChild[];
}>[] = [
  {
    id: 'single-ready',
    title: 'One preview · ready',
    closed: false,
    previews: [preview('web', 'ready')],
  },
  {
    id: 'single-failed',
    title: 'One preview · failed',
    closed: false,
    previews: [preview('web', 'failed')],
  },
  {
    id: 'failed-still-serving',
    title: 'One preview · failed, the one before is still live',
    closed: false,
    previews: [preview('web', 'failed', {
      serving: { sha: 'a1b2c3d4e5f6', targetUrl: 'https://pr-142.preview.happier.dev' },
    })],
  },
  {
    id: 'grouped-ready',
    title: 'Two previews · ready',
    closed: false,
    previews: [preview('web', 'ready'), preview('docs', 'ready')],
  },
  {
    id: 'grouped-mixed',
    title: 'Two previews · one failed',
    closed: false,
    previews: [preview('web', 'ready'), preview('api', 'failed')],
  },
  {
    id: 'closed-running',
    title: 'Closed · preview still up',
    closed: true,
    previews: [preview('web', 'ready')],
  },
  {
    id: 'closed-removing',
    title: 'Closed · cleaning up',
    closed: true,
    previews: [preview('web', 'deploying', { operation: 'teardown' })],
  },
  {
    id: 'closed-stopped',
    title: 'Closed · cleanup stopped',
    closed: true,
    previews: [preview('web', 'failed', { operation: 'teardown' })],
  },
  {
    id: 'closed-removed',
    title: 'Closed · removed',
    closed: true,
    previews: [preview('web', 'removed', { operation: 'teardown' })],
  },
];

/** A plugin surface: the GitHub Overview mounts the same section; its badge feeds the Triage list row. */
export function PluginPullRequestPreviewSample(): React.ReactElement {
  return (
    <Stack gap="large">
      {STATES.map((state) => (
        <Stack
          key={state.id}
          gap="small"
          testID={`pr-preview-sample.${state.id}`}
        >
          <Text variant="meta" tone="secondary" value={state.title} />
          <PullRequestPreviewSection
            result={{
              kind: 'preview',
              headSha: HEAD,
              previews: state.previews,
            }}
            closed={state.closed}
            serverId="specimen"
            retry={() => undefined}
            text={text}
            pullRequest={PULL_REQUEST}
          />
          <PullRequestPreviewSection
            presentation="badge"
            result={{
              kind: 'preview',
              headSha: HEAD,
              previews: state.previews,
            }}
            closed={state.closed}
            serverId="specimen"
            retry={() => undefined}
            text={text}
          />
        </Stack>
      ))}
    </Stack>
  );
}

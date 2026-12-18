import * as React from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import { standardCleanup } from '@/dev/testkit';
import type { DecryptedArtifact } from '@/sync/domains/artifacts/artifactTypes';
import {
  createSessionFilesViewFixture,
  installSessionFilesViewBoundaries,
  prepareSessionFilesViewTestkit,
} from '@/components/sessions/files/views/sessionFilesViewTestkit';
import { createPlainArtifactHttpFixture } from '@/dev/testkit/harness/artifactStoreBoundary';
import { openReviewArtifactV1 } from '@happier-dev/protocol/reviews/reviewArtifactV1';
import { ReviewGetResponseV1Schema } from '@happier-dev/protocol/reviews/reviewListV1';
import { getStorage } from '@/sync/domains/state/storage';
import { buildPluginPageRoutePath } from '@/components/plugins/pages/pluginPageRoute';

const route = vi.hoisted(() => ({ params: {} as Record<string, string> }));

// The router is the navigation boundary: it hands the route the query of the link that opened it.
vi.mock('expo-router', async () => {
  const { createExpoRouterMock } = await import('@/dev/testkit/mocks/router');
  return { ...createExpoRouterMock().module, useLocalSearchParams: () => route.params };
});

installSessionFilesViewBoundaries({ platformOS: 'web' });
await prepareSessionFilesViewTestkit();
let fixture: Awaited<ReturnType<typeof createSessionFilesViewFixture>> | undefined;
afterEach(async () => {
  standardCleanup();
  route.params = {};
  await fixture?.dispose();
  fixture = undefined;
});

const REVIEW_ID = 'review-plugin-link';

function paramsOf(href: string): Record<string, string> {
  const url = new URL(href, 'https://app.test');
  return { id: REVIEW_ID, ...Object.fromEntries(url.searchParams) };
}

async function openReview(params: Record<string, string>) {
  const body = JSON.stringify({ v: 1, rounds: [{ ordinal: 1, state: 'completed', startedAt: 1, finishedAt: 2, reviewerIds: [], runs: [] }] });
  const header = { kind: 'review.v1', v: 1, reviewId: REVIEW_ID, title: 'Linked review' };
  const record = openReviewArtifactV1({ artifactId: REVIEW_ID, header, body });
  const round = record.rounds.at(-1)!;
  fixture = await createSessionFilesViewFixture({ serverUrl: 'https://review-plugin-link.test', request: async url => {
    const path = new URL(String(url)).pathname;
    if (path === '/v1/reviews/comments') return Response.json({ items: [], cursor: null });
    if (path === '/v1/reviews/get') return Response.json(ReviewGetResponseV1Schema.parse({ review: {
      reviewId: REVIEW_ID, projectSourceId: null, workflowId: null, subjectKind: 'repository', sourceKind: 'direct',
      state: round.state, currentRoundOrdinal: round.ordinal, startedAt: round.startedAt, finishedAt: round.finishedAt ?? null,
      createdAt: 1, updatedAt: 1, counts: { total: 0, needsDecision: 0 },
    }, human: { reviewId: REVIEW_ID, roundOrdinal: round.ordinal, requests: [], verdicts: [],
      needsYou: { reviewId: REVIEW_ID, roundOrdinal: round.ordinal, reason: 'review_needs_you', needsYou: false,
        requestedVerdict: false, pendingDecisions: false, canSubmitVerdict: false } } }));
    return Response.json({}, { status: 404 });
  } });
  const artifact: DecryptedArtifact = { id: REVIEW_ID, sourceServerId: fixture.scope.serverId, title: 'Linked review', isDecrypted: true,
    header, body, ownerAccountId: 'alice', access: 'owner', storageMode: 'plain', headerVersion: 1, bodyVersion: 1, seq: 1, createdAt: 1, updatedAt: 1 };
  fixture.artifacts.replaceStoredRow(createPlainArtifactHttpFixture(artifact, 'alice'));
  getStorage().getState().addArtifact(artifact);
  route.params = params;
  const { ArtifactDetailScreen } = await import('./[id]');
  return fixture.render(<ArtifactDetailScreen />);
}

function surface(screen: Awaited<ReturnType<typeof openReview>>, testID: string) {
  const node = screen.tree.root.findAllByProps({ testID })[0];
  return node ? { props: node.props as Record<string, unknown> } : null;
}

it('carries the addressed Home through a Review plugin page link', () => {
  const target = { kind: 'app' as const,
    context: { kind: 'review' as const, reviewId: REVIEW_ID, serverId: 'review-home' } };
  const path = buildPluginPageRoutePath({ ...target, pluginId: 'acme.notes', localId: 'notes', subPath: 'again' });
  expect(paramsOf(path)).toMatchObject({ serverId: 'review-home', pluginId: 'acme.notes', pluginPath: 'again' });
});

it('opens the plugin page a Review link names inside the Review', async () => {
  const href = buildPluginPageRoutePath({ kind: 'app', context: { kind: 'review', reviewId: REVIEW_ID },
    pluginId: 'acme.notes', localId: 'notes', subPath: 'a/b', view: 'wide' });
  const screen = await openReview(paramsOf(href));
  // No plugin is installed in this Home, so the named page resolves to the plugin page's own unavailable surface; it carries the link's plugin.
  await vi.waitFor(() => expect(surface(screen, 'plugin-app-page-unavailable')).not.toBeNull());
  expect(surface(screen, 'plugin-app-page-unavailable')?.props.subjectName).toBe('acme.notes');
  expect(surface(screen, 'review-detail:header')).toBeNull();
  await screen.unmount();
});

it('shows the plain Review for a link without plugin params', async () => {
  const screen = await openReview({ id: REVIEW_ID });
  await vi.waitFor(() => expect(surface(screen, 'review-detail:header')).not.toBeNull());
  expect(surface(screen, 'plugin-app-page-unavailable')).toBeNull();
  await screen.unmount();
});

it('shows the unavailable page, not an error, for a link whose page location is invalid', async () => {
  const screen = await openReview({ id: REVIEW_ID, pluginId: 'acme.notes', localId: 'notes', pluginPath: '../escape' });
  await vi.waitFor(() => expect(surface(screen, 'plugin-app-page-unavailable')).not.toBeNull());
  expect(surface(screen, 'plugin-app-page-unavailable')?.props.reasonCode).toBe('plugin_surface_open_sub_path_invalid');
  await screen.unmount();
});

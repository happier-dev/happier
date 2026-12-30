import { onTestFinished } from 'vitest';
import { buildBackendTargetKeyV2 } from '@happier-dev/protocol/backends/targets/backendTargetRefV2';
import { buildCrewArtifactHeaderV1, CrewArtifactV1Schema } from '@happier-dev/protocol/sessions/crews/crewArtifactV1';
import { ARTIFACT_PLAIN_DATA_KEY_MARKER, encodePlainArtifactStoredContent } from '@happier-dev/protocol/storage/artifactStoredContent';
import { EMPTY_SESSION_SETUP } from '@/components/sessions/authoring/customAgent/setupAuthoringSelection';
import { createRootLayoutFeaturesResponse } from '@/dev/testkit/fixtures/featureFixtures';
import { captureServerCredentialAccountScopeLifetime, resolveServerCredentialAccountScope } from '@/sync/domains/scope/serverCredentialAccountScope';

import { installRealActionExecutorModuleLoader, serveActionHomes, type ServedHomeRequest } from './actionHomesHttpHarness';
import { createArtifactStoreBoundary } from './artifactStoreBoundary';
import { createPromptLibraryCatalogBoundary } from './promptLibraryCatalogBoundary';

export const discussionTestCrewId = 'delivery';
export const discussionTestAgentIdentity = { pluginId: 'happier.agent.codex', localId: 'codex' };

const setup = { kind: 'custom', setup: { ...EMPTY_SESSION_SETUP,
    preferredAgentTargetKey: buildBackendTargetKeyV2({ kind: 'agent', identity: discussionTestAgentIdentity }) } };
const crew = CrewArtifactV1Schema.parse({
    name: 'Delivery',
    lead: { rowId: 'build', as: 'session', roleId: 'builder', job: 'Build it', setup },
    members: [
        { rowId: 'assist', as: 'session', roleId: 'assistant', job: 'Help with it', setup },
        { rowId: 'deleted-role', as: 'session', roleId: '8dac10ec-ecc4-45ca-9be5-c65c36174a46', job: 'Check it', setup },
    ],
});

/** Real Crew and Role readers over one signed-in Home's HTTP and Artifact storage boundaries. */
export async function serveDiscussionCrewHome(
    accountId: string,
    beforeResponse?: (request: ServedHomeRequest) => Promise<void> | void,
) {
    onTestFinished(await installRealActionExecutorModuleLoader());
    const artifacts = createArtifactStoreBoundary({ ownerAccountId: () => accountId, encryptionMode: 'plain' });
    artifacts.replaceStoredRow({
        id: discussionTestCrewId, ownerAccountId: accountId, access: 'owner', publicAudience: 'none', encryptionMode: 'plain',
        dataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER, header: encodePlainArtifactStoredContent(buildCrewArtifactHeaderV1(crew)),
        body: encodePlainArtifactStoredContent({ body: JSON.stringify(crew) }),
        headerVersion: 1, bodyVersion: 1, seq: 1, createdAt: 1, updatedAt: 1,
    });
    const promptLibrary = createPromptLibraryCatalogBoundary();
    const served = await serveActionHomes({
        homes: [{ key: 'home', serverUrl: `https://discussion-crew-${accountId}.test`, accountId, currentAccount: true }],
        route: async request => {
            await beforeResponse?.(request);
            if (request.path === '/v1/features') return Response.json(createRootLayoutFeaturesResponse());
            if (request.path === '/v1/account/authoring-memory') return Response.json({ rows: [] });
            if (request.path === '/v1/account/entity-rows/profiles') return Response.json({
                status: 'listed', rows: [], nextCursor: null, complete: true, diagnostics: [],
                referenceGuardRevision: 'absent', transferControl: { status: 'absent' },
            });
            if (request.path.startsWith('/v1/account/entity-rows/prompt-library')) return await promptLibrary.handle(request.path) ?? undefined;
            return artifacts.handle(`${request.path}${request.url.search}`, {
                method: request.method, ...(request.body === undefined ? {} : { body: JSON.stringify(request.body) }),
            }) ?? undefined;
        },
    });
    onTestFinished(served.dispose);
    const resolution = await resolveServerCredentialAccountScope(served.homes.home!.id);
    if (resolution.kind !== 'bound') throw new Error(`The Discussion Crew test Home Account is ${resolution.kind}`);
    return { accountLifetime: captureServerCredentialAccountScopeLifetime(resolution), httpRequests: served.httpRequests };
}

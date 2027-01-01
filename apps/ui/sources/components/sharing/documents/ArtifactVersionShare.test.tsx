import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, expect, it, vi } from 'vitest';
import { ARTIFACT_PLAIN_DATA_KEY_MARKER, encodePlainArtifactStoredContent } from '@happier-dev/protocol/storage/artifactStoredContent';

import { renderScreen } from '@/dev/testkit';
import { createPlainArtifactHomeFixture } from '@/dev/testkit/harness/artifactStoreBoundary';
import { waitForHomeGovernance } from '@/dev/testkit/harness/homeGovernanceHarness';
import { t } from '@/text';
import { ArtifactVersionShareChoice } from './ArtifactVersionShare';

const navigation = vi.hoisted(() => ({ push: vi.fn() }));
vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());
vi.mock('expo-router', async () => {
    const { createExpoRouterMock } = await import('@/dev/testkit/mocks/router');
    return createExpoRouterMock({ router: navigation }).module;
});

const accountId = 'artifact-account';
let fixture: Awaited<ReturnType<typeof createPlainArtifactHomeFixture>> | undefined;
afterEach(async () => { await fixture?.dispose(); fixture = undefined; navigation.push.mockReset(); });

it('shows version 2, writes nothing before Share, and goes on with the same copy after a refused link', async () => {
    let refuse = true;
    const linked: string[] = [];
    const home = fixture = await createPlainArtifactHomeFixture('https://version-share.test', { handleRequest: async (path, init) => {
        if (path === '/v1/artifacts/report/revisions/2') return Response.json({
            bodyVersion: 2, body: encodePlainArtifactStoredContent({ body: 'Two customers replied.' }), createdAt: 2, sizeBytes: 11 });
        if (path.startsWith('/v1/artifact-signed-in-links?')) return Response.json({ publicShares: [] });
        if (path === '/v1/artifact-signed-in-links' && init?.method === 'POST') {
            if (refuse) return Response.json({ error: 'artifact_access_forbidden' }, { status: 403 });
            const { artifactId } = JSON.parse(String(init.body)) as { artifactId: string };
            linked.push(artifactId);
            return Response.json({ publicShare: { id: 'link', subject: { kind: 'artifact', id: artifactId }, audience: 'signed_in', expiresAt: null,
                maxUses: null, useCount: 0, isConsentRequired: false, createdAt: 1, updatedAt: 1, keyDerivation: 'fragment_v1' },
                viewerOrigin: 'https://public.example.test' });
        }
        return null;
    } });
    const header = { title: 'Customer update', kind: 'markdown' };
    home.boundary.replaceStoredRow({ id: 'report', ownerAccountId: accountId, access: 'owner', encryptionMode: 'plain', publicAudience: 'none',
        header: encodePlainArtifactStoredContent(header), headerVersion: 1, body: encodePlainArtifactStoredContent({ body: 'Nine customers replied.' }),
        bodyVersion: 3, dataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER, seq: 3, createdAt: 1, updatedAt: 3 });
    const screen = await renderScreen(<ArtifactVersionShareChoice kind="markdown" scope={{ serverId: home.home.id, accountId }} onRequestClose={() => {}}
        onSubjectChange={() => {}} version={{ artifact: { id: 'report', title: header.title, headerVersion: 1, header }, bodyVersion: 2,
            body: 'Two customers replied.', latest: false }}>{null}</ArtifactVersionShareChoice>);
    const link = () => screen.find(node => node.props.testID === 'document-share-version:document-share-signed-in-link'
        && typeof node.props.onValueChange === 'function');
    expect(screen.getTextContent()).toContain('Two customers replied.');
    await waitForHomeGovernance(() => expect(link().props.disabled).toBeFalsy());
    await act(async () => { link().props.onValueChange(true); });
    expect(home.boundary.list().map(row => row.id)).toEqual(['report']);

    await screen.pressByTestIdAsync('document-share-submit');
    await waitForHomeGovernance(() => expect(screen.getTextContent()).toContain(t('shareSheet.documents.version.saved')));
    expect(home.boundary.list()).toHaveLength(2);

    refuse = false;
    await screen.pressByTestIdAsync('document-share:subject:document');
    await screen.pressByTestIdAsync('document-share:subject:version');
    // What was chosen, and the copy that exists, are still there after a look at the whole document.
    expect(link().props.value).toBe(true);
    await screen.pressByTestIdAsync('document-share-submit');
    await waitForHomeGovernance(() => expect(screen.getTextContent()).toContain(t('shareSheet.documents.version.shared')));
    const copies = home.boundary.list().filter(row => row.id !== 'report').map(row => row.id);
    expect(copies).toEqual(linked);
    expect(home.boundary.readPlainBody(copies[0]!)).toBe('Two customers replied.');

    await screen.pressByTestIdAsync('document-share:version-open');
    expect(String(navigation.push.mock.calls[0]?.[0])).toContain(copies[0]!);
    await screen.unmount();
});

it('says before Share that the previous picture may still be inside, only for the version it is true of', async () => {
    const home = fixture = await createPlainArtifactHomeFixture('https://version-picture.test', { handleRequest: async path =>
        path.startsWith('/v1/artifact-signed-in-links?') ? Response.json({ publicShares: [] }) : null });
    const text = async (previousPictureMayRemain?: true) => {
        const screen = await renderScreen(<ArtifactVersionShareChoice kind="markdown" scope={{ serverId: home.home.id, accountId }} onRequestClose={() => {}}
            onSubjectChange={() => {}} version={{ artifact: { id: 'deck', title: 'Deck', headerVersion: 1, header: { title: 'Deck', kind: 'markdown' },
                ...(previousPictureMayRemain ? { provenance: { previousPictureMayRemain } } : {}) }, bodyVersion: 2, body: 'Slides', latest: false }}>{null}</ArtifactVersionShareChoice>);
        await waitForHomeGovernance(() => expect(screen.findByTestId('document-share-submit')).toBeTruthy());
        const shown = screen.getTextContent();
        await screen.unmount();
        return shown;
    };
    expect(await text(true)).toContain(t('files.pane.page.previousPictureMayRemain'));
    expect(await text()).not.toContain(t('files.pane.page.previousPictureMayRemain'));
});

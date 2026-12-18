import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import type { DeploymentImageV1 } from '@happier-dev/deployments/contracts/v1';
import { reviewOwnServerReceivingImageStagingDisk } from './nativeImageAcquisition';

it('reports the archive data that overlaps on the receiver without estimating Docker disk allocation', async () => {
    const deploymentRoot = await mkdtemp(join(tmpdir(), 'deploy-image-review-'));
    try {
        const image = (service: string, hash: string): DeploymentImageV1 => ({
            service, platform: 'linux/amd64', configDigest: 'sha256:' + hash.repeat(64),
            manifestDigest: 'sha256:' + hash.repeat(64),
        });
        const images = [image('web', 'a'), image('jobs', 'b')];
        const archives = images.map((image, index) => ({
            image, sizeBytes: index === 0 ? 10_000_000 : 4_000_000, sha256: 'c'.repeat(64),
            holder: { serverId: 'home', machineId: 'builder', installationId: 'install', rootPath: '/receipt', path: '/receipt/image.tar' },
        }));
        const review = {
            source: { deploymentRoot, environmentInstanceId: 'environment', deploymentId: 'deploy' },
            basis: { servicePlatforms: images.map(({ service, platform }) => ({ service, platform })), images,
                bindings: [], targetLinkId: 'link' },
            archives,
        };
        expect(await reviewOwnServerReceivingImageStagingDisk(review)).toMatchObject({
            archiveBytes: 14_000_000,
            diskNeeds: { importArchivePayloadBytes: 30_000_000, loadArchivePayloadBytes: 10_000_000, simultaneousDiskBytes: null },
        });
        expect(await reviewOwnServerReceivingImageStagingDisk({ ...review, archives: archives.slice(0, 1) }))
            .toMatchObject({ archiveBytes: null,
                diskNeeds: { importArchivePayloadBytes: null, loadArchivePayloadBytes: null, simultaneousDiskBytes: null } });
    } finally {
        await rm(deploymentRoot, { recursive: true, force: true });
    }
});

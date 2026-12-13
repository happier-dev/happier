import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { resolveOwnServerDeploymentEnvironmentInstanceIdForHost } from './paths';
import { openOwnServerDeploymentStageLog } from './stageLog';
import { recordDeploymentSourceProgress } from './sourceOperationLog';

describe('recordDeploymentSourceProgress', () => {
    it('does not repeat Exporting/Materializing exact source when a later stage reopens the same deployment log', async () => {
        const deploymentRoot = await mkdtemp(join(tmpdir(), 'happier-source-progress-dedupe-'));
        try {
            const environmentInstanceId = resolveOwnServerDeploymentEnvironmentInstanceIdForHost('home', 'environment');
            const placement = {
                deploymentRoot,
                environmentInstanceId,
                deploymentId: 'deployment-1',
                machineId: 'machine-a',
                installationId: 'installation-a',
            };
            const progress: Array<{ phase?: string; label?: string }> = [];
            const context = { operationProgress: { update(value: Readonly<{ phase?: string; label?: string }>) { progress.push(value); } } };

            const buildLog = await openOwnServerDeploymentStageLog(placement);
            try {
                await recordDeploymentSourceProgress(buildLog, context, 'export');
                await recordDeploymentSourceProgress(buildLog, context, 'materialize');
                await buildLog.beginStep({ stepId: 'build' });
                buildLog.appendRedacted('stderr', Buffer.from('Acquire images\n'));
            } finally {
                await buildLog.close();
            }

            const activateLog = await openOwnServerDeploymentStageLog({ ...placement, expected: buildLog.provenance });
            try {
                await recordDeploymentSourceProgress(activateLog, context, 'export');
                await recordDeploymentSourceProgress(activateLog, context, 'materialize');
                await activateLog.beginStep({ stepId: 'activate' });
            } finally {
                await activateLog.close();
            }

            const logPath = join(deploymentRoot, environmentInstanceId, 'releases', 'deployment-1', '.happier', 'deploy.log');
            const text = await readFile(logPath, 'utf8');
            expect(text.match(/Exporting exact source/gu)).toHaveLength(1);
            expect(text.match(/Materializing exact source/gu)).toHaveLength(1);
            expect(activateLog.provenance.steps?.filter(step => step.ref === 'source')).toHaveLength(1);
            expect(progress.map(item => item.label)).toEqual([
                'Exporting exact source',
                'Materializing exact source',
                'Exporting exact source',
                'Materializing exact source',
            ]);
        } finally {
            await rm(deploymentRoot, { recursive: true, force: true });
        }
    });
});

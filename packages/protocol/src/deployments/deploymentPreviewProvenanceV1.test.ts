import assert from 'node:assert/strict';
import { it } from 'vitest';

import { applyDeploymentPreviewHeadV1, isReadyDeploymentPreviewDomainV1, projectDeploymentPreviewPublicationStatusV1, projectDeploymentPreviewStateV1 } from './deploymentPreviewProvenanceV1.js';

it('requires an active Domain on the exact preview runtime before a succeeded receipt reads as deployed', () => {
    const runtime = { id: 'runtime', environmentId: 'preview' };
    const domain = { environmentId: runtime.environmentId, targetLinkId: runtime.id, state: 'active' } as const;
    assert.equal(isReadyDeploymentPreviewDomainV1(domain, runtime), true);
    assert.equal(isReadyDeploymentPreviewDomainV1({ ...domain, state: 'warning' }, runtime), false);
    assert.equal(isReadyDeploymentPreviewDomainV1({ ...domain, targetLinkId: 'old-runtime' }, runtime), false);
    assert.equal(isReadyDeploymentPreviewDomainV1({ ...domain, deletedAtMs: 1 }, runtime), false);
    const receipt = { operation: 'deploy', state: 'succeeded' } as const;
    assert.equal(projectDeploymentPreviewStateV1(receipt, null), 'deploying');
    assert.equal(projectDeploymentPreviewStateV1(receipt, 'https://preview.example.test/'), 'ready');
});

it('reads a deploy of an app without health checks as a finished preview', () => {
    const receipt = { operation: 'deploy', state: 'running_unverified' } as const;
    assert.equal(projectDeploymentPreviewStateV1(receipt, 'https://preview.example.test/'), 'ready');
    assert.equal(projectDeploymentPreviewPublicationStatusV1(receipt, null, true), 'ready');
    assert.equal(projectDeploymentPreviewPublicationStatusV1(receipt, null), 'pending');
});

it('hides the preview URL once the observed pull request head is newer', () => {
    const preview = { state: 'ready', servingSha: 'abcd', targetUrl: 'https://preview.example.test/' } as const;
    assert.deepEqual(applyDeploymentPreviewHeadV1(preview, 'ABCD'), { state: 'ready', targetUrl: preview.targetUrl });
    assert.deepEqual(applyDeploymentPreviewHeadV1(preview, 'abcd1'), { state: 'outdated', targetUrl: null });
    assert.deepEqual(applyDeploymentPreviewHeadV1({ ...preview, state: 'failed', targetUrl: null }, 'abcd1'), { state: 'failed', targetUrl: null });
});

it('keeps a first deployment pending when the pull request head advances before it has an address', () => {
    const receipt = { operation: 'deploy', state: 'running' } as const;
    const preview = { ...receipt, state: projectDeploymentPreviewStateV1(receipt, null), servingSha: 'abcd', targetUrl: null };
    assert.deepEqual(applyDeploymentPreviewHeadV1(preview, 'abcd1'), { state: 'deploying', targetUrl: null });
});

it('preserves an unconfirmed outcome across head changes without publishing a status', () => {
    const receipt = { operation: 'deploy', state: 'outcome_unknown' } as const;
    const preview = { ...receipt, state: projectDeploymentPreviewStateV1(receipt, null, true), servingSha: 'abcd', targetUrl: null };
    assert.deepEqual(applyDeploymentPreviewHeadV1(preview, 'abcd'), { state: 'outcome_unknown', targetUrl: null });
    assert.deepEqual(applyDeploymentPreviewHeadV1(preview, 'abcd1'), { state: 'outcome_unknown', targetUrl: null });
    assert.equal(projectDeploymentPreviewPublicationStatusV1(receipt, null, true), null);
});

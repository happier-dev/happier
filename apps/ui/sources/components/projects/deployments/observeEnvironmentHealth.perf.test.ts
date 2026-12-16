import { afterEach, describe, expect, it, vi } from 'vitest';
import { DeploymentDomainHeaderV1Schema } from '@happier-dev/protocol/deployments/deploymentDomainV1';
import { createDeploymentTargetLinkHeaderV1 } from '@happier-dev/deployments/testing/v1';
import { createDeploymentEnvironmentHeaderV1 } from '@happier-dev/protocol/testing/deploymentHeaderFixturesV1';
import * as machineServiceResource from '@/components/machines/resources/useMachineServiceResource';
import { domainHealthObserver } from './observeEnvironmentHealth';

afterEach(() => {
    vi.restoreAllMocks();
});

describe('observeEnvironmentHealth performance (D2)', () => {
    it('does not re-publish domainHealthObserver on identical edge snapshots', () => {
        const listeners = new Set<() => void>();
        const edgeValue = {
            ok: true as const,
            environmentId: 'env-1',
            targetLinkId: 'link-1',
            domainHealth: [{
                domainId: 'dom-1',
                domainRevision: 1,
                facts: { status: 'ready' as const, checkedAtMs: 100 },
            }],
        };
        let snapshot: any = { value: edgeValue, freshness: 'fresh', pending: 'idle', error: null };
        vi.spyOn(machineServiceResource, 'createMachineServiceResourceBinding').mockReturnValue({
            selection: {
                getSnapshot: () => snapshot,
                subscribe: (listener: () => void) => {
                    listeners.add(listener);
                    return () => { listeners.delete(listener); };
                },
            },
        } as any);

        const lifetime = {
            scope: { serverId: 'srv-1', accountId: 'acc-1' },
            isCurrent: () => true,
            onRetire: () => ({ dispose() {} }),
        };
        const environment = createDeploymentEnvironmentHeaderV1({
            id: 'env-1',
            controllerMachineId: 'mach-1',
            runtimeTargetLinkId: 'link-1',
        });
        const link = createDeploymentTargetLinkHeaderV1({
            id: 'link-1',
            environmentId: 'env-1',
            targetKind: 'ownServer',
        });
        const domain = DeploymentDomainHeaderV1Schema.parse({
            v: 1,
            id: 'dom-1',
            environmentId: 'env-1',
            targetLinkId: 'link-1',
            revision: 1,
            state: 'active',
            contentArtifactId: 'art-1',
            contentHeaderVersion: 1,
            contentBodyVersion: 1,
            createdByAccountId: 'acc-1',
            createdAtMs: 1,
            updatedAtMs: 1,
        });
        const content = { v: 1 as const, hostname: 'app.example.test', target: { kind: 'native' as const, service: 'web', containerPort: 3000 } };
        const publish = vi.fn();
        const abort = new AbortController();
        const close = domainHealthObserver(lifetime, async () => { throw new Error('unused'); })(
            lifetime.scope,
            'env-1',
            [{ domain, title: 'App', content }],
            publish,
            { signal: abort.signal, environmentDetail: { environment, runtimeTargetLink: link } },
        );
        try {
            expect(publish).toHaveBeenCalledTimes(1);
            // Fire 5 identical edge notifications: must produce 0 extra publishes!
            for (let i = 0; i < 5; i += 1) {
                snapshot = { value: structuredClone(edgeValue), freshness: 'fresh', pending: 'idle', error: null };
                for (const listener of listeners) listener();
            }
            expect(publish).toHaveBeenCalledTimes(1);

            // Real-change control: genuine status change DOES publish!
            snapshot = {
                value: {
                    ...edgeValue,
                    domainHealth: [{
                        domainId: 'dom-1',
                        domainRevision: 1,
                        facts: { status: 'degraded' as const, checkedAtMs: 200 },
                    }],
                },
                freshness: 'fresh',
                pending: 'idle',
                error: null,
            };
            for (const listener of listeners) listener();
            expect(publish).toHaveBeenCalledTimes(2);
        } finally {
            close();
        }
    });
});

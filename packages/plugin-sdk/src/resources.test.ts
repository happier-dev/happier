import type { ActionFailureCauseV1 } from '@happier-dev/protocol/actions/actionExecutionResult';
import { describe, expect, it, vi } from 'vitest';
import { createDeploymentTargetOptionsResource } from './resources.js';
import type { PluginDynamicResourceInvocationOptionsV1 } from './services/resources.js';

type ReadResourceAction = PluginDynamicResourceInvocationOptionsV1['readAction'];

describe('createDeploymentTargetOptionsResource credentialPrincipal projection (QA-CUT74-1202 Cut 82)', () => {
    const action = { pluginId: 'happier.deploy.railway', localId: 'target-options-read' };
    const resource = createDeploymentTargetOptionsResource(action, 'railway.options', draft => ({
        projectId: draft.projectId ?? null,
    }));

    it('projects same-plugin team credentialPrincipal consumer.localId to the declared optionsAction', async () => {
        const readAction = vi.fn<ReadResourceAction>(async () => ({ ok: true, result: { options: [] } }));
        await resource.read({
            query: {
                fieldPath: 'providerAccountId',
                draftInput: {
                    credentialRef: 'team:res-1',
                    credentialPrincipal: {
                        kind: 'team',
                        teamId: 'team-1',
                        purpose: {
                            purpose: 'cloud-api',
                            consumer: { pluginId: 'happier.deploy.railway', localId: 'targets-inspect-v1' },
                        },
                    },
                },
            },
            signal: new AbortController().signal,
            readAction: readAction as never,
        } as never);
        expect(readAction).toHaveBeenCalledTimes(1);
        expect(readAction.mock.calls[0]?.[0]).toEqual(action);
        expect(readAction.mock.calls[0]?.[1]).toMatchObject({
            credentialPrincipal: {
                kind: 'team',
                teamId: 'team-1',
                purpose: {
                    purpose: 'cloud-api',
                    consumer: { pluginId: 'happier.deploy.railway', localId: 'target-options-read' },
                },
            },
        });
    });

    it('rejects cross-plugin or malformed team credentialPrincipal before calling readAction', async () => {
        const readAction = vi.fn<ReadResourceAction>(async () => ({ ok: true, result: { options: [] } }));
        for (const badPrincipal of [
            {
                kind: 'team',
                teamId: 'team-1',
                purpose: { purpose: 'cloud-api', consumer: { pluginId: 'happier.deploy.other', localId: 'targets-inspect-v1' } },
            },
            { kind: 'team', teamId: 'team-1', purpose: null },
        ]) {
            await expect(resource.read({
                query: {
                    fieldPath: 'providerAccountId',
                    draftInput: { credentialRef: 'team:res-1', credentialPrincipal: badPrincipal },
                },
                signal: new AbortController().signal,
                readAction: readAction as never,
            } as never)).rejects.toMatchObject({ code: 'invalid_parameters' });
        }
        expect(readAction).not.toHaveBeenCalled();
    });

    it('passes non-team account credentialPrincipal through unchanged', async () => {
        const readAction = vi.fn<ReadResourceAction>(async () => ({ ok: true, result: { options: [] } }));
        const accountPrincipal = { kind: 'account', accountId: 'owner' };
        await resource.read({
            query: {
                fieldPath: 'providerAccountId',
                draftInput: { credentialRef: 'acct:1', credentialPrincipal: accountPrincipal },
            },
            signal: new AbortController().signal,
            readAction: readAction as never,
        } as never);
        expect(readAction).toHaveBeenCalledTimes(1);
        expect(readAction.mock.calls[0]?.[1]).toMatchObject({ credentialPrincipal: accountPrincipal });
    });

    it('forwards typed refusal message and failureCause from readAction failure into PluginError (Cut 83)', async () => {
        const failureCause = {
            phase: 'railway.options',
            errorClass: 'Error',
            errorCode: 'deployment_access_denied',
            httpStatus: 403,
        } satisfies ActionFailureCauseV1;
        const readAction = vi.fn<ReadResourceAction>(async () => ({
            ok: false,
            errorCode: 'deployment_access_denied',
            error: 'Railway workspace scope required',
            failureCause,
        }));
        await expect(resource.read({
            query: {
                fieldPath: 'providerAccountId',
                draftInput: { credentialRef: 'acct:1', credentialPrincipal: { kind: 'account', accountId: 'owner' } },
            },
            signal: new AbortController().signal,
            readAction: readAction as never,
        } as never)).rejects.toMatchObject({
            name: 'PluginError',
            code: 'deployment_access_denied',
            message: 'Railway workspace scope required',
            data: expect.objectContaining({
                code: 'deployment_access_denied',
                message: 'Railway workspace scope required',
                failureCause,
            }),
        });
    });
});

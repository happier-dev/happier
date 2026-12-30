import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createRpcCallError } from '@happier-dev/protocol/rpcErrors';
import { socketRpcCodec } from '@happier-dev/sync-client';
import { readActionFailureEnvelope } from '@happier-dev/protocol/actions/executor/actionFailureEnvelope';
import { t } from '@/text';
import {
    createSessionFilesViewFixture, installSessionFilesViewBoundaries, prepareSessionFilesViewTestkit,
} from '@/components/sessions/files/views/sessionFilesViewTestkit';

installSessionFilesViewBoundaries({ platformOS: 'web' });
vi.mock('@/config', () => ({ config: { filesPreviewMaxBytes: 10 } }));
await prepareSessionFilesViewTestkit();
const { refreshWorkspaceFileDetails } = await import('./refreshWorkspaceFileDetails');
let fixture: Awaited<ReturnType<typeof createSessionFilesViewFixture>>;
let statResponse: unknown;
let statFailure: Error | undefined;
let readResponse: unknown;
beforeEach(async () => {
    statResponse = undefined;
    statFailure = undefined;
    readResponse = { success: true, content: 'b2s=' };
    fixture = await createSessionFilesViewFixture({ rootPath: '/work/artifacts', serverIdentityId: 'srv_file_metadata', rpc: request => {
        if (request.method === 'statFile') {
            if (statFailure) throw statFailure;
            return statResponse;
        }
        if (request.method === 'daemon.filesystem.readFile') return readResponse;
        throw new Error(`Unexpected metadata request: ${request.method}`);
    } });
});
afterEach(async () => { await fixture.dispose(); });
const input = (filePath: string) => ({ scope: fixture.scope,
    filePath, isBinaryContent: filePath === 'opaque.bin', diffMode: 'pending' as const, includeDiff: false });
function expectStatTarget(filePath: string) {
    expect(fixture.requests).toEqual([expect.objectContaining({ method: 'statFile',
        payload: { path: `/work/artifacts/${filePath}`, rootPath: '/work/artifacts' } })]);
}

describe('file metadata acquisition failures', () => {
    it.each(['opaque.bin', 'image.png', 'song.mp3', 'report.pdf', 'clip.mp4'])('does not publish metadata for missing %s', async filePath => {
        statResponse = { success: true, exists: false };
        const result = await refreshWorkspaceFileDetails(input(filePath));
        expect(result.error).toBeTruthy();
        expect(result.fileContent).toBeNull();
        expectStatTarget(filePath);
    });
    it.each(['opaque.bin', 'image.png', 'song.mp3', 'report.pdf', 'clip.mp4'])('preserves the daemon refusal for %s', async filePath => {
        statResponse = { success: false, error: 'permission denied' };
        const result = await refreshWorkspaceFileDetails(input(filePath));
        expect(result.error).toBe('permission denied');
        expect(result.fileContent).toBeNull();
        expectStatTarget(filePath);
    });
    it('surfaces an opaque binary transport failure rather than a successful identity card', async () => {
        statFailure = new Error('machine unavailable');
        const result = await refreshWorkspaceFileDetails(input('opaque.bin'));
        expect(result.error).toBe('machine unavailable');
        expect(result.fileContent).toBeNull();
    });
    it.each([
        { sizeBytes: Number.NaN, modifiedMs: 1 },
        { sizeBytes: -1, modifiedMs: 1 },
        { sizeBytes: 1, modifiedMs: Number.NaN },
    ])('keeps malformed video revision metadata an ordinary read error: %o', async metadata => {
        statResponse = { success: true, exists: true, ...metadata };
        const result = await refreshWorkspaceFileDetails(input('clip.mp4'));
        expect(result.error).toBeTruthy();
        expect(result.fileContent).toBeNull();
        expectStatTarget('clip.mp4');
    });
});

describe('Machine admission refusals shown in the file viewer', () => {
    const refusal = createRpcCallError({
        error: 'RPC target unavailable',
        errorCode: 'target_unavailable',
        effectAttempted: false,
        failureCause: { phase: 'rpc.admission.machine', errorClass: 'Error', errorCode: 'machine_unavailable', httpStatus: null },
        machineAvailabilityDiagnostic: { reason: 'machine_stopped', requiredFact: 'machine_online', remedy: 'reconnect_machine' },
    });

    it('shows the Machine reason when the file metadata RPC is refused', async () => {
        statFailure = refusal;
        const result = await refreshWorkspaceFileDetails(input('opaque.bin'));
        expect(result).toMatchObject({ error: t('errors.machineStopped'), errorCode: 'target_unavailable', fileContent: null });
    });

    it('shows the forwarded Machine reason without an admission failure cause', async () => {
        const refusal = await socketRpcCodec.decodeResult({ mode: 'plain' }, {
            ok: false,
            error: 'RPC target unavailable',
            errorCode: 'target_unavailable',
            effectAttempted: false,
            machineAvailabilityDiagnostic: { reason: 'machine_offline', requiredFact: 'machine_online', remedy: 'reconnect_machine' },
        }, 'statFile').catch((error: unknown) => error);
        if (!(refusal instanceof Error)) throw new Error('Expected the Home acknowledgement to refuse statFile');
        statFailure = refusal;
        const result = await refreshWorkspaceFileDetails(input('opaque.bin'));
        expect(result).toMatchObject({ error: t('errors.machineNotAnswering'), errorCode: 'target_unavailable', fileContent: null });
    });

    it('shows the Machine reason when the content read itself is refused', async () => {
        statResponse = { success: true, exists: true, sizeBytes: 2 };
        expect(await refreshWorkspaceFileDetails(input('file.txt'))).toMatchObject({ error: null, fileContent: { content: 'ok' } });
        readResponse = readActionFailureEnvelope(refusal);
        const result = await refreshWorkspaceFileDetails(input('file.txt'));
        expect(result).toMatchObject({ error: t('errors.machineStopped'), errorCode: 'target_unavailable', fileContent: null });
    });
});

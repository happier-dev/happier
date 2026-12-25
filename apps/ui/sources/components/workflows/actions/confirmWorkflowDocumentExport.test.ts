import { beforeEach, expect, it, vi } from 'vitest';
import { serializeWorkflowDocumentJsonV1 } from '@happier-dev/protocol/workflows/workflowDocumentV1';
import { createWorkflowDefinitionFixture } from '@/dev/testkit/fixtures/workflowRunFixtures';

const boundary = vi.hoisted(() => ({ confirm: vi.fn(), download: vi.fn() }));
vi.mock('@/modal', async () => (await import('@/dev/testkit/mocks/modal')).createModalModuleMock({ spies: { confirm: boundary.confirm } }).module);
// The browser's own download is the system boundary.
vi.mock('@/sync/runtime/files/downloadWebFile', () => ({ canDownloadWebFile: () => true, downloadWebFile: boundary.download }));
vi.mock('react-native', async (original) => ({ ...await original<Record<string, unknown>>(), Platform: { OS: 'web', select: (value: { web?: unknown }) => value.web } }));
const { confirmWorkflowDocumentExport } = await import('./confirmWorkflowDocumentExport');

const document = (environmentVariables?: Record<string, string>) => {
    const definition = createWorkflowDefinitionFixture({ defaults: {
        agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.claude', localId: 'claude' } },
        conversation: { kind: 'fresh' } } });
    return serializeWorkflowDocumentJsonV1({ kind: 'happier.workflow', version: 1,
        definition: { ...definition, defaults: { ...definition.defaults, ...(environmentVariables ? { environmentVariables } : {}) } } });
};
beforeEach(() => { boundary.confirm.mockReset(); boundary.download.mockReset(); });

it('saves the file straight away when it holds no entered environment values', async () => {
    await expect(confirmWorkflowDocumentExport({ name: 'Release', json: document() })).resolves.toBe(true);
    expect(boundary.confirm).not.toHaveBeenCalled();
    expect(boundary.download).toHaveBeenCalledOnce();
});

it('asks before environment values the person entered leave in the file', async () => {
    boundary.confirm.mockResolvedValue(false);
    await expect(confirmWorkflowDocumentExport({ name: 'Release', json: document({ API_KEY: 'test-value' }) })).resolves.toBe(false);
    expect(boundary.download).not.toHaveBeenCalled();
    boundary.confirm.mockResolvedValue(true);
    await expect(confirmWorkflowDocumentExport({ name: 'Release', json: document({ API_KEY: 'test-value' }) })).resolves.toBe(true);
    expect(boundary.download).toHaveBeenCalledOnce();
});

import { afterEach, describe, expect, it, vi } from 'vitest';
import { appendFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { copyFile, mkdtemp, readFile, rm } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { createExpoFileSystemFileMock } from '@/dev/testkit/mocks/expoFileSystem';

describe('deliverUsageTextDocument', () => {
    afterEach(() => {
        vi.doUnmock('expo-modules-core');
        vi.resetModules();
        vi.clearAllMocks();
        vi.unstubAllGlobals();
    });

    it('saves the full streamed usage export to disk through the platform share handoff', async () => {
        const directory = await mkdtemp(join(tmpdir(), 'usage-export-'));
        try {
            const target = join(directory, 'saved.csv');
            const fs = createExpoFileSystemFileMock(pathToFileURL(directory).href);
            const create = fs.create.getMockImplementation()!;
            fs.create.mockImplementation(uri => {
                create(uri);
                const path = fileURLToPath(uri);
                mkdirSync(dirname(path), { recursive: true });
                writeFileSync(path, '', { flag: 'wx' });
            });
            const writeBytes = fs.writeBytes.getMockImplementation()!;
            fs.writeBytes.mockImplementation((uri, bytes, offset) => {
                writeBytes(uri, bytes, offset);
                appendFileSync(fileURLToPath(uri), bytes);
            });
            vi.doMock('react-native', async () => {
                const { createReactNativeNativeMock } = await import('@/dev/testkit/mocks/reactNative');
                return { ...await createReactNativeNativeMock({ platformOS: 'ios' }), Share: {
                    sharedAction: 'sharedAction', dismissedAction: 'dismissedAction',
                    share: async ({ url }: { url: string }) => {
                        await copyFile(fileURLToPath(url), target);
                        return { action: 'sharedAction' };
                    },
                } };
            });
            vi.doMock('expo-file-system', () => fs.module);
            vi.doMock('expo-sharing', () => ({ isAvailableAsync: async () => true }));
            const { deliverUsageExportDocument } = await import('./usageExportFile');
            const encoder = new TextEncoder();
            expect(await deliverUsageExportDocument({ fileName: 'usage.csv', mediaType: 'text/csv', *bytes() {
                yield encoder.encode('day,tokens\n');
                yield encoder.encode('2026-12-25,37\n');
            } })).toEqual({ kind: 'delivered' });
            expect(await readFile(target, 'utf8')).toBe('day,tokens\n2026-12-25,37\n');
        } finally {
            await rm(directory, { recursive: true, force: true });
        }
    });

    it.each([
        { format: 'json', canceled: false },
        { format: 'csv', canceled: false },
        { format: 'csv', canceled: true },
    ] as const)('hands $format to the Android save destination (canceled: $canceled)', async ({ format, canceled }) => {
        const fs = createExpoFileSystemFileMock();
        const fileName = `usage.${format}`;
        const chunks = format === 'json' ? ['{"tokens":', '37}'] : ['day,tokens\n', '2026-12-25,37\n'];
        const saved: { name: string; bytes: number[] | undefined }[] = [];
        const saveFile = async (uri: string, name: string) => {
            saved.push({ name, bytes: fs.files.get(uri) });
            return canceled ? { canceled } : { canceled, uri: 'content://downloads/saved' };
        };
        const shareFile = vi.fn(async () => {});
        vi.doMock('react-native', async () => {
            const { createReactNativeNativeMock } = await import('@/dev/testkit/mocks/reactNative');
            return createReactNativeNativeMock({ platformOS: 'android' });
        });
        vi.doMock('expo-file-system', () => fs.module);
        vi.doMock('expo-modules-core', async () => {
            const actual = await import('@/dev/expoModulesCoreStub');
            return { ...actual, requireOptionalNativeModule: (name: string) =>
                name === 'HappierFileActions' ? { saveFile, shareFile } : actual.requireOptionalNativeModule(name) };
        });
        const { deliverUsageExportDocument, deliverUsageTextDocument } = await import('./usageExportFile');
        const encoder = new TextEncoder();
        const result = format === 'json'
            ? await deliverUsageExportDocument({ fileName, mediaType: 'application/json', *bytes() {
                for (const chunk of chunks) yield encoder.encode(chunk);
            } }, { action: 'save' })
            : await deliverUsageTextDocument({ fileName, mimeType: 'text/csv', content: chunks.join(''), action: 'save' });
        expect(result).toEqual({ kind: canceled ? 'cancelled' : 'delivered' });
        expect(saved).toEqual([{ name: fileName, bytes: [...encoder.encode(chunks.join(''))] }]);
        expect(shareFile).not.toHaveBeenCalled();
        expect(fs.files.size).toBe(0);
    });

    it('withholds a calendar share after captured authority retires while the OS resolves availability', async () => {
        const fs = createExpoFileSystemFileMock();
        let current = true;
        const shareAsync = vi.fn(async () => {});
        vi.doMock('react-native', async () => {
            const { createReactNativeNativeMock } = await import('@/dev/testkit/mocks/reactNative');
            return createReactNativeNativeMock({ platformOS: 'ios' });
        });
        vi.doMock('expo-file-system', () => fs.module);
        vi.doMock('expo-sharing', () => ({ isAvailableAsync: async () => { current = false; return true; }, shareAsync }));
        const { deliverUsageTextDocument } = await import('./usageExportFile');
        expect(await deliverUsageTextDocument({ content: 'BEGIN:VCALENDAR\r\nEND:VCALENDAR\r\n', fileName: 'usage-calendar.ics',
            mimeType: 'text/calendar', isCurrent: () => current })).toEqual({ kind: 'cancelled' });
        expect(shareAsync).not.toHaveBeenCalled();
        expect(fs.files.size).toBe(0);
    });
    it('reports a typed native document write fault and cleans up', async () => {
        const fs = createExpoFileSystemFileMock();
        fs.writeBytes.mockImplementationOnce(() => { throw new Error('synthetic_usage_write_fault'); });
        const shareAsync = vi.fn();
        vi.doMock('react-native', async () => {
            const { createReactNativeNativeMock } = await import('@/dev/testkit/mocks/reactNative');
            return createReactNativeNativeMock({ platformOS: 'ios' });
        });
        vi.doMock('expo-file-system', () => fs.module);
        vi.doMock('expo-sharing', () => ({ isAvailableAsync: async () => true, shareAsync }));
        const { deliverUsageTextDocument } = await import('./usageExportFile');
        // afterEach resets modules; observe the same real logger instance as this owner.
        const { log } = await import('@/log');
        const priorLogs = log.getLogs().length;
        expect(await deliverUsageTextDocument({ content: 'synthetic usage', fileName: 'usage.txt', mimeType: 'text/plain' }))
            .toEqual({ kind: 'failed', reason: 'delivery_failed' });
        expect(shareAsync).not.toHaveBeenCalled();
        expect(fs.files.size).toBe(0);
        expect(log.getLogs().slice(priorLogs).join(' ')).toContain('synthetic_usage_write_fault');
    });

    it('preserves platform cancellation after the file has been handed to the native sheet', async () => {
        const fs = createExpoFileSystemFileMock();
        vi.doMock('react-native', async () => {
            const { createReactNativeNativeMock } = await import('@/dev/testkit/mocks/reactNative');
            return { ...await createReactNativeNativeMock({ platformOS: 'ios' }), Share: {
                sharedAction: 'sharedAction', dismissedAction: 'dismissedAction', share: async () => ({ action: 'dismissedAction' }),
            } };
        });
        vi.doMock('expo-file-system', () => fs.module);
        vi.doMock('expo-sharing', () => ({ isAvailableAsync: async () => true }));
        const { deliverUsageTextDocument } = await import('./usageExportFile');
        expect(await deliverUsageTextDocument({ content: 'day,tokens', fileName: 'usage.csv', mimeType: 'text/csv' }))
            .toEqual({ kind: 'cancelled' });
        expect(fs.files.size).toBe(0);
    });
});

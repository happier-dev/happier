import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
    beginVoiceQaOutputTap,
    getVoiceQaOutputTapSnapshot,
    resetVoiceQaOutputTapForTests,
    setVoiceQaOutputTapEnabled,
} from '@/voice/qa/voiceQaOutputTap';
import { decodeBase64, encodeBase64 } from '@/encryption/base64';
import { readSkillText, skillTextFile } from '@/components/settings/skills/detail/skillFileContent';
import { decodeFilePreviewSlice } from '@/components/workspaces/files/details/workspaceFileDetails/decodeFilePreviewSlice';
import { decodeSvgPreviewBytes } from '@/components/ui/media/decodeSvgPreviewBytes';
import { decodeUtf8Base64 } from '@/scm/diff/fallbackUnifiedDiff';
import { decodeSessionFilePathParam } from '@/scm/utils/filePathParam';
import { readSkillUpload } from '@/sync/domains/skills/import/readSkillUpload';

describe('W75 Pass #13 — Mobile JSI Base64 & UTF-8 codec hot-path cost contracts', () => {
    const originalDebug = process.env.EXPO_PUBLIC_DEBUG;

    beforeEach(() => {
        process.env.EXPO_PUBLIC_DEBUG = '1';
        resetVoiceQaOutputTapForTests();
    });

    afterEach(() => {
        process.env.EXPO_PUBLIC_DEBUG = originalDebug;
        resetVoiceQaOutputTapForTests();
        vi.restoreAllMocks();
        vi.unstubAllGlobals();
    });

    it('voiceQaOutputTap encodes captured audio via canonical JSI base64 without String.fromCharCode or btoa', async () => {
        const btoaSpy = vi.spyOn(globalThis, 'btoa');
        const fromCharCodeSpy = vi.spyOn(String, 'fromCharCode');

        setVoiceQaOutputTapEnabled(true);
        const audioBytes = new Uint8Array(64 * 1024);
        for (let i = 0; i < audioBytes.length; i += 1) {
            audioBytes[i] = (i * 31 + 7) & 0xff;
        }

        const handle = beginVoiceQaOutputTap({
            bytes: audioBytes.buffer,
            format: 'wav',
        });
        handle.markPlaying();
        handle.markCompleted();
        await Promise.resolve();

        const snapshot = getVoiceQaOutputTapSnapshot();
        expect(snapshot.artifact?.bytesBase64).toBeTruthy();
        const decoded = decodeBase64(snapshot.artifact!.bytesBase64!, 'base64');
        expect(decoded).toEqual(audioBytes);
        expect(btoaSpy).toHaveBeenCalledTimes(0);
        expect(fromCharCodeSpy).toHaveBeenCalledTimes(0);
    });

    it('hot UTF-8 file/diff/SVG/skill/path codecs allocate 0 TextEncoder/TextDecoder instances per call', async () => {
        const RealTextEncoder = globalThis.TextEncoder;
        const RealTextDecoder = globalThis.TextDecoder;

        const sampleText = 'const greeting = "hello mobile world — café";\n';
        const sampleBytes = new RealTextEncoder().encode(sampleText);
        const sampleBase64 = encodeBase64(sampleBytes, 'base64');
        const svgBytes = new RealTextEncoder().encode('<svg viewBox="0 0 16 16"><circle cx="8" cy="8" r="6"/></svg>');
        const legacyPathBase64 = encodeBase64(new RealTextEncoder().encode('src/components/mobile/App.tsx'), 'base64');

        // Prime any lazy initialization once before measuring steady-state calls.
        expect(readSkillText(skillTextFile('SKILL.md', sampleText).contentBase64)).toBe(sampleText);
        expect(decodeFilePreviewSlice(sampleBytes, { offset: 0, totalBytes: sampleBytes.byteLength })).toBe(sampleText);
        expect(decodeSvgPreviewBytes(svgBytes)).toContain('<svg');
        expect(decodeUtf8Base64(sampleBase64)).toBe(sampleText);
        expect(decodeSessionFilePathParam(legacyPathBase64)).toBe('src/components/mobile/App.tsx');

        let encoderConstructs = 0;
        let decoderConstructs = 0;
        vi.stubGlobal('TextEncoder', function (this: unknown) {
            encoderConstructs += 1;
            return new RealTextEncoder();
        } as unknown as typeof TextEncoder);
        vi.stubGlobal('TextDecoder', function (this: unknown, label?: string, options?: TextDecoderOptions) {
            decoderConstructs += 1;
            return new RealTextDecoder(label, options);
        } as unknown as typeof TextDecoder);

        const splitSpy = vi.spyOn(String.prototype, 'split');

        for (let i = 0; i < 20; i += 1) {
            const file = skillTextFile('SKILL.md', sampleText);
            expect(readSkillText(file.contentBase64)).toBe(sampleText);
            expect(decodeFilePreviewSlice(sampleBytes, { offset: 0, totalBytes: sampleBytes.byteLength })).toBe(sampleText);
            expect(decodeSvgPreviewBytes(svgBytes)).toContain('<svg');
            expect(decodeUtf8Base64(sampleBase64)).toBe(sampleText);
            splitSpy.mockClear();
            expect(decodeSessionFilePathParam(legacyPathBase64)).toBe('src/components/mobile/App.tsx');
            expect(splitSpy).toHaveBeenCalledTimes(0);
        }

        const upload = await readSkillUpload({
            kind: 'folder',
            files: [{ path: 'SKILL.md', bytes: new RealTextEncoder().encode('# Skill\nname: demo\n') }],
        });
        expect(upload.ok).toBe(true);

        expect(encoderConstructs).toBe(0);
        expect(decoderConstructs).toBe(0);
    });
});

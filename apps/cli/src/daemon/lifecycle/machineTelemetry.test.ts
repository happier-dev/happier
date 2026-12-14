import { describe, expect, it } from 'vitest';

import { createCpuUsageSampler, sampleMachineTelemetryV1 } from './machineTelemetry';

describe('machine telemetry sampling', () => {
    it('reports a CPU delta between samples and never invents a first value', () => {
        const samples = [
            { idle: 100, total: 200 },
            { idle: 150, total: 300 },
            { idle: 170, total: 400 },
        ];
        let index = 0;
        const sampler = createCpuUsageSampler(() => samples[Math.min(index++, samples.length - 1)]!);

        expect(sampler()).toBeNull();
        // 50 idle of 100 total busy delta => 50% busy.
        expect(sampler()).toBe(50);
        // 20 idle of 100 total => 80% busy.
        expect(sampler()).toBe(80);
    });

    it('composes CPU, last screen interaction, and sleep inhibition at one sample time', async () => {
        const telemetry = await sampleMachineTelemetryV1({
            nowMs: 1_000_000,
            readCpuPercent: () => 37,
            readLastInteractionAtMs: async (nowMs) => nowMs - 5 * 60_000,
            readSleepInhibition: () => ({
                v: 1,
                active: true,
                provider: 'caffeinate',
                startedAtMs: 900_000,
                expiresAtMs: null,
            }),
        });

        expect(telemetry).toEqual({
            v: 1,
            sampledAtMs: 1_000_000,
            cpuPercent: 37,
            lastInteractionAtMs: 700_000,
            sleepInhibition: {
                v: 1,
                active: true,
                provider: 'caffeinate',
                startedAtMs: 900_000,
                expiresAtMs: null,
            },
        });
    });

    it('keeps unknown facts null instead of substituting a value', async () => {
        const telemetry = await sampleMachineTelemetryV1({
            nowMs: 1_000_000,
            readCpuPercent: () => {
                throw new Error('sampler unavailable');
            },
            readLastInteractionAtMs: async () => null,
            readSleepInhibition: () => ({
                v: 1,
                active: false,
                provider: 'none',
                startedAtMs: null,
                expiresAtMs: null,
            }),
        });

        expect(telemetry.cpuPercent).toBeNull();
        expect(telemetry.lastInteractionAtMs).toBeNull();
    });
});

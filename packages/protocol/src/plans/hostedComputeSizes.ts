/** Standard compute time is normalized to a 4 vCPU / 8 GiB machine. */
export const HOSTED_COMPUTE_SIZES = {
    small: { cpuCores: 2, memoryGb: 4, multiplier: 0.5 },
    standard: { cpuCores: 4, memoryGb: 8, multiplier: 1 },
    large: { cpuCores: 8, memoryGb: 16, multiplier: 2 },
    xlarge: { cpuCores: 16, memoryGb: 32, multiplier: 5.56 },
} as const;

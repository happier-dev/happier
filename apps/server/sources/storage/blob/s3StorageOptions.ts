export function readS3StorageOptions(env: NodeJS.ProcessEnv) {
    const portRaw = env.S3_PORT?.trim();
    const port = portRaw ? Number(portRaw) : undefined;
    return {
        port: port !== undefined && (!Number.isInteger(port) || port < 1 || port > 65535) ? null : port,
        useSSL: env.S3_USE_SSL ? env.S3_USE_SSL === 'true' : true,
        publicReadAcl: env.S3_PUBLIC_READ_ACL?.trim() === 'true',
    };
}

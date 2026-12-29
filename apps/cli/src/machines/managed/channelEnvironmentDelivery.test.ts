import { Transform } from 'node:stream';
import { expect, it, vi } from 'vitest';

import { execWithManagedChannelEnvironment } from './channelEnvironmentDelivery';

it('preserves the upload failure when fallback removal also fails', async () => {
    const uploadFailure = Object.assign(new Error('Guest upload refused'), { code: 'guest_upload_refused' });
    const cleanupFailure = new Error('Guest removal refused');
    const exec = vi.fn(async (command: string) => {
        if (command.startsWith('rm -f -- ')) throw cleanupFailure;
        return { status: 0 };
    });

    await expect(execWithManagedChannelEnvironment({
        path: '/guest/install.environment',
        environment: { PROVIDER_LOGIN: 'fixture' },
        command: 'install-agent',
        exec,
        openChannel: () => new Transform({
            transform(_chunk, _encoding, callback) {
                callback(uploadFailure);
            },
        }),
    })).rejects.toBe(uploadFailure);
    expect(exec).toHaveBeenLastCalledWith("rm -f -- '/guest/install.environment'");
});

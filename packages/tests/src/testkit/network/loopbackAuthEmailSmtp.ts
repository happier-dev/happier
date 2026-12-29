import { createServer, type Socket } from 'node:net';
import { once } from 'node:events';

import {
    NATIVE_AUTH_EMAIL_VERIFY_APP_PATH_V1,
    NATIVE_AUTH_PASSWORD_RESET_APP_PATH_V1,
} from '@happier-dev/protocol/auth/nativeAuthEmailRoutes';

const teamJoinLink = /^https?:\/\/[^\s]+\/join\/[A-Za-z0-9_-]+\?[^\s]+$/m;

const appLink = (path: string) => new RegExp(`^https?://[^\\s]+${path}/[A-Za-z0-9_-]+(?:\\?[^\\s]*)?$`, 'm');
const verificationLink = appLink(NATIVE_AUTH_EMAIL_VERIFY_APP_PATH_V1);
const passwordResetLink = appLink(NATIVE_AUTH_PASSWORD_RESET_APP_PATH_V1);

export async function startLoopbackAuthEmailSmtp() {
    const messages: string[] = [];
    const sockets = new Set<Socket>();
    const listener = createServer((socket) => {
        sockets.add(socket);
        socket.on('close', () => sockets.delete(socket));
        socket.setEncoding('utf8');
        socket.write('220 localhost ESMTP test\r\n');
        let pending = '';
        let data: string[] | null = null;
        socket.on('data', (chunk: string) => {
            pending += chunk;
            while (pending.includes('\r\n')) {
                const end = pending.indexOf('\r\n');
                const line = pending.slice(0, end);
                pending = pending.slice(end + 2);
                if (data !== null) {
                    if (line === '.') {
                        messages.push(data.join('\r\n'));
                        data = null;
                        socket.write('250 message accepted\r\n');
                    } else data.push(line.replace(/^\.\./, '.'));
                } else if (/^(EHLO|HELO) /i.test(line)) socket.write('250-localhost\r\n250 8BITMIME\r\n');
                else if (/^MAIL FROM:|^RCPT TO:/i.test(line)) socket.write('250 accepted\r\n');
                else if (line === 'DATA') {
                    data = [];
                    socket.write('354 end with dot\r\n');
                } else if (line === 'QUIT') socket.end('221 bye\r\n');
                else socket.write('250 OK\r\n');
            }
        });
    });
    listener.listen(0, '127.0.0.1');
    await once(listener, 'listening');
    const address = listener.address();
    if (!address || typeof address === 'string') throw new Error('Loopback SMTP listener has no port');

    function findLink(email: string, pattern: RegExp): string | undefined {
        const message = messages.findLast(value => value.includes(email));
        const decoded = message?.replace(/=\r\n/g, '').replace(/=([0-9A-F]{2})/g, (_, hex) =>
            String.fromCharCode(Number.parseInt(hex, 16)));
        return decoded?.match(pattern)?.[0];
    }

    return {
        findVerificationUrl: (email: string) => findLink(email, verificationLink),
        findPasswordResetUrl: (email: string) => findLink(email, passwordResetLink),
        findTeamInvitationToken(email: string): string | undefined {
            const link = findLink(email, teamJoinLink);
            return link ? new URL(link).pathname.split('/').at(-1) : undefined;
        },
        findVerificationToken(email: string): string | undefined {
            const link = findLink(email, verificationLink);
            return link ? new URL(link).pathname.split('/').at(-1) : undefined;
        },
        port: address.port,
        async stop() {
            for (const socket of sockets) socket.destroy();
            await new Promise<void>((resolve, reject) => listener.close((error) => error ? reject(error) : resolve()));
        },
    };
}

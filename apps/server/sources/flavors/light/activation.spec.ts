import { EventEmitter } from 'node:events';

import { describe, expect, it, vi } from 'vitest';

import { waitForActivation } from './activation';

function createLauncher() {
    const events: string[] = [];
    const launcher = Object.assign(new EventEmitter(), {
        send: () => events.push('loaded') > 0,
        disconnect: () => { events.push('disconnected'); launcher.emit('disconnect'); },
        exit: ((code: number) => { events.push(`exit ${code}`); }) as unknown as NodeJS.Process['exit'],
    });
    return { launcher: launcher as unknown as Launcher, events, emit: (name: string) => launcher.emit(name, {}) };
}
type Launcher = NonNullable<Parameters<typeof waitForActivation>[1]>;

describe('waitForActivation', () => {
    it('reports the loaded code, then holds the start until the launcher activates it', async () => {
        const { launcher, events, emit } = createLauncher();
        const activated = vi.fn();
        const waiting = waitForActivation(async () => { events.push('modules'); }, launcher).then(activated);
        await vi.waitFor(() => expect(events).toEqual(['modules', 'loaded']));
        expect(activated).not.toHaveBeenCalled();
        emit('message');
        await waiting;
        expect(events).toEqual(['modules', 'loaded', 'disconnected']);
    });

    it('ends when the launcher goes away instead of waiting for ever', async () => {
        const { launcher, events, emit } = createLauncher();
        void waitForActivation(async () => {}, launcher);
        await vi.waitFor(() => expect(events).toEqual(['loaded']));
        emit('disconnect');
        expect(events).toEqual(['loaded', 'exit 1']);
    });
});

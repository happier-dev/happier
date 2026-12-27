import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex, utf8ToBytes } from '@noble/hashes/utils.js';
import { Directory, File, Paths } from 'expo-file-system';
import { personalSoundMatches, readSoundInfo, soundMatchesScope, storeSoundInfo,
    type NotificationSoundRecords, type StoredNotificationSoundInfo } from './notificationSoundRecords.types';

function library() { return new Directory(Paths.document, 'notification-sounds'); }
function directoryFor(id: string) { return new Directory(library(), bytesToHex(sha256(utf8ToBytes(id)))); }

function readInfo(directory: Directory): StoredNotificationSoundInfo | undefined {
    const file = new File(directory, 'info.json');
    if (!file.exists) return undefined;
    try { return JSON.parse(file.textSync()); }
    catch (error) { if (!(error instanceof SyntaxError)) throw error; }
}

function storedSounds(matches: (accountKey: string) => boolean) {
    const root = library();
    if (!root.exists) return [];
    return root.list().flatMap(directory => {
        if (!(directory instanceof Directory)) return [];
        const info = readInfo(directory);
        return personalSoundMatches(info, matches) ? [{ directory, info }] : [];
    });
}

export const notificationSoundRecords: NotificationSoundRecords = {
    async get(id) {
        const directory = directoryFor(id);
        const info = readInfo(directory);
        const wav = new File(directory, 'sound.wav');
        if (info?.id !== id || !wav.exists) return undefined;
        return { ...readSoundInfo(info), bytes: await wav.arrayBuffer() };
    },
    async put(info, bytes) {
        const directory = directoryFor(info.id);
        directory.create({ intermediates: true, idempotent: true });
        new File(directory, 'sound.wav').writeSync(new Uint8Array(bytes));
        new File(directory, 'info.json').writeSync(JSON.stringify(storeSoundInfo(info)));
    },
    async list(scope) {
        if (!scope) return [];
        return storedSounds(soundMatchesScope(scope)).flatMap(({ directory, info }) =>
            new File(directory, 'sound.wav').exists ? [readSoundInfo(info)] : []);
    },
    async rename(id, label, scope) {
        const directory = directoryFor(id);
        const info = readInfo(directory);
        if (!personalSoundMatches(info, soundMatchesScope(scope)) || info.id !== id) return undefined;
        const renamed = { ...info, label };
        new File(directory, 'info.json').writeSync(JSON.stringify(renamed));
        return readSoundInfo(renamed);
    },
    async remove(id, scope) {
        const directory = directoryFor(id);
        const info = readInfo(directory);
        if (personalSoundMatches(info, soundMatchesScope(scope)) && info.id === id) directory.delete();
    },
    async forgetAccounts(matches) {
        for (const { directory } of storedSounds(matches)) directory.delete();
    },
};

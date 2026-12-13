import { CACHE_KEYS, readCache, writeCache } from './offlineStore';

/**
 * The installation id.
 *
 * This exists so a retried anonymous sign-up does not create two accounts for
 * the same device. It is an identifier, not a credential: the server never
 * accepts it in place of a JWT, and it can be replaced at any time by clearing
 * app data.
 *
 * Math.random is intentional. `crypto.randomUUID` is not guaranteed on the
 * Hermes runtime, and a collision here is harmless (the server returns the
 * existing account for that device). Using a secure RNG would imply this value
 * is a secret, which it is not.
 */
const uuidv4 = (): string =>
    'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (char) => {
        const random = (Math.random() * 16) | 0;
        const value = char === 'x' ? random : (random & 0x3) | 0x8;
        return value.toString(16);
    });

let memoised: string | null = null;

export async function getInstallationId(): Promise<string> {
    if (memoised) return memoised;

    const stored = await readCache<string>(CACHE_KEYS.installationId);
    if (stored) {
        memoised = stored;
        return stored;
    }

    const created = uuidv4();
    await writeCache(CACHE_KEYS.installationId, created);
    memoised = created;
    return created;
}

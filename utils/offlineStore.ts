import { openDatabase } from './db/database';

/**
 * Key-value SQLite cache helper backed by the shared ground_token.db connection.
 *
 * Every call is best-effort: if SQLite is unavailable the call resolves to
 * null / no-ops so the app still runs.
 */

const CACHE_TABLE = 'cache';

type CacheRow = { key: string; value: string };

/**
 * Persist a store slice. Never throws.
 * `data` of null/undefined clears the key instead of writing it.
 */
export const writeCache = async (key: string, data: unknown): Promise<void> => {
    try {
        const db = await openDatabase();
        if (!db) return;

        if (data === null || data === undefined) {
            await db.runAsync(`DELETE FROM ${CACHE_TABLE} WHERE key = ?`, key);
            return;
        }

        await db.runAsync(
            `INSERT INTO ${CACHE_TABLE} (key, value, updatedAt) VALUES (?, ?, ?)
             ON CONFLICT(key) DO UPDATE SET value = excluded.value, updatedAt = excluded.updatedAt`,
            key,
            JSON.stringify(data),
            new Date().toISOString()
        );
    } catch (error) {
        console.warn(`[offline] failed to cache "${key}":`, error);
    }
};

/** Read a cached slice. Never throws; returns null when there is nothing usable. */
export const readCache = async <T>(key: string): Promise<T | null> => {
    try {
        const db = await openDatabase();
        if (!db) return null;

        const row = await db.getFirstAsync<CacheRow>(
            `SELECT key, value FROM ${CACHE_TABLE} WHERE key = ?`,
            key
        );
        if (!row) return null;

        return JSON.parse(row.value) as T;
    } catch (error) {
        console.warn(`[offline] failed to read cache "${key}":`, error);
        return null;
    }
};

/** Drop cached slices. Pass no arguments to drop everything (logout). */
export const clearCache = async (...keys: string[]): Promise<void> => {
    try {
        const db = await openDatabase();
        if (!db) return;

        if (keys.length === 0) {
            await db.runAsync(`DELETE FROM ${CACHE_TABLE}`);
            return;
        }
        for (const key of keys) {
            await db.runAsync(`DELETE FROM ${CACHE_TABLE} WHERE key = ?`, key);
        }
    } catch (error) {
        console.warn('[offline] failed to clear cache:', error);
    }
};

/**
 * Drop every key starting with `prefix` — needed for keys suffixed with a
 * user id (e.g. `tokens:<userId>`), which an exact-key delete would miss.
 */
export const clearCacheByPrefix = async (prefix: string): Promise<void> => {
    try {
        const db = await openDatabase();
        if (!db) return;
        await db.runAsync(`DELETE FROM ${CACHE_TABLE} WHERE key LIKE ?`, `${prefix}%`);
    } catch (error) {
        console.warn('[offline] failed to clear cache by prefix:', error);
    }
};

/** Cache keys used by the store. */
export const CACHE_KEYS = {
    profile: 'profile',
    token: 'token',
    provider: 'provider',
    hasOnboarded: 'hasOnboarded',
    installationId: 'installationId',
    activities: 'activities',
    adminActivities: 'adminActivities',
    activityDetails: 'activityDetails',
    locations: 'locations',
    tokens: 'tokens',
    staff: 'staff',
    feedbackOptions: 'feedbackOptions',
} as const;

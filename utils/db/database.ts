import * as SQLite from 'expo-sqlite';

const DB_NAME = 'ground_token.db';
const CURRENT_SCHEMA_VERSION = 1;

let dbPromise: Promise<SQLite.SQLiteDatabase | null> | null = null;

/**
 * Open (once) and run versioned SQLite migrations.
 * Never throws: returns null if SQLite is unavailable on the current platform.
 */
export const openDatabase = async (): Promise<SQLite.SQLiteDatabase | null> => {
    if (dbPromise) return dbPromise;

    dbPromise = (async () => {
        try {
            const db = await SQLite.openDatabaseAsync(DB_NAME);
            await db.execAsync(`PRAGMA journal_mode = WAL;`);

            const versionRow = await db.getFirstAsync<{ user_version: number }>(`PRAGMA user_version`);
            const currentVersion = versionRow?.user_version ?? 0;

            if (currentVersion < 1) {
                await db.execAsync(`
                    CREATE TABLE IF NOT EXISTS cache (
                        key TEXT PRIMARY KEY NOT NULL,
                        value TEXT NOT NULL,
                        updatedAt TEXT NOT NULL
                    );

                    CREATE TABLE IF NOT EXISTS local_profile (
                        slot TEXT PRIMARY KEY NOT NULL DEFAULT 'current',
                        id TEXT,
                        installId TEXT,
                        username TEXT NOT NULL,
                        email TEXT,
                        phone TEXT,
                        role TEXT NOT NULL,
                        providerId INTEGER,
                        hasPassword INTEGER NOT NULL DEFAULT 0,
                        avatar TEXT,
                        preferences TEXT,
                        createdAt TEXT NOT NULL,
                        updatedAt TEXT NOT NULL
                    );

                    CREATE TABLE IF NOT EXISTS provider_config (
                        id INTEGER PRIMARY KEY NOT NULL,
                        name TEXT NOT NULL,
                        slug TEXT NOT NULL,
                        description TEXT,
                        logo TEXT,
                        coverImage TEXT,
                        primaryColor TEXT NOT NULL DEFAULT '#00c951',
                        welcomeMessage TEXT,
                        category TEXT,
                        email TEXT,
                        phone TEXT,
                        address TEXT,
                        openingHours TEXT,
                        paymentConfig TEXT,
                        updatedAt TEXT NOT NULL
                    );

                    CREATE TABLE IF NOT EXISTS activities (
                        id TEXT PRIMARY KEY NOT NULL,
                        providerId INTEGER,
                        name TEXT NOT NULL,
                        description TEXT NOT NULL,
                        type TEXT NOT NULL DEFAULT 'play',
                        price TEXT NOT NULL,
                        capacity INTEGER NOT NULL DEFAULT 0,
                        currentOccupancy INTEGER NOT NULL DEFAULT 0,
                        image TEXT,
                        safetyRules TEXT,
                        rating REAL,
                        reviewCount INTEGER,
                        isCapacityControlOpen INTEGER DEFAULT 1,
                        latitude REAL,
                        longitude REAL,
                        waitTime TEXT,
                        waitColor TEXT,
                        updatedAt TEXT NOT NULL
                    );

                    CREATE TABLE IF NOT EXISTS locations (
                        id TEXT PRIMARY KEY NOT NULL,
                        providerId INTEGER,
                        name TEXT NOT NULL,
                        latitude REAL NOT NULL,
                        longitude REAL NOT NULL,
                        image TEXT,
                        currentOccupancy INTEGER NOT NULL DEFAULT 0,
                        capacity INTEGER NOT NULL DEFAULT 0,
                        status TEXT NOT NULL DEFAULT 'Available',
                        updatedAt TEXT NOT NULL
                    );

                    CREATE TABLE IF NOT EXISTS tokens (
                        id TEXT PRIMARY KEY NOT NULL,
                        userId TEXT NOT NULL,
                        activityId TEXT,
                        name TEXT NOT NULL,
                        code TEXT NOT NULL,
                        status TEXT NOT NULL,
                        queuePosition TEXT,
                        qrImage TEXT,
                        activityType TEXT DEFAULT 'play',
                        expiresAt TEXT,
                        createdAt TEXT,
                        updatedAt TEXT NOT NULL
                    );

                    CREATE TABLE IF NOT EXISTS pending_operations (
                        operationId TEXT PRIMARY KEY NOT NULL,
                        type TEXT NOT NULL,
                        endpoint TEXT NOT NULL,
                        method TEXT NOT NULL,
                        payload TEXT NOT NULL,
                        status TEXT NOT NULL DEFAULT 'pending',
                        attempts INTEGER NOT NULL DEFAULT 0,
                        nextRetryAt INTEGER NOT NULL DEFAULT 0,
                        lastError TEXT,
                        createdAt TEXT NOT NULL
                    );

                    CREATE TABLE IF NOT EXISTS app_preferences (
                        key TEXT PRIMARY KEY NOT NULL,
                        value TEXT NOT NULL,
                        updatedAt TEXT NOT NULL
                    );

                    CREATE TABLE IF NOT EXISTS sync_metadata (
                        entity TEXT PRIMARY KEY NOT NULL,
                        lastSyncedAt TEXT,
                        version INTEGER NOT NULL DEFAULT 1,
                        status TEXT NOT NULL DEFAULT 'idle'
                    );

                    PRAGMA user_version = ${CURRENT_SCHEMA_VERSION};
                `);
            }

            return db;
        } catch (error) {
            console.warn('[db] SQLite unavailable, falling back to memory:', error);
            return null;
        }
    })();

    return dbPromise;
};


import { openDatabase } from './database';

export type StoredPreferences = {
    theme: 'system' | 'light' | 'dark';
    language: string;
    notificationsEnabled: boolean;
    interests: string[];
};

export const DEFAULT_PREFERENCES: StoredPreferences = {
    theme: 'system',
    language: 'en',
    notificationsEnabled: true,
    interests: [],
};

export type PendingOperationType =
    | 'register_customer'
    | 'update_profile'
    | 'update_provider'
    | 'submit_feedback';

export type PendingOperation = {
    operationId: string;
    type: PendingOperationType;
    endpoint: string;
    method: 'POST' | 'PUT';
    payload: Record<string, any>;
    status: 'pending' | 'in_flight' | 'failed';
    attempts: number;
    nextRetryAt: number;
    lastError: string | null;
    createdAt: string;
};

export type SyncMetadataRecord = {
    entity: string;
    lastSyncedAt: string | null;
    version: number;
    status: string;
};

const safeParse = <T>(raw: string | null | undefined, fallback: T): T => {
    if (!raw) return fallback;
    try {
        return JSON.parse(raw) as T;
    } catch {
        return fallback;
    }
};

export const ProfileRepository = {
    async get(): Promise<any | null> {
        try {
            const db = await openDatabase();
            if (!db) return null;
            const row = await db.getFirstAsync<any>(
                `SELECT * FROM local_profile WHERE slot = 'current'`
            );
            if (!row) return null;
            return {
                id: row.id ?? null,
                installId: row.installId ?? undefined,
                username: row.username,
                email: row.email ?? '',
                phone: row.phone ?? '',
                role: row.role,
                providerId: row.providerId ?? null,
                hasPassword: Boolean(row.hasPassword),
                avatar: row.avatar || 'https://picsum.photos/200',
                preferences: safeParse(row.preferences, undefined),
                createdAt: row.createdAt,
            };
        } catch (error) {
            console.warn('[repo:profile] read failed:', error);
            return null;
        }
    },

    async save(profile: any, installId?: string): Promise<void> {
        try {
            const db = await openDatabase();
            if (!db) return;
            if (!profile) {
                await db.runAsync(`DELETE FROM local_profile WHERE slot = 'current'`);
                return;
            }
            const now = new Date().toISOString();
            await db.runAsync(
                `INSERT INTO local_profile (
                    slot, id, installId, username, email, phone, role, providerId, hasPassword, avatar, preferences, createdAt, updatedAt
                ) VALUES ('current', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                ON CONFLICT(slot) DO UPDATE SET
                    id = excluded.id,
                    installId = COALESCE(excluded.installId, local_profile.installId),
                    username = excluded.username,
                    email = excluded.email,
                    phone = excluded.phone,
                    role = excluded.role,
                    providerId = excluded.providerId,
                    hasPassword = excluded.hasPassword,
                    avatar = excluded.avatar,
                    preferences = excluded.preferences,
                    updatedAt = excluded.updatedAt`,
                profile.id ? String(profile.id) : null,
                installId ?? profile.installId ?? null,
                profile.username || 'Guest',
                profile.email ?? '',
                profile.phone ?? '',
                profile.role || 'visitor',
                profile.providerId ? Number(profile.providerId) : null,
                profile.hasPassword === false ? 0 : 1,
                profile.avatar || 'https://picsum.photos/200',
                profile.preferences ? JSON.stringify(profile.preferences) : null,
                profile.createdAt || now,
                now
            );
        } catch (error) {
            console.warn('[repo:profile] save failed:', error);
        }
    },

    async clear(): Promise<void> {
        try {
            const db = await openDatabase();
            if (!db) return;
            await db.runAsync(`DELETE FROM local_profile WHERE slot = 'current'`);
        } catch (error) {
            console.warn('[repo:profile] clear failed:', error);
        }
    },
};

export const ProviderRepository = {
    async get(): Promise<any | null> {
        try {
            const db = await openDatabase();
            if (!db) return null;
            const row = await db.getFirstAsync<any>(
                `SELECT * FROM provider_config ORDER BY updatedAt DESC LIMIT 1`
            );
            if (!row) return null;
            return {
                ...row,
                paymentConfig: safeParse(row.paymentConfig, null),
            };
        } catch (error) {
            console.warn('[repo:provider] read failed:', error);
            return null;
        }
    },

    async save(provider: any): Promise<void> {
        try {
            const db = await openDatabase();
            if (!db) return;
            if (!provider) {
                await db.runAsync(`DELETE FROM provider_config`);
                return;
            }
            const now = new Date().toISOString();
            await db.runAsync(`DELETE FROM provider_config WHERE id != ?`, Number(provider.id));
            await db.runAsync(
                `INSERT INTO provider_config (
                    id, name, slug, description, logo, coverImage, primaryColor, welcomeMessage,
                    category, email, phone, address, openingHours, paymentConfig, updatedAt
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                ON CONFLICT(id) DO UPDATE SET
                    name = excluded.name,
                    slug = excluded.slug,
                    description = excluded.description,
                    logo = excluded.logo,
                    coverImage = excluded.coverImage,
                    primaryColor = excluded.primaryColor,
                    welcomeMessage = excluded.welcomeMessage,
                    category = excluded.category,
                    email = excluded.email,
                    phone = excluded.phone,
                    address = excluded.address,
                    openingHours = excluded.openingHours,
                    paymentConfig = excluded.paymentConfig,
                    updatedAt = excluded.updatedAt`,
                Number(provider.id),
                provider.name,
                provider.slug || 'provider',
                provider.description ?? null,
                provider.logo ?? null,
                provider.coverImage ?? null,
                provider.primaryColor || '#00c951',
                provider.welcomeMessage ?? null,
                provider.category ?? null,
                provider.email ?? null,
                provider.phone ?? null,
                provider.address ?? null,
                provider.openingHours ?? null,
                provider.paymentConfig ? JSON.stringify(provider.paymentConfig) : null,
                now
            );
        } catch (error) {
            console.warn('[repo:provider] save failed:', error);
        }
    },
};

export const ActivityRepository = {
    async getAll(): Promise<any[]> {
        try {
            const db = await openDatabase();
            if (!db) return [];
            const rows = await db.getAllAsync<any>(`SELECT * FROM activities ORDER BY id ASC`);
            return rows.map((row) => ({
                ...row,
                isCapacityControlOpen: Boolean(row.isCapacityControlOpen),
                safetyRules: safeParse<string[]>(row.safetyRules, []),
            }));
        } catch (error) {
            console.warn('[repo:activities] read failed:', error);
            return [];
        }
    },

    async replaceAll(items: any[], providerId?: number | null): Promise<void> {
        try {
            const db = await openDatabase();
            if (!db) return;
            const now = new Date().toISOString();
            await db.runAsync(`DELETE FROM activities`);
            for (const item of items) {
                await db.runAsync(
                    `INSERT INTO activities (
                        id, providerId, name, description, type, price, capacity, currentOccupancy,
                        image, safetyRules, rating, reviewCount, isCapacityControlOpen, latitude, longitude,
                        waitTime, waitColor, updatedAt
                    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
                    String(item.id),
                    providerId ?? item.providerId ?? null,
                    item.name,
                    item.description ?? '',
                    item.type || 'play',
                    String(item.price ?? '0'),
                    Number(item.capacity ?? 0),
                    Number(item.currentOccupancy ?? 0),
                    item.image ?? null,
                    item.safetyRules ? JSON.stringify(item.safetyRules) : null,
                    item.rating ?? null,
                    item.reviewCount ?? null,
                    item.isCapacityControlOpen === false || item.isCapacityControlOpen === 0 ? 0 : 1,
                    item.latitude ?? null,
                    item.longitude ?? null,
                    item.waitTime ?? null,
                    item.waitColor ?? null,
                    now
                );
            }
        } catch (error) {
            console.warn('[repo:activities] save failed:', error);
        }
    },
};

export const LocationRepository = {
    async getAll(): Promise<any[]> {
        try {
            const db = await openDatabase();
            if (!db) return [];
            return await db.getAllAsync<any>(`SELECT * FROM locations ORDER BY name ASC`);
        } catch (error) {
            console.warn('[repo:locations] read failed:', error);
            return [];
        }
    },

    async replaceAll(items: any[], providerId?: number | null): Promise<void> {
        try {
            const db = await openDatabase();
            if (!db) return;
            const now = new Date().toISOString();
            await db.runAsync(`DELETE FROM locations`);
            for (const item of items) {
                await db.runAsync(
                    `INSERT INTO locations (
                        id, providerId, name, latitude, longitude, image, currentOccupancy, capacity, status, updatedAt
                    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
                    String(item.id),
                    providerId ?? item.providerId ?? null,
                    item.name,
                    Number(item.latitude),
                    Number(item.longitude),
                    item.image ?? null,
                    Number(item.currentOccupancy ?? 0),
                    Number(item.capacity ?? 0),
                    item.status || 'Available',
                    now
                );
            }
        } catch (error) {
            console.warn('[repo:locations] save failed:', error);
        }
    },
};

export const TokenRepository = {
    async getByUser(userId: string): Promise<any[]> {
        try {
            const db = await openDatabase();
            if (!db) return [];
            return await db.getAllAsync<any>(
                `SELECT * FROM tokens WHERE userId = ? ORDER BY createdAt ASC`,
                String(userId)
            );
        } catch (error) {
            console.warn('[repo:tokens] read failed:', error);
            return [];
        }
    },

    async replaceForUser(userId: string, tokens: any[]): Promise<void> {
        try {
            const db = await openDatabase();
            if (!db) return;
            const now = new Date().toISOString();
            await db.runAsync(`DELETE FROM tokens WHERE userId = ?`, String(userId));
            for (const token of tokens) {
                await db.runAsync(
                    `INSERT INTO tokens (
                        id, userId, activityId, name, code, status, queuePosition, qrImage,
                        activityType, expiresAt, createdAt, updatedAt
                    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
                    String(token.id),
                    String(userId),
                    token.activityId ? String(token.activityId) : null,
                    token.name || 'Activity',
                    token.code,
                    token.status,
                    token.queuePosition ?? null,
                    token.qrImage ?? null,
                    token.activityType || 'play',
                    token.expiresAt ?? null,
                    token.createdAt ?? now,
                    now
                );
            }
        } catch (error) {
            console.warn('[repo:tokens] save failed:', error);
        }
    },

    async updateOne(tokenId: string, updates: Record<string, any>): Promise<void> {
        try {
            const db = await openDatabase();
            if (!db) return;
            const now = new Date().toISOString();
            await db.runAsync(
                `UPDATE tokens SET
                    status = COALESCE(?, status),
                    expiresAt = COALESCE(?, expiresAt),
                    updatedAt = ?
                 WHERE id = ?`,
                updates.status ?? null,
                updates.expiresAt ?? null,
                now,
                String(tokenId)
            );
        } catch (error) {
            console.warn('[repo:tokens] update failed:', error);
        }
    },

    async clearAll(): Promise<void> {
        try {
            const db = await openDatabase();
            if (!db) return;
            await db.runAsync(`DELETE FROM tokens`);
        } catch (error) {
            console.warn('[repo:tokens] clear failed:', error);
        }
    },
};

export const PreferencesRepository = {
    async get<T>(key: string): Promise<T | null> {
        try {
            const db = await openDatabase();
            if (!db) return null;
            const row = await db.getFirstAsync<{ value: string }>(
                `SELECT value FROM app_preferences WHERE key = ?`,
                key
            );
            if (!row) return null;
            return JSON.parse(row.value) as T;
        } catch (error) {
            console.warn(`[repo:prefs] read "${key}" failed:`, error);
            return null;
        }
    },

    async set(key: string, value: unknown): Promise<void> {
        try {
            const db = await openDatabase();
            if (!db) return;
            if (value === null || value === undefined) {
                await db.runAsync(`DELETE FROM app_preferences WHERE key = ?`, key);
                return;
            }
            await db.runAsync(
                `INSERT INTO app_preferences (key, value, updatedAt) VALUES (?, ?, ?)
                 ON CONFLICT(key) DO UPDATE SET value = excluded.value, updatedAt = excluded.updatedAt`,
                key,
                JSON.stringify(value),
                new Date().toISOString()
            );
        } catch (error) {
            console.warn(`[repo:prefs] write "${key}" failed:`, error);
        }
    },

    async getAppPreferences(): Promise<StoredPreferences> {
        const stored = await this.get<Partial<StoredPreferences>>('user_preferences');
        return { ...DEFAULT_PREFERENCES, ...(stored || {}) };
    },

    async saveAppPreferences(prefs: StoredPreferences): Promise<void> {
        await this.set('user_preferences', prefs);
    },
};

export const PendingOperationsRepository = {
    async enqueue(op: Omit<PendingOperation, 'status' | 'attempts' | 'nextRetryAt' | 'lastError' | 'createdAt'>): Promise<void> {
        try {
            const db = await openDatabase();
            if (!db) return;
            const now = new Date().toISOString();
            await db.runAsync(
                `INSERT INTO pending_operations (
                    operationId, type, endpoint, method, payload, status, attempts, nextRetryAt, lastError, createdAt
                ) VALUES (?, ?, ?, ?, ?, 'pending', 0, 0, NULL, ?)`,
                op.operationId,
                op.type,
                op.endpoint,
                op.method,
                JSON.stringify(op.payload),
                now
            );
        } catch (error) {
            console.warn('[repo:pending] enqueue failed:', error);
        }
    },

    async getDue(nowMs = Date.now()): Promise<PendingOperation[]> {
        try {
            const db = await openDatabase();
            if (!db) return [];
            const rows = await db.getAllAsync<any>(
                `SELECT * FROM pending_operations
                 WHERE status IN ('pending', 'failed') AND nextRetryAt <= ?
                 ORDER BY createdAt ASC`,
                nowMs
            );
            return rows.map((row) => ({
                ...row,
                payload: safeParse<Record<string, any>>(row.payload, {}),
            }));
        } catch (error) {
            console.warn('[repo:pending] getDue failed:', error);
            return [];
        }
    },

    async countPending(): Promise<number> {
        try {
            const db = await openDatabase();
            if (!db) return 0;
            const row = await db.getFirstAsync<{ cnt: number }>(
                `SELECT COUNT(*) AS cnt FROM pending_operations`
            );
            return Number(row?.cnt ?? 0);
        } catch (error) {
            console.warn('[repo:pending] count failed:', error);
            return 0;
        }
    },

    async markInFlight(operationId: string): Promise<void> {
        try {
            const db = await openDatabase();
            if (!db) return;
            await db.runAsync(
                `UPDATE pending_operations SET status = 'in_flight' WHERE operationId = ?`,
                operationId
            );
        } catch (error) {
            console.warn('[repo:pending] markInFlight failed:', error);
        }
    },

    async markSucceeded(operationId: string): Promise<void> {
        try {
            const db = await openDatabase();
            if (!db) return;
            await db.runAsync(
                `DELETE FROM pending_operations WHERE operationId = ?`,
                operationId
            );
        } catch (error) {
            console.warn('[repo:pending] markSucceeded failed:', error);
        }
    },

    async markFailed(operationId: string, errorMsg: string, nextRetryAt: number): Promise<void> {
        try {
            const db = await openDatabase();
            if (!db) return;
            await db.runAsync(
                `UPDATE pending_operations
                 SET status = 'failed', attempts = attempts + 1, nextRetryAt = ?, lastError = ?
                 WHERE operationId = ?`,
                nextRetryAt,
                errorMsg,
                operationId
            );
        } catch (error) {
            console.warn('[repo:pending] markFailed failed:', error);
        }
    },

    async clearAll(): Promise<void> {
        try {
            const db = await openDatabase();
            if (!db) return;
            await db.runAsync(`DELETE FROM pending_operations`);
        } catch (error) {
            console.warn('[repo:pending] clearAll failed:', error);
        }
    },
};

export const SyncMetadataRepository = {
    async upsert(entity: string, status: string, version = 1): Promise<void> {
        try {
            const db = await openDatabase();
            if (!db) return;
            const now = new Date().toISOString();
            await db.runAsync(
                `INSERT INTO sync_metadata (entity, lastSyncedAt, version, status)
                 VALUES (?, ?, ?, ?)
                 ON CONFLICT(entity) DO UPDATE SET
                    lastSyncedAt = excluded.lastSyncedAt,
                    version = excluded.version,
                    status = excluded.status`,
                entity,
                now,
                version,
                status
            );
        } catch (error) {
            console.warn('[repo:syncMeta] upsert failed:', error);
        }
    },

    async getAll(): Promise<SyncMetadataRecord[]> {
        try {
            const db = await openDatabase();
            if (!db) return [];
            return await db.getAllAsync<SyncMetadataRecord>(`SELECT * FROM sync_metadata`);
        } catch (error) {
            console.warn('[repo:syncMeta] getAll failed:', error);
            return [];
        }
    },
};


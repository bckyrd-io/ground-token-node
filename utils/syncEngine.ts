import { AppState, AppStateStatus } from 'react-native';
import { API_URL } from '@/constants/config';
import {
    PendingOperation,
    PendingOperationType,
    PendingOperationsRepository,
    SyncMetadataRepository,
} from './db/repositories';

export type SyncStatus = 'synced' | 'syncing' | 'pending' | 'offline';

export type SyncCallbacks = {
    getToken: () => string | null;
    getAuthHeaders: () => Record<string, string>;
    onNetworkStatus: (isOnline: boolean) => void;
    onSyncStateChange: (state: {
        syncStatus: SyncStatus;
        pendingOpsCount: number;
        lastSyncedAt: string | null;
    }) => void;
    onCustomerRegistered: (payload: { token: string; user: any; provider: any }) => void;
    onProfileSynced: (user: any) => void;
    onProviderSynced: (provider: any) => void;
    refreshAfterSync: () => Promise<void>;
};

let callbacks: SyncCallbacks | null = null;
let isFlushing = false;
let monitorStarted = false;
let pollTimer: ReturnType<typeof setInterval> | null = null;

const MAX_RETRIES = 6;
const MIN_SYNC_INTERVAL_MS = 60_000;
const MIN_OPERATION_AGE_MS = 60_000;
let lastFlushAttemptAt = 0;

const generateOperationId = (): string =>
    `op_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`;

const computeBackoffMs = (attempts: number): number =>
    Math.min(2000 * Math.pow(2, attempts), 60_000);

export const registerSyncCallbacks = (cb: SyncCallbacks) => {
    callbacks = cb;
};

export const probeConnectivity = async (): Promise<boolean> => {
    if (!API_URL) {
        callbacks?.onNetworkStatus(false);
        return false;
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 4000);

    try {
        const res = await fetch(`${API_URL}/ping`, { signal: controller.signal });
        const online = res.ok;
        callbacks?.onNetworkStatus(online);
        return online;
    } catch {
        callbacks?.onNetworkStatus(false);
        return false;
    } finally {
        clearTimeout(timer);
    }
};

export const refreshSyncSummary = async (onlineOverride?: boolean): Promise<void> => {
    const pendingCount = await PendingOperationsRepository.countPending();
    const metas = await SyncMetadataRepository.getAll();
    const latest = metas
        .map((m) => m.lastSyncedAt)
        .filter((d): d is string => Boolean(d))
        .sort()
        .pop() ?? null;

    const online = onlineOverride ?? true;
    const syncStatus: SyncStatus = !online
        ? 'offline'
        : isFlushing
            ? 'syncing'
            : pendingCount > 0
                ? 'pending'
                : 'synced';

    callbacks?.onSyncStateChange({
        syncStatus,
        pendingOpsCount: pendingCount,
        lastSyncedAt: latest,
    });
};

export const queueOperation = async (params: {
    type: PendingOperationType;
    endpoint: string;
    method: 'POST' | 'PUT';
    payload: Record<string, any>;
}): Promise<string> => {
    const operationId = generateOperationId();
    await PendingOperationsRepository.enqueue({
        operationId,
        type: params.type,
        endpoint: params.endpoint,
        method: params.method,
        payload: params.payload,
    });

    await refreshSyncSummary(true);
    // Keep writes local first. The monitor flushes them after they have been
    // queued for at least a minute, avoiding a network request per mutation.
    return operationId;
};

const executeOperation = async (op: PendingOperation): Promise<'ok' | 'retry' | 'drop'> => {
    if (!API_URL) return 'retry';

    // Dependent operations wait if customer hasn't completed registration yet
    const needsAuth = op.type !== 'register_customer';
    const token = callbacks?.getToken() ?? null;
    if (needsAuth && !token) {
        return 'retry';
    }

    let endpoint = op.endpoint;
    if (op.type === 'update_profile' && endpoint.includes('__CURRENT_USER__')) {
        // Resolve dynamically once register_customer has set the real userId
        const userId = op.payload?.__resolvedUserId;
        if (!userId) return 'retry';
        endpoint = endpoint.replace('__CURRENT_USER__', String(userId));
    }

    try {
        const headers: Record<string, string> = {
            'Content-Type': 'application/json',
            'X-Idempotency-Key': op.operationId,
            ...(needsAuth ? callbacks?.getAuthHeaders() ?? {} : {}),
        };

        const response = await fetch(`${API_URL}${endpoint}`, {
            method: op.method,
            headers,
            body: JSON.stringify(op.payload),
        });

        if (response.ok) {
            const data = await response.json().catch(() => ({}));
            callbacks?.onNetworkStatus(true);

            if (op.type === 'register_customer' && data?.token && data?.user) {
                callbacks?.onCustomerRegistered({
                    token: data.token,
                    user: data.user,
                    provider: data.provider ?? null,
                });
            } else if (op.type === 'update_profile' && data?.user) {
                callbacks?.onProfileSynced(data.user);
            } else if (op.type === 'update_provider' && data?.id) {
                callbacks?.onProviderSynced(data);
            }

            await SyncMetadataRepository.upsert(op.type, 'synced');
            return 'ok';
        }

        // 4xx errors (except 401/408/429) are permanent validation rejections.
        if (response.status >= 400 && response.status < 500 && ![401, 408, 429].includes(response.status)) {
            console.warn(`[sync] dropping permanent 4xx op ${op.operationId} (${response.status})`);
            return 'drop';
        }

        return 'retry';
    } catch {
        callbacks?.onNetworkStatus(false);
        return 'retry';
    }
};

export const flushPendingOperations = async (): Promise<void> => {
    if (isFlushing) return;
    isFlushing = true;

    try {
        const due = await PendingOperationsRepository.getDue(Date.now());
        if (due.length === 0) {
            isFlushing = false;
            await refreshSyncSummary();
            return;
        }

        const now = Date.now();
        const eligible = due.filter((op) => {
            const createdAt = Date.parse(op.createdAt);
            return Number.isFinite(createdAt) && now - createdAt >= MIN_OPERATION_AGE_MS;
        });
        if (eligible.length === 0 || now - lastFlushAttemptAt < MIN_SYNC_INTERVAL_MS) {
            isFlushing = false;
            await refreshSyncSummary();
            return;
        }
        lastFlushAttemptAt = now;

        const online = await probeConnectivity();
        if (!online) {
            await refreshSyncSummary(false);
            return;
        }

        callbacks?.onSyncStateChange({
            syncStatus: 'syncing',
            pendingOpsCount: eligible.length,
            lastSyncedAt: null,
        });

        let syncedAny = false;
        for (const op of eligible) {
            if (op.attempts >= MAX_RETRIES) {
                continue;
            }
            await PendingOperationsRepository.markInFlight(op.operationId);
            const outcome = await executeOperation(op);

            if (outcome === 'ok' || outcome === 'drop') {
                await PendingOperationsRepository.markSucceeded(op.operationId);
                if (outcome === 'ok') syncedAny = true;
            } else {
                const nextRetryAt = Date.now() + computeBackoffMs(op.attempts);
                await PendingOperationsRepository.markFailed(op.operationId, 'Retry scheduled', nextRetryAt);
            }
        }

        if (syncedAny) {
            await callbacks?.refreshAfterSync();
        }
        await refreshSyncSummary(true);
    } finally {
        isFlushing = false;
    }
};

export const startSyncMonitor = (): void => {
    if (monitorStarted) return;
    monitorStarted = true;

    const handleAppState = (nextState: AppStateStatus) => {
        if (nextState === 'active') {
            void flushPendingOperations();
        }
    };

    AppState.addEventListener('change', handleAppState);

    // Remote sync is a background activity, not a heartbeat. Probe/flush at most
    // once a minute, and only when there is something to flush or we are
    // offline and may have just reconnected. This keeps the UI (and the
    // "Syncing..." banner) quiet during normal use.
    pollTimer = setInterval(() => {
        void (async () => {
            const count = await PendingOperationsRepository.countPending();
            if (count > 0) {
                await flushPendingOperations();
                return;
            }
            // Nothing queued: only check connectivity while we believe we are
            // offline, so a recovered connection is noticed without touching
            // state every minute.
            if (!callbacks?.getToken()) return;
            await probeConnectivity();
        })();
    }, 60_000);
};

export const stopSyncMonitor = (): void => {
    if (pollTimer) {
        clearInterval(pollTimer);
        pollTimer = null;
    }
    monitorStarted = false;
};


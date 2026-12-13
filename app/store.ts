import { create } from 'zustand';
import { API_URL } from '@/constants/config';
import { readCache, writeCache, clearCache, clearCacheByPrefix, CACHE_KEYS } from '@/utils/offlineStore';
import {
    ActivityRepository,
    DEFAULT_PREFERENCES,
    LocationRepository,
    PendingOperationsRepository,
    PreferencesRepository,
    ProfileRepository,
    ProviderRepository,
    StoredPreferences,
    SyncMetadataRepository,
    TokenRepository,
} from '@/utils/db/repositories';
import {
    SyncStatus,
    flushPendingOperations,
    probeConnectivity,
    queueOperation,
    refreshSyncSummary,
    registerSyncCallbacks,
    startSyncMonitor,
} from '@/utils/syncEngine';
import { getInstallationId } from '@/utils/installation';

// Define types
export type Profile = {
    id: string | null;
    installId?: string;
    username: string;
    avatar: string;
    email: string;
    phone: string;
    role: string;
    providerId?: string | number | null;
    hasPassword?: boolean;
    preferences?: Partial<StoredPreferences>;
    createdAt: string;
};

/** Public, brand-able provider configuration. Mirrors GET /api/providers/:id. */
export type ProviderConfig = {
    id: number;
    name: string;
    slug: string;
    code?: string | null;
    description: string | null;
    logo: string | null;
    coverImage: string | null;
    primaryColor: string;
    welcomeMessage: string | null;
    category: string | null;
    email: string | null;
    phone: string | null;
    address: string | null;
    openingHours?: string | null;
    paymentConfig?: Record<string, any> | null;
};

export type LocationItem = {
    id: string;
    name: string;
    latitude: number;
    longitude: number;
    status: 'Available' | 'Occupied';
    spotsFree: number;
    capacity: number;
    image: string | null;
};

type Activity = {
    id: string;
    name: string;
    description: string;
    price: string;
    currentOccupancy: number;
    capacity: number;
    waitTime: string;
    waitColor: string;
    image: string;
    type: 'play' | 'food';
    isCapacityControlOpen?: boolean | number;
    latitude?: number | null;
    longitude?: number | null;
};

type AdminActivity = {
    id: string;
    name: string;
    capacity: string;
    percent: number;
    image: string;
    latitude?: number | null;
    longitude?: number | null;
};

type ActivityDetail = {
    id: string;
    name: string;
    rating: number;
    reviewCount: number;
    description: string;
    price: string;
    capacity: number;
    currentOccupancy: number;
    image: string;
    safetyRules: string[];
    type: 'play' | 'food';
    isCapacityControlOpen?: boolean | number;
    latitude?: number | null;
    longitude?: number | null;
};

type Token = {
    id: string;
    name: string;
    code: string;
    status: 'queue' | 'ready' | 'in_use' | 'completed' | 'expired';
    queuePosition: string | null;
    qrImage: string;
    activityId?: string | number;
    activityType?: 'play' | 'food';
    expiresAt?: string;
    createdAt?: string;
};

type StaffMember = {
    id: string;
    username?: string;
    name: string;
    zone: string;
    status: 'Active' | 'Off-Duty' | 'Unassigned';
    image: string;
};

type StaffActivity = {
    id: string;
    name: string;
    description: string;
    price: string;
    capacity: number;
    currentOccupancy: number;
    image: string;
    safetyRules: string[];
    isCapacityControlOpen?: boolean | number;
    latitude?: number | null;
    longitude?: number | null;
};

type FeedbackOptions = {
    quickTags: string[];
    ratingLabels: string[];
};

// Define Zustand store state
type StoreState = {
    profile: Profile | null;
    token: string | null;
    provider: ProviderConfig | null;
    preferences: StoredPreferences;
    hasOnboarded: boolean;
    /** True once SQLite hydration has finished; the UI waits for this. */
    isHydrated: boolean;
    isOnline: boolean;
    syncStatus: SyncStatus;
    pendingOpsCount: number;
    lastSyncedAt: string | null;
    serverIp: string;
    activities: Activity[];
    adminActivities: AdminActivity[];
    locations: LocationItem[];
    activityDetails: { [key: string]: ActivityDetail };
    tokens: Token[];
    staff: StaffMember[];
    staffActivity: StaffActivity | null;
    feedbackOptions: FeedbackOptions | null;
    fetchProfile: () => Promise<void>;
    fetchActivities: () => Promise<void>;
    fetchAdminActivities: () => Promise<void>;
    fetchLocations: () => Promise<void>;
    fetchActivityDetail: (id: string) => Promise<void>;
    fetchTokens: (userId: string) => Promise<void>;
    updateToken: (tokenId: string, updates: Partial<Token>) => void;
    fetchStaff: () => Promise<void>;
    fetchStaffActivity: (staffId: string) => Promise<void>;
    fetchFeedbackOptions: () => Promise<void>;
    setProfile: (profile: Profile) => void;
    setToken: (token: string | null) => void;
    setProvider: (provider: ProviderConfig | null) => void;
    updatePreferences: (partial: Partial<StoredPreferences>) => Promise<void>;
    updateProfileWithSync: (updates: {
        username: string;
        email: string;
        phone: string;
        password?: string;
        preferences?: StoredPreferences;
    }) => Promise<{ ok: boolean; queued?: boolean; error?: string }>;
    updateProviderWithSync: (updates: Partial<ProviderConfig>) => Promise<{ ok: boolean; queued?: boolean; error?: string }>;
    ensureCustomerSession: (name?: string) => Promise<boolean>;
    lookupProviderByCode: (code: string) => Promise<{ ok: boolean; provider?: ProviderConfig; error?: string }>;
    fetchProviderConfig: (providerId?: number) => Promise<void>;
    completeOnboarding: () => void;
    triggerSync: () => Promise<void>;
    logout: () => void;
    hydrateFromCache: () => Promise<void>;
};

let hasHydrated = false;

const tokensCacheKey = (userId: string | null) =>
    userId ? `${CACHE_KEYS.tokens}:${userId}` : CACHE_KEYS.tokens;

export const authHeaders = (): Record<string, string> => {
    const token = useStore.getState().token;
    return token ? { Authorization: `Bearer ${token}` } : {};
};

export const getImageUrl = (imagePath: string | null | undefined, serverIp: string): string => {
    if (!imagePath) return '';
    if (imagePath.startsWith('http') || imagePath.startsWith('file://') || imagePath.startsWith('content://')) {
        return imagePath;
    }
    return `${serverIp}${imagePath}`;
};

const normalizeProviderImages = (provider: ProviderConfig | null, serverIp: string): ProviderConfig | null => {
    if (!provider) return null;
    return {
        ...provider,
        logo: provider.logo ? getImageUrl(provider.logo, serverIp) : null,
        coverImage: provider.coverImage ? getImageUrl(provider.coverImage, serverIp) : null,
    };
};

export const useStore = create<StoreState>((set, get) => {
    registerSyncCallbacks({
        getToken: () => get().token,
        getAuthHeaders: () => authHeaders(),
        // Only write to the store when a value actually changes. Every `set`
        // wakes every screen subscribed to the store, so redundant sync
        // updates are what made the app feel like it was syncing constantly.
        onNetworkStatus: (isOnline) => {
            if (get().isOnline !== isOnline) set({ isOnline });
        },
        onSyncStateChange: (state) => {
            const current = get();
            if (
                current.syncStatus !== state.syncStatus ||
                current.pendingOpsCount !== state.pendingOpsCount ||
                current.lastSyncedAt !== state.lastSyncedAt
            ) {
                set(state);
            }
        },
        onCustomerRegistered: ({ token, user, provider }) => {
            get().setToken(token);
            const current = get().profile;
            get().setProfile({
                id: String(user.id),
                installId: current?.installId,
                username: user.username || current?.username || 'Guest',
                avatar: current?.avatar || 'https://picsum.photos/200',
                email: user.email || current?.email || '',
                phone: user.phone || current?.phone || '',
                role: user.role || 'visitor',
                providerId: user.providerId ?? current?.providerId ?? null,
                hasPassword: user.hasPassword !== false,
                preferences: user.preferences ?? get().preferences,
                createdAt: current?.createdAt || new Date().toISOString(),
            });
            if (provider) get().setProvider(provider);
        },
        onProfileSynced: (user) => {
            const current = get().profile;
            if (!current) return;
            get().setProfile({
                ...current,
                id: user.id ? String(user.id) : current.id,
                username: user.username ?? current.username,
                email: user.email ?? current.email,
                phone: user.phone ?? current.phone,
            });
        },
        onProviderSynced: (provider) => {
            get().setProvider(provider);
        },
        refreshAfterSync: async () => {
            const { profile, fetchProviderConfig, fetchActivities, fetchLocations, fetchTokens } = get();
            await fetchProviderConfig(profile?.providerId ? Number(profile.providerId) : undefined);
            await Promise.all([
                fetchActivities(),
                fetchLocations(),
                profile?.id ? fetchTokens(String(profile.id)) : Promise.resolve(),
            ]);
        },
    });

    return {
        profile: null,
        token: null,
        provider: null,
        preferences: DEFAULT_PREFERENCES,
        hasOnboarded: false,
        isHydrated: false,
        isOnline: true,
        syncStatus: 'synced',
        pendingOpsCount: 0,
        lastSyncedAt: null,
        serverIp: API_URL,
        activities: [],
        adminActivities: [],
        locations: [],
        activityDetails: {},
        tokens: [],
        staff: [],
        staffActivity: null,
        feedbackOptions: null,

        setProfile: (profile) => {
            set({ profile });
            ProfileRepository.save(profile).catch(() => {});
            writeCache(CACHE_KEYS.profile, profile).catch(() => {});
        },

        setToken: (token) => {
            set({ token });
            PreferencesRepository.set('authToken', token).catch(() => {});
            writeCache(CACHE_KEYS.token, token).catch(() => {});
        },

        setProvider: (provider) => {
            const normalized = normalizeProviderImages(provider, get().serverIp);
            set({ provider: normalized });
            if (normalized) {
                ProviderRepository.save(normalized).catch(() => {});
                writeCache(CACHE_KEYS.provider, normalized).catch(() => {});
            }
        },

        updatePreferences: async (partial) => {
            const next: StoredPreferences = { ...get().preferences, ...partial };
            set({ preferences: next });
            await PreferencesRepository.saveAppPreferences(next);

            const profile = get().profile;
            if (profile) {
                const updatedProfile = { ...profile, preferences: next };
                set({ profile: updatedProfile });
                await ProfileRepository.save(updatedProfile);
            }

            if (profile?.id && get().token) {
                try {
                    const response = await fetch(`${get().serverIp}/api/users/${profile.id}`, {
                        method: 'PUT',
                        headers: { 'Content-Type': 'application/json', ...authHeaders() },
                        body: JSON.stringify({
                            username: profile.username,
                            email: profile.email,
                            phone: profile.phone,
                            preferences: next,
                        }),
                    });
                    if (response.ok) {
                        set({ isOnline: true });
                        await SyncMetadataRepository.upsert('preferences', 'synced');
                    }
                } catch {
                    set({ isOnline: false });
                    await queueOperation({
                        type: 'update_profile',
                        endpoint: `/api/users/${profile.id}`,
                        method: 'PUT',
                        payload: {
                            username: profile.username,
                            email: profile.email,
                            phone: profile.phone,
                            preferences: next,
                        },
                    });
                }
            }
        },

        updateProfileWithSync: async ({ username, email, phone, password, preferences }) => {
            const current = get().profile;
            if (!current) {
                return { ok: false, error: 'No active profile found.' };
            }

            const nextPrefs = preferences ?? get().preferences;
            const optimistic: Profile = {
                ...current,
                username,
                email,
                phone,
                hasPassword: password && password.trim() ? true : current.hasPassword,
                preferences: nextPrefs,
            };
            get().setProfile(optimistic);
            if (preferences) {
                set({ preferences });
                await PreferencesRepository.saveAppPreferences(preferences);
            }

            const body: Record<string, any> = {
                username,
                email,
                phone,
                preferences: nextPrefs,
            };
            if (password && password.trim()) {
                body.password = password;
            }

            // Local-only provisional customer (onboarded while offline)
            if (!current.id || !get().token) {
                await queueOperation({
                    type: 'update_profile',
                    endpoint: '/api/users/__CURRENT_USER__',
                    method: 'PUT',
                    payload: body,
                });
                return { ok: true, queued: true };
            }

            try {
                const response = await fetch(`${get().serverIp}/api/users/${current.id}`, {
                    method: 'PUT',
                    headers: { 'Content-Type': 'application/json', ...authHeaders() },
                    body: JSON.stringify(body),
                });
                const data = await response.json().catch(() => ({}));
                if (response.ok) {
                    set({ isOnline: true });
                    await SyncMetadataRepository.upsert('profile', 'synced');
                    await refreshSyncSummary(true);
                    return { ok: true, queued: false };
                }
                if (response.status >= 400 && response.status < 500) {
                    return { ok: false, error: data.error || 'Update failed' };
                }
                throw new Error(data.error || 'Server error');
            } catch {
                set({ isOnline: false });
                await queueOperation({
                    type: 'update_profile',
                    endpoint: `/api/users/${current.id}`,
                    method: 'PUT',
                    payload: body,
                });
                return { ok: true, queued: true };
            }
        },

        updateProviderWithSync: async (updates) => {
            const current = get().provider;
            const merged = current ? { ...current, ...updates } : null;
            if (merged) {
                get().setProvider(merged);
            }

            try {
                const response = await fetch(`${get().serverIp}/api/providers/me`, {
                    method: 'PUT',
                    headers: { 'Content-Type': 'application/json', ...authHeaders() },
                    body: JSON.stringify(updates),
                });
                const data = await response.json().catch(() => ({}));
                if (response.ok) {
                    set({ isOnline: true });
                    get().setProvider(data);
                    await SyncMetadataRepository.upsert('provider_config', 'synced');
                    await refreshSyncSummary(true);
                    return { ok: true, queued: false };
                }
                if (response.status >= 400 && response.status < 500) {
                    return { ok: false, error: data.error || 'Failed to update provider details' };
                }
                throw new Error(data.error || 'Server error');
            } catch {
                set({ isOnline: false });
                await queueOperation({
                    type: 'update_provider',
                    endpoint: '/api/providers/me',
                    method: 'PUT',
                    payload: updates as Record<string, any>,
                });
                return { ok: true, queued: true };
            }
        },

        ensureCustomerSession: async (name?: string) => {
            if (get().token && get().profile?.id) return true;
            try {
                const installId = await getInstallationId();
                const chosenName = name || get().profile?.username || 'Guest';
                const response = await fetch(`${get().serverIp}/api/auth/register-customer`, {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({
                        installId,
                        name: chosenName,
                        providerId: get().provider?.id,
                        preferences: get().preferences,
                    }),
                });
                const data = await response.json().catch(() => ({}));
                if (response.ok && data.token && data.user) {
                    set({ isOnline: true });
                    get().setToken(data.token);
                    get().setProfile({
                        id: String(data.user.id),
                        installId,
                        username: data.user.username,
                        avatar: 'https://picsum.photos/200',
                        email: data.user.email,
                        phone: data.user.phone || '',
                        role: data.user.role || 'visitor',
                        providerId: data.user.providerId ?? null,
                        hasPassword: data.user.hasPassword !== false,
                        preferences: data.user.preferences ?? get().preferences,
                        createdAt: new Date().toISOString(),
                    });
                    if (data.provider) get().setProvider(data.provider);
                    return true;
                }
            } catch {
                set({ isOnline: false });
            }
            return false;
        },

        lookupProviderByCode: async (code) => {
            const trimmed = String(code || '').trim();
            if (!trimmed) return { ok: false, error: 'Enter a venue code' };
            // A scanned invitation QR may carry a numeric provider id
            // (`token://provider/12`); typed codes are always alphanumeric.
            const url = /^\d+$/.test(trimmed)
                ? `${get().serverIp}/api/providers/${trimmed}`
                : `${get().serverIp}/api/providers/code/${encodeURIComponent(trimmed)}`;
            try {
                const response = await fetch(url);
                const data = await response.json().catch(() => ({}));
                if (!response.ok) {
                    return { ok: false, error: data.error || 'No venue found for that code' };
                }
                const provider = data as ProviderConfig;
                set({ isOnline: true });
                get().setProvider(provider);
                return { ok: true, provider };
            } catch {
                set({ isOnline: false });
                return { ok: false, error: 'Connect to the internet to verify the venue code' };
            }
        },

        fetchProviderConfig: async (providerId) => {
            try {
                const { serverIp } = get();
                if (!serverIp) return;
                const url = providerId
                    ? `${serverIp}/api/providers/${providerId}`
                    : `${serverIp}/api/providers/default`;
                const response = await fetch(url);
                if (!response.ok) return;
                const provider = (await response.json()) as ProviderConfig;
                set({ isOnline: true });
                get().setProvider(provider);
                await SyncMetadataRepository.upsert('provider_config', 'synced');
            } catch (error) {
                set({ isOnline: false });
                console.warn('[provider] config fetch failed:', error);
            }
        },

        completeOnboarding: () => {
            set({ hasOnboarded: true });
            PreferencesRepository.set('hasOnboarded', true).catch(() => {});
            writeCache(CACHE_KEYS.hasOnboarded, true).catch(() => {});
        },

        triggerSync: async () => {
            await flushPendingOperations();
            await refreshSyncSummary(get().isOnline);
        },

        logout: () => {
            set({
                profile: null,
                token: null,
                tokens: [],
                staffActivity: null,
            });
            ProfileRepository.clear().catch(() => {});
            TokenRepository.clearAll().catch(() => {});
            PreferencesRepository.set('authToken', null).catch(() => {});
            clearCache(CACHE_KEYS.profile, CACHE_KEYS.token).catch(() => {});
            clearCacheByPrefix(CACHE_KEYS.tokens).catch(() => {});
        },

        hydrateFromCache: async () => {
            if (hasHydrated) return;
            hasHydrated = true;

            try {
                // 1. Auth token
                if (get().token === null) {
                    const repoToken = await PreferencesRepository.get<string>('authToken');
                    const cachedToken = repoToken ?? (await readCache<string>(CACHE_KEYS.token));
                    if (cachedToken) set({ token: cachedToken });
                }

                // 2. App preferences
                const storedPrefs = await PreferencesRepository.getAppPreferences();
                set({ preferences: storedPrefs });

                // 3. Profile
                if (!get().profile || get().profile!.id === null) {
                    const repoProfile = await ProfileRepository.get();
                    const legacyProfile = repoProfile ?? (await readCache<Profile>(CACHE_KEYS.profile));
                    if (legacyProfile) {
                        set({ profile: legacyProfile });
                        if (!repoProfile) await ProfileRepository.save(legacyProfile);
                    }
                }

                // 4. Provider config
                if (get().provider === null) {
                    const repoProvider = await ProviderRepository.get();
                    const cachedProvider = repoProvider ?? (await readCache<ProviderConfig>(CACHE_KEYS.provider));
                    if (cachedProvider) {
                        set({ provider: normalizeProviderImages(cachedProvider, get().serverIp) });
                        if (!repoProvider) await ProviderRepository.save(cachedProvider);
                    }
                }

                // 5. Onboarding flag
                const repoOnboarded = await PreferencesRepository.get<boolean>('hasOnboarded');
                const cachedOnboarded = repoOnboarded ?? (await readCache<boolean>(CACHE_KEYS.hasOnboarded));
                if (cachedOnboarded === true || (cachedOnboarded === null && get().profile?.id)) {
                    set({ hasOnboarded: true });
                    if (cachedOnboarded !== true) {
                        await PreferencesRepository.set('hasOnboarded', true);
                        await writeCache(CACHE_KEYS.hasOnboarded, true);
                    }
                }

                // 6. Tokens
                const userId = get().profile?.id ?? null;
                if (userId && get().tokens.length === 0) {
                    const repoTokens = await TokenRepository.getByUser(String(userId));
                    const cachedTokens =
                        repoTokens.length > 0 ? repoTokens : await readCache<Token[]>(tokensCacheKey(userId));
                    if (cachedTokens && cachedTokens.length > 0) set({ tokens: cachedTokens });
                }

                // 7. Activities
                if (get().activities.length === 0) {
                    const repoActivities = await ActivityRepository.getAll();
                    const cached = repoActivities.length > 0 ? repoActivities : await readCache<Activity[]>(CACHE_KEYS.activities);
                    if (cached && cached.length > 0) set({ activities: cached });
                }

                // 8. Locations
                if (get().locations.length === 0) {
                    const repoLocs = await LocationRepository.getAll();
                    const cachedLocs = repoLocs.length > 0 ? repoLocs : await readCache<LocationItem[]>(CACHE_KEYS.locations);
                    if (cachedLocs && cachedLocs.length > 0) set({ locations: cachedLocs });
                }

                // 9. Admin activities, activity details, staff, feedback options
                if (get().adminActivities.length === 0) {
                    const cached = await readCache<AdminActivity[]>(CACHE_KEYS.adminActivities);
                    if (cached && cached.length > 0) set({ adminActivities: cached });
                }

                if (Object.keys(get().activityDetails).length === 0) {
                    const cached = await readCache<{ [key: string]: ActivityDetail }>(CACHE_KEYS.activityDetails);
                    if (cached && Object.keys(cached).length > 0) set({ activityDetails: cached });
                }

                if (get().staff.length === 0) {
                    const cached = await readCache<StaffMember[]>(CACHE_KEYS.staff);
                    if (cached && cached.length > 0) set({ staff: cached });
                }

                if (get().feedbackOptions === null) {
                    const cached = await readCache<FeedbackOptions>(CACHE_KEYS.feedbackOptions);
                    if (cached) set({ feedbackOptions: cached });
                }

                const pendingCount = await PendingOperationsRepository.countPending();
                set({ pendingOpsCount: pendingCount });
            } catch (error) {
                console.warn('[offline] hydration failed:', error);
            } finally {
                set({ isHydrated: true });
                startSyncMonitor();
                void probeConnectivity().then((online) => {
                    if (online) void flushPendingOperations();
                    else void refreshSyncSummary(false);
                });
            }
        },

        fetchProfile: async () => {
            try {
                const { serverIp } = get();
                const response = await fetch(`${serverIp}/api/profile`, { headers: authHeaders() });
                if (!response.ok) return;
                const data = await response.json();
                set({ isOnline: true });

                const profileData: Profile = {
                    id: data.id ? String(data.id) : null,
                    username: data.username || 'Guest',
                    avatar: data.avatar || 'https://picsum.photos/200',
                    email: data.email || '',
                    phone: data.phone || '',
                    role: data.role || 'visitor',
                    providerId: data.providerId ?? null,
                    hasPassword: data.hasPassword !== false,
                    preferences: data.preferences ?? get().preferences,
                    createdAt: data.createdAt || new Date().toISOString(),
                };

                get().setProfile(profileData);
                if (data.preferences) {
                    const merged = { ...DEFAULT_PREFERENCES, ...data.preferences };
                    set({ preferences: merged });
                    await PreferencesRepository.saveAppPreferences(merged);
                }
                if (data.provider) get().setProvider(data.provider);
                await SyncMetadataRepository.upsert('profile', 'synced');
            } catch (error) {
                set({ isOnline: false });
                console.error('Failed to fetch profile:', error);
            }
        },

        fetchActivities: async () => {
            try {
                const { serverIp, provider, profile } = get();
                const pid = profile?.providerId ?? provider?.id;
                const queryStr = pid ? `?providerId=${pid}` : '';
                const response = await fetch(`${serverIp}/api/activities${queryStr}`, { headers: authHeaders() });
                if (!response.ok) return;
                const data = await response.json();
                set({ isOnline: true });

                const processedActivities = data.map((activity: any) => {
                    const occupancyRate = activity.capacity > 0 ? activity.currentOccupancy / activity.capacity : 0;
                    let waitTime: string;
                    let waitColor: string;

                    if (occupancyRate < 0.5) {
                        waitTime = 'No wait';
                        waitColor = '#22c55e';
                    } else if (occupancyRate < 0.8) {
                        waitTime = '15 min wait';
                        waitColor = '#fbbf24';
                    } else {
                        waitTime = '30 min wait';
                        waitColor = '#ef4444';
                    }

                    return {
                        ...activity,
                        image: getImageUrl(activity.image, serverIp),
                        waitTime,
                        waitColor,
                    };
                });

                set({ activities: processedActivities });
                await ActivityRepository.replaceAll(processedActivities, pid ? Number(pid) : null);
                await writeCache(CACHE_KEYS.activities, processedActivities);
                await SyncMetadataRepository.upsert('activities', 'synced');
            } catch (error) {
                set({ isOnline: false });
                console.error('Failed to fetch activities:', error);
            }
        },

        fetchLocations: async () => {
            try {
                const { serverIp, provider, profile } = get();
                const pid = profile?.providerId ?? provider?.id;
                const queryStr = pid ? `?providerId=${pid}` : '';
                const response = await fetch(`${serverIp}/api/locations${queryStr}`, { headers: authHeaders() });
                if (!response.ok) return;
                const data = await response.json();
                set({ isOnline: true });

                const mapped: LocationItem[] = data
                    .filter((location: any) =>
                        location.latitude !== null &&
                        location.longitude !== null &&
                        Number.isFinite(Number(location.latitude)) &&
                        Number.isFinite(Number(location.longitude))
                    )
                    .map((location: any) => {
                        const capacity = Number(location.capacity) || 0;
                        const currentOccupancy = Number(location.currentOccupancy) || 0;
                        return {
                            id: String(location.id),
                            name: location.name,
                            latitude: Number(location.latitude),
                            longitude: Number(location.longitude),
                            status: location.status === 'Occupied' ? 'Occupied' : 'Available',
                            capacity,
                            spotsFree: Math.max(capacity - currentOccupancy, 0),
                            image: location.image ? getImageUrl(location.image, serverIp) : null,
                        };
                    });

                set({ locations: mapped });
                await LocationRepository.replaceAll(mapped, pid ? Number(pid) : null);
                await writeCache(CACHE_KEYS.locations, mapped);
                await SyncMetadataRepository.upsert('locations', 'synced');
            } catch (error) {
                set({ isOnline: false });
                console.error('Failed to fetch locations:', error);
            }
        },

        fetchAdminActivities: async () => {
            try {
                const { serverIp } = get();
                const response = await fetch(`${serverIp}/api/admin/activities`, { headers: authHeaders() });
                if (!response.ok) return;
                const data = await response.json();
                set({ isOnline: true });

                const processedAdminActivities = data.map((activity: any) => ({
                    ...activity,
                    image: getImageUrl(activity.image, serverIp),
                }));

                set({ adminActivities: processedAdminActivities });
                await writeCache(CACHE_KEYS.adminActivities, processedAdminActivities);
            } catch (error) {
                set({ isOnline: false });
                console.error('Failed to fetch admin activities:', error);
            }
        },

        fetchActivityDetail: async (id: string) => {
            try {
                const { serverIp } = get();
                const response = await fetch(`${serverIp}/api/activities/${id}`, { headers: authHeaders() });
                if (!response.ok) return;
                const data = await response.json();
                set({ isOnline: true });

                const processedData = {
                    ...data,
                    image: getImageUrl(data.image, serverIp),
                };

                set((state) => ({
                    activityDetails: { ...state.activityDetails, [id]: processedData },
                }));
                await writeCache(CACHE_KEYS.activityDetails, get().activityDetails);
            } catch (error) {
                set({ isOnline: false });
                console.error('Failed to fetch activity detail:', error);
            }
        },

        fetchTokens: async (userId: string) => {
            try {
                const { serverIp } = get();
                const response = await fetch(`${serverIp}/api/tokens?userId=${userId}`, { headers: authHeaders() });
                if (!response.ok) return;
                const data = await response.json();
                set({ isOnline: true, tokens: data });
                await TokenRepository.replaceForUser(String(userId), data);
                await writeCache(tokensCacheKey(userId), data);
                await SyncMetadataRepository.upsert('tokens', 'synced');
            } catch (error) {
                set({ isOnline: false });
                console.error('Failed to fetch tokens:', error);
            }
        },

        updateToken: (tokenId: string, updates: Partial<Token>) => {
            set((state) => ({
                tokens: state.tokens.map((t) =>
                    String(t.id) === String(tokenId) ? { ...t, ...updates } : t
                ),
            }));
            TokenRepository.updateOne(String(tokenId), updates).catch(() => {});
        },

        fetchStaff: async () => {
            try {
                const { serverIp } = get();
                const response = await fetch(`${serverIp}/api/staff`, { headers: authHeaders() });
                if (!response.ok) return;
                const data = await response.json();
                set({ isOnline: true, staff: data });
                await writeCache(CACHE_KEYS.staff, data);
            } catch (error) {
                set({ isOnline: false });
                console.error('Failed to fetch staff:', error);
            }
        },

        fetchStaffActivity: async (staffId: string) => {
            try {
                const { serverIp } = get();
                const response = await fetch(`${serverIp}/api/staff/${staffId}/activity`, { headers: authHeaders() });
                if (response.ok) {
                    const data = await response.json();
                    set({
                        isOnline: true,
                        staffActivity: {
                            ...data,
                            image: getImageUrl(data.image, serverIp),
                        },
                    });
                } else {
                    set({ staffActivity: null });
                }
            } catch (error) {
                set({ isOnline: false, staffActivity: null });
                console.error('Failed to fetch staff activity:', error);
            }
        },

        fetchFeedbackOptions: async () => {
            try {
                const { serverIp } = get();
                const response = await fetch(`${serverIp}/api/feedback/options`, { headers: authHeaders() });
                if (!response.ok) return;
                const data = await response.json();
                set({ isOnline: true, feedbackOptions: data });
                await writeCache(CACHE_KEYS.feedbackOptions, data);
            } catch (error) {
                set({ isOnline: false });
                console.error('Failed to fetch feedback options:', error);
            }
        },
    };
});

export default useStore;

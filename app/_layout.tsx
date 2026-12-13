import { useEffect } from 'react';
import { DarkTheme, DefaultTheme, Stack, ThemeProvider } from 'expo-router';
import { StatusBar } from 'expo-status-bar';
import * as Linking from 'expo-linking';
import 'react-native-reanimated';
import { GestureHandlerRootView } from 'react-native-gesture-handler';
import { BottomSheetModalProvider } from '@gorhom/bottom-sheet';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import Toast from './toast';
import { useColorScheme } from '@/hooks/use-color-scheme';
import { useStore } from './store';

/** Extract a numeric providerId from invitation deep links (`token://provider/42` or `?providerId=42`). */
const parseProviderIdFromUrl = (url: string | null): number | undefined => {
    if (!url) return undefined;
    try {
        const pathMatch = url.match(/provider\/(\d+)/i);
        if (pathMatch) {
            const parsed = Number(pathMatch[1]);
            if (Number.isInteger(parsed) && parsed > 0) return parsed;
        }
        const parsedUrl = Linking.parse(url);
        const queryPid = parsedUrl.queryParams?.providerId;
        if (queryPid) {
            const parsed = Number(Array.isArray(queryPid) ? queryPid[0] : queryPid);
            if (Number.isInteger(parsed) && parsed > 0) return parsed;
        }
    } catch {
        // Malformed deep link — fall back to default/cached provider
    }
    return undefined;
};

export default function RootLayout() {
    const systemScheme = useColorScheme();
    const themePref = useStore((state) => state.preferences.theme);
    const effectiveScheme = themePref === 'system' ? systemScheme : themePref;

    // Load cached state so a cold start with no network still shows the last
    // known profile, activities and tokens instead of empty screens.
    useEffect(() => {
        let mounted = true;

        (async () => {
            const initialUrl = await Linking.getInitialURL().catch(() => null);
            const linkedProviderId = parseProviderIdFromUrl(initialUrl);

            await useStore.getState().hydrateFromCache();
            if (!mounted) return;

            const cachedPid = useStore.getState().profile?.providerId ?? useStore.getState().provider?.id;
            const targetPid = linkedProviderId ?? (cachedPid ? Number(cachedPid) : undefined);
            useStore.getState().fetchProviderConfig(targetPid);
        })();

        const sub = Linking.addEventListener('url', ({ url }) => {
            const linkedPid = parseProviderIdFromUrl(url);
            if (linkedPid) {
                useStore.getState().fetchProviderConfig(linkedPid);
            }
        });

        return () => {
            mounted = false;
            sub.remove();
        };
    }, []);

    return (
        <GestureHandlerRootView style={{ flex: 1 }}>
            <BottomSheetModalProvider>
                <SafeAreaProvider>
                    <ThemeProvider value={effectiveScheme === 'dark' ? DarkTheme : DefaultTheme}>
                        <Stack screenOptions={{ headerShown: false }}>
                            <Stack.Screen name="index" />
                            <Stack.Screen name="onboarding" />
                            <Stack.Screen
                                name="loginScreen"
                                options={{
                                    presentation: 'transparentModal',
                                    animation: 'fade',
                                    contentStyle: { backgroundColor: 'transparent' },
                                }}
                            />
                            <Stack.Screen name="(visitor-tabs)" />
                            <Stack.Screen name="(admin-tabs)" />
                            <Stack.Screen name="modal" options={{ presentation: 'modal', title: 'Modal' }} />
                        </Stack>
                        <StatusBar style="auto" />
                    </ThemeProvider>
                </SafeAreaProvider>
            </BottomSheetModalProvider>
            <Toast />
        </GestureHandlerRootView>
    );
}

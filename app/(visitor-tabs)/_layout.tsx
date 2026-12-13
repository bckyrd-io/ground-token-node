import { COLORS } from '@/constants/theme';
import { initializeNotifications } from '@/utils/notifications';
import { MaterialIcons } from '@expo/vector-icons';
import { Tabs, useRouter } from 'expo-router';
import React, { useEffect, useRef, useMemo, useCallback } from 'react';
import { StyleSheet, Text, TouchableOpacity, View } from 'react-native';
import { BottomSheetModal, BottomSheetBackdrop, BottomSheetView } from '@gorhom/bottom-sheet';
import { useStore } from '../store';
import { AccountSheet } from '@/components/screens/AccountSheet';
import { AboutSheet } from '@/components/screens/AboutSheet';
import { SyncStatusBanner } from '@/components/SyncStatusBanner';

interface MenuModalProps {
    visible: boolean;
    onClose: () => void;
    onLogout: () => void;
    onAccount: () => void;
    onAbout: () => void;
}

// Simple menu component (now rendered as a bottom sheet modal)
const MenuComponent = React.forwardRef<BottomSheetModal, Omit<MenuModalProps, 'visible'>>(({ onClose, onLogout, onAccount, onAbout }, ref) => {
    const snapPoints = useMemo(() => ['90%'], []);
    
    const renderBackdrop = useCallback(
        (props: any) => (
            <BottomSheetBackdrop {...props} disappearsOnIndex={-1} appearsOnIndex={0} opacity={0.5} />
        ),
        []
    );

    return (
        <BottomSheetModal
            ref={ref}
            index={0}
            snapPoints={snapPoints}
            enableDynamicSizing={false}
            backdropComponent={renderBackdrop}
            enablePanDownToClose
            onDismiss={onClose}
            style={styles.menuSheet}
            backgroundStyle={styles.menuSheetBackground}
            handleIndicatorStyle={styles.menuHandle}
        >
            <BottomSheetView style={styles.menuContainerBottomSheet}>
                <TouchableOpacity style={styles.menuItem} onPress={onAccount}>
                    <Text style={styles.menuItemText}>Profile</Text>
                    <MaterialIcons name="chevron-right" size={20} color={COLORS.slate600} />
                </TouchableOpacity>
                <View style={styles.menuDivider} />
                <TouchableOpacity style={styles.menuItem} onPress={onAbout}>
                    <Text style={styles.menuItemText}>About</Text>
                    <MaterialIcons name="chevron-right" size={20} color={COLORS.slate600} />
                </TouchableOpacity>
                <View style={styles.menuDivider} />
                <TouchableOpacity style={styles.menuItem} onPress={onLogout}>
                    <Text style={[styles.menuItemText, styles.logoutText]}>Logout</Text>
                    <MaterialIcons name="chevron-right" size={20} color={COLORS.red600} />
                </TouchableOpacity>
            </BottomSheetView>
        </BottomSheetModal>
    );
});

MenuComponent.displayName = 'MenuComponent';

export default function VisitorTabsLayout() {
    const router = useRouter();
    const bottomSheetModalRef = useRef<BottomSheetModal>(null);
    const accountSheetRef = useRef<BottomSheetModal>(null);
    const aboutSheetRef = useRef<BottomSheetModal>(null);
    const logout = useStore((state) => state.logout);
    const provider = useStore((state) => state.provider);
    const brandColor = provider?.primaryColor || COLORS.primary;
    const brandTitle = provider?.name || 'Ground Token';

    // Initialize notifications when visitor tabs are loaded
    useEffect(() => {
        initializeNotifications();
    }, []);

    const handleAccountPress = () => {
        bottomSheetModalRef.current?.dismiss();
        setTimeout(() => accountSheetRef.current?.present(), 300);
    };

    const handleAboutPress = () => {
        bottomSheetModalRef.current?.dismiss();
        setTimeout(() => aboutSheetRef.current?.present(), 300);
    };

    const handleLogoutPress = () => {
        bottomSheetModalRef.current?.dismiss();
        logout();
        router.replace('/');
    };

    return (
        <>
            <SyncStatusBanner />
            <Tabs
                screenOptions={{
                    headerStyle: { backgroundColor: brandColor },
                    headerTintColor: '#fff',
                    headerTitleStyle: { fontWeight: '700', fontSize: 20 },
                    headerTitleAlign: 'left',
                    headerShadowVisible: false,
                    headerRight: () => (
                        <TouchableOpacity
                            style={{ padding: 8, marginRight: 8 }}
                            onPress={() => bottomSheetModalRef.current?.present()}
                        >
                            <MaterialIcons name='more-vert' size={24} color="white" />
                        </TouchableOpacity>
                    ),
                    tabBarActiveTintColor: brandColor,
                    tabBarInactiveTintColor: '#94a3b8',
                    tabBarStyle: {
                        backgroundColor: '#ffffff',
                        borderTopWidth: 1,
                        borderTopColor: '#f1f5f9',
                        height: 64,
                        paddingBottom: 8,
                        paddingTop: 4,
                    },
                    tabBarLabelStyle: {
                        fontSize: 10,
                        fontWeight: '700',
                    },
                }}
            >
                <Tabs.Screen
                    name="activityCatalogScreen"
                    options={{
                        title: brandTitle,
                        tabBarLabel: 'Play',
                        tabBarIcon: ({ color, size }) => (
                            <MaterialIcons name="sports-basketball" size={size} color={typeof color === 'string' ? color : undefined} />
                        ),
                    }}
                />

                <Tabs.Screen
                    name="orderFoodScreen"
                    options={{
                        title: brandTitle,
                        tabBarLabel: 'Meal',
                        tabBarIcon: ({ color, size }) => (
                            <MaterialIcons name="local-pizza" size={size} color={typeof color === 'string' ? color : undefined} />
                        ),
                    }}
                />

                <Tabs.Screen
                    name="locateScreen"
                    options={{
                        title: brandTitle,
                        tabBarLabel: 'Locate',
                        tabBarIcon: ({ color, size }) => (
                            <MaterialIcons name="location-on" size={size} color={typeof color === 'string' ? color : undefined} />
                        ),
                    }}
                />

                <Tabs.Screen
                    name="myTokensScreen"
                    options={{
                        title: brandTitle,
                        tabBarLabel: 'Tokens',
                        tabBarIcon: ({ color, size }) => (
                            <MaterialIcons name="diamond" size={size} color={typeof color === 'string' ? color : undefined} />
                        ),
                    }}
                />
            </Tabs>
            <MenuComponent
                ref={bottomSheetModalRef}
                onClose={() => {}}
                onLogout={handleLogoutPress}
                onAccount={handleAccountPress}
                onAbout={handleAboutPress}
            />
            <AccountSheet ref={accountSheetRef} />
            <AboutSheet ref={aboutSheetRef} />
        </>
    );
}

const styles = StyleSheet.create({
    menuContainerBottomSheet: {
        paddingBottom: 24,
    },
    menuSheet: {
        shadowColor: 'transparent',
        shadowOpacity: 0,
        shadowRadius: 0,
        elevation: 0,
    },
    menuSheetBackground: {
        backgroundColor: COLORS.white,
        borderTopLeftRadius: 18,
        borderTopRightRadius: 18,
    },
    menuHandle: {
        backgroundColor: COLORS.slate300,
        width: 44,
    },
    menuTitle: {
        fontSize: 18,
        fontWeight: '700',
        color: COLORS.slate900,
        paddingHorizontal: 24,
        paddingTop: 4,
        paddingBottom: 12,
    },
    menuItem: {
        flexDirection: 'row',
        justifyContent:'space-between',
        alignItems: 'center',
        paddingHorizontal: 24,
        paddingVertical: 18,
        gap: 12,
    },
    menuDivider: {
        height: 1,
        backgroundColor: COLORS.slate200,
        marginHorizontal: 24,
    },
    menuItemText: {
        fontSize: 16,
        color: COLORS.slate800,
        fontWeight: '600',
    },
    logoutText: {
        color: COLORS.red600,
    },
});

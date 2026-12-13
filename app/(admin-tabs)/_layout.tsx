import { COLORS } from '@/constants/theme';
import { MaterialIcons } from '@expo/vector-icons';
import { Tabs, useRouter } from 'expo-router';
import React, { useRef, useMemo, useCallback } from 'react';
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

export default function AdminTabsLayout() {
    const router = useRouter();
    const bottomSheetModalRef = useRef<BottomSheetModal>(null);
    const accountSheetRef = useRef<BottomSheetModal>(null);
    const aboutSheetRef = useRef<BottomSheetModal>(null);
    const logout = useStore((state) => state.logout);
    const provider = useStore((state) => state.provider);
    const brandColor = provider?.primaryColor || COLORS.primary;
    const brandTitle = provider?.name || 'Ground Token';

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
                        borderTopColor: '#e2e8f0',
                        height: 64,
                        paddingBottom: 8,
                        paddingTop: 4,
                    },
                    tabBarLabelStyle: {
                        fontSize: 10,
                        fontWeight: '600',
                    },
                }}
            >
                <Tabs.Screen
                    name="adminDashboardScreen"
                    options={{
                        title: brandTitle,
                        tabBarLabel: 'Dashboard',
                        tabBarIcon: ({ color, size }) => (
                            <MaterialIcons name="dashboard" size={size} color={typeof color === 'string' ? color : undefined} />
                        ),
                    }}
                />

                {/* <Tabs.Screen
                    name="capacityControlScreen"
                    options={{
                        title: brandTitle,
                        tabBarLabel: 'Capacity',
                        tabBarIcon: ({ color, size }) => (
                            <MaterialIcons name="analytics" size={size} color={typeof color === 'string' ? color : undefined} />
                        ),
                    }}
                /> */}
                <Tabs.Screen
                    name="staffScannerScreen"
                    options={{
                        title: brandTitle,
                        tabBarLabel: 'Scanner',
                        tabBarIcon: ({ color, size }) => (
                            <MaterialIcons name="camera" size={size} color={typeof color === 'string' ? color : undefined} />
                        ),
                    }}
                />

                <Tabs.Screen
                    name="manageActivitiesScreen"
                    options={{
                        title: brandTitle,
                        tabBarLabel: 'Activities',
                        tabBarIcon: ({ color, size }) => (
                            <MaterialIcons name="event" size={size} color={typeof color === 'string' ? color : undefined} />
                        ),
                    }}
                />
                <Tabs.Screen
                    name="staffManagementScreen"
                    options={{
                        title: brandTitle,
                        tabBarLabel: 'Staff',
                        tabBarIcon: ({ color, size }) => (
                            <MaterialIcons name="people" size={size} color={typeof color === 'string' ? color : undefined} />
                        ),
                    }}
                />
            </Tabs>
            <MenuComponent
                ref={bottomSheetModalRef}
                onClose={() => { }}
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

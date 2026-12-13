import React from 'react';
import { StyleSheet, Text, TouchableOpacity, View } from 'react-native';
import { MaterialIcons } from '@expo/vector-icons';
import { useStore } from '@/app/store';
import { COLORS } from '@/constants/theme';

export function SyncStatusBanner() {
    const isOnline = useStore((s) => s.isOnline);
    const syncStatus = useStore((s) => s.syncStatus);
    const pendingOpsCount = useStore((s) => s.pendingOpsCount);
    const triggerSync = useStore((s) => s.triggerSync);

    if (isOnline && syncStatus === 'synced' && pendingOpsCount === 0) {
        return null;
    }

    const isOffline = !isOnline || syncStatus === 'offline';
    const bg = isOffline ? COLORS.slate800 : COLORS.amber100;
    const fg = isOffline ? COLORS.white : COLORS.amber800;
    const icon = isOffline ? 'cloud-off' : syncStatus === 'syncing' ? 'sync' : 'cloud-upload';
    const message = isOffline
        ? pendingOpsCount > 0
            ? `Offline · ${pendingOpsCount} change${pendingOpsCount > 1 ? 's' : ''} queued`
            : 'Offline mode · Showing cached data'
        : syncStatus === 'syncing'
            ? 'Syncing changes...'
            : `${pendingOpsCount} change${pendingOpsCount > 1 ? 's' : ''} pending sync · Tap to retry`;

    return (
        <TouchableOpacity
            style={[styles.banner, { backgroundColor: bg }]}
            onPress={() => void triggerSync()}
            activeOpacity={0.85}
        >
            <View style={styles.row}>
                <MaterialIcons name={icon} size={15} color={fg} />
                <Text style={[styles.text, { color: fg }]}>{message}</Text>
            </View>
        </TouchableOpacity>
    );
}

const styles = StyleSheet.create({
    banner: {
        paddingVertical: 6,
        paddingHorizontal: 16,
    },
    row: {
        flexDirection: 'row',
        alignItems: 'center',
        justifyContent: 'center',
        gap: 6,
    },
    text: {
        fontSize: 12,
        fontWeight: '600',
    },
});


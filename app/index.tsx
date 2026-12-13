import { COLORS } from '@/constants/theme';
import { Image } from 'expo-image';
import { Redirect, useRouter, type Href } from 'expo-router';
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
    ActivityIndicator,
    Dimensions,
    FlatList,
    Platform,
    StyleSheet,
    Text,
    TouchableOpacity,
    View,
    type ListViewToken,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useStore } from './store';

const { width } = Dimensions.get('window');
const SLIDE_WIDTH = width - 48;
const SLIDE_GAP = 16;

const SLIDES = [
    {
        id: '1',
        image: require('../assets/images/ground1.jpg'),
        title: 'Token Access Control',
        description: 'System for ground play area and food.',
    },
    {
        id: '2',
        image: require('../assets/images/ground2.jpg'),
        title: 'Fun Play Zones',
        description: 'Safe and exciting play areas designed for kids of all ages.',
    },
    {
        id: '3',
        image: require('../assets/images/ground3.jpg'),
        title: 'Sweet Treats',
        description: 'A variety of flavors and toppings to satisfy every craving.',
    },
    {
        id: '4',
        image: require('../assets/images/ground4.jpg'),
        title: 'Family Friendly',
        description: 'The perfect destination for family fun and memorable moments.',
    },
];

export default function WelcomeCarouselScreen() {
    const router = useRouter();
    const isHydrated = useStore((state) => state.isHydrated);
    const hasOnboarded = useStore((state) => state.hasOnboarded);
    const provider = useStore((state) => state.provider);
    const token = useStore((state) => state.token);
    const profile = useStore((state) => state.profile);
    const ensureCustomerSession = useStore((state) => state.ensureCustomerSession);
    const [activeIndex, setActiveIndex] = useState(0);
    const [starting, setStarting] = useState(false);
    const flatListRef = useRef<FlatList>(null);

    const brandColor = provider?.primaryColor || COLORS.primary;

    // Auto-slide every 4 seconds
    useEffect(() => {
        const interval = setInterval(() => {
            const nextIndex = (activeIndex + 1) % SLIDES.length;
            flatListRef.current?.scrollToIndex({
                index: nextIndex,
                animated: true,
            });
        }, 4000);

        return () => clearInterval(interval);
    }, [activeIndex]);

    const onViewableItemsChanged = useCallback(({ viewableItems }: { viewableItems: ListViewToken[] }) => {
        if (viewableItems.length > 0) {
            setActiveIndex(viewableItems[0].index ?? 0);
        }
    }, []);

    const viewabilityConfig = useMemo(
        () => ({ viewAreaCoveragePercentThreshold: 50 }),
        []
    );

    // Wait for SQLite hydration before deciding the initial route.
    if (!isHydrated) {
        return (
            <SafeAreaView style={styles.loadingContainer}>
                <ActivityIndicator size="large" color={brandColor} />
            </SafeAreaView>
        );
    }

    // First-time users always start on the selection-first onboarding flow.
    if (!hasOnboarded) {
        return <Redirect href={'/onboarding' as Href} />;
    }

    // Signed-in users resume straight into their workspace.
    if (token && profile?.id) {
        if (profile.role === 'admin' || profile.role === 'staff') {
            return <Redirect href="/(admin-tabs)/adminDashboardScreen" />;
        }
        return <Redirect href="/(visitor-tabs)/activityCatalogScreen" />;
    }

    const handleGetStarted = async () => {
        if (starting) return;
        setStarting(true);
        try {
            await ensureCustomerSession();
        } finally {
            setStarting(false);
            router.push('/(visitor-tabs)/activityCatalogScreen');
        }
    };

    const renderItem = ({ item }: { item: typeof SLIDES[0] }) => (
        <View style={styles.slideContainer}>
            <View style={styles.imageCard}>
                <Image
                    source={item.image}
                    style={styles.heroImage}
                    contentFit="cover"
                />
            </View>
        </View>
    );

    return (
        <SafeAreaView style={styles.safeArea}>
            <View style={styles.container}>
                {/* Header Branding */}
                <View style={styles.header}>
                    <Text style={[styles.brandName, { color: brandColor }]}>
                        {provider?.name || 'Ground Token'}
                    </Text>
                    <Text style={styles.brandTagline}>Safe & Fun Play Access</Text>
                </View>

                {/* Carousel Section */}
                <View style={styles.carouselSection}>
                    <FlatList
                        ref={flatListRef}
                        data={SLIDES}
                        renderItem={renderItem}
                        keyExtractor={(item) => item.id}
                        horizontal
                        pagingEnabled
                        showsHorizontalScrollIndicator={false}
                        onViewableItemsChanged={onViewableItemsChanged}
                        viewabilityConfig={viewabilityConfig}
                        snapToAlignment="center"
                        decelerationRate="fast"
                        snapToInterval={SLIDE_WIDTH + SLIDE_GAP}
                        contentContainerStyle={styles.flatListContent}
                        ItemSeparatorComponent={() => <View style={styles.separator} />}
                        getItemLayout={(_, index) => ({
                            length: SLIDE_WIDTH + SLIDE_GAP,
                            offset: (SLIDE_WIDTH + SLIDE_GAP) * index,
                            index,
                        })}
                        onScrollToIndexFailed={(info) => {
                            console.warn('Scroll to index failed:', info);
                        }}
                    />

                    <Text style={styles.slideTitle}>{SLIDES[activeIndex].title}</Text>
                    <Text style={styles.slideDescription}>{SLIDES[activeIndex].description}</Text>

                    {/* Carousel Indicators */}
                    <View style={styles.indicators}>
                        {SLIDES.map((_, index) => (
                            <TouchableOpacity
                                key={index}
                                onPress={() => {
                                    flatListRef.current?.scrollToIndex({
                                        index,
                                        animated: true,
                                    });
                                }}
                            >
                                <View
                                    style={[
                                        styles.dot,
                                        index === activeIndex && [styles.dotActive, { backgroundColor: brandColor }],
                                    ]}
                                />
                            </TouchableOpacity>
                        ))}
                    </View>
                </View>

                {/* Actions */}
                <View style={styles.actions}>
                    <TouchableOpacity
                        style={[styles.primaryButton, { backgroundColor: brandColor }]}
                        activeOpacity={0.9}
                        onPress={handleGetStarted}
                        disabled={starting}
                    >
                        <Text style={styles.primaryButtonText}>
                            {starting ? 'Opening...' : 'Get started'}
                        </Text>
                    </TouchableOpacity>

                    <TouchableOpacity
                        onPress={() => router.push('/loginScreen')}
                    >
                        <Text style={[styles.secondaryLink, { color: brandColor }]}>Login</Text>
                    </TouchableOpacity>
                </View>
            </View>
        </SafeAreaView>
    );
}

const styles = StyleSheet.create({
    loadingContainer: {
        flex: 1,
        backgroundColor: COLORS.white,
        justifyContent: 'center',
        alignItems: 'center',
    },
    safeArea: {
        flex: 1,
        backgroundColor: COLORS.white,
        paddingTop: Platform.OS === 'android' ? 25 : 0,
    },
    container: {
        flex: 1,
        paddingHorizontal: 24,
        justifyContent: 'space-between',
        alignItems: 'center',
    },
    header: {
        alignItems: 'center',
        marginTop: 32,
    },
    brandName: {
        fontSize: 30,
        fontWeight: '800',
        letterSpacing: -0.5,
        textAlign: 'center',
    },
    brandTagline: {
        fontSize: 14,
        color: COLORS.slate500,
        fontWeight: '500',
        marginTop: 8,
        marginBottom: 16,
        textAlign: 'center',
    },
    carouselSection: {
        flex: 1,
        width: '100%',
        alignItems: 'center',
        justifyContent: 'center',
    },
    flatListContent: {
        paddingHorizontal: 0,
    },
    separator: {
        width: SLIDE_GAP,
    },
    slideContainer: {
        width: SLIDE_WIDTH,
    },
    imageCard: {
        width: '100%',
        aspectRatio: 4 / 3,
        borderRadius: 24,
        overflow: 'hidden',
        backgroundColor: '#f1f5f9',
    },
    heroImage: {
        width: '100%',
        height: '100%',
    },
    slideTitle: {
        fontSize: 22,
        fontWeight: '700',
        color: COLORS.slate900,
        marginTop: 6,
        textAlign: 'center',
    },
    slideDescription: {
        fontSize: 14,
        color: COLORS.slate500,
        textAlign: 'center',
        marginTop: 8,
        paddingHorizontal: 16,
        lineHeight: 20,
    },
    indicators: {
        flexDirection: 'row',
        gap: 8,
        marginTop: 16,
    },
    dot: {
        width: 8,
        height: 8,
        borderRadius: 4,
        backgroundColor: COLORS.slate300,
    },
    dotActive: {
        width: 24,
    },
    actions: {
        width: '100%',
        paddingBottom: Platform.OS === 'ios' ? 48 : 32,
        alignItems: 'center',
    },
    primaryButton: {
        width: '100%',
        paddingVertical: 16,
        borderRadius: 12,
        marginTop: 16,
        alignItems: 'center',
    },
    primaryButtonText: {
        color: COLORS.white,
        fontSize: 18,
        fontWeight: '700',
    },
    secondaryLink: {
        fontSize: 14,
        fontWeight: '600',
        paddingVertical: 16,
    },
});

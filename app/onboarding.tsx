import React, { useRef, useState } from 'react';
import {
    ActivityIndicator,
    StyleSheet,
    Text,
    TouchableOpacity,
    View,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { MaterialIcons } from '@expo/vector-icons';
import { useRouter } from 'expo-router';
import { BottomSheetModal, BottomSheetTextInput } from '@gorhom/bottom-sheet';
import { COLORS, FORM_INPUT_TOKENS } from '@/constants/theme';
import { API_URL } from '@/constants/config';
import { getInstallationId } from '@/utils/installation';
import { useStore, type ProviderConfig } from './store';
import { showToast } from './toast';
import { ScreenBottomSheet } from '@/components/ScreenBottomSheet';

type SheetContentProps = { brandColor: string };

export default function OnboardingScreen() {
    const router = useRouter();
    const { provider, preferences, setToken, setProfile, setProvider, completeOnboarding, lookupProviderByCode } = useStore();
    const brandColor = provider?.primaryColor || COLORS.primary;
    const customerSheetRef = useRef<BottomSheetModal>(null);
    const providerSheetRef = useRef<BottomSheetModal>(null);
    const [isSubmitting, setIsSubmitting] = useState(false);

    const [providerCode, setProviderCode] = useState('');
    const [resolvedProvider, setResolvedProvider] = useState<ProviderConfig | null>(null);
    const [checkingCode, setCheckingCode] = useState(false);
    const [activationKey, setActivationKey] = useState('');
    const [businessName, setBusinessName] = useState('');

    const applyProviderCode = async (raw: string) => {
        const code = String(raw || '').trim().toUpperCase().slice(0, 12);
        setProviderCode(code);
        setResolvedProvider(null);
        if (!code) {
            showToast('Enter the venue code');
            return;
        }

        setCheckingCode(true);
        try {
            const result = await lookupProviderByCode(code);
            if (result.ok && result.provider) {
                setResolvedProvider(result.provider);
                showToast(`${result.provider.name} found`, 'success');
            } else {
                showToast(result.error || 'Venue code not found');
            }
        } finally {
            setCheckingCode(false);
        }
    };

    const handleCustomerContinue = async () => {
        if (isSubmitting) return;
        const code = providerCode.trim().toUpperCase();
        if (!code) {
            showToast('Enter the venue code from your provider');
            return;
        }

        setIsSubmitting(true);
        try {
            let venue = resolvedProvider;
            const resolvedMatches = venue && (String(venue.code || '').toUpperCase() === code || String(venue.id) === code);
            if (!venue || !resolvedMatches) {
                const lookup = await lookupProviderByCode(code);
                if (!lookup.ok || !lookup.provider) {
                    showToast(lookup.error || 'Venue code not found');
                    return;
                }
                venue = lookup.provider;
                setResolvedProvider(venue);
            }

            const installId = await getInstallationId();
            const response = await fetch(`${API_URL}/api/auth/register-customer`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ installId, name: 'Guest', providerId: venue.id }),
            });
            const data = await response.json().catch(() => ({}));
            if (!response.ok || !data.token || !data.user) {
                showToast(data.error || 'Could not create your account');
                return;
            }

            setToken(data.token);
            setProfile({
                id: String(data.user.id),
                installId,
                username: data.user.username || 'Guest',
                avatar: 'https://picsum.photos/200',
                email: data.user.email || '',
                phone: data.user.phone || '',
                role: data.user.role || 'visitor',
                providerId: data.user.providerId ?? venue.id,
                hasPassword: data.user.hasPassword === true,
                preferences,
                createdAt: new Date().toISOString(),
            });
            setProvider(data.provider || venue);
            completeOnboarding();
            customerSheetRef.current?.dismiss();
            showToast(`Welcome to ${data.provider?.name || venue.name}!`, 'success');
            router.replace('/(visitor-tabs)/activityCatalogScreen');
        } catch {
            showToast('Network error. Please try again.');
        } finally {
            setIsSubmitting(false);
        }
    };

    const handleProviderRegister = async () => {
        if (isSubmitting) return;
        const key = activationKey.trim().toUpperCase();
        const business = businessName.trim();
        if (!key || !business) {
            showToast('Please enter the activation key and business name');
            return;
        }

        setIsSubmitting(true);
        try {
            const response = await fetch(`${API_URL}/api/providers/register`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ key, businessName: business }),
            });
            const data = await response.json().catch(() => ({}));
            if (!response.ok || !data.token) {
                showToast(data.error || 'Provider registration failed');
                return;
            }

            setToken(data.token);
            setProfile({
                id: String(data.user.id),
                username: data.user.username,
                avatar: 'https://picsum.photos/200',
                email: data.user.email,
                phone: data.user.phone || '',
                role: 'admin',
                providerId: data.provider?.id ?? data.user.providerId ?? null,
                hasPassword: false,
                createdAt: new Date().toISOString(),
            });
            if (data.provider) setProvider(data.provider);
            completeOnboarding();
            const venueCode = data.provider?.code;
            showToast(venueCode ? `Activated! Venue code: ${venueCode}` : 'Provider workspace activated!', 'success');
            providerSheetRef.current?.dismiss();
            router.replace('/(admin-tabs)/adminDashboardScreen');
        } catch {
            showToast('Network error. Activation requires an internet connection.');
        } finally {
            setIsSubmitting(false);
        }
    };

    return (
        <SafeAreaView style={styles.safeArea}>
            <View style={styles.roleScreen}>
                <View style={styles.roleContent}>
                    <View style={styles.brandBlock}>
                        <Text style={[styles.brandName, { color: brandColor }]}>{provider?.name || 'Ground Token'}</Text>
                        <Text style={styles.welcomeSubtitle}>
                            {provider?.welcomeMessage || 'Select the option that best describes you.'}
                        </Text>
                    </View>

                    <TouchableOpacity
                        style={[styles.roleCard, { borderColor: `${brandColor}55` }]}
                        activeOpacity={0.85}
                        onPress={() => customerSheetRef.current?.present()}
                    >
                        <View style={[styles.roleIconBox, { backgroundColor: `${brandColor}18` }]}>
                            <MaterialIcons name="person" size={28} color={COLORS.slate800} />
                        </View>
                        <View style={styles.roleBody}>
                            <Text style={styles.roleTitle}>Visitor</Text>
                            <Text style={styles.roleDesc}>Explore activities and join your venue with a code.</Text>
                        </View>
                        <MaterialIcons name="chevron-right" size={24} color={COLORS.slate400} />
                    </TouchableOpacity>

                    <TouchableOpacity style={styles.roleCard} activeOpacity={0.85} onPress={() => providerSheetRef.current?.present()}>
                        <View style={[styles.roleIconBox, { backgroundColor: COLORS.slate100 }]}>
                            <MaterialIcons name="storefront" size={28} color={COLORS.slate800} />
                        </View>
                        <View style={styles.roleBody}>
                            <Text style={styles.roleTitle}>Service Provider</Text>
                            <Text style={styles.roleDesc}>Activate and manage your company’s venue.</Text>
                        </View>
                        <MaterialIcons name="chevron-right" size={24} color={COLORS.slate400} />
                    </TouchableOpacity>

                    <TouchableOpacity style={styles.signInLinkRow} onPress={() => router.push('/loginScreen')}>
                        <Text style={styles.signInPrompt}>Already have an account? </Text>
                        <Text style={[styles.signInLink, { color: brandColor }]}>Sign in</Text>
                    </TouchableOpacity>
                </View>
            </View>

            <ScreenBottomSheet ref={customerSheetRef} snapPoints={['65%']}>
                <JoinVenueForm
                    brandColor={brandColor}
                    code={providerCode}
                    resolvedProvider={resolvedProvider}
                    isChecking={checkingCode}
                    isSubmitting={isSubmitting}
                    onCodeChange={(value) => {
                        setProviderCode(value.toUpperCase());
                        setResolvedProvider(null);
                    }}
                    onVerify={() => void applyProviderCode(providerCode)}
                    onSubmit={handleCustomerContinue}
                />
            </ScreenBottomSheet>

            <ScreenBottomSheet ref={providerSheetRef} snapPoints={['70%']}>
                <ProviderActivationForm
                    brandColor={brandColor}
                    activationKey={activationKey}
                    businessName={businessName}
                    isSubmitting={isSubmitting}
                    onActivationKeyChange={(value) => setActivationKey(value.toUpperCase())}
                    onBusinessNameChange={setBusinessName}
                    onSubmit={handleProviderRegister}
                />
            </ScreenBottomSheet>
        </SafeAreaView>
    );
}

function JoinVenueForm({ brandColor, code, resolvedProvider, isChecking, isSubmitting, onCodeChange, onVerify, onSubmit }: SheetContentProps & {
    code: string;
    resolvedProvider: ProviderConfig | null;
    isChecking: boolean;
    isSubmitting: boolean;
    onCodeChange: (value: string) => void;
    onVerify: () => void;
    onSubmit: () => void;
}) {
    return (
        <View style={styles.sheetContent}>
            <Text style={styles.label}>Venue code</Text>
            <View style={styles.inputWrapper}>
                <MaterialIcons name="vpn-key" size={20} color={COLORS.slate400} style={styles.inputIcon} />
                <BottomSheetTextInput
                    style={styles.textInput}
                    placeholder="e.g. GROU4F2A"
                    placeholderTextColor={FORM_INPUT_TOKENS.placeholderColor}
                    value={code}
                    onChangeText={onCodeChange}
                    autoCapitalize="characters"
                    autoCorrect={false}
                    maxLength={12}
                />
            </View>
            <View style={styles.verifyRow}>
                <TouchableOpacity onPress={onVerify} disabled={isChecking} style={styles.verifyButton}>
                    {isChecking ? <ActivityIndicator size="small" color={brandColor} /> : <MaterialIcons name="verified" size={18} color={brandColor} />}
                    <Text style={[styles.verifyText, { color: brandColor }]}>{isChecking ? 'Checking...' : 'Verify code'}</Text>
                </TouchableOpacity>
                {resolvedProvider ? (
                    <View style={styles.resolvedRow}>
                        <MaterialIcons name="check-circle" size={16} color="#15803d" />
                        <Text style={styles.resolvedText}>{resolvedProvider.name}</Text>
                    </View>
                ) : null}
            </View>
            <TouchableOpacity
                style={[styles.primaryButton, { backgroundColor: brandColor }]}
                onPress={onSubmit}
                disabled={isSubmitting || isChecking}
                activeOpacity={0.9}
            >
                {isSubmitting ? <ActivityIndicator color={COLORS.white} /> : <Text style={styles.primaryButtonText}>Start Exploring</Text>}
            </TouchableOpacity>
        </View>
    );
}

function ProviderActivationForm({ brandColor, activationKey, businessName, isSubmitting, onActivationKeyChange, onBusinessNameChange, onSubmit }: SheetContentProps & {
    activationKey: string;
    businessName: string;
    isSubmitting: boolean;
    onActivationKeyChange: (value: string) => void;
    onBusinessNameChange: (value: string) => void;
    onSubmit: () => void;
}) {
    return (
        <View style={styles.sheetContent}>
            <Text style={styles.label}>Activation Key</Text>
            <View style={styles.inputWrapper}>
                <MaterialIcons name="vpn-key" size={20} color={COLORS.slate400} style={styles.inputIcon} />
                <BottomSheetTextInput
                    style={styles.textInput}
                    placeholder="GT-XXXX-XXXX-XXXX"
                    placeholderTextColor={FORM_INPUT_TOKENS.placeholderColor}
                    value={activationKey}
                    onChangeText={onActivationKeyChange}
                    autoCapitalize="characters"
                    autoCorrect={false}
                />
            </View>
            <Text style={styles.label}>Business / Venue Name</Text>
            <View style={styles.inputWrapper}>
                <MaterialIcons name="storefront" size={20} color={COLORS.slate400} style={styles.inputIcon} />
                <BottomSheetTextInput
                    style={styles.textInput}
                    placeholder="e.g. Joy Land Play Park"
                    placeholderTextColor={FORM_INPUT_TOKENS.placeholderColor}
                    value={businessName}
                    onChangeText={onBusinessNameChange}
                />
            </View>
            <TouchableOpacity
                style={[styles.primaryButton, { backgroundColor: brandColor }]}
                onPress={onSubmit}
                disabled={isSubmitting}
                activeOpacity={0.9}
            >
                {isSubmitting ? <ActivityIndicator color={COLORS.white} /> : <Text style={styles.primaryButtonText}>Continue</Text>}
            </TouchableOpacity>
        </View>
    );
}

const styles = StyleSheet.create({
    safeArea: { flex: 1, backgroundColor: COLORS.white },
    roleScreen: { flex: 1, paddingHorizontal: 24, justifyContent: 'center' },
    roleContent: { gap: 18 },
    brandBlock: { alignItems: 'center', paddingBottom: 8 },
    brandName: { fontSize: 28, fontWeight: '800', letterSpacing: -0.5, textAlign: 'center' },
    welcomeSubtitle: { fontSize: 14, color: COLORS.slate500, textAlign: 'center', marginTop: 6, lineHeight: 20 },
    roleCard: {
        flexDirection: 'row', alignItems: 'center', gap: 14, padding: 16,
        borderRadius: 16, borderWidth: 1.5, borderColor: COLORS.slate200, backgroundColor: COLORS.slate50,
    },
    roleIconBox: { width: 52, height: 52, borderRadius: 14, alignItems: 'center', justifyContent: 'center' },
    roleBody: { flex: 1, gap: 4 },
    roleTitle: { fontSize: 17, fontWeight: '700', color: COLORS.slate900 },
    roleDesc: { fontSize: 13, color: COLORS.slate600, lineHeight: 18 },
    signInLinkRow: { flexDirection: 'row', justifyContent: 'center', alignItems: 'center', paddingVertical: 8 },
    signInPrompt: { fontSize: 14, color: COLORS.slate500 },
    signInLink: { fontSize: 14, fontWeight: '700' },
    sheetContent: { flex: 1, paddingHorizontal: 24, paddingTop: 24, paddingBottom: 32, gap: 14 },
    sheetTitle: { fontSize: 22, fontWeight: '800', color: COLORS.slate900 },
    sheetDescription: { fontSize: 14, lineHeight: 20, color: COLORS.slate500, marginBottom: 4 },
    label: { fontSize: 13, fontWeight: '600', color: COLORS.slate700, marginTop: 4 },
    inputWrapper: { position: 'relative', justifyContent: 'center' },
    inputIcon: { position: 'absolute', left: 16, zIndex: 1 },
    textInput: {
        height: FORM_INPUT_TOKENS.height,
        paddingLeft: FORM_INPUT_TOKENS.iconLeftPadding,
        paddingRight: FORM_INPUT_TOKENS.horizontalPadding,
        borderWidth: FORM_INPUT_TOKENS.borderWidth,
        borderColor: FORM_INPUT_TOKENS.borderColor,
        borderRadius: FORM_INPUT_TOKENS.borderRadius,
        fontSize: FORM_INPUT_TOKENS.fontSize,
        color: FORM_INPUT_TOKENS.textColor,
        backgroundColor: FORM_INPUT_TOKENS.backgroundColor,
    },
    verifyRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 10, minHeight: 28 },
    verifyButton: { flexDirection: 'row', alignItems: 'center', gap: 6, paddingVertical: 4 },
    verifyText: { fontSize: 13, fontWeight: '700' },
    resolvedRow: { flexDirection: 'row', alignItems: 'center', gap: 6, flexShrink: 1 },
    resolvedText: { fontSize: 13, fontWeight: '600', color: '#15803d', flexShrink: 1 },
    primaryButton: { height: 54, borderRadius: 12, alignItems: 'center', justifyContent: 'center', marginTop: 8 },
    primaryButtonText: { color: COLORS.white, fontSize: 16, fontWeight: '700' },
});

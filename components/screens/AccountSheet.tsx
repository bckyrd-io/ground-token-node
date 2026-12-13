import { COLORS, FORM_INPUT_TOKENS } from '@/constants/theme';
import { API_URL } from '@/constants/config';
import { BottomSheetScrollView, BottomSheetTextInput } from '@gorhom/bottom-sheet';
import { MaterialIcons } from '@expo/vector-icons';
import { Image } from 'expo-image';
import * as ImagePicker from 'expo-image-picker';
import { File as ExpoFile } from 'expo-file-system';
import React, { useEffect, useState, forwardRef } from 'react';
import {
    ActivityIndicator,
    Platform,
    StyleSheet,
    Text,
    TouchableOpacity,
    View,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useStore, authHeaders } from '@/app/store';
import { showToast } from '@/app/toast';
// eslint-disable-next-line import/no-named-as-default
import ScreenBottomSheet from '@/components/ScreenBottomSheet';

const BRAND_COLORS = [
    '#00c951',
    '#2563eb',
    '#7c3aed',
    '#ea580c',
    '#e11d48',
    '#0d9488',
    '#0f172a',
];

export const AccountSheet = forwardRef<any, any>((props, ref) => {
    const profile = useStore((state) => state.profile);
    const provider = useStore((state) => state.provider);
    const updateProviderWithSync = useStore((state) => state.updateProviderWithSync);
    const updateProfileWithSync = useStore((state) => state.updateProfileWithSync);
    const setProvider = useStore((state) => state.setProvider);
    const setProfile = useStore((state) => state.setProfile);

    const isAdmin = profile?.role === 'admin';
    const brandColor = provider?.primaryColor || COLORS.primary;
    const [isLoading, setIsLoading] = useState(false);
    const [uploadingLogo, setUploadingLogo] = useState(false);
    const [generatingCode, setGeneratingCode] = useState(false);
    const [newPassword, setNewPassword] = useState('');
    const [visitorForm, setVisitorForm] = useState({ username: profile?.username || '', phone: profile?.phone || '' });

    // Provider branding form state
    const [companyForm, setCompanyForm] = useState({
        name: provider?.name || '',
        primaryColor: provider?.primaryColor || '#00c951',
        email: provider?.email || '',
        phone: provider?.phone || '',
    });
    const providerName = provider?.name || '';
    const providerColor = provider?.primaryColor || '#00c951';
    const providerEmail = provider?.email || '';
    const providerPhone = provider?.phone || '';

    useEffect(() => {
        setCompanyForm((current) => {
            const next = {
                name: providerName,
                primaryColor: providerColor,
                email: providerEmail,
                phone: providerPhone,
            };
            return Object.keys(next).every((key) => current[key as keyof typeof next] === next[key as keyof typeof next])
                ? current
                : next;
        });
    }, [providerName, providerColor, providerEmail, providerPhone]);

    useEffect(() => {
        setVisitorForm({ username: profile?.username || '', phone: profile?.phone || '' });
    }, [profile?.username, profile?.phone]);

    const handlePickAndUploadProviderLogo = async () => {
        const picked = await ImagePicker.launchImageLibraryAsync({
            mediaTypes: ['images'],
            allowsEditing: true,
            aspect: [1, 1],
            quality: 0.8,
        });
        if (picked.canceled || !picked.assets?.[0]?.uri) return;

        const uri = picked.assets[0].uri;
        setUploadingLogo(true);
        try {
            const form = new FormData();
            form.append('field', 'logo');

            let filename = uri.split('/').pop() || 'logo.jpg';
            if (!/\.(jpg|jpeg|png|gif|webp)$/i.test(filename)) {
                filename = 'logo.jpg';
            }
            const match = /\.(\w+)$/.exec(filename);
            const mimeType = match ? `image/${match[1] === 'jpg' ? 'jpeg' : match[1]}` : 'image/jpeg';

            if (Platform.OS === 'web') {
                const res = await fetch(uri);
                const blob = await res.blob();
                form.append('image', new File([blob], filename, { type: mimeType }));
            } else {
                const expoFile = new ExpoFile(uri);
                form.append('image', expoFile as any, filename);
            }

            const response = await fetch(`${API_URL}/api/providers/upload`, {
                method: 'POST',
                headers: authHeaders(),
                body: form,
            });
            const data = await response.json().catch(() => ({}));
            if (response.ok && data.provider) {
                setProvider(data.provider);
                showToast('Company logo updated!', 'success');
            } else {
                showToast(data.error || 'Image upload failed');
            }
        } catch {
            showToast('Network error while uploading image');
        } finally {
            setUploadingLogo(false);
        }
    };

    const handleSaveCompany = async () => {
        if (!companyForm.name.trim()) {
            showToast('Company name is required');
            return;
        }
        if (!/^#[0-9a-fA-F]{6}$/.test(companyForm.primaryColor.trim())) {
            showToast('Theme colour must be a 6-digit hex code (e.g. #00c951)');
            return;
        }
        setIsLoading(true);
        try {
            const result = await updateProviderWithSync({
                name: companyForm.name.trim(),
                primaryColor: companyForm.primaryColor.trim(),
                email: companyForm.email.trim(),
                phone: companyForm.phone.trim(),
            });

            if (result.ok) {
                showToast(
                    result.queued
                        ? 'Branding saved locally. Will sync when online.'
                        : 'Company profile & theme updated!',
                    'success'
                );
            } else {
                showToast(result.error || 'Failed to update company profile');
            }
        } finally {
            setIsLoading(false);
        }
    };

    const handleGenerateVenueCode = async () => {
        setGeneratingCode(true);
        try {
            const response = await fetch(`${API_URL}/api/providers/me/code`, {
                method: 'POST',
                headers: authHeaders(),
            });
            const data = await response.json().catch(() => ({}));
            if (!response.ok || !data.provider) {
                showToast(data.error || 'Could not generate venue code');
                return;
            }
            setProvider(data.provider);
            showToast('New venue code generated', 'success');
        } catch {
            showToast('Generating a venue code needs an internet connection');
        } finally {
            setGeneratingCode(false);
        }
    };

    const handleSaveVisitorProfile = async () => {
        if (!profile || !visitorForm.username.trim()) {
            showToast('Username is required');
            return;
        }
        if (newPassword.trim() && newPassword.trim().length < 8) {
            showToast('Password must be at least 8 characters');
            return;
        }

        setIsLoading(true);
        try {
            const result = await updateProfileWithSync({
                username: visitorForm.username.trim(),
                email: profile.email,
                phone: visitorForm.phone.trim(),
                password: newPassword.trim() || undefined,
            });
            if (!result.ok) {
                showToast(result.error || 'Could not update your profile');
                return;
            }
            setNewPassword('');
            showToast(result.queued ? 'Profile saved and will sync when online' : 'Profile updated', 'success');
        } finally {
            setIsLoading(false);
        }
    };

    const handleUpdatePassword = async () => {
        if (!profile?.id || !newPassword.trim()) {
            showToast('Enter a new password');
            return;
        }
        if (newPassword.trim().length < 8) {
            showToast('Password must be at least 8 characters');
            return;
        }

        setIsLoading(true);
        try {
            const response = await fetch(`${API_URL}/api/users/${profile.id}`, {
                method: 'PUT',
                headers: { 'Content-Type': 'application/json', ...authHeaders() },
                body: JSON.stringify({
                    username: profile.username,
                    email: profile.email,
                    phone: profile.phone,
                    password: newPassword.trim(),
                }),
            });
            const data = await response.json().catch(() => ({}));
            if (!response.ok) {
                showToast(data.error || 'Could not update password');
                return;
            }
            setProfile({ ...profile, hasPassword: true });
            setNewPassword('');
            showToast('Password updated', 'success');
        } catch {
            showToast('Password update needs an internet connection');
        } finally {
            setIsLoading(false);
        }
    };

    return (
        <ScreenBottomSheet ref={ref} snapPoints={['90%']} scrollable>
            <SafeAreaView style={[styles.safeArea, { backgroundColor: 'transparent' }]}>
                <BottomSheetScrollView
                    style={styles.container}
                    contentContainerStyle={styles.scrollContent}
                    keyboardShouldPersistTaps="handled"
                    keyboardDismissMode="interactive"
                >
                    <View style={styles.profileHeader}>
                        <View style={[styles.avatarContainer, { backgroundColor: `${brandColor}15` }]}>
                            {provider?.logo ? (
                                <Image source={{ uri: provider.logo }} style={styles.avatarImage} contentFit="cover" />
                            ) : (
                                <MaterialIcons name="storefront" size={36} color={brandColor} />
                            )}
                        </View>
                        {provider?.name ? <Text style={styles.username}>{provider.name}</Text> : null}
                    </View>

                    {!isAdmin && (
                        <>
                            <Text style={styles.subHeading}>Your Profile</Text>
                            <View style={styles.inputWrapper}>
                                <MaterialIcons name="person" size={20} color={COLORS.slate400} style={styles.inputIcon} />
                                <BottomSheetTextInput
                                    style={styles.textInput}
                                    placeholder="Username"
                                    placeholderTextColor={COLORS.slate400}
                                    value={visitorForm.username}
                                    onChangeText={(username) => setVisitorForm((current) => ({ ...current, username }))}
                                    autoCapitalize="none"
                                    autoCorrect={false}
                                />
                            </View>
                            <View style={styles.inputWrapper}>
                                <MaterialIcons name="phone" size={20} color={COLORS.slate400} style={styles.inputIcon} />
                                <BottomSheetTextInput
                                    style={styles.textInput}
                                    placeholder="Contact phone (optional)"
                                    placeholderTextColor={COLORS.slate400}
                                    value={visitorForm.phone}
                                    onChangeText={(phone) => setVisitorForm((current) => ({ ...current, phone }))}
                                    keyboardType="phone-pad"
                                />
                            </View>
                            <View style={styles.inputWrapper}>
                                <MaterialIcons name="lock" size={20} color={COLORS.slate400} style={styles.inputIcon} />
                                <BottomSheetTextInput
                                    style={styles.textInput}
                                    placeholder="New password (optional, min 8 characters)"
                                    placeholderTextColor={COLORS.slate400}
                                    value={newPassword}
                                    onChangeText={setNewPassword}
                                    secureTextEntry
                                    autoCapitalize="none"
                                    autoCorrect={false}
                                />
                            </View>
                            <TouchableOpacity
                                style={[styles.updateButton, { backgroundColor: brandColor }]}
                                onPress={handleSaveVisitorProfile}
                                disabled={isLoading}
                            >
                                {isLoading ? <ActivityIndicator color={COLORS.white} /> : <Text style={styles.updateButtonText}>Save Profile</Text>}
                            </TouchableOpacity>
                        </>
                    )}

                    {/* TAB 2: Company & Branding (Service Provider Admin) */}
                    {isAdmin && (
                        <>
                            <Text style={styles.subHeading}>Company Logo</Text>
                            <View style={styles.mediaRow}>
                                <TouchableOpacity
                                    style={styles.mediaCard}
                                    onPress={handlePickAndUploadProviderLogo}
                                    disabled={uploadingLogo}
                                >
                                    {provider?.logo ? (
                                        <Image source={{ uri: provider.logo }} style={styles.mediaPreview} contentFit="cover" />
                                    ) : (
                                        <MaterialIcons name="add-photo-alternate" size={28} color={COLORS.slate400} />
                                    )}
                                    <Text style={styles.mediaLabel}>
                                        {uploadingLogo ? 'Uploading...' : provider?.logo ? 'Change logo' : 'Upload company logo'}
                                    </Text>
                                </TouchableOpacity>
                            </View>

                            <Text style={styles.subHeading}>Brand Theme Colour</Text>
                            <View style={styles.swatchesRow}>
                                {BRAND_COLORS.map((hex) => {
                                    const selected = companyForm.primaryColor.toLowerCase() === hex.toLowerCase();
                                    return (
                                        <TouchableOpacity
                                            key={hex}
                                            style={[
                                                styles.swatch,
                                                { backgroundColor: hex },
                                                selected && styles.swatchSelected,
                                            ]}
                                            onPress={() => setCompanyForm((p) => ({ ...p, primaryColor: hex }))}
                                        >
                                            {selected && <MaterialIcons name="check" size={16} color="#fff" />}
                                        </TouchableOpacity>
                                    );
                                })}
                            </View>
                            <View style={styles.inputWrapper}>
                                <MaterialIcons name="palette" size={20} color={COLORS.slate400} style={styles.inputIcon} />
                                <BottomSheetTextInput
                                    style={styles.textInput}
                                    placeholder="#00c951"
                                    placeholderTextColor={COLORS.slate400}
                                    value={companyForm.primaryColor}
                                    onChangeText={(v) => setCompanyForm((p) => ({ ...p, primaryColor: v }))}
                                    autoCapitalize="none"
                                />
                            </View>

                            <Text style={styles.subHeading}>Business Details</Text>
                            <View style={styles.inputWrapper}>
                                <MaterialIcons name="storefront" size={20} color={COLORS.slate400} style={styles.inputIcon} />
                                <BottomSheetTextInput
                                    style={styles.textInput}
                                    placeholder="Company / Venue Name"
                                    placeholderTextColor={COLORS.slate400}
                                    value={companyForm.name}
                                    onChangeText={(v) => setCompanyForm((p) => ({ ...p, name: v }))}
                                />
                            </View>

                            <Text style={styles.subHeading}>Customer Venue Code</Text>
                            <View style={styles.codeCard}>
                                <Text style={styles.venueCodeText}>{provider?.code || 'No venue code generated'}</Text>
                                <TouchableOpacity
                                    style={[styles.generateCodeButton, { borderColor: brandColor }]}
                                    onPress={handleGenerateVenueCode}
                                    disabled={generatingCode}
                                >
                                    {generatingCode ? <ActivityIndicator color={brandColor} /> : (
                                        <Text style={[styles.generateCodeText, { color: brandColor }]}>
                                            {provider?.code ? 'Generate new code' : 'Generate code'}
                                        </Text>
                                    )}
                                </TouchableOpacity>
                            </View>
                            <Text style={styles.helperText}>Customers use this code to join. Generating a new code replaces the current one.</Text>

                            <View style={styles.inputWrapper}>
                                <MaterialIcons name="email" size={20} color={COLORS.slate400} style={styles.inputIcon} />
                                <BottomSheetTextInput
                                    style={styles.textInput}
                                    placeholder="Business email"
                                    placeholderTextColor={COLORS.slate400}
                                    keyboardType="email-address"
                                    autoCapitalize="none"
                                    value={companyForm.email}
                                    onChangeText={(v) => setCompanyForm((p) => ({ ...p, email: v }))}
                                />
                            </View>

                            <View style={styles.inputWrapper}>
                                <MaterialIcons name="phone" size={20} color={COLORS.slate400} style={styles.inputIcon} />
                                <BottomSheetTextInput
                                    style={styles.textInput}
                                    placeholder="Business phone"
                                    placeholderTextColor={COLORS.slate400}
                                    keyboardType="phone-pad"
                                    value={companyForm.phone}
                                    onChangeText={(v) => setCompanyForm((p) => ({ ...p, phone: v }))}
                                />
                            </View>

                            <TouchableOpacity
                                style={[styles.updateButton, { backgroundColor: brandColor }]}
                                activeOpacity={0.9}
                                onPress={handleSaveCompany}
                                disabled={isLoading}
                            >
                                {isLoading ? (
                                    <ActivityIndicator color={COLORS.white} />
                                ) : (
                                    <Text style={styles.updateButtonText}>Save Company Details</Text>
                                )}
                            </TouchableOpacity>

                            <Text style={styles.subHeading}>Update Password</Text>
                            <View style={styles.inputWrapper}>
                                <MaterialIcons name="lock" size={20} color={COLORS.slate400} style={styles.inputIcon} />
                                <BottomSheetTextInput
                                    style={styles.textInput}
                                    placeholder="New password (at least 8 characters)"
                                    placeholderTextColor={COLORS.slate400}
                                    value={newPassword}
                                    onChangeText={setNewPassword}
                                    secureTextEntry
                                    autoCapitalize="none"
                                    autoCorrect={false}
                                />
                            </View>
                            <TouchableOpacity
                                style={[styles.updateButton, { backgroundColor: brandColor }]}
                                activeOpacity={0.9}
                                onPress={handleUpdatePassword}
                                disabled={isLoading}
                            >
                                <Text style={styles.updateButtonText}>Update Password</Text>
                            </TouchableOpacity>
                        </>
                    )}

                    <View style={{ height: 24 }} />
                </BottomSheetScrollView>
            </SafeAreaView>
        </ScreenBottomSheet>
    );
});

AccountSheet.displayName = 'AccountSheet';

const styles = StyleSheet.create({
    safeArea: {
        flex: 1,
        backgroundColor: COLORS.white,
        paddingTop: Platform.OS === 'android' ? 25 : 0,
    },
    container: {
        flex: 1,
        paddingHorizontal: 24,
    },
    scrollContent: {
        paddingTop: 20,
        paddingBottom: 32,
        gap: 14,
    },
    profileHeader: {
        flexDirection: 'row',
        alignItems: 'center',
        marginBottom: 4,
    },
    avatarContainer: {
        width: 72,
        height: 72,
        borderRadius: 36,
        justifyContent: 'center',
        alignItems: 'center',
        marginRight: 16,
        overflow: 'hidden',
    },
    avatarImage: {
        width: '100%',
        height: '100%',
    },
    username: {
        fontSize: 20,
        fontWeight: '700',
        color: COLORS.slate900,
    },
    subHeading: {
        fontSize: 15,
        fontWeight: '700',
        color: COLORS.slate900,
        marginTop: 6,
    },
    helperText: {
        fontSize: 12,
        lineHeight: 17,
        color: COLORS.slate500,
        marginTop: -8,
    },
    codeCard: {
        borderWidth: 1,
        borderColor: COLORS.slate200,
        backgroundColor: COLORS.slate50,
        borderRadius: 12,
        padding: 14,
        gap: 12,
    },
    venueCodeText: {
        fontSize: 20,
        fontWeight: '800',
        letterSpacing: 2,
        color: COLORS.slate900,
        textAlign: 'center',
    },
    generateCodeButton: {
        minHeight: 42,
        borderWidth: 1,
        borderRadius: 10,
        justifyContent: 'center',
        alignItems: 'center',
        paddingHorizontal: 12,
    },
    generateCodeText: {
        fontSize: 14,
        fontWeight: '700',
    },
    inputWrapper: {
        position: 'relative',
        justifyContent: 'center',
    },
    inputIcon: {
        position: 'absolute',
        left: 16,
        zIndex: 1,
    },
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
    mediaRow: {
        flexDirection: 'row',
        gap: 12,
    },
    mediaCard: {
        flex: 1,
        height: 112,
        borderRadius: 14,
        borderWidth: 1,
        borderColor: COLORS.slate200,
        backgroundColor: COLORS.slate50,
        alignItems: 'center',
        justifyContent: 'center',
        overflow: 'hidden',
        padding: 8,
        gap: 6,
    },
    mediaPreview: {
        width: '100%',
        height: 70,
        borderRadius: 8,
    },
    mediaLabel: {
        fontSize: 12,
        fontWeight: '600',
        color: COLORS.slate700,
    },
    swatchesRow: {
        flexDirection: 'row',
        flexWrap: 'wrap',
        gap: 10,
    },
    swatch: {
        width: 34,
        height: 34,
        borderRadius: 17,
        alignItems: 'center',
        justifyContent: 'center',
    },
    swatchSelected: {
        borderWidth: 3,
        borderColor: COLORS.slate900,
    },
    updateButton: {
        backgroundColor: COLORS.primary,
        borderRadius: 12,
        height: 54,
        justifyContent: 'center',
        alignItems: 'center',
        marginTop: 6,
    },
    updateButtonText: {
        color: COLORS.white,
        fontSize: 16,
        fontWeight: '700',
    },
});

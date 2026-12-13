import React, { useCallback, forwardRef, useRef } from 'react';
import { StyleSheet } from 'react-native';
import {
    BottomSheetModal,
    BottomSheetView,
    BottomSheetBackdrop,
    BottomSheetScrollView,
} from '@gorhom/bottom-sheet';

interface ScreenBottomSheetProps {
    children: React.ReactNode;
    snapPoints?: string[];
    onDismiss?: () => void;
    /**
     * Set to true ONLY when the child content already renders its own
     * BottomSheetScrollView / FlatList / SectionList. In that case the children
     * are rendered as the direct child of the modal so the scrollable is
     * registered with the sheet.
     *
     * Leave it false (the default) and the sheet wraps the content in a
     * BottomSheetScrollView, so overflowing content is always reachable.
     */
    scrollable?: boolean;
}

export const ScreenBottomSheet = forwardRef<BottomSheetModal, ScreenBottomSheetProps>(
    ({ children, snapPoints = ['90%'], onDismiss, scrollable = false }, ref) => {
        const renderBackdrop = useCallback(
            (props: any) => (
                <BottomSheetBackdrop {...props} disappearsOnIndex={-1} appearsOnIndex={0} opacity={0.5} />
            ),
            []
        );

        // Callers commonly pass an inline array (e.g. snapPoints={['90%']}).
        // Feeding a new array identity to the modal on every render makes it
        // recompute detents while the user is typing. Keep the previous array
        // whenever the values are unchanged.
        const snapPointsRef = useRef(snapPoints);
        if (
            snapPointsRef.current.length !== snapPoints.length ||
            snapPointsRef.current.some((point, index) => point !== snapPoints[index])
        ) {
            snapPointsRef.current = snapPoints;
        }

        return (
            <BottomSheetModal
                ref={ref}
                snapPoints={snapPointsRef.current}
                enableDynamicSizing={false}
                enablePanDownToClose
                backdropComponent={renderBackdrop}
                keyboardBehavior="interactive"
                keyboardBlurBehavior="restore"
                // Keep Android on adjustPan and let the sheet offset itself for
                // the keyboard. adjustResize resizes the whole window on focus,
                // which can make the keyboard open and close in a loop on some
                // devices (especially for inputs near the bottom of the sheet).
                android_keyboardInputMode="adjustPan"
                onDismiss={onDismiss}
            >
                {scrollable ? (
                    children
                ) : (
                    <BottomSheetScrollView
                        style={styles.scrollView}
                        contentContainerStyle={styles.scrollContent}
                        keyboardShouldPersistTaps="handled"
                        keyboardDismissMode="interactive"
                        showsVerticalScrollIndicator
                    >
                        <BottomSheetView style={styles.contentContainer}>
                            {children}
                        </BottomSheetView>
                    </BottomSheetScrollView>
                )}
            </BottomSheetModal>
        );
    }
);

ScreenBottomSheet.displayName = 'ScreenBottomSheet';

const styles = StyleSheet.create({
    scrollView: {
        flex: 1,
    },
    // flexGrow (not a fixed height) keeps short content vertically centred via
    // the sheets' own justifyContent, while letting tall content grow so the
    // ScrollView has something to actually scroll.
    scrollContent: {
        flexGrow: 1,
    },
    contentContainer: {
        flexGrow: 1,
    },
});

export default ScreenBottomSheet;

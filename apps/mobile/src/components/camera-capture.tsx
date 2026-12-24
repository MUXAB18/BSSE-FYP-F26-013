import { CameraView, useCameraPermissions } from 'expo-camera';
import { Camera, X } from 'lucide-react-native';
import { useRef, useState } from 'react';
import { Modal, Pressable, StyleSheet, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import { AppText, Button, Icon } from '@/components/ui';
import { Spacing } from '@/constants/theme';
import { useI18n } from '@/i18n/provider';

/** Full-screen camera for one photo. Returns the file uri; shrinking and EXIF removal happen in lib/media.ts. */
export function CameraCapture({ visible, onClose, onPhoto }: { visible: boolean; onClose: () => void; onPhoto: (uri: string) => void }) {
  const { t } = useI18n();
  const [perm, ask] = useCameraPermissions();
  const ref = useRef<CameraView>(null);
  const [busy, setBusy] = useState(false);
  const snap = async () => {
    if (busy) return;
    setBusy(true);
    try { const p = await ref.current?.takePictureAsync({ quality: 0.6, skipProcessing: false }); if (p?.uri) onPhoto(p.uri); } finally { setBusy(false); }
  };
  return (
    <Modal visible={visible} animationType="slide" onRequestClose={onClose}>
      <View style={{ flex: 1, backgroundColor: '#000' }}>
        {perm?.granted ? <CameraView ref={ref} style={StyleSheet.absoluteFill} facing="back" /> : (
          <SafeAreaView style={s.center}>
            <AppText color="#fff" style={{ textAlign: 'center' }}>{t('update.cameraDenied')}</AppText>
            {perm?.canAskAgain !== false ? <Button tone="accent" label={t('scan.allow')} onPress={() => { void ask(); }} /> : null}
          </SafeAreaView>
        )}
        <SafeAreaView style={s.bar} pointerEvents="box-none">
          <Pressable accessibilityRole="button" accessibilityLabel={t('cancel')} onPress={onClose} style={s.close}><Icon as={X} color="#fff" size={26} /></Pressable>
          {perm?.granted ? (
            <Pressable accessibilityRole="button" accessibilityLabel={t('update.capture')} onPress={snap} style={s.shutter}><Icon as={Camera} size={30} color="#000" /></Pressable>
          ) : null}
        </SafeAreaView>
      </View>
    </Modal>
  );
}

const s = StyleSheet.create({
  center: { flex: 1, alignItems: 'center', justifyContent: 'center', gap: Spacing.four, padding: Spacing.five },
  bar: { ...StyleSheet.absoluteFill, justifyContent: 'space-between', alignItems: 'center', padding: Spacing.four },
  close: { alignSelf: 'flex-start', width: 56, height: 56, borderRadius: 28, backgroundColor: 'rgba(0,0,0,0.45)', alignItems: 'center', justifyContent: 'center' },
  shutter: { width: 84, height: 84, borderRadius: 42, backgroundColor: '#fff', alignItems: 'center', justifyContent: 'center', borderWidth: 6, borderColor: 'rgba(255,255,255,0.5)', marginBottom: Spacing.four },
});

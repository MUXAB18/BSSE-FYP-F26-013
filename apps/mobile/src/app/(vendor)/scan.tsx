import * as Haptics from 'expo-haptics';
import { CameraView, useCameraPermissions } from 'expo-camera';
import { useFocusEffect, useRouter } from 'expo-router';
import { QrCode, ScanLine } from 'lucide-react-native';
import { useCallback, useRef, useState } from 'react';
import { StyleSheet, View } from 'react-native';

import { Screen } from '@/components/screen';
import { AppText, Button, Card, EmptyState } from '@/components/ui';
import { Radius, Spacing } from '@/constants/theme';
import { useSync } from '@/features/vendor/sync-context';
import { useTheme } from '@/hooks/use-theme';
import { useI18n } from '@/i18n/provider';
import { api } from '@/lib/api';
import { pickScanned, type Task } from '@/lib/sync-logic';

/** F-WRK-02: scan the tag. The cached task list answers first, so it works offline; the API is asked only when the cache does not know the lot. */
export default function Scan() {
  const th = useTheme();
  const { t } = useI18n();
  const router = useRouter();
  const { tasks } = useSync();
  const [perm, ask] = useCameraPermissions();
  const [unknown, setUnknown] = useState(false);
  const [active, setActive] = useState(true);
  const busy = useRef(false);
  useFocusEffect(useCallback(() => { setActive(true); setUnknown(false); busy.current = false; return () => setActive(false); }, []));

  const onScan = async (raw: string) => {
    if (busy.current) return;
    busy.current = true;
    const token = raw.trim().split('/').pop() ?? raw;
    let found: Task | null = pickScanned(tasks.filter((x) => x.qrToken === token));
    if (!found) {
      try { found = pickScanned((await api<{ tasks: Task[] }>(`/v1/lots/by-qr/${encodeURIComponent(token)}`)).tasks); } catch { found = null; }
    }
    if (found) { void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success); router.push({ pathname: '/update/[id]', params: { id: found.lotStageId } }); }
    else { void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Error); setUnknown(true); }
  };

  return (
    <Screen title={t('scan.title')} scroll={false}>
      {!perm?.granted ? (
        <Card solid style={{ gap: Spacing.four }}>
          <EmptyState icon={QrCode} text={t('scan.permission')} />
          {perm?.canAskAgain !== false ? <Button big label={t('scan.allow')} onPress={() => { void ask(); }} /> : <AppText color={th.muted} style={{ textAlign: 'center' }}>{t('scan.cameraOff')}</AppText>}
        </Card>
      ) : (
        <View style={{ flex: 1, gap: Spacing.four }}>
          <View style={[s.frame, { borderColor: th.border }]}>
            {active ? <CameraView style={StyleSheet.absoluteFill} facing="back" barcodeScannerSettings={{ barcodeTypes: ['qr'] }} onBarcodeScanned={unknown ? undefined : (e) => { void onScan(e.data); }} /> : null}
            <View style={s.reticle} pointerEvents="none"><ScanLine size={64} color="#ffffffcc" strokeWidth={1.25} /></View>
          </View>
          <AppText color={th.muted} style={{ textAlign: 'center' }}>{t('scan.hint')}</AppText>
          {unknown ? (
            <Card solid style={{ gap: Spacing.three }}>
              <AppText weight={700} color={th.dangerInk}>{t('scan.unknown')}</AppText>
              <Button tone="accent" label={t('scan.again')} onPress={() => { busy.current = false; setUnknown(false); }} />
            </Card>
          ) : null}
        </View>
      )}
    </Screen>
  );
}

const s = StyleSheet.create({
  frame: { flex: 1, borderRadius: Radius.card, overflow: 'hidden', borderWidth: 1, backgroundColor: '#000', maxHeight: 460 },
  reticle: { ...StyleSheet.absoluteFill, alignItems: 'center', justifyContent: 'center' },
});

import * as Haptics from 'expo-haptics';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { Camera, CheckCheck, ChevronLeft, ImageOff, Send } from 'lucide-react-native';
import { useState } from 'react';
import { Alert, Pressable, ScrollView, StyleSheet, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import { CameraCapture } from '@/components/camera-capture';
import { Glow } from '@/components/screen';
import { AppText, Badge, Button, Icon } from '@/components/ui';
import { NumberPad, ProgressRing, stageName } from '@/components/vendor-ui';
import { Radius, Spacing } from '@/constants/theme';
import { useSync } from '@/features/vendor/sync-context';
import { useTheme } from '@/hooks/use-theme';
import { useI18n } from '@/i18n/provider';
import { shrinkPhoto } from '@/lib/media';
import { remaining, ringFraction, typeDigit, type Photo } from '@/lib/sync-logic';

/** F-WRK-03: the screen after a scan. Pick Done or Rejected, tap the quantity, optional photo, Submit. */
export default function UpdateProgress() {
  const th = useTheme();
  const { t, lang } = useI18n();
  const router = useRouter();
  const { id } = useLocalSearchParams<{ id: string }>();
  const { tasks, recordProgress, completeStage } = useSync();
  const task = tasks.find((x) => x.lotStageId === id);
  const [field, setField] = useState<'done' | 'rejected'>('done');
  const [done, setDone] = useState('');
  const [rej, setRej] = useState('');
  const [photo, setPhoto] = useState<Photo | null>(null);
  const [cam, setCam] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  if (!task) return null;
  const left = remaining(task), nDone = Number(done || 0), nRej = Number(rej || 0);
  const closed = task.status === 'done' || task.status === 'skipped';
  const press = (k: string) => {
    void Haptics.selectionAsync();
    const set = field === 'done' ? setDone : setRej, cur = field === 'done' ? done : rej;
    set(k === 'clear' ? '' : typeDigit(cur, k, 1_000_000));
    setErr(null);
  };
  const submit = async () => {
    if (nDone + nRej === 0) return setErr(t('update.nothing'));
    if (nDone + nRej > left) return setErr(t('update.tooMany'));
    setBusy(true);
    await recordProgress(task, nDone, nRej, null, photo);
    void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
    router.back();
  };
  const onPhoto = async (uri: string) => {
    setCam(false);
    const p = await shrinkPhoto(uri);
    if (p) setPhoto(p); else setErr(t('update.photoFail'));
  };
  const finish = () => Alert.alert(t('update.finish'), t('update.finishConfirm'), [
    { text: t('cancel'), style: 'cancel' },
    { text: t('update.finish'), onPress: () => { void completeStage(task).then(() => router.back()); } },
  ]);

  return (
    <View style={{ flex: 1, backgroundColor: th.bg }}>
      <Glow />
      <SafeAreaView style={{ flex: 1 }}>
        <ScrollView contentContainerStyle={s.content} showsVerticalScrollIndicator={false}>
          <View style={s.head}>
            <Pressable accessibilityRole="button" accessibilityLabel={t('back')} onPress={() => router.back()} style={[s.back, { backgroundColor: th.surfaceSolid, borderColor: th.border }]}>
              <Icon as={ChevronLeft} size={26} />
            </Pressable>
            <View style={{ flex: 1 }}>
              <AppText weight={800} size={24}>{stageName(task, lang)}</AppText>
              <AppText color={th.muted} weight={600}>{task.orderCode} · {t('tasks.lot', { n: task.lotNo })}</AppText>
            </View>
            <ProgressRing fraction={ringFraction(task)} size={60} />
          </View>

          {closed ? <Badge tone="ok" icon={CheckCheck} label={t('update.alreadyDone')} /> : (<>
            <View style={s.fields}>
              {([['done', 'update.done', done, th.ok], ['rejected', 'update.rejected', rej, th.danger]] as const).map(([f, label, val, tint]) => (
                <Pressable key={f} accessibilityRole="button" accessibilityState={{ selected: field === f }} accessibilityLabel={t(label)} onPress={() => setField(f)}
                  style={[s.field, { backgroundColor: th.surfaceSolid, borderColor: field === f ? th.primary : th.border, borderWidth: field === f ? 2 : 1 }]}>
                  <AppText weight={700} size={14} color={tint}>{t(label)}</AppText>
                  <AppText weight={800} size={44}>{val || '0'}</AppText>
                </Pressable>
              ))}
            </View>
            <AppText color={th.muted} weight={600} style={{ textAlign: 'center' }}>{t('update.left', { n: left })}</AppText>
            <NumberPad onKey={press} />
            <View style={s.photoRow}>
              <View style={{ flex: 1 }}><Button tone="soft" icon={Camera} label={photo ? t('update.retake') : t('update.photo')} onPress={() => setCam(true)} /></View>
              {photo ? <Pressable accessibilityRole="button" accessibilityLabel={t('update.remove')} onPress={() => setPhoto(null)} style={[s.remove, { backgroundColor: th.okSoft }]}><Icon as={ImageOff} size={22} color={th.okInk} /></Pressable> : null}
            </View>
            {photo ? <AppText size={14} weight={600} color={th.okInk}>{t('update.photoAdded')}</AppText> : null}
            {err ? <AppText weight={600} color={th.dangerInk} accessibilityLiveRegion="polite">{err}</AppText> : null}
            <Button big tone="primary" icon={Send} label={t('update.submit')} onPress={submit} loading={busy} />
            <Button tone="soft" icon={CheckCheck} label={t('update.finish')} onPress={finish} />
          </>)}
        </ScrollView>
      </SafeAreaView>
      <CameraCapture visible={cam} onClose={() => setCam(false)} onPhoto={(u) => { void onPhoto(u); }} />
    </View>
  );
}

const s = StyleSheet.create({
  content: { padding: Spacing.four, gap: Spacing.four, paddingBottom: Spacing.seven },
  head: { flexDirection: 'row', alignItems: 'center', gap: Spacing.three },
  back: { width: 48, height: 48, borderRadius: 24, borderWidth: 1, alignItems: 'center', justifyContent: 'center' },
  fields: { flexDirection: 'row', gap: Spacing.three },
  field: { flex: 1, borderRadius: Radius.card, padding: Spacing.four, alignItems: 'center', gap: 2 },
  photoRow: { flexDirection: 'row', gap: Spacing.three, alignItems: 'center' },
  remove: { width: 56, height: 56, borderRadius: 28, alignItems: 'center', justifyContent: 'center' },
});

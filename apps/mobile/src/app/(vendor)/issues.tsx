import * as Haptics from 'expo-haptics';
import { Camera, Check, Clock, Flag, Hammer, Plus, Send, Wrench, PackageX, ShieldAlert, type LucideIcon } from 'lucide-react-native';
import { useCallback, useEffect, useState } from 'react';
import { Pressable, View } from 'react-native';

import { CameraCapture } from '@/components/camera-capture';
import { Screen } from '@/components/screen';
import { AppText, Badge, Button, Card, EmptyState, Field, Icon } from '@/components/ui';
import { Radius, Spacing } from '@/constants/theme';
import { useSync, type IssueKind } from '@/features/vendor/sync-context';
import { useTheme } from '@/hooks/use-theme';
import type { StringKey } from '@/i18n';
import { useI18n } from '@/i18n/provider';
import { api } from '@/lib/api';
import { shrinkPhoto } from '@/lib/media';
import type { Photo } from '@/lib/sync-logic';

interface Row { id: string; kind: IssueKind; description: string; status: 'open' | 'resolved'; createdAt: string }
const KINDS: { kind: IssueKind; icon: LucideIcon }[] = [{ kind: 'material', icon: PackageX }, { kind: 'machine', icon: Wrench }, { kind: 'quality', icon: ShieldAlert }, { kind: 'other', icon: Hammer }];

/** F-WRK-06: report a problem in two taps and a few words. It is queued like any update, so it works offline. */
export default function Issues() {
  const th = useTheme();
  const { t } = useI18n();
  const { reportIssue, rejected, pending, online, tasks } = useSync();
  const [rows, setRows] = useState<Row[]>([]);
  const [form, setForm] = useState(false);
  const [kind, setKind] = useState<IssueKind>('material');
  const [text, setText] = useState('');
  const [photo, setPhoto] = useState<Photo | null>(null);
  const [cam, setCam] = useState(false);
  const [lotStageId, setLotStageId] = useState<string | null>(null);
  const [sent, setSent] = useState(false);

  const load = useCallback(() => api<Row[]>('/v1/issues').then(setRows).catch(() => { /* offline: show what we have */ }), []);
  useEffect(() => { void load(); }, [load, pending, online]);

  const submit = async () => {
    await reportIssue(lotStageId, kind, text.trim(), photo);
    void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
    setForm(false); setText(''); setPhoto(null); setLotStageId(null); setSent(true);
  };

  return (
    <Screen title={t('issues.title')} onRefresh={() => { void load(); }} right={!form ? <Button tone="accent" icon={Plus} label={t('issues.add')} onPress={() => { setForm(true); setSent(false); }} /> : undefined}>
      {sent ? <Badge tone="ok" icon={Check} label={t('issues.sent')} /> : null}
      {form ? (
        <Card solid style={{ gap: Spacing.four }}>
          <AppText weight={700}>{t('issues.kind')}</AppText>
          <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: Spacing.two }}>
            {KINDS.map((k) => (
              <Pressable key={k.kind} accessibilityRole="button" accessibilityState={{ selected: kind === k.kind }} onPress={() => setKind(k.kind)}
                style={{ flexDirection: 'row', alignItems: 'center', gap: 8, minHeight: 56, paddingHorizontal: 16, borderRadius: Radius.pill, backgroundColor: kind === k.kind ? th.primary : th.primarySoft }}>
                <Icon as={k.icon} size={20} color={kind === k.kind ? th.onPrimary : th.text} />
                <AppText weight={700} color={kind === k.kind ? th.onPrimary : th.text}>{t(`issues.kind.${k.kind}` as StringKey)}</AppText>
              </Pressable>
            ))}
          </View>
          {tasks.length ? (
            <View style={{ gap: Spacing.two }}>
              <AppText weight={600} size={14} color={th.muted}>{t('issues.about')}</AppText>
              <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: Spacing.two }}>
                {[{ id: null as string | null, label: t('issues.noLot') }, ...tasks.slice(0, 6).map((x) => ({ id: x.lotStageId as string | null, label: `${x.orderCode} · ${t('tasks.lot', { n: x.lotNo })}` }))].map((o) => (
                  <Pressable key={o.id ?? 'none'} accessibilityRole="button" onPress={() => setLotStageId(o.id)} style={{ minHeight: 44, justifyContent: 'center', paddingHorizontal: 14, borderRadius: Radius.pill, backgroundColor: lotStageId === o.id ? th.accent : th.primarySoft }}>
                    <AppText weight={700} size={14} color={lotStageId === o.id ? th.onAccent : th.text}>{o.label}</AppText>
                  </Pressable>
                ))}
              </View>
            </View>
          ) : null}
          <Field label={t('issues.description')} value={text} onChangeText={setText} multiline style={{ minHeight: 110, paddingTop: 14, textAlignVertical: 'top' }} />
          <Button tone="soft" icon={Camera} label={photo ? t('update.photoAdded') : t('issues.photo')} onPress={() => setCam(true)} />
          <Button big icon={Send} label={t('issues.submit')} onPress={submit} disabled={!text.trim()} />
          <Button tone="soft" label={t('cancel')} onPress={() => setForm(false)} />
        </Card>
      ) : null}
      {rejected.filter((r) => r.type === 'issue.report').map((r) => (
        <Card key={r.idempotencyKey} solid><Badge tone="danger" label={t('sync.rejectedTitle')} /></Card>
      ))}
      {!form && rows.length === 0 ? <EmptyState icon={Flag} text={t('issues.empty')} /> : null}
      {rows.map((i) => (
        <Card key={i.id} solid style={{ gap: Spacing.two }}>
          <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' }}>
            <AppText weight={800}>{t(`issues.kind.${i.kind}` as StringKey)}</AppText>
            <Badge tone={i.status === 'open' ? 'warn' : 'ok'} icon={i.status === 'open' ? Clock : Check} label={t(i.status === 'open' ? 'issues.open' : 'issues.resolved')} />
          </View>
          <AppText color={th.muted}>{i.description}</AppText>
        </Card>
      ))}
      <CameraCapture visible={cam} onClose={() => setCam(false)} onPhoto={(u) => { setCam(false); void shrinkPhoto(u).then(setPhoto); }} />
    </Screen>
  );
}

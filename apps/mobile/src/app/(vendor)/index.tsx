import { useFocusEffect, useRouter } from 'expo-router';
import { ClipboardList, Sparkles } from 'lucide-react-native';
import { useCallback } from 'react';
import { Pressable, View } from 'react-native';

import { Screen } from '@/components/screen';
import { AppText, Badge, Card, EmptyState } from '@/components/ui';
import { ProgressRing, SyncPill, stageName } from '@/components/vendor-ui';
import { Spacing } from '@/constants/theme';
import { useSync } from '@/features/vendor/sync-context';
import { useTheme } from '@/hooks/use-theme';
import type { StringKey } from '@/i18n';
import { useI18n } from '@/i18n/provider';
import { ringFraction } from '@/lib/sync-logic';

/** F-WRK-01: one big card per lot and stage, with a progress ring. Newly assigned work is marked until the worker has looked at the list. */
export default function Tasks() {
  const th = useTheme();
  const { t, lang } = useI18n();
  const router = useRouter();
  const { tasks, online, pending, syncing, refresh, newIds, markSeen, ready } = useSync();
  useFocusEffect(useCallback(() => { const id = setTimeout(() => { void markSeen(); }, 4000); return () => clearTimeout(id); }, [markSeen]));

  return (
    <Screen title={t('tasks.title')} onRefresh={() => { void refresh(); }} refreshing={syncing} right={<SyncPill online={online} pending={pending} syncing={syncing} onPress={() => { void refresh(); }} />}>
      {ready && tasks.length === 0 ? <EmptyState icon={ClipboardList} text={t('tasks.empty')} /> : null}
      {tasks.map((task) => (
        <Pressable key={task.lotStageId} accessibilityRole="button" accessibilityLabel={`${task.orderCode} ${t('tasks.lot', { n: task.lotNo })} ${stageName(task, lang)}`}
          onPress={() => router.push({ pathname: '/update/[id]', params: { id: task.lotStageId } })}>
          <Card solid style={{ flexDirection: 'row', alignItems: 'center', gap: Spacing.four, minHeight: 96 }}>
            <ProgressRing fraction={ringFraction(task)} size={72} />
            <View style={{ flex: 1, gap: 2 }}>
              <View style={{ flexDirection: 'row', alignItems: 'center', gap: Spacing.two, flexWrap: 'wrap' }}>
                <AppText weight={800} size={20}>{stageName(task, lang)}</AppText>
                {newIds.has(task.lotStageId) ? <Badge tone="warn" icon={Sparkles} label={t('tasks.new')} /> : null}
              </View>
              <AppText weight={600} color={th.muted}>{task.orderCode} · {t('tasks.lot', { n: task.lotNo })}</AppText>
              <AppText size={14} color={th.muted}>{t('tasks.pieces', { done: task.qtyDone, total: task.lotQty })}</AppText>
              <Badge tone={task.status === 'done' ? 'ok' : task.status === 'in_progress' ? 'info' : 'neutral'} label={t(`stage.${task.status === 'skipped' ? 'done' : task.status}` as StringKey)} />
            </View>
          </Card>
        </Pressable>
      ))}
    </Screen>
  );
}

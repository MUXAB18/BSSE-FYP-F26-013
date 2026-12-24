import { CloudOff, Delete, RefreshCw } from 'lucide-react-native';
import { Pressable, StyleSheet, View } from 'react-native';
import Svg, { Circle } from 'react-native-svg';

import { AppText, Badge, Icon } from '@/components/ui';
import { Radius, Spacing } from '@/constants/theme';
import { useTheme } from '@/hooks/use-theme';
import { useI18n } from '@/i18n/provider';
import type { Task } from '@/lib/sync-logic';

export function ProgressRing({ fraction, size = 64, label }: { fraction: number; size?: number; label?: string }) {
  const th = useTheme();
  const stroke = Math.round(size / 8), r = (size - stroke) / 2, c = 2 * Math.PI * r;
  return (
    <View style={{ width: size, height: size, alignItems: 'center', justifyContent: 'center' }} accessibilityLabel={`${Math.round(fraction * 100)}%`}>
      <Svg width={size} height={size} style={StyleSheet.absoluteFill}>
        <Circle cx={size / 2} cy={size / 2} r={r} stroke={th.primarySoft} strokeWidth={stroke} fill="none" />
        <Circle cx={size / 2} cy={size / 2} r={r} stroke={fraction >= 1 ? th.ok : th.accent} strokeWidth={stroke} fill="none" strokeLinecap="round"
          strokeDasharray={`${c * fraction} ${c}`} transform={`rotate(-90 ${size / 2} ${size / 2})`} />
      </Svg>
      <AppText weight={800} size={Math.round(size / 4)}>{label ?? `${Math.round(fraction * 100)}%`}</AppText>
    </View>
  );
}

/** Big digit keys for gloved or dusty hands (56 dp and up). */
export function NumberPad({ onKey }: { onKey: (k: string) => void }) {
  const th = useTheme();
  const keys = ['1', '2', '3', '4', '5', '6', '7', '8', '9', 'clear', '0', 'back'];
  return (
    <View style={s.pad}>
      {keys.map((k) => (
        <Pressable key={k} accessibilityRole="button" accessibilityLabel={k} onPress={() => onKey(k)} onLongPress={k === 'back' ? () => onKey('clear') : undefined}
          style={({ pressed }) => [s.key, { backgroundColor: pressed ? th.primarySoft : th.surfaceSolid, borderColor: th.border }]}>
          {k === 'back' ? <Icon as={Delete} size={26} /> : k === 'clear' ? <AppText weight={700} size={16} color={th.muted}>C</AppText> : <AppText weight={800} size={28}>{k}</AppText>}
        </Pressable>
      ))}
    </View>
  );
}

export function SyncPill({ online, pending, syncing, onPress }: { online: boolean; pending: number; syncing: boolean; onPress?: () => void }) {
  const th = useTheme();
  const { t } = useI18n();
  const tone = !online ? 'warn' : pending > 0 ? 'info' : 'ok';
  const label = !online ? t('offline') : pending > 0 ? t('unsynced', { n: pending }) : t('allSynced');
  return (
    <Pressable onPress={onPress} accessibilityRole="button" accessibilityLabel={label} hitSlop={8}>
      <Badge tone={tone} label={label} icon={!online ? CloudOff : syncing ? RefreshCw : undefined} />
      {pending > 0 ? <View style={[s.dot, { backgroundColor: th.accent }]} /> : null}
    </Pressable>
  );
}

export const stageName = (task: Pick<Task, 'stage'>, lang: 'en' | 'ur') => (lang === 'ur' && task.stage.nameUr ? task.stage.nameUr : task.stage.nameEn);

const s = StyleSheet.create({
  pad: { flexDirection: 'row', flexWrap: 'wrap', gap: Spacing.two, justifyContent: 'center' },
  key: { width: '31.5%', height: 64, borderRadius: Radius.field, borderWidth: 1, alignItems: 'center', justifyContent: 'center' },
  dot: { position: 'absolute', top: -2, end: -2, width: 8, height: 8, borderRadius: 4 },
});

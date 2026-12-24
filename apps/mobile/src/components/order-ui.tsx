import { View } from 'react-native';

import { AppText, Badge } from '@/components/ui';
import { Radius } from '@/constants/theme';
import { useTheme } from '@/hooks/use-theme';
import type { StringKey } from '@/i18n';
import { useI18n } from '@/i18n/provider';

export function ProgressBar({ percent, tone }: { percent: number; tone?: 'ok' | 'info' | 'warn' | 'danger' }) {
  const th = useTheme();
  const color = tone === 'danger' ? th.danger : tone === 'warn' ? th.warn : percent >= 100 ? th.ok : th.info;
  return (
    <View accessibilityRole="progressbar" accessibilityValue={{ min: 0, max: 100, now: percent }} style={{ height: 10, borderRadius: Radius.pill, backgroundColor: th.primarySoft, overflow: 'hidden' }}>
      <View style={{ width: `${Math.max(0, Math.min(100, percent))}%`, height: 10, borderRadius: Radius.pill, backgroundColor: color }} />
    </View>
  );
}

const RISK_TONE = { on_track: 'ok', at_risk: 'warn', late: 'danger', no_commitment: 'neutral' } as const;
export function RiskBadge({ risk }: { risk: string }) {
  const { t } = useI18n();
  const r = (risk in RISK_TONE ? risk : 'no_commitment') as keyof typeof RISK_TONE;
  return <Badge tone={RISK_TONE[r]} label={t(`risk.${r}` as StringKey)} />;
}

export function StatusBadge({ status }: { status: string }) {
  const { t } = useI18n();
  const tone = status === 'in_production' ? 'info' : status === 'shipped' || status === 'closed' ? 'ok' : status === 'on_hold' || status === 'cancelled' ? 'warn' : 'neutral';
  return <Badge tone={tone} label={t(`orders.status.${status}` as StringKey)} />;
}

export function Stat({ label, value, color }: { label: string; value: number | string; color: string }) {
  const th = useTheme();
  return (
    <View style={{ flexGrow: 1, flexBasis: '45%', borderRadius: Radius.card, padding: 16, backgroundColor: color, gap: 4 }}>
      <AppText weight={800} size={36} color={th.onAccent}>{value}</AppText>
      <AppText weight={700} size={14} color={th.onAccent}>{label}</AppText>
    </View>
  );
}

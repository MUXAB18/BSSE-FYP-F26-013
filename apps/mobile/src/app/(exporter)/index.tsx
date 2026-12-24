import { useRouter } from 'expo-router';
import { Factory } from 'lucide-react-native';
import { Pressable, View } from 'react-native';

import { ProgressBar, RiskBadge, Stat } from '@/components/order-ui';
import { Screen } from '@/components/screen';
import { AppText, Card, EmptyState } from '@/components/ui';
import { Spacing } from '@/constants/theme';
import { useAuth } from '@/features/auth/auth-context';
import { useTheme } from '@/hooks/use-theme';
import { useI18n } from '@/i18n/provider';
import { useFetch } from '@/lib/use-fetch';

interface Dash { activeOrders: number; onTrack: number; atRisk: number; late: number; openIssues: number; nextDue: { id: string; code: string; customerName: string; shipBy: string | null; progress: number; risk: string }[] }

/** The few numbers an exporter checks first: same colour blocks as the web dashboard (lime on track, yellow at risk, coral late). */
export default function Dashboard() {
  const th = useTheme();
  const { t } = useI18n();
  const router = useRouter();
  const { session } = useAuth();
  const { data, error, loading, reload } = useFetch<Dash>('/v1/mobile/dashboard');
  return (
    <Screen title={t('dash.title')} onRefresh={() => { void reload(); }} refreshing={loading}>
      <AppText color={th.muted} weight={600}>{session?.orgName}</AppText>
      {error && !data ? <AppText color={th.dangerInk}>{t('error.load')}</AppText> : null}
      {data ? (<>
        <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: Spacing.three }}>
          <Stat label={t('dash.activeOrders')} value={data.activeOrders} color={th.sky} />
          <Stat label={t('dash.onTrack')} value={data.onTrack} color={th.lime} />
          <Stat label={t('dash.atRisk')} value={data.atRisk} color={th.accent} />
          <Stat label={t('dash.late')} value={data.late} color={th.coral} />
          <Stat label={t('dash.openIssues')} value={data.openIssues} color={th.peach} />
        </View>
        <AppText weight={800} size={20}>{t('dash.nextDue')}</AppText>
        {data.nextDue.length === 0 ? <EmptyState icon={Factory} text={t('dash.empty')} /> : null}
        {data.nextDue.map((o) => (
          <Pressable key={o.id} accessibilityRole="button" onPress={() => router.push({ pathname: '/(exporter)/order/[id]' as never, params: { id: o.id } } as never)}>
            <Card solid style={{ gap: Spacing.two }}>
              <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' }}>
                <AppText weight={800}>{o.code}</AppText>
                <RiskBadge risk={o.risk} />
              </View>
              <AppText color={th.muted}>{o.customerName}{o.shipBy ? ` · ${o.shipBy}` : ''}</AppText>
              <ProgressBar percent={o.progress} />
            </Card>
          </Pressable>
        ))}
      </>) : null}
    </Screen>
  );
}

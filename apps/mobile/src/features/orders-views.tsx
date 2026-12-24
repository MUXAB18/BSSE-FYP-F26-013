import { useRouter } from 'expo-router';
import { PackageSearch } from 'lucide-react-native';
import { Pressable, View } from 'react-native';

import { ProgressBar, RiskBadge, StatusBadge } from '@/components/order-ui';
import { Screen } from '@/components/screen';
import { AppText, Card, EmptyState } from '@/components/ui';
import { Spacing } from '@/constants/theme';
import { useTheme } from '@/hooks/use-theme';
import { useI18n } from '@/i18n/provider';
import { useFetch } from '@/lib/use-fetch';

export interface OrderRow { id: string; code: string; status: string; customerName?: string; buyerPoNo?: string | null; shipBy: string | null; pieces: number; progress: number; risk?: string }
interface Stage { code?: string; nameEn: string; nameUr: string | null; percent: number; status: 'pending' | 'in_progress' | 'done' }
interface Detail { id: string; code: string; status: string; customerName?: string; buyerPoNo: string | null; shipBy: string | null; progress: number; risk?: string; openIssues?: number; lines: { description: string; sku: string | null; quantity: number; stages: Stage[] }[] }

const fmtDate = (d: string, lang: string) => new Date(`${d}T00:00:00`).toLocaleDateString(lang === 'ur' ? 'ur-PK' : 'en-GB', { day: 'numeric', month: 'short', numberingSystem: 'latn' } as Intl.DateTimeFormatOptions);

/** The order list for the exporter (`/v1/mobile/orders`) and the client (`/v1/buyer/orders`). `base` is the route group, `title` the screen title. */
export function OrdersList({ path, base, title }: { path: string; base: '/(exporter)/order' | '/(client)/order'; title: string }) {
  const th = useTheme();
  const { t, lang } = useI18n();
  const router = useRouter();
  const { data, error, loading, reload } = useFetch<OrderRow[]>(path);
  return (
    <Screen title={title} onRefresh={() => { void reload(); }} refreshing={loading}>
      {error && !data ? <AppText color={th.dangerInk}>{t('error.load')}</AppText> : null}
      {data && data.length === 0 ? <EmptyState icon={PackageSearch} text={t('orders.empty')} /> : null}
      {data?.map((o) => (
        <Pressable key={o.id} accessibilityRole="button" accessibilityLabel={o.code} onPress={() => router.push({ pathname: `${base}/[id]` as never, params: { id: o.id } } as never)}>
          <Card solid style={{ gap: Spacing.three }}>
            <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', gap: Spacing.two }}>
              <AppText weight={800} size={20}>{o.code}</AppText>
              <StatusBadge status={o.status} />
            </View>
            {o.customerName ? <AppText weight={600} color={th.muted}>{o.customerName}</AppText> : o.buyerPoNo ? <AppText weight={600} color={th.muted}>{t('orders.po', { po: o.buyerPoNo })}</AppText> : null}
            <ProgressBar percent={o.progress} />
            <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', gap: Spacing.two, flexWrap: 'wrap' }}>
              <AppText size={14} color={th.muted}>{t('orders.pieces', { n: o.pieces })}{o.shipBy ? ` · ${t('orders.due', { date: fmtDate(o.shipBy, lang) })}` : ''}</AppText>
              {o.risk ? <RiskBadge risk={o.risk} /> : <AppText weight={800}>{o.progress}%</AppText>}
            </View>
          </Card>
        </Pressable>
      ))}
    </Screen>
  );
}

export function OrderDetail({ path }: { path: string }) {
  const th = useTheme();
  const { t, lang } = useI18n();
  const { data, error, loading, reload } = useFetch<Detail>(path);
  return (
    <Screen title={data?.code ?? t('orders.title')} onRefresh={() => { void reload(); }} refreshing={loading}>
      {error && !data ? <AppText color={th.dangerInk}>{t('error.load')}</AppText> : null}
      {data ? (<>
        <Card solid style={{ gap: Spacing.three }}>
          <View style={{ flexDirection: 'row', gap: Spacing.two, flexWrap: 'wrap', alignItems: 'center' }}>
            <StatusBadge status={data.status} />
            {data.risk ? <RiskBadge risk={data.risk} /> : null}
          </View>
          {data.customerName ? <AppText weight={700}>{data.customerName}</AppText> : null}
          {data.buyerPoNo ? <AppText color={th.muted}>{t('orders.po', { po: data.buyerPoNo })}</AppText> : null}
          {data.shipBy ? <AppText color={th.muted}>{t('orders.due', { date: fmtDate(data.shipBy, lang) })}</AppText> : null}
          <ProgressBar percent={data.progress} />
          <AppText weight={800} size={22}>{data.progress}%</AppText>
          {data.openIssues ? <AppText weight={700} color={th.warnInk}>{t('orders.openIssues', { n: data.openIssues })}</AppText> : null}
        </Card>
        {data.lines.map((l, i) => (
          <Card key={i} solid style={{ gap: Spacing.three }}>
            <AppText weight={800}>{l.description}</AppText>
            <AppText size={14} color={th.muted}>{l.sku ? `${l.sku} · ` : ''}{t('orders.pieces', { n: l.quantity })}</AppText>
            <AppText weight={700} size={14} color={th.muted}>{t('orders.stages')}</AppText>
            {l.stages.map((s) => (
              <View key={s.nameEn} style={{ gap: 6 }}>
                <View style={{ flexDirection: 'row', justifyContent: 'space-between' }}>
                  <AppText weight={600}>{lang === 'ur' && s.nameUr ? s.nameUr : s.nameEn}</AppText>
                  <AppText weight={700} color={s.status === 'done' ? th.okInk : th.muted}>{s.percent}%</AppText>
                </View>
                <ProgressBar percent={s.percent} />
              </View>
            ))}
          </Card>
        ))}
      </>) : null}
    </Screen>
  );
}

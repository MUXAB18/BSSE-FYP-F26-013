import { Bell, CheckCheck } from 'lucide-react-native';
import { useEffect } from 'react';
import { AppState, View } from 'react-native';

import { Screen } from '@/components/screen';
import { AppText, Badge, Button, Card, EmptyState } from '@/components/ui';
import { Spacing } from '@/constants/theme';
import { useTheme } from '@/hooks/use-theme';
import type { StringKey } from '@/i18n';
import { useI18n } from '@/i18n/provider';
import { api } from '@/lib/api';
import { useFetch } from '@/lib/use-fetch';

interface Alerts { unread: number; items: { id: string; kind: string; title: string; body: string | null; read: boolean; createdAt: string }[] }
interface IssueRow { id: string; kind: 'material' | 'machine' | 'quality' | 'other'; description: string; status: 'open' | 'resolved' }

/** In-app alerts (F-WRK-08 style: a list that refreshes when the app comes to the front; no push in Expo Go). Exporters also see and resolve open issues here. */
export function AlertsScreen({ withIssues }: { withIssues?: boolean }) {
  const th = useTheme();
  const { t } = useI18n();
  const alerts = useFetch<Alerts>('/v1/notifications');
  const issues = useFetch<IssueRow[]>('/v1/issues?status=open');
  const reloadAlerts = alerts.reload;
  const reloadIssues = issues.reload;
  useEffect(() => {
    const s = AppState.addEventListener('change', (st) => { if (st === 'active') { void reloadAlerts(); if (withIssues) void reloadIssues(); } });
    return () => s.remove();
  }, [reloadAlerts, reloadIssues, withIssues]);

  const markRead = async () => { await api('/v1/notifications/read', { method: 'POST' }).catch(() => {}); await reloadAlerts(); };
  const resolve = async (id: string) => { await api(`/v1/issues/${id}/resolve`, { method: 'POST' }).catch(() => {}); await reloadIssues(); };
  const data = alerts.data;

  return (
    <Screen title={t('notif.title')} onRefresh={() => { void reloadAlerts(); void reloadIssues(); }} refreshing={alerts.loading}
      right={data && data.unread > 0 ? <Button tone="soft" icon={CheckCheck} label={t('alerts.markRead')} onPress={markRead} /> : undefined}>
      {withIssues ? (<>
        <AppText weight={800} size={20}>{t('alerts.issues')}</AppText>
        {issues.data?.length === 0 ? <AppText color={th.muted}>{t('alerts.noIssues')}</AppText> : null}
        {issues.data?.map((i) => (
          <Card key={i.id} solid style={{ gap: Spacing.two }}>
            <Badge tone="warn" label={t(`issues.kind.${i.kind}` as StringKey)} />
            <AppText>{i.description}</AppText>
            <Button tone="soft" icon={CheckCheck} label={t('alerts.resolve')} onPress={() => resolve(i.id)} />
          </Card>
        ))}
      </>) : null}
      {data && data.items.length === 0 ? <EmptyState icon={Bell} text={t('notif.empty')} /> : null}
      {data?.items.map((n) => (
        <Card key={n.id} solid style={{ gap: 2, opacity: n.read ? 0.7 : 1 }}>
          <View style={{ flexDirection: 'row', gap: Spacing.two, alignItems: 'center' }}>
            {!n.read ? <View style={{ width: 8, height: 8, borderRadius: 4, backgroundColor: th.accent }} /> : null}
            <AppText weight={n.read ? 600 : 800} style={{ flex: 1 }}>{n.title}</AppText>
          </View>
          {n.body ? <AppText size={14} color={th.muted}>{n.body}</AppText> : null}
          <AppText size={12} color={th.muted}>{new Date(n.createdAt).toLocaleString([], { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })}</AppText>
        </Card>
      ))}
    </Screen>
  );
}

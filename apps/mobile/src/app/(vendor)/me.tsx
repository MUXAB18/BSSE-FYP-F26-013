import { RefreshCw, TriangleAlert } from 'lucide-react-native';
import { View } from 'react-native';

import { AppText, Button, Card, Icon } from '@/components/ui';
import { SyncPill } from '@/components/vendor-ui';
import { Spacing } from '@/constants/theme';
import { MeScreen } from '@/features/me-screen';
import { useSync } from '@/features/vendor/sync-context';
import { useTheme } from '@/hooks/use-theme';
import type { StringKey } from '@/i18n';
import { useI18n } from '@/i18n/provider';

export default function Me() {
  const th = useTheme();
  const { t } = useI18n();
  const { online, pending, syncing, lastSync, refresh, rejected, dismissRejected } = useSync();
  return (
    <MeScreen unsynced={pending}>
      <Card solid style={{ gap: Spacing.three }}>
        <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' }}>
          <SyncPill online={online} pending={pending} syncing={syncing} />
          <AppText size={13} color={th.muted}>{lastSync ? t('sync.last', { time: new Date(lastSync).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) }) : t('sync.never')}</AppText>
        </View>
        <Button tone="soft" icon={RefreshCw} label={t('sync.syncNow')} onPress={() => { void refresh(); }} loading={syncing} />
        {rejected.map((r) => (
          <View key={r.idempotencyKey} style={{ gap: Spacing.two, borderTopWidth: 1, borderTopColor: th.border, paddingTop: Spacing.three }}>
            <View style={{ flexDirection: 'row', gap: 8, alignItems: 'center' }}>
              <Icon as={TriangleAlert} size={18} color={th.dangerInk} />
              <AppText weight={700} color={th.dangerInk}>{t('sync.rejectedTitle')}</AppText>
            </View>
            <AppText>{t((`code.${r.code ?? 'rejected'}` in codes ? `code.${r.code}` : 'code.rejected') as StringKey)}</AppText>
            <Button tone="soft" label={t('sync.dismiss')} onPress={() => { void dismissRejected(r.idempotencyKey); }} />
          </View>
        ))}
      </Card>
    </MeScreen>
  );
}

const codes = { 'code.over_quantity': 1, 'code.no_input': 1, 'code.stage_closed': 1, 'code.not_found': 1, 'code.invalid': 1, 'code.photo_size': 1, 'code.rejected': 1 } as Record<string, number>;

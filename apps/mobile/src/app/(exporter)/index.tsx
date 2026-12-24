import { Screen } from '@/components/screen';
import { EmptyState } from '@/components/ui';
import { useI18n } from '@/i18n/provider';
import { LayoutDashboard } from 'lucide-react-native';

export default function Page() {
  const { t } = useI18n();
  return (
    <Screen title={t('tabs.dashboard')}>
      <EmptyState icon={LayoutDashboard} text={t('orders.empty')} />
    </Screen>
  );
}

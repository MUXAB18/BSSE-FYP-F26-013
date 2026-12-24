import { Screen } from '@/components/screen';
import { EmptyState } from '@/components/ui';
import { useI18n } from '@/i18n/provider';
import { QrCode } from 'lucide-react-native';

export default function Page() {
  const { t } = useI18n();
  return (
    <Screen title={t('tabs.scan')}>
      <EmptyState icon={QrCode} text={t('scan.hint')} />
    </Screen>
  );
}

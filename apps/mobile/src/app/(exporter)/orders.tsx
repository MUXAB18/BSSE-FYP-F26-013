import { OrdersList } from '@/features/orders-views';
import { useI18n } from '@/i18n/provider';

export default function Orders() { const { t } = useI18n(); return <OrdersList path="/v1/mobile/orders" base="/(exporter)/order" title={t('orders.title')} />; }

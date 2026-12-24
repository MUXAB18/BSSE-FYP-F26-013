import { Bell, PackageCheck, UserRound } from 'lucide-react-native';

import { PortalTabs } from '@/components/portal-tabs';

export default function ClientLayout() {
  return <PortalTabs tabs={[
    { name: 'index', title: 'tabs.myOrders', icon: PackageCheck },
    { name: 'alerts', title: 'tabs.notifications', icon: Bell },
    { name: 'me', title: 'tabs.me', icon: UserRound },
  ]} hidden={['order/[id]']} />;
}

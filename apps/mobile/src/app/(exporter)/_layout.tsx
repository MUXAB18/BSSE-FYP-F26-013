import { Bell, ClipboardList, LayoutDashboard, UserRound } from 'lucide-react-native';

import { PortalTabs } from '@/components/portal-tabs';

export default function ExporterLayout() {
  return <PortalTabs tabs={[
    { name: 'index', title: 'tabs.dashboard', icon: LayoutDashboard },
    { name: 'orders', title: 'tabs.orders', icon: ClipboardList },
    { name: 'alerts', title: 'tabs.notifications', icon: Bell },
    { name: 'me', title: 'tabs.me', icon: UserRound },
  ]} hidden={['order/[id]']} />;
}

import { ClipboardList, Flag, QrCode, UserRound } from 'lucide-react-native';

import { PortalTabs } from '@/components/portal-tabs';

export default function VendorLayout() {
  return <PortalTabs tabs={[
    { name: 'index', title: 'tabs.tasks', icon: ClipboardList },
    { name: 'scan', title: 'tabs.scan', icon: QrCode },
    { name: 'issues', title: 'tabs.issues', icon: Flag },
    { name: 'me', title: 'tabs.me', icon: UserRound },
  ]} />;
}

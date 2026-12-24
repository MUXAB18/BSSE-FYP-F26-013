import { ClipboardList, Flag, QrCode, UserRound } from 'lucide-react-native';

import { PortalTabs } from '@/components/portal-tabs';
import { SyncProvider, useSync } from '@/features/vendor/sync-context';

function Tabs() {
  const { newIds, pending, rejected } = useSync();
  return <PortalTabs hidden={['update/[id]']} tabs={[
    { name: 'index', title: 'tabs.tasks', icon: ClipboardList, badge: newIds.size },
    { name: 'scan', title: 'tabs.scan', icon: QrCode },
    { name: 'issues', title: 'tabs.issues', icon: Flag },
    { name: 'me', title: 'tabs.me', icon: UserRound, badge: pending + rejected.length },
  ]} />;
}

export default function VendorLayout() { return <SyncProvider><Tabs /></SyncProvider>; }

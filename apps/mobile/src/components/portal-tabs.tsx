import type { LucideIcon } from 'lucide-react-native';
import { Tabs } from 'expo-router';
import { Platform, View } from 'react-native';

import { DrawerProvider } from '@/components/drawer';
import { AppText, Icon } from '@/components/ui';
import { FontFamily } from '@/constants/theme';
import { useTheme } from '@/hooks/use-theme';
import { useI18n } from '@/i18n/provider';
import type { StringKey } from '@/i18n';

export interface TabDef { name: string; title: StringKey; icon: LucideIcon; badge?: number }

/** One bottom tab bar for all three portals: lucide icons (the web icon set), Urbanist labels, a yellow pill behind the active icon. */
export function PortalTabs({ tabs, hidden = [] }: { tabs: TabDef[]; hidden?: string[] }) {
  const th = useTheme();
  const { t, lang } = useI18n();
  return (
    <DrawerProvider items={tabs}>
    <Tabs screenOptions={{
      headerShown: false,
      tabBarActiveTintColor: th.text,
      tabBarInactiveTintColor: th.muted,
      tabBarLabelStyle: { fontFamily: FontFamily[lang][700], fontSize: 12 },
      tabBarShowLabel: true,
      // The footer floats like the web rail: a white rounded bar with a soft shadow, the active tab a black pill.
      tabBarStyle: { position: 'absolute', start: 16, end: 16, bottom: Platform.OS === 'ios' ? 24 : 16, height: 68, paddingTop: 8, paddingBottom: 8, borderRadius: 34, backgroundColor: th.surfaceSolid, borderTopWidth: 0, borderWidth: 1, borderColor: th.border, shadowColor: '#3a4882', shadowOpacity: 0.22, shadowRadius: 22, shadowOffset: { width: 0, height: 10 }, elevation: 10 },
      tabBarItemStyle: { borderRadius: 28 },
    }}>
      {tabs.map((d) => (
        <Tabs.Screen key={d.name} name={d.name} options={{
          title: t(d.title),
          tabBarBadge: d.badge ? d.badge : undefined,
          tabBarIcon: ({ focused }) => (
            <View style={{ width: 52, height: 30, borderRadius: 15, alignItems: 'center', justifyContent: 'center', backgroundColor: focused ? th.primary : 'transparent' }}>
              <Icon as={d.icon} size={22} color={focused ? th.onPrimary : th.muted} />
            </View>
          ),
        }} />
      ))}
      {hidden.map((n) => <Tabs.Screen key={n} name={n} options={{ href: null, tabBarStyle: { display: 'none' } }} />)}
    </Tabs>
    </DrawerProvider>
  );
}

export { AppText };

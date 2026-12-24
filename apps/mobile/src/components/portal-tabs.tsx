import type { LucideIcon } from 'lucide-react-native';
import { Tabs } from 'expo-router';
import { Platform, View } from 'react-native';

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
    <Tabs screenOptions={{
      headerShown: false,
      tabBarActiveTintColor: th.text,
      tabBarInactiveTintColor: th.muted,
      tabBarLabelStyle: { fontFamily: FontFamily[lang][700], fontSize: 12 },
      tabBarStyle: { backgroundColor: th.surfaceSolid, borderTopColor: th.border, height: Platform.OS === 'ios' ? 88 : 72, paddingTop: 8 },
    }}>
      {tabs.map((d) => (
        <Tabs.Screen key={d.name} name={d.name} options={{
          title: t(d.title),
          tabBarBadge: d.badge ? d.badge : undefined,
          tabBarIcon: ({ focused }) => (
            <View style={{ width: 52, height: 30, borderRadius: 15, alignItems: 'center', justifyContent: 'center', backgroundColor: focused ? th.accent : 'transparent' }}>
              <Icon as={d.icon} size={22} color={focused ? th.onAccent : th.muted} />
            </View>
          ),
        }} />
      ))}
      {hidden.map((n) => <Tabs.Screen key={n} name={n} options={{ href: null }} />)}
    </Tabs>
  );
}

export { AppText };

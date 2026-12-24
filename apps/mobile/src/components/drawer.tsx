import { useRouter } from 'expo-router';
import { Bell, Globe, LogOut, Menu, X, type LucideIcon } from 'lucide-react-native';
import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import { AppState, Modal, Pressable, StyleSheet, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import { AppText, Icon } from '@/components/ui';
import { Radius, Spacing } from '@/constants/theme';
import { useAuth } from '@/features/auth/auth-context';
import { useTheme } from '@/hooks/use-theme';
import type { StringKey } from '@/i18n';
import { useI18n } from '@/i18n/provider';
import { api } from '@/lib/api';

export interface NavItem { name: string; title: StringKey; icon: LucideIcon }
interface Drawer { open: () => void; unread: number; alertsHref: string | null }
const Ctx = createContext<Drawer | null>(null);
/** Null outside a portal (the sign-in screen has no drawer). */
export const useDrawer = () => useContext(Ctx);

const hrefOf = (portal: string, name: string) => (name === 'index' ? `/(${portal})` : `/(${portal})/${name}`);

/** The labelled menu from the web app's phone layout: user card, every section of the portal, language, sign out. Slides in from the start edge (right in Urdu). */
export function DrawerProvider({ items, children }: { items: NavItem[]; children: ReactNode }) {
  const th = useTheme();
  const { t, lang, setLang, rtl } = useI18n();
  const { session, logout } = useAuth();
  const router = useRouter();
  const [shown, setShown] = useState(false);
  const [unread, setUnread] = useState(0);

  const loadUnread = useCallback(() => { api<{ unread: number }>('/v1/notifications').then((r) => setUnread(r.unread)).catch(() => {}); }, []);
  useEffect(() => {
    loadUnread();
    const s = AppState.addEventListener('change', (st) => { if (st === 'active') loadUnread(); });
    const id = setInterval(loadUnread, 60_000);
    return () => { s.remove(); clearInterval(id); };
  }, [loadUnread]);

  const alerts = items.find((i) => i.name === 'alerts');
  const value = useMemo<Drawer>(() => ({ open: () => setShown(true), unread, alertsHref: alerts && session ? hrefOf(session.portal, 'alerts') : null }), [unread, alerts, session]);
  if (!session) return <>{children}</>;
  const go = (name: string) => { setShown(false); router.navigate(hrefOf(session.portal, name) as never); };
  const initials = session.user.name.split(/\s+/).map((w) => w[0]).slice(0, 2).join('').toUpperCase();

  return (
    <Ctx.Provider value={value}>
      {children}
      <Modal visible={shown} transparent animationType="fade" onRequestClose={() => setShown(false)} statusBarTranslucent>
        <View style={[s.root, { flexDirection: rtl ? 'row-reverse' : 'row' }]}>
          <SafeAreaView style={[s.panel, { backgroundColor: th.bg, borderColor: th.border }]}>
            <View style={s.head}>
              <View style={[s.logo, { backgroundColor: th.primary }]}><AppText weight={800} size={20} color={th.accent}>E</AppText></View>
              <AppText weight={800} size={22} style={{ flex: 1 }}>{t('appName')}</AppText>
              <Pressable accessibilityRole="button" accessibilityLabel={t('nav.close')} onPress={() => setShown(false)} style={s.round}><Icon as={X} size={22} /></Pressable>
            </View>

            <View style={[s.user, { backgroundColor: th.surfaceSolid, borderColor: th.border }]}>
              <View style={[s.avatar, { backgroundColor: th.accent }]}><AppText weight={800} color={th.onAccent}>{initials}</AppText></View>
              <View style={{ flex: 1 }}>
                <AppText weight={800} numberOfLines={1}>{session.user.name}</AppText>
                <AppText size={13} color={th.muted} numberOfLines={1}>{t(`role.${session.role}` as StringKey)} · {session.orgName}</AppText>
              </View>
            </View>

            <View style={{ gap: 4 }}>
              {items.map((i) => (
                <Pressable key={i.name} accessibilityRole="button" onPress={() => go(i.name)} style={({ pressed }) => [s.item, { backgroundColor: pressed ? th.primarySoft : 'transparent' }]}>
                  <View style={[s.itemIcon, { backgroundColor: th.surfaceSolid, borderColor: th.border }]}><Icon as={i.icon} size={20} /></View>
                  <AppText weight={700} style={{ flex: 1 }}>{t(i.title)}</AppText>
                  {i.name === 'alerts' && unread > 0 ? <View style={[s.count, { backgroundColor: th.accent }]}><AppText weight={800} size={12} color={th.onAccent}>{unread}</AppText></View> : null}
                </Pressable>
              ))}
            </View>

            <View style={{ flex: 1 }} />
            <Pressable accessibilityRole="button" onPress={() => setLang(lang === 'en' ? 'ur' : 'en')} style={s.item}>
              <View style={[s.itemIcon, { backgroundColor: th.surfaceSolid, borderColor: th.border }]}><Icon as={Globe} size={20} /></View>
              <AppText weight={700} style={{ flex: 1 }}>{t('language')}</AppText>
              <AppText weight={700} color={th.muted}>{lang === 'en' ? t('urdu') : t('english')}</AppText>
            </Pressable>
            <Pressable accessibilityRole="button" onPress={() => { setShown(false); void logout(); }} style={s.item}>
              <View style={[s.itemIcon, { backgroundColor: th.dangerSoft, borderColor: th.border }]}><Icon as={LogOut} size={20} color={th.dangerInk} /></View>
              <AppText weight={700} color={th.dangerInk}>{t('me.signOut')}</AppText>
            </Pressable>
            <AppText size={12} color={th.muted} style={{ textAlign: 'center', paddingVertical: Spacing.three }}>{t('nav.version')}</AppText>
          </SafeAreaView>
          <Pressable accessibilityRole="button" accessibilityLabel={t('nav.close')} style={[s.scrim]} onPress={() => setShown(false)} />
        </View>
      </Modal>
    </Ctx.Provider>
  );
}

/** Menu button, notification bell with an unread dot, and the user's initials: the web top bar, shrunk to a phone. */
export function TopBarButtons() {
  const th = useTheme();
  const { t } = useI18n();
  const router = useRouter();
  const d = useDrawer();
  const { session } = useAuth();
  if (!d || !session) return null;
  const initials = session.user.name.split(/\s+/).map((w) => w[0]).slice(0, 2).join('').toUpperCase();
  return (
    <View style={{ flexDirection: 'row', alignItems: 'center', gap: Spacing.two }}>
      {d.alertsHref ? (
        <Pressable accessibilityRole="button" accessibilityLabel={t('nav.alerts')} onPress={() => router.navigate(d.alertsHref as never)} style={[s.round, { backgroundColor: th.surfaceSolid, borderColor: th.border }]}>
          <Icon as={Bell} size={20} />
          {d.unread > 0 ? <View style={[s.dot, { backgroundColor: th.coral, borderColor: th.surfaceSolid }]} /> : null}
        </Pressable>
      ) : null}
      <Pressable accessibilityRole="button" accessibilityLabel={t('nav.menu')} onPress={d.open} style={[s.avatarBtn, { backgroundColor: th.accent }]}><AppText weight={800} size={14} color={th.onAccent}>{initials}</AppText></Pressable>
    </View>
  );
}

export function MenuButton() {
  const th = useTheme();
  const { t } = useI18n();
  const d = useDrawer();
  if (!d) return null;
  return <Pressable accessibilityRole="button" accessibilityLabel={t('nav.menu')} onPress={d.open} style={[s.round, { backgroundColor: th.surfaceSolid, borderColor: th.border }]}><Icon as={Menu} size={22} /></Pressable>;
}

const s = StyleSheet.create({
  root: { flex: 1 },
  scrim: { flex: 1, backgroundColor: 'rgba(14,17,24,0.45)' },
  panel: { width: '82%', maxWidth: 340, paddingHorizontal: Spacing.four, gap: Spacing.three, borderEndWidth: 1 },
  head: { flexDirection: 'row', alignItems: 'center', gap: Spacing.three, paddingTop: Spacing.two },
  logo: { width: 40, height: 40, borderRadius: 14, alignItems: 'center', justifyContent: 'center' },
  round: { width: 44, height: 44, borderRadius: 22, alignItems: 'center', justifyContent: 'center', borderWidth: 1, borderColor: 'transparent' },
  user: { flexDirection: 'row', alignItems: 'center', gap: Spacing.three, padding: Spacing.three, borderRadius: Radius.card, borderWidth: 1 },
  avatar: { width: 44, height: 44, borderRadius: 22, alignItems: 'center', justifyContent: 'center' },
  avatarBtn: { width: 44, height: 44, borderRadius: 22, alignItems: 'center', justifyContent: 'center' },
  item: { flexDirection: 'row', alignItems: 'center', gap: Spacing.three, minHeight: 56, paddingHorizontal: Spacing.two, borderRadius: Radius.field },
  itemIcon: { width: 40, height: 40, borderRadius: 14, alignItems: 'center', justifyContent: 'center', borderWidth: 1 },
  count: { minWidth: 24, height: 24, borderRadius: 12, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 6 },
  dot: { position: 'absolute', top: 8, end: 9, width: 11, height: 11, borderRadius: 6, borderWidth: 2 },
});

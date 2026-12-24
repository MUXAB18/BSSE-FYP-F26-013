import { Building2, Globe, LogOut, ShieldCheck, UserRound } from 'lucide-react-native';
import type { ReactNode } from 'react';
import { Alert, Pressable, View } from 'react-native';

import { Screen } from '@/components/screen';
import { AppText, Button, Card, Icon } from '@/components/ui';
import { Radius, Spacing } from '@/constants/theme';
import { useAuth } from '@/features/auth/auth-context';
import { useTheme } from '@/hooks/use-theme';
import type { StringKey } from '@/i18n';
import { useI18n } from '@/i18n/provider';

function Row({ icon, label, value }: { icon: typeof UserRound; label: string; value: string }) {
  const th = useTheme();
  return (
    <View style={{ flexDirection: 'row', alignItems: 'center', gap: Spacing.three }}>
      <View style={{ width: 40, height: 40, borderRadius: 20, backgroundColor: th.primarySoft, alignItems: 'center', justifyContent: 'center' }}><Icon as={icon} size={20} /></View>
      <View style={{ flex: 1 }}>
        <AppText size={13} weight={600} color={th.muted}>{label}</AppText>
        <AppText weight={700}>{value}</AppText>
      </View>
    </View>
  );
}

/** Shared by all three portals: who I am, language, sign out. `unsynced` is the vendor app's queued-update count. */
export function MeScreen({ unsynced = 0, children }: { unsynced?: number; children?: ReactNode }) {
  const th = useTheme();
  const { t, lang, setLang } = useI18n();
  const { session, logout } = useAuth();
  if (!session) return null;

  const confirmOut = () => {
    const msg = unsynced > 0 ? `${t('me.signOutConfirm')}\n${t('me.unsyncedWarning')}` : t('me.signOutConfirm');
    Alert.alert(t('me.signOut'), msg, [{ text: t('cancel'), style: 'cancel' }, { text: t('me.signOut'), style: 'destructive', onPress: () => { void logout(); } }]);
  };
  return (
    <Screen title={t('me.title')}>
      <Card solid style={{ gap: Spacing.four }}>
        <Row icon={UserRound} label={session.user.email ?? ''} value={session.user.name} />
        <Row icon={Building2} label={t('me.company')} value={session.orgName} />
        <Row icon={ShieldCheck} label={t('me.role')} value={t(`role.${session.role}` as StringKey)} />
      </Card>
      <Card solid style={{ gap: Spacing.three }}>
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: Spacing.two }}>
          <Icon as={Globe} size={20} /><AppText weight={700}>{t('language')}</AppText>
        </View>
        <View style={{ flexDirection: 'row', gap: Spacing.two, backgroundColor: th.sunken, borderRadius: Radius.pill, padding: 4 }}>
          {(['en', 'ur'] as const).map((l) => (
            <Pressable key={l} accessibilityRole="button" accessibilityState={{ selected: lang === l }} onPress={() => setLang(l)}
              style={{ flex: 1, minHeight: 48, borderRadius: Radius.pill, alignItems: 'center', justifyContent: 'center', backgroundColor: lang === l ? th.primary : 'transparent' }}>
              <AppText weight={700} color={lang === l ? th.onPrimary : th.text}>{l === 'en' ? t('english') : t('urdu')}</AppText>
            </Pressable>
          ))}
        </View>
      </Card>
      {children}
      <Button tone="soft" icon={LogOut} label={t('me.signOut')} onPress={confirmOut} />
    </Screen>
  );
}

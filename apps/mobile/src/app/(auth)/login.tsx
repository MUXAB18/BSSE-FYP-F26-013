import { Eye, EyeOff, Languages, LogIn } from 'lucide-react-native';
import { useState } from 'react';
import { KeyboardAvoidingView, Platform, Pressable, ScrollView, StyleSheet, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import { PORTAL_META } from '@/components/portal';
import { Glow } from '@/components/screen';
import { AppText, Button, Card, Field, Icon } from '@/components/ui';
import { Radius, Spacing } from '@/constants/theme';
import { useAuth, type LoginError } from '@/features/auth/auth-context';
import { useTheme } from '@/hooks/use-theme';
import { useI18n } from '@/i18n/provider';
import { PORTALS, type Portal } from '@/lib/roles';

const ERR = { badCredentials: 'login.badCredentials', network: 'login.network', tooMany: 'login.tooMany', noAccess: 'login.noAccess', generic: 'error.generic' } as const;

export default function Login() {
  const th = useTheme();
  const { t, lang, setLang } = useI18n();
  const { login } = useAuth();
  const [portal, setPortal] = useState<Portal>('vendor');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [show, setShow] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<LoginError | null>(null);

  const submit = async () => {
    setBusy(true); setError(null);
    const e = await login(portal, email, password);
    setBusy(false);
    if (e) setError(e);
  };
  const meta = PORTAL_META[portal];

  return (
    <View style={[s.root, { backgroundColor: th.bg }]}>
      <Glow />
      <SafeAreaView style={{ flex: 1 }}>
        <KeyboardAvoidingView style={{ flex: 1 }} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
          <ScrollView contentContainerStyle={s.content} keyboardShouldPersistTaps="handled" showsVerticalScrollIndicator={false}>
            <View style={s.top}>
              <View style={s.brand}>
                <View style={[s.logo, { backgroundColor: th.primary }]}><AppText weight={800} size={22} color={th.accent}>E</AppText></View>
                <AppText weight={800} size={24}>{t('appName')}</AppText>
              </View>
              <Pressable accessibilityRole="button" accessibilityLabel={t('language')} onPress={() => setLang(lang === 'en' ? 'ur' : 'en')} style={[s.lang, { backgroundColor: th.surfaceSolid, borderColor: th.border }]}>
                <Icon as={Languages} size={18} />
                <AppText weight={700} size={14}>{lang === 'en' ? t('urdu') : t('english')}</AppText>
              </Pressable>
            </View>

            <View style={{ gap: Spacing.two }}>
              <AppText weight={800} size={34}>{t('login.title')}</AppText>
              <AppText color={th.muted}>{t('login.subtitle')}</AppText>
            </View>

            <View style={{ gap: Spacing.three }}>
              <AppText weight={600} size={14} color={th.muted}>{t('portal.signInAs')}</AppText>
              <View style={s.portals}>
                {PORTALS.map((p) => {
                  const m = PORTAL_META[p];
                  const on = p === portal;
                  return (
                    <Pressable key={p} accessibilityRole="button" accessibilityState={{ selected: on }} accessibilityLabel={t(m.label)} onPress={() => { setPortal(p); setError(null); }}
                      style={[s.portal, { backgroundColor: on ? th.primary : th.surfaceSolid, borderColor: on ? th.primary : th.border }]}>
                      <View style={[s.portalIcon, { backgroundColor: on ? th.accent : th[m.tint] }]}><Icon as={m.icon} size={22} color={th.onAccent} /></View>
                      <AppText weight={700} size={15} color={on ? th.onPrimary : th.text}>{t(m.label)}</AppText>
                    </Pressable>
                  );
                })}
              </View>
              <AppText size={14} color={th.muted}>{t(meta.blurb)}</AppText>
            </View>

            <Card solid style={{ gap: Spacing.four }}>
              <Field label={t('login.email')} value={email} onChangeText={setEmail} autoCapitalize="none" autoCorrect={false} keyboardType="email-address" textContentType="username" autoComplete="email" />
              <View>
                <Field label={t('login.password')} value={password} onChangeText={setPassword} secureTextEntry={!show} autoCapitalize="none" textContentType="password" autoComplete="password" onSubmitEditing={submit} />
                <Pressable accessibilityRole="button" accessibilityLabel={show ? 'Hide' : 'Show'} onPress={() => setShow(!show)} style={s.eye}><Icon as={show ? EyeOff : Eye} size={20} color={th.muted} /></Pressable>
              </View>
              {error ? <AppText weight={600} size={14} color={th.dangerInk} accessibilityLiveRegion="polite">{t(ERR[error])}</AppText> : null}
              <Button big label={t('login.submit')} icon={LogIn} onPress={submit} loading={busy} disabled={!email || !password} />
            </Card>
          </ScrollView>
        </KeyboardAvoidingView>
      </SafeAreaView>
    </View>
  );
}

const s = StyleSheet.create({
  root: { flex: 1 },
  content: { padding: Spacing.five, gap: Spacing.five, paddingBottom: Spacing.seven },
  top: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  brand: { flexDirection: 'row', alignItems: 'center', gap: Spacing.three },
  logo: { width: 40, height: 40, borderRadius: 14, alignItems: 'center', justifyContent: 'center' },
  lang: { flexDirection: 'row', alignItems: 'center', gap: 6, borderWidth: 1, borderRadius: Radius.pill, paddingHorizontal: 14, paddingVertical: 10, minHeight: 44 },
  portals: { flexDirection: 'row', gap: Spacing.three },
  portal: { flex: 1, alignItems: 'center', gap: Spacing.two, paddingVertical: Spacing.four, borderRadius: Radius.card, borderWidth: 1 },
  portalIcon: { width: 44, height: 44, borderRadius: 22, alignItems: 'center', justifyContent: 'center' },
  eye: { position: 'absolute', end: 14, bottom: 0, height: 56, width: 36, alignItems: 'center', justifyContent: 'center' },
});

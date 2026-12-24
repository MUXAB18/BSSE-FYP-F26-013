import type { LucideIcon } from 'lucide-react-native';
import type { ReactNode } from 'react';
import { ActivityIndicator, Pressable, StyleSheet, Text, TextInput, View, type StyleProp, type TextInputProps, type TextProps, type TextStyle, type ViewStyle } from 'react-native';

import { FontFamily, Radius, Spacing, Tap, type Weight } from '@/constants/theme';
import { useTheme } from '@/hooks/use-theme';
import { useI18n } from '@/i18n/provider';

/** Text in the web font (Urbanist) or, for Urdu, Noto Naskh Arabic. Always use this instead of <Text>. */
export function AppText({ weight = 500, size = 16, color, style, ...rest }: TextProps & { weight?: Weight; size?: number; color?: string }) {
  const th = useTheme();
  const { lang } = useI18n();
  const urdu = lang === 'ur';
  return <Text {...rest} style={[{ fontFamily: FontFamily[lang][weight], fontSize: size, lineHeight: Math.round(size * (urdu ? 1.7 : 1.35)), color: color ?? th.text }, style]} />;
}

export function Icon({ as: I, size = 22, color, strokeWidth = 1.75 }: { as: LucideIcon; size?: number; color?: string; strokeWidth?: number }) {
  const th = useTheme();
  return <I size={size} color={color ?? th.text} strokeWidth={strokeWidth} />;
}

export function Card({ children, style, solid }: { children: ReactNode; style?: StyleProp<ViewStyle>; solid?: boolean }) {
  const th = useTheme();
  return <View style={[s.card, { backgroundColor: solid ? th.surfaceSolid : th.surface, borderColor: th.border }, style]}>{children}</View>;
}

export function Button({ label, onPress, icon, tone = 'primary', loading, disabled, big }: { label: string; onPress: () => void; icon?: LucideIcon; tone?: 'primary' | 'accent' | 'soft' | 'danger'; loading?: boolean; disabled?: boolean; big?: boolean }) {
  const th = useTheme();
  const bg = tone === 'primary' ? th.primary : tone === 'accent' ? th.accent : tone === 'danger' ? th.danger : th.primarySoft;
  const fg = tone === 'primary' ? th.onPrimary : tone === 'accent' ? th.onAccent : tone === 'danger' ? '#ffffff' : th.text;
  return (
    <Pressable accessibilityRole="button" accessibilityLabel={label} disabled={disabled || loading} onPress={onPress}
      style={({ pressed }) => [s.btn, { backgroundColor: bg, minHeight: big ? Tap.primary : Tap.min, opacity: disabled ? 0.45 : pressed ? 0.85 : 1 }]}>
      {loading ? <ActivityIndicator color={fg} /> : (<>
        {icon ? <Icon as={icon} color={fg} size={big ? 26 : 22} /> : null}
        <AppText weight={700} size={big ? 19 : 17} color={fg}>{label}</AppText>
      </>)}
    </Pressable>
  );
}

export function Field({ label, style, ...rest }: TextInputProps & { label: string; style?: StyleProp<TextStyle> }) {
  const th = useTheme();
  const { lang, rtl } = useI18n();
  return (
    <View style={{ gap: Spacing.two }}>
      <AppText weight={600} size={14} color={th.muted}>{label}</AppText>
      <TextInput accessibilityLabel={label} placeholderTextColor={th.field} {...rest}
        style={[s.field, { backgroundColor: th.surfaceSolid, borderColor: th.border, color: th.text, fontFamily: FontFamily[lang][500], textAlign: rtl && rest.secureTextEntry !== true && rest.keyboardType !== 'email-address' ? 'right' : 'left' }, style]} />
    </View>
  );
}

export function Badge({ label, tone = 'info', icon }: { label: string; tone?: 'ok' | 'warn' | 'danger' | 'info' | 'neutral'; icon?: LucideIcon }) {
  const th = useTheme();
  const map = { ok: [th.okSoft, th.okInk], warn: [th.warnSoft, th.warnInk], danger: [th.dangerSoft, th.dangerInk], info: [th.infoSoft, th.infoInk], neutral: [th.primarySoft, th.text] } as const;
  const [bg, fg] = map[tone];
  return (
    <View style={[s.badge, { backgroundColor: bg }]}>
      {icon ? <Icon as={icon} size={14} color={fg} /> : null}
      <AppText weight={700} size={13} color={fg}>{label}</AppText>
    </View>
  );
}

export function EmptyState({ icon, text }: { icon: LucideIcon; text: string }) {
  const th = useTheme();
  return (
    <View style={s.empty}>
      <View style={[s.emptyIcon, { backgroundColor: th.primarySoft }]}><Icon as={icon} size={30} color={th.muted} /></View>
      <AppText color={th.muted} style={{ textAlign: 'center' }}>{text}</AppText>
    </View>
  );
}

const s = StyleSheet.create({
  card: { borderRadius: Radius.card, borderWidth: StyleSheet.hairlineWidth * 2, padding: Spacing.four, shadowColor: '#3a4882', shadowOpacity: 0.12, shadowRadius: 18, shadowOffset: { width: 0, height: 8 }, elevation: 2 },
  btn: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: Spacing.two, borderRadius: Radius.pill, paddingHorizontal: Spacing.five },
  field: { minHeight: Tap.min, borderRadius: Radius.field, borderWidth: 1, paddingHorizontal: Spacing.four, fontSize: 17 },
  badge: { flexDirection: 'row', alignItems: 'center', gap: 4, alignSelf: 'flex-start', borderRadius: Radius.pill, paddingHorizontal: 10, paddingVertical: 4 },
  empty: { alignItems: 'center', gap: Spacing.three, paddingVertical: Spacing.six, paddingHorizontal: Spacing.five },
  emptyIcon: { width: 72, height: 72, borderRadius: 36, alignItems: 'center', justifyContent: 'center' },
});

import type { ReactNode } from 'react';
import { RefreshControl, ScrollView, StyleSheet, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import { MenuButton, TopBarButtons } from '@/components/drawer';
import { AppText } from '@/components/ui';
import { Spacing } from '@/constants/theme';
import { useTheme } from '@/hooks/use-theme';

/** The pale canvas with the same soft colour glow as the web app, a title, and optional pull-to-refresh. */
export function Screen({ title, right, children, onRefresh, refreshing, scroll = true }: { title?: string; right?: ReactNode; children: ReactNode; onRefresh?: () => void; refreshing?: boolean; scroll?: boolean }) {
  const th = useTheme();
  const body = (
    <>
      <View style={s.bar}>
        <MenuButton />
        <View style={{ flex: 1 }} />
        <TopBarButtons />
      </View>
      {title ? (
        <View style={s.header}>
          <AppText weight={800} size={30} style={{ flex: 1 }}>{title}</AppText>
          {right}
        </View>
      ) : null}
      {children}
    </>
  );
  return (
    <View style={[s.root, { backgroundColor: th.bg }]}>
      <Glow />
      <SafeAreaView style={s.safe} edges={['top']}>
        {scroll ? (
          <ScrollView contentContainerStyle={s.content} showsVerticalScrollIndicator={false} keyboardShouldPersistTaps="handled"
            refreshControl={onRefresh ? <RefreshControl refreshing={!!refreshing} onRefresh={onRefresh} tintColor={th.muted} /> : undefined}>
            {body}
          </ScrollView>
        ) : <View style={s.content}>{body}</View>}
      </SafeAreaView>
    </View>
  );
}

export function Glow() {
  const th = useTheme();
  return (
    <View pointerEvents="none" style={StyleSheet.absoluteFill}>
      <View style={[s.blob, { top: -90, left: -60, width: 260, height: 260, backgroundColor: th.washA }]} />
      <View style={[s.blob, { top: 40, right: -90, width: 240, height: 240, backgroundColor: th.washB }]} />
      <View style={[s.blob, { top: 260, left: -40, width: 220, height: 220, backgroundColor: th.washC }]} />
    </View>
  );
}

const s = StyleSheet.create({
  root: { flex: 1 },
  safe: { flex: 1 },
  content: { padding: Spacing.four, gap: Spacing.four, paddingBottom: 120 },
  bar: { flexDirection: 'row', alignItems: 'center', gap: Spacing.three },
  header: { flexDirection: 'row', alignItems: 'center', gap: Spacing.three, paddingTop: Spacing.two },
  blob: { position: 'absolute', borderRadius: 999, opacity: 0.55 },
});

import { Colors, type Palette } from '@/constants/theme';
import { useColorScheme } from '@/hooks/use-color-scheme';

export function useTheme(): Palette & { dark: boolean } {
  const dark = useColorScheme() === 'dark';
  return { ...Colors[dark ? 'dark' : 'light'], dark };
}

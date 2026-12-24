import Constants from 'expo-constants';

/**
 * Where the API lives. EXPO_PUBLIC_API_URL is public (it is bundled into the app), so it holds an address only, never a secret.
 * In development the phone reaches the laptop through the same host Expo Go loaded the bundle from, on the API port.
 */
export function defaultApiUrl(): string {
  const fromEnv = process.env.EXPO_PUBLIC_API_URL;
  if (fromEnv) return fromEnv.replace(/\/+$/, '');
  const host = Constants.expoConfig?.hostUri?.split(':')[0];
  return `http://${host ?? 'localhost'}:4000`;
}

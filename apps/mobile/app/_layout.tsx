import { Stack } from 'expo-router';
import { SafeAreaProvider } from 'react-native-safe-area-context';

import { RafiLaunch } from '../src/features/rafi/RafiLaunch';

export default function RootLayout() {
  return (
    <SafeAreaProvider>
      <RafiLaunch>
        <Stack screenOptions={{ headerShown: false }} />
      </RafiLaunch>
    </SafeAreaProvider>
  );
}

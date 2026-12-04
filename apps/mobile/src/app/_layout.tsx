import { Ionicons } from '@expo/vector-icons';
import { useFonts } from 'expo-font';
import { Stack } from 'expo-router';
import { StatusBar } from 'expo-status-bar';
import { AppUpdateProvider } from '../components/AppUpdateProvider';
import { HermesNotificationProvider } from '../components/HermesNotificationProvider';
import { GatewayProvider } from '../lib/hermes/context';
import { LanguageProvider, useI18n } from '../lib/i18n';
import { theme } from '../theme';

function RootStack() {
  const { tx } = useI18n();
  return (
    <Stack
      screenOptions={{
        headerStyle: { backgroundColor: theme.bg },
        headerTintColor: theme.text,
        contentStyle: { backgroundColor: theme.bg },
        headerShadowVisible: false,
        headerTitleStyle: { color: theme.text, fontWeight: '600', fontSize: 16 },
      }}
    >
      <Stack.Screen name="index" options={{ headerShown: false }} />
      <Stack.Screen name="workspace" options={{ headerShown: false }} />
      <Stack.Screen name="hosts" options={{ title: tx('Komputer', 'Computers') }} />
      <Stack.Screen name="gateway/[id]" options={{ title: tx('Sesi', 'Sessions') }} />
      <Stack.Screen name="project/[gatewayId]/[projectId]" options={{ title: tx('Proyek', 'Projects') }} />
      <Stack.Screen name="session/[gatewayId]/[sessionId]" options={{ title: 'Chat' }} />
      <Stack.Screen name="pair" options={{ title: 'Pairing' }} />
      <Stack.Screen name="scan" options={{ title: tx('Pindai QR Host', 'Scan Host QR') }} />
    </Stack>
  );
}

export default function RootLayout() {
  useFonts(Ionicons.font);
  return (
    <LanguageProvider>
      <GatewayProvider>
        <HermesNotificationProvider>
          <AppUpdateProvider>
            <StatusBar style="light" />
            <RootStack />
          </AppUpdateProvider>
        </HermesNotificationProvider>
      </GatewayProvider>
    </LanguageProvider>
  );
}

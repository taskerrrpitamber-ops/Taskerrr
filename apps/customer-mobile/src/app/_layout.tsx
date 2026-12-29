import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { colors, RealtimeProvider, SessionProvider } from '@taskerrr/mobile-shared';
import { Stack } from 'expo-router';
import { StatusBar } from 'expo-status-bar';

// Phone on the same Wi-Fi: set EXPO_PUBLIC_API_URL to http://<your-computer-LAN-IP>:4000
const API_URL = process.env.EXPO_PUBLIC_API_URL ?? 'http://localhost:4000';
const queryClient = new QueryClient();

export default function RootLayout() {
  return (
    <QueryClientProvider client={queryClient}>
      <SessionProvider baseUrl={API_URL} app="CUSTOMER">
        <RealtimeProvider baseUrl={API_URL}>
          <Stack
            screenOptions={{ headerShown: false, contentStyle: { backgroundColor: colors.bg } }}
          />
          <StatusBar style="dark" />
        </RealtimeProvider>
      </SessionProvider>
    </QueryClientProvider>
  );
}

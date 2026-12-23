import { createApiClient } from '@taskerrr/api-client';
import { StatusBar } from 'expo-status-bar';
import { useEffect, useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';

// Phone on the same Wi-Fi: set EXPO_PUBLIC_API_URL to http://<your-computer-LAN-IP>:4000
const api = createApiClient({
  baseUrl: process.env.EXPO_PUBLIC_API_URL ?? 'http://localhost:4000',
});

export default function App() {
  const [status, setStatus] = useState('Checking API…');

  // Runs once on mount (empty deps), so it cannot loop (loop rules B7).
  useEffect(() => {
    let active = true;
    api
      .health()
      .then(() => active && setStatus('API OK'))
      .catch((error: unknown) => active && setStatus(`API unreachable: ${String(error)}`));
    return () => {
      active = false;
    };
  }, []);

  return (
    <View style={styles.container}>
      <Text style={styles.title}>Taskerrr Driver</Text>
      <Text>{status}</Text>
      <StatusBar style="auto" />
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: '#fff',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
  },
  title: { fontSize: 24, fontWeight: '700' },
});

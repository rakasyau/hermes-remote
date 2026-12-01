import { router } from 'expo-router';
import { useEffect } from 'react';
import { ActivityIndicator, StyleSheet, View } from 'react-native';
import { useGateways } from '../lib/hermes/context';
import { theme } from '../theme';
import HostsScreen from './hosts';

export default function Index() {
  const { gateways, ready } = useGateways();

  useEffect(() => {
    if (ready && gateways.length > 0) router.replace('/workspace');
  }, [ready, gateways.length]);

  if (!ready || gateways.length > 0) {
    return <View style={styles.center}><ActivityIndicator color={theme.accent} /></View>;
  }
  return <HostsScreen />;
}

const styles = StyleSheet.create({
  center: { flex: 1, backgroundColor: theme.bg, alignItems: 'center', justifyContent: 'center' },
});

import { router, Stack, useLocalSearchParams } from 'expo-router';
import { useCallback } from 'react';
import { StyleSheet, useWindowDimensions, View } from 'react-native';
import { ProjectWorkspace } from '../../components/ProjectWorkspace';
import { useGateways } from '../../lib/hermes/context';
import { useI18n } from '../../lib/i18n';
import { theme } from '../../theme';

/**
 * Host workspace: real Hermes projects from the gateway, their sessions grouped
 * by project, and project-scoped new sessions. Phone shows one pane; tablets
 * (>= 820pt) show the project list beside the selected project's sessions.
 */
export default function GatewayWorkspaceScreen() {
  const { tx } = useI18n();
  const { id } = useLocalSearchParams<{ id: string }>();
  const { connect, getConnection, gateways } = useGateways();
  const { width } = useWindowDimensions();
  const gateway = gateways.find((entry) => entry.id === id);
  const wide = width >= 820;

  const rpc = useCallback(async () => {
    if (!id) throw new Error(tx('Host tidak dipilih.', 'No host selected.'));
    return getConnection(id) ?? await connect(id);
  }, [id, connect, getConnection, tx]);

  const openSession = useCallback((sessionId: string) => {
    router.push(`/session/${id}/${encodeURIComponent(sessionId)}`);
  }, [id]);

  return (
    <View style={styles.screen}>
      <Stack.Screen options={{ title: gateway?.name || tx('Proyek', 'Projects') }} />
      <ProjectWorkspace gateway={gateway} rpc={rpc} wide={wide} onOpenSession={openSession} />
    </View>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: theme.bg },
});

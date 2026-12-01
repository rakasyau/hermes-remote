import { Ionicons } from '@expo/vector-icons';
import { useCallback, useEffect, useState } from 'react';
import {
  ActivityIndicator, FlatList, Modal, Pressable, StyleSheet, Text, TextInput, View,
} from 'react-native';
import { SafeAreaView, useSafeAreaInsets } from 'react-native-safe-area-context';
import { listHostDirs, mkdirHostFolder, type HostEntry } from '../lib/hermes/hostFiles';
import type { GatewayConfig } from '../lib/hermes/types';
import { useI18n } from '../lib/i18n';
import { KeyboardShiftView } from '../lib/useKeyboardInset';
import { theme } from '../theme';

export function HostFolderPicker({
  visible, gateway, onClose, onSelect, title,
}: {
  visible: boolean;
  gateway?: GatewayConfig;
  onClose: () => void;
  onSelect: (path: string) => void;
  title?: string;
}) {
  const { tx } = useI18n();
  const insets = useSafeAreaInsets();
  const [current, setCurrent] = useState('');
  const [parent, setParent] = useState<string | null>(null);
  const [roots, setRoots] = useState<string[]>([]);
  const [entries, setEntries] = useState<HostEntry[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [creating, setCreating] = useState(false);
  const [newFolder, setNewFolder] = useState('');
  const [showCreate, setShowCreate] = useState(false);

  const load = useCallback(async (target?: string) => {
    if (!gateway) return;
    setLoading(true);
    setError('');
    try {
      const listing = await listHostDirs(gateway, target);
      setCurrent(listing.path);
      setParent(listing.parent);
      setRoots(listing.roots);
      setEntries(listing.entries);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setLoading(false);
    }
  }, [gateway]);

  useEffect(() => {
    if (!visible) return;
    const timer = setTimeout(() => { load(undefined).catch(() => {}); }, 0);
    return () => clearTimeout(timer);
  }, [visible, load]);

  const create = async () => {
    if (!gateway || !current || !newFolder.trim()) return;
    setCreating(true);
    setError('');
    try {
      const created = await mkdirHostFolder(gateway, current, newFolder.trim());
      setNewFolder('');
      setShowCreate(false);
      await load(created);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setCreating(false);
    }
  };

  return (
    <Modal visible={visible} animationType="slide" presentationStyle="pageSheet" onRequestClose={onClose}>
      <SafeAreaView style={styles.root} edges={['top', 'bottom', 'left', 'right']}>
        <KeyboardShiftView>
          <View style={[styles.sheet, { paddingBottom: Math.max(10, insets.bottom) }]}>
            <View style={styles.header}>
              <Pressable onPress={onClose} accessibilityLabel={tx('Tutup pemilih folder', 'Close folder picker')}>
                <Ionicons name="close" size={22} color={theme.muted} />
              </Pressable>
              <Text style={styles.title}>{title || tx('Pilih folder proyek', 'Choose project folder')}</Text>
              <Pressable onPress={() => setShowCreate((v) => !v)} accessibilityLabel={tx('Buat folder baru', 'Create new folder')}>
                <Ionicons name="folder-open-outline" size={21} color={theme.muted} />
              </Pressable>
            </View>

            <View style={styles.pathBar}>
              <Pressable
                onPress={() => parent && load(parent)}
                disabled={!parent}
                style={[styles.up, !parent && { opacity: 0.35 }]}
                accessibilityLabel={tx('Folder induk', 'Parent folder')}
              >
                <Ionicons name="arrow-up" size={16} color={theme.muted} />
              </Pressable>
              <Text style={styles.path} numberOfLines={1}>{current || tx('Komputer ini', 'This computer')}</Text>
            </View>

            <View style={styles.roots}>
              {roots.map((root) => (
                <Pressable key={root} onPress={() => load(root)} style={styles.rootChip}>
                  <Text style={styles.rootText}>{root}</Text>
                </Pressable>
              ))}
            </View>

            {showCreate ? (
              <View style={styles.createRow}>
                <TextInput
                  value={newFolder}
                  onChangeText={setNewFolder}
                  placeholder={tx('Nama folder baru', 'New folder name')}
                  placeholderTextColor={theme.dim}
                  style={styles.createInput}
                  autoFocus
                />
                <Pressable onPress={create} disabled={creating || !newFolder.trim()} style={styles.createButton}>
                  {creating ? <ActivityIndicator color="#fff" size="small" /> : <Text style={styles.createText}>{tx('Buat', 'Create')}</Text>}
                </Pressable>
              </View>
            ) : null}

            {error ? <Text style={styles.error}>{error}</Text> : null}

            {loading ? <ActivityIndicator color={theme.accent} style={{ marginTop: 24, flex: 1 }} /> : (
              <FlatList
                data={entries}
                keyExtractor={(item) => item.path}
                keyboardShouldPersistTaps="handled"
                renderItem={({ item }) => (
                  <Pressable
                    onPress={() => load(item.path)}
                    style={({ pressed }) => [styles.row, pressed && { backgroundColor: theme.surfaceHover }]}
                  >
                    <Ionicons name="folder-outline" size={18} color={theme.muted} />
                    <Text style={styles.rowText} numberOfLines={1}>{item.name}</Text>
                    <Ionicons name="chevron-forward" size={15} color={theme.dim} />
                  </Pressable>
                )}
                ListEmptyComponent={<Text style={styles.empty}>{tx('Tidak ada subfolder.', 'No subfolders.')}</Text>}
              />
            )}

            <View style={styles.footer}>
              <Pressable
                onPress={() => { if (current) onSelect(current); }}
                disabled={!current}
                style={[styles.choose, !current && { opacity: 0.4 }]}
              >
                <Text style={styles.chooseText}>{tx('Pilih folder ini', 'Select this folder')}</Text>
              </Pressable>
            </View>
          </View>
        </KeyboardShiftView>
      </SafeAreaView>
    </Modal>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: theme.bg },
  sheet: { flex: 1, backgroundColor: theme.bg, paddingTop: 14, paddingHorizontal: 16 },
  header: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginBottom: 14 },
  title: { color: theme.text, fontSize: 17, fontWeight: '600' },
  pathBar: {
    flexDirection: 'row', alignItems: 'center', gap: 8,
    borderWidth: 1, borderColor: theme.border, borderRadius: 9,
    backgroundColor: theme.surface, paddingHorizontal: 8, paddingVertical: 7,
  },
  up: { width: 24, height: 24, alignItems: 'center', justifyContent: 'center' },
  path: { color: theme.text, fontSize: 12, flex: 1 },
  roots: { flexDirection: 'row', flexWrap: 'wrap', gap: 6, marginTop: 8 },
  rootChip: { borderWidth: 1, borderColor: theme.border, borderRadius: 6, paddingHorizontal: 8, paddingVertical: 4 },
  rootText: { color: theme.muted, fontSize: 11 },
  createRow: { flexDirection: 'row', gap: 8, marginTop: 10 },
  createInput: {
    flex: 1, borderWidth: 1, borderColor: theme.border, borderRadius: 8,
    backgroundColor: theme.surface, color: theme.text, paddingHorizontal: 10, paddingVertical: 8, fontSize: 13,
  },
  createButton: { backgroundColor: theme.accent, borderRadius: 8, paddingHorizontal: 14, justifyContent: 'center' },
  createText: { color: '#fff', fontSize: 12, fontWeight: '600' },
  error: { color: theme.danger, fontSize: 12, marginTop: 8 },
  row: {
    flexDirection: 'row', alignItems: 'center', gap: 9,
    paddingVertical: 11, paddingHorizontal: 4,
    borderBottomWidth: 1, borderBottomColor: theme.border,
  },
  rowText: { color: theme.text, fontSize: 13, flex: 1 },
  empty: { color: theme.dim, textAlign: 'center', marginTop: 24, fontSize: 12 },
  footer: { borderTopWidth: 1, borderTopColor: theme.border, paddingTop: 10 },
  choose: { backgroundColor: theme.accent, borderRadius: 9, paddingVertical: 12, alignItems: 'center' },
  chooseText: { color: '#fff', fontSize: 14, fontWeight: '600' },
});

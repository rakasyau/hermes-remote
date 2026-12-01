import { Ionicons } from '@expo/vector-icons';
import { useState } from 'react';
import {
  Modal, Pressable, ScrollView, StyleSheet, Text, TextInput, View,
} from 'react-native';
import { SafeAreaView, useSafeAreaInsets } from 'react-native-safe-area-context';
import { HostFolderPicker } from './HostFolderPicker';
import {
  addFolderToDraft, baseName, createProject, removeFolderFromDraft, type ProjectError, type RpcLike,
} from '../lib/hermes/projects';
import type { GatewayConfig } from '../lib/hermes/types';
import { useI18n } from '../lib/i18n';
import { KeyboardShiftView } from '../lib/useKeyboardInset';
import { theme } from '../theme';

/**
 * Create a Hermes project: name + at least one host folder (a project owns
 * sessions by folder, so the host refuses a folder-less project), chosen with
 * the bridge-backed HostFolderPicker.
 */
export function ProjectCreateSheet(props: {
  visible: boolean;
  gateway?: GatewayConfig;
  rpc: () => Promise<RpcLike>;
  onClose: () => void;
  onCreated: (projectId: string, path: string) => void;
  presetFolder?: string;
  presetName?: string;
}) {
  if (!props.visible) return null;
  return <ProjectForm key={`${props.presetFolder || ''}|${props.presetName || ''}`} {...props} />;
}

function ProjectForm({
  gateway, rpc, onClose, onCreated, presetFolder, presetName,
}: {
  gateway?: GatewayConfig;
  rpc: () => Promise<RpcLike>;
  onClose: () => void;
  onCreated: (projectId: string, path: string) => void;
  presetFolder?: string;
  presetName?: string;
}) {
  const { tx } = useI18n();
  const insets = useSafeAreaInsets();
  const initial = presetFolder
    ? addFolderToDraft({ name: presetName || '', folders: [] }, presetFolder)
    : { name: presetName || '', folders: [] as string[] };
  const [name, setName] = useState(initial.name);
  const [folders, setFolders] = useState<string[]>(initial.folders);
  const [description, setDescription] = useState('');
  const [pickerOpen, setPickerOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');

  const canSubmit = name.trim().length > 0 && folders.length > 0 && !saving;

  const submit = async () => {
    if (!canSubmit) return;
    setSaving(true);
    setError('');
    try {
      const connection = await rpc();
      const project = await createProject(connection, {
        name,
        folders,
        use: true,
        description: description.trim() || undefined,
        profile: gateway?.profile,
      });
      onCreated(project.id, project.primaryPath || folders[0]);
    } catch (e) {
      const failure = e as ProjectError;
      setError(failure?.message || tx('Gagal membuat proyek.', 'Failed to create project.'));
    } finally {
      setSaving(false);
    }
  };

  return (
    <>
      <Modal visible animationType="slide" presentationStyle="pageSheet" onRequestClose={onClose}>
        <SafeAreaView style={styles.sheet} edges={['top', 'bottom', 'left', 'right']}>
          <KeyboardShiftView>
            <View style={styles.header}>
              <Pressable onPress={onClose} accessibilityRole="button" accessibilityLabel={tx('Batal', 'Cancel')} hitSlop={8}>
                <Text style={styles.cancel}>{tx('Batal', 'Cancel')}</Text>
              </Pressable>
              <Text style={styles.title} accessibilityRole="header">{tx('Proyek baru', 'New project')}</Text>
              <Pressable
                onPress={submit}
                disabled={!canSubmit}
                accessibilityRole="button"
                accessibilityLabel={tx('Buat proyek', 'Create project')}
                accessibilityState={{ disabled: !canSubmit, busy: saving }}
                hitSlop={8}
              >
                <Text style={[styles.save, !canSubmit && styles.saveDisabled]}>
                  {saving ? tx('Membuat…', 'Creating…') : tx('Buat', 'Create')}
                </Text>
              </Pressable>
            </View>

            <ScrollView
              contentContainerStyle={[styles.body, { paddingBottom: Math.max(insets.bottom, 16) }]}
              keyboardShouldPersistTaps="handled"
            >
              <Text style={styles.label}>{tx('Nama proyek', 'Project name')}</Text>
              <TextInput
                value={name}
                onChangeText={setName}
                placeholder={tx('Mis. Aplikasi Web', 'e.g. Web App')}
                placeholderTextColor={theme.dim}
                style={styles.input}
                accessibilityLabel={tx('Nama proyek', 'Project name')}
                editable={!saving}
              />

              <View style={styles.labelRow}>
                <Text style={styles.label}>{tx('Folder proyek', 'Project folders')}</Text>
                <Pressable onPress={() => setPickerOpen(true)} accessibilityRole="button" accessibilityLabel={tx('Tambah folder dari komputer', 'Add folder from computer')}>
                  <Text style={styles.link}>{tx('+ Tambah folder', '+ Add folder')}</Text>
                </Pressable>
              </View>

              {folders.length === 0 ? (
                <Pressable
                  onPress={() => setPickerOpen(true)}
                  accessibilityRole="button"
                  accessibilityLabel={tx('Pilih folder di komputer', 'Choose folder on computer')}
                  style={styles.folderEmpty}
                >
                  <Ionicons name="folder-open-outline" size={18} color={theme.accent} />
                  <Text style={styles.folderEmptyText}>{tx('Pilih folder di komputer', 'Choose folder on computer')}</Text>
                </Pressable>
              ) : (
                <View style={styles.folderList}>
                  {folders.map((folder, index) => (
                    <View key={folder} style={styles.folderRow}>
                      <Ionicons name="folder-outline" size={16} color={theme.muted} />
                      <View style={{ flex: 1, minWidth: 0 }}>
                        <Text style={styles.folderName} numberOfLines={1}>{baseName(folder)}</Text>
                        <Text style={styles.folderPath} numberOfLines={1} ellipsizeMode="head">{folder}</Text>
                      </View>
                      {index === 0 ? <Text style={styles.primary}>{tx('utama', 'primary')}</Text> : null}
                      <Pressable
                        onPress={() => {
                          const next = removeFolderFromDraft({ name, folders }, folder);
                          setName(next.name);
                          setFolders(next.folders);
                        }}
                        accessibilityRole="button"
                        accessibilityLabel={tx(`Hapus folder ${folder}`, `Remove folder ${folder}`)}
                        hitSlop={8}
                      >
                        <Ionicons name="close" size={16} color={theme.dim} />
                      </Pressable>
                    </View>
                  ))}
                </View>
              )}

              <Text style={styles.label}>{tx('Deskripsi (opsional)', 'Description (optional)')}</Text>
              <TextInput
                value={description}
                onChangeText={setDescription}
                placeholder={tx('Tujuan proyek ini', 'Purpose of this project')}
                placeholderTextColor={theme.dim}
                style={[styles.input, styles.inputMultiline]}
                multiline
                accessibilityLabel={tx('Deskripsi proyek', 'Project description')}
                editable={!saving}
              />

              {error ? <Text style={styles.error} accessibilityRole="alert">{error}</Text> : null}
              <Text style={styles.hint}>
                {tx(
                  'Proyek mengelompokkan sesi per folder: sesi baru di folder ini otomatis masuk ke proyek.',
                  'Projects group sessions by folder: new sessions created in these folders automatically belong to the project.',
                )}
              </Text>
            </ScrollView>
          </KeyboardShiftView>
        </SafeAreaView>
      </Modal>

      <HostFolderPicker
        visible={pickerOpen}
        gateway={gateway}
        title={tx('Pilih folder proyek', 'Choose project folder')}
        onClose={() => setPickerOpen(false)}
        onSelect={(path) => {
          setPickerOpen(false);
          const next = addFolderToDraft({ name, folders }, path);
          setName(next.name);
          setFolders(next.folders);
        }}
      />
    </>
  );
}

const styles = StyleSheet.create({
  sheet: { flex: 1, backgroundColor: theme.bg },
  header: {
    flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between',
    paddingHorizontal: 16, paddingVertical: 14,
    borderBottomWidth: 1, borderBottomColor: theme.border,
  },
  title: { color: theme.text, fontSize: 16, fontWeight: '600' },
  cancel: { color: theme.muted, fontSize: 14 },
  save: { color: theme.accent, fontSize: 14, fontWeight: '700' },
  saveDisabled: { color: theme.dim },
  body: { padding: 16, gap: 8 },
  label: { color: theme.muted, fontSize: 12, fontWeight: '600', marginTop: 10 },
  labelRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginTop: 10 },
  link: { color: theme.accent, fontSize: 12, fontWeight: '600' },
  input: {
    borderWidth: 1, borderColor: theme.border, borderRadius: theme.radiusSmall,
    backgroundColor: theme.surface, color: theme.text,
    paddingHorizontal: 12, paddingVertical: 11, fontSize: 14,
  },
  inputMultiline: { minHeight: 78, textAlignVertical: 'top' },
  folderEmpty: {
    flexDirection: 'row', alignItems: 'center', gap: 10,
    borderWidth: 1, borderColor: theme.border, borderStyle: 'dashed', borderRadius: theme.radiusSmall,
    backgroundColor: theme.surface, paddingHorizontal: 12, paddingVertical: 14,
  },
  folderEmptyText: { color: theme.accent, fontSize: 13, fontWeight: '600' },
  folderList: {
    borderWidth: 1, borderColor: theme.border, borderRadius: theme.radiusSmall, backgroundColor: theme.surface,
  },
  folderRow: {
    flexDirection: 'row', alignItems: 'center', gap: 10, paddingHorizontal: 12, paddingVertical: 10,
    borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: theme.border,
  },
  folderName: { color: theme.text, fontSize: 13, fontWeight: '600' },
  folderPath: { color: theme.dim, fontSize: 10, marginTop: 2 },
  primary: { color: theme.muted, fontSize: 10, fontWeight: '700' },
  error: { color: theme.danger, fontSize: 12, marginTop: 8 },
  hint: { color: theme.dim, fontSize: 11, lineHeight: 16, marginTop: 6 },
});

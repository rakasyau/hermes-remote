import { Ionicons } from '@expo/vector-icons';
import { useState } from 'react';
import { ActivityIndicator, Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import type { PromptSubmission } from '../lib/hermes/prompts';
import type { ClarifyQuestionItem, PendingPrompt } from '../lib/hermes/types';
import { useI18n } from '../lib/i18nContext';
import { theme } from '../theme';
import { Button, Pill } from './ui';

export type PromptSheetCardProps = {
  prompt: PendingPrompt;
  submitting?: boolean;
  onSubmit: (submission: PromptSubmission, qid?: string) => Promise<void> | void;
};

function normalizedQuestions(prompt: PendingPrompt): ClarifyQuestionItem[] {
  if (prompt.questions && prompt.questions.length > 0) return prompt.questions;
  return [
    {
      qid: prompt.questionIds?.[0] ?? 'q1',
      question: prompt.description,
      choices: prompt.choices,
      multiSelect: prompt.multiSelect === true,
    },
  ];
}

function PromptSheetCardInner({ prompt, submitting = false, onSubmit }: PromptSheetCardProps) {
  const { tx } = useI18n();
  const questions = prompt.kind === 'clarify' ? normalizedQuestions(prompt) : [];
  const [step, setStep] = useState(0);
  const [draftAnswers, setDraftAnswers] = useState<Record<string, string>>(() => ({ ...(prompt.answers ?? {}) }));
  const [multiPicked, setMultiPicked] = useState<Record<string, string[]>>({});
  const [customInputs, setCustomInputs] = useState<Record<string, string>>({});
  const [pendingChoice, setPendingChoice] = useState<string | null>(null);
  const [singleSecretValue, setSingleSecretValue] = useState('');

  const titles: Record<PendingPrompt['kind'], string> = {
    clarify: tx('Pertanyaan dari Hermes', 'Question from Hermes'),
    approval: tx('Butuh persetujuan', 'Approval needed'),
    sudo: tx('Kata sandi sudo', 'Sudo password'),
    secret: tx('Input rahasia', 'Secret required'),
    vault_unlock: tx('Buka pengelola sandi', 'Unlock password manager'),
    vault_code: tx('Kode sekali pakai', 'One-time code'),
  };

  const toneColor = prompt.kind === 'clarify'
    ? theme.accent
    : prompt.kind === 'approval'
      ? theme.warn
      : theme.danger;

  const badgeTone = prompt.kind === 'clarify'
    ? 'accent'
    : prompt.kind === 'approval'
      ? 'warn'
      : 'danger';

  const approvalLabels: Record<string, string> = {
    once: tx('Izinkan sekali', 'Allow once'),
    session: tx('Sesi ini', 'This session'),
    always: tx('Selalu izinkan', 'Always allow'),
    deny: tx('Tolak', 'Deny'),
  };

  const renderClarify = () => {
    const safeIndex = Math.max(0, Math.min(step, questions.length - 1));
    const currentQ = questions[safeIndex];
    const choices = currentQ.choices ?? [];
    const multiSelect = currentQ.multiSelect === true;
    const isBatch = questions.length > 1;
    const typedCustom = customInputs[currentQ.qid] ?? '';
    const pickedMulti = multiPicked[currentQ.qid] ?? [];
    const currentDraft = draftAnswers[currentQ.qid] ?? prompt.answers?.[currentQ.qid] ?? '';

    const mergedBatchAnswers: Record<string, string | null> = {};
    for (const q of questions) {
      const mList = multiPicked[q.qid] ?? [];
      const custom = (customInputs[q.qid] ?? '').trim();
      const chosen = mList.length > 0
        ? [...mList, ...(custom ? [custom] : [])].join(', ')
        : (draftAnswers[q.qid] ?? prompt.answers?.[q.qid] ?? (custom || ''));
      if (chosen !== '') mergedBatchAnswers[q.qid] = chosen;
    }
    const answeredCount = Object.keys(mergedBatchAnswers).length;

    const advanceToNextUnanswered = (nextDrafts: Record<string, string>) => {
      const nextIdx = questions.findIndex((q, idx) => idx > safeIndex && !(nextDrafts[q.qid] ?? prompt.answers?.[q.qid]));
      if (nextIdx >= 0) setStep(nextIdx);
      else if (safeIndex + 1 < questions.length) setStep(safeIndex + 1);
    };

    const handleChoiceTap = (choice: string) => {
      if (submitting) return;
      if (multiSelect) {
        const exists = pickedMulti.includes(choice);
        const nextList = exists ? pickedMulti.filter((c) => c !== choice) : [...pickedMulti, choice];
        const nextMulti = { ...multiPicked, [currentQ.qid]: nextList };
        setMultiPicked(nextMulti);
        const combined = [...nextList, ...(typedCustom.trim() ? [typedCustom.trim()] : [])].join(', ');
        setDraftAnswers((cur) => ({ ...cur, [currentQ.qid]: combined }));
        return;
      }
      if (!isBatch) {
        setPendingChoice(choice);
        Promise.resolve(onSubmit(choice, currentQ.qid)).finally(() => setPendingChoice(null));
        return;
      }
      const nextDrafts = { ...draftAnswers, [currentQ.qid]: choice };
      setDraftAnswers(nextDrafts);
      advanceToNextUnanswered(nextDrafts);
    };

    const handleSubmitCurrentMultiOrCustom = () => {
      if (submitting) return;
      const joined = multiSelect
        ? [...pickedMulti, ...(typedCustom.trim() ? [typedCustom.trim()] : [])].join(', ')
        : typedCustom.trim();
      if (!joined) return;
      if (!isBatch) {
        setPendingChoice('__custom__');
        Promise.resolve(onSubmit(joined, currentQ.qid)).finally(() => setPendingChoice(null));
        return;
      }
      const nextDrafts = { ...draftAnswers, [currentQ.qid]: joined };
      setDraftAnswers(nextDrafts);
      advanceToNextUnanswered(nextDrafts);
    };

    const handleSubmitBatch = () => {
      if (submitting || answeredCount === 0) return;
      const payload: Record<string, string | null> = {};
      for (const q of questions) {
        payload[q.qid] = mergedBatchAnswers[q.qid] ?? '';
      }
      setPendingChoice('__batch__');
      Promise.resolve(onSubmit(payload)).finally(() => setPendingChoice(null));
    };

    return (
      <View style={styles.bodyGap}>
        {isBatch ? (
          <View style={styles.stepStrip}>
            {questions.map((q, idx) => {
              const answered = Boolean(mergedBatchAnswers[q.qid]);
              const active = idx === safeIndex;
              return (
                <Pressable
                  key={q.qid}
                  onPress={() => setStep(idx)}
                  disabled={submitting}
                  accessibilityRole="tab"
                  accessibilityState={{ selected: active }}
                  accessibilityLabel={tx(`Pertanyaan ${idx + 1}`, `Question ${idx + 1}`)}
                  style={[styles.stepPill, active && styles.stepPillActive, answered && !active && styles.stepPillDone]}
                >
                  {answered ? (
                    <Ionicons name="checkmark-circle" size={14} color={active ? theme.accentText : theme.ok} />
                  ) : null}
                  <Text style={[styles.stepPillText, active && styles.stepPillTextActive]}>
                    {idx + 1}
                  </Text>
                </Pressable>
              );
            })}
            <Text style={styles.stepCounter}>
              {tx(`${safeIndex + 1} dari ${questions.length}`, `${safeIndex + 1} of ${questions.length}`)}
            </Text>
          </View>
        ) : null}

        <Text style={styles.questionText}>{currentQ.question}</Text>

        {choices.length > 0 ? (
          <View style={styles.choicesList}>
            {choices.map((choice, idx) => {
              const selected = multiSelect
                ? pickedMulti.includes(choice)
                : isBatch && currentDraft === choice;
              const loadingThis = submitting && pendingChoice === choice;
              return (
                <Pressable
                  key={`${currentQ.qid}-${idx}-${choice}`}
                  onPress={() => handleChoiceTap(choice)}
                  disabled={submitting}
                  accessibilityRole={multiSelect ? 'checkbox' : 'button'}
                  accessibilityState={{ checked: multiSelect ? selected : undefined, selected, disabled: submitting }}
                  accessibilityLabel={choice}
                  testID={`prompt-choice-${idx}`}
                  style={({ pressed }) => [
                    styles.choiceRow,
                    selected && styles.choiceRowSelected,
                    pressed && styles.choiceRowPressed,
                    submitting && !loadingThis && styles.choiceRowDisabled,
                  ]}
                >
                  <View style={[styles.choiceBadge, selected && styles.choiceBadgeSelected]}>
                    <Text style={[styles.choiceNum, selected && styles.choiceNumSelected]}>
                      {idx + 1}
                    </Text>
                  </View>
                  <Text style={styles.choiceLabel}>{choice}</Text>
                  {loadingThis ? (
                    <ActivityIndicator size="small" color={theme.accent} />
                  ) : (
                    <Ionicons
                      name={multiSelect ? (selected ? 'checkbox' : 'square-outline') : (selected ? 'radio-button-on' : 'chevron-forward')}
                      size={18}
                      color={selected ? theme.accent : theme.dim}
                    />
                  )}
                </Pressable>
              );
            })}
          </View>
        ) : null}

        {multiSelect && !isBatch && (pickedMulti.length > 0 || typedCustom.trim().length > 0) ? (
          <Button
            label={
              pickedMulti.length > 0
                ? tx(
                  `Kirim pilihan (${pickedMulti.length + (typedCustom.trim() ? 1 : 0)})`,
                  `Submit choices (${pickedMulti.length + (typedCustom.trim() ? 1 : 0)})`,
                )
                : tx('Kirim jawaban', 'Submit answer')
            }
            onPress={handleSubmitCurrentMultiOrCustom}
            loading={submitting && pendingChoice === '__custom__'}
            disabled={submitting}
          />
        ) : null}

        <View style={styles.customReplyGroup}>
          <TextInput
            value={typedCustom}
            onChangeText={(val) => setCustomInputs((cur) => ({ ...cur, [currentQ.qid]: val }))}
            editable={!submitting}
            placeholder={
              choices.length > 0
                ? tx('Atau tulis jawaban lain…', 'Or write another answer…')
                : tx('Tulis jawaban kamu…', 'Write your answer…')
            }
            placeholderTextColor={theme.dim}
            selectionColor={theme.accent}
            underlineColorAndroid="transparent"
            multiline
            style={styles.input}
          />
          <View style={styles.actionRow}>
            {(!multiSelect || isBatch || choices.length === 0) && typedCustom.trim().length > 0 ? (
              <Button
                label={isBatch ? tx('Simpan jawaban ini', 'Save this answer') : tx('Kirim jawaban', 'Submit answer')}
                onPress={handleSubmitCurrentMultiOrCustom}
                loading={submitting && pendingChoice === '__custom__'}
                disabled={submitting}
                compact
              />
            ) : null}
            {isBatch ? (
              <Button
                label={tx(`Kirim semua (${answeredCount}/${questions.length})`, `Submit all (${answeredCount}/${questions.length})`)}
                onPress={handleSubmitBatch}
                loading={submitting && pendingChoice === '__batch__'}
                disabled={submitting || answeredCount === 0}
                compact
              />
            ) : null}
            <Button
              label={tx('Lewati', 'Skip')}
              tone="ghost"
              onPress={() => onSubmit({ cancel: true })}
              disabled={submitting}
              compact
            />
          </View>
        </View>
      </View>
    );
  };

  const renderApproval = () => {
    const codeText = [prompt.command, prompt.path, prompt.host].filter(Boolean).join('\n');
    const summaryText = prompt.description && prompt.description !== codeText ? prompt.description : '';
    const choices = prompt.choices.length > 0 ? prompt.choices : ['once', 'session', 'deny'];

    return (
      <View style={styles.bodyGap}>
        {summaryText ? <Text style={styles.questionText}>{summaryText}</Text> : null}
        {codeText ? (
          <View style={styles.codeBox}>
            <Text style={styles.codeText} selectable>{codeText}</Text>
          </View>
        ) : null}
        {prompt.risk ? (
          <View style={styles.riskBox}>
            <Ionicons name="warning-outline" size={16} color={theme.warn} />
            <Text style={styles.riskText}>{prompt.risk}</Text>
          </View>
        ) : null}
        <View style={styles.actionRow}>
          {choices.map((choice) => {
            const label = approvalLabels[choice] || choice;
            const tone = choice === 'once' ? 'accent' : choice === 'deny' ? 'danger' : 'ghost';
            return (
              <Button
                key={choice}
                label={label}
                tone={tone}
                onPress={() => {
                  setPendingChoice(choice);
                  Promise.resolve(onSubmit(choice)).finally(() => setPendingChoice(null));
                }}
                loading={submitting && pendingChoice === choice}
                disabled={submitting}
                compact
              />
            );
          })}
        </View>
      </View>
    );
  };

  const renderSecretOrVault = () => {
    const masked = prompt.kind !== 'vault_code';
    return (
      <View style={styles.bodyGap}>
        <Text style={styles.questionText}>{prompt.description}</Text>
        <TextInput
          value={singleSecretValue}
          onChangeText={setSingleSecretValue}
          editable={!submitting}
          placeholder={
            prompt.kind === 'vault_code'
              ? tx('Masukkan kode verifikasi…', 'Enter verification code…')
              : tx('Masukkan nilai rahasia…', 'Enter secret value…')
          }
          placeholderTextColor={theme.dim}
          selectionColor={theme.accent}
          underlineColorAndroid="transparent"
          secureTextEntry={masked}
          autoCapitalize="none"
          autoCorrect={false}
          style={styles.input}
        />
        <View style={styles.actionRow}>
          <Button
            label={tx('Kirim', 'Submit')}
            onPress={() => {
              setPendingChoice('__secret__');
              Promise.resolve(onSubmit(singleSecretValue)).finally(() => setPendingChoice(null));
            }}
            loading={submitting && pendingChoice === '__secret__'}
            disabled={submitting || !singleSecretValue.trim()}
            compact
          />
          <Button
            label={tx('Batal', 'Cancel')}
            tone="ghost"
            onPress={() => onSubmit('')}
            disabled={submitting}
            compact
          />
        </View>
      </View>
    );
  };

  return (
    <View
      style={[
        styles.card,
        prompt.kind === 'approval'
          ? styles.cardWarn
          : prompt.kind === 'clarify'
            ? styles.cardAccent
            : styles.cardDanger,
      ]}
      testID="prompt-sheet-card"
    >
      <View style={styles.header}>
        <View style={styles.headerLeft}>
          <View style={[styles.statusDot, { backgroundColor: toneColor }]} />
          <Text style={styles.headerTitle} numberOfLines={1}>{titles[prompt.kind]}</Text>
        </View>
        <Pill
          text={prompt.kind === 'clarify' ? tx('Butuh input', 'Input needed') : tx('Menunggu', 'Waiting')}
          tone={badgeTone}
        />
      </View>

      <ScrollView
        style={styles.scrollBody}
        contentContainerStyle={styles.scrollBodyContent}
        nestedScrollEnabled
        keyboardShouldPersistTaps="handled"
      >
        {prompt.kind === 'clarify'
          ? renderClarify()
          : prompt.kind === 'approval'
            ? renderApproval()
            : renderSecretOrVault()}
      </ScrollView>
    </View>
  );
}

export function PromptSheetCard(props: PromptSheetCardProps) {
  return <PromptSheetCardInner key={props.prompt.key} {...props} />;
}

const styles = StyleSheet.create({
  card: {
    marginHorizontal: 12,
    marginBottom: 8,
    backgroundColor: theme.surface,
    borderWidth: 1,
    borderRadius: theme.radius,
    overflow: 'hidden',
  },
  cardAccent: { borderColor: '#3A5B91' },
  cardWarn: { borderColor: '#605032' },
  cardDanger: { borderColor: '#673A41' },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
    paddingHorizontal: 14,
    paddingVertical: 10,
    backgroundColor: theme.surfaceAlt,
    borderBottomWidth: 1,
    borderBottomColor: theme.border,
  },
  headerLeft: { flex: 1, flexDirection: 'row', alignItems: 'center', gap: 8, minWidth: 0 },
  statusDot: { width: 8, height: 8, borderRadius: 4 },
  headerTitle: { color: theme.text, fontSize: 13, fontWeight: '700', flexShrink: 1 },
  scrollBody: { maxHeight: 330 },
  scrollBodyContent: { padding: 14 },
  bodyGap: { gap: 10 },
  stepStrip: { flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', gap: 6 },
  stepPill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    minHeight: 34,
    minWidth: 34,
    paddingHorizontal: 10,
    borderRadius: 999,
    borderWidth: 1,
    borderColor: theme.borderStrong,
    backgroundColor: theme.panel,
    justifyContent: 'center',
  },
  stepPillActive: { borderColor: theme.accent, backgroundColor: theme.accentSoft },
  stepPillDone: { borderColor: '#325640', backgroundColor: theme.okSoft },
  stepPillText: { color: theme.muted, fontSize: 12, fontWeight: '600', fontVariant: ['tabular-nums'] },
  stepPillTextActive: { color: theme.accentText },
  stepCounter: { color: theme.dim, fontSize: 12, marginLeft: 'auto', fontVariant: ['tabular-nums'] },
  questionText: { color: theme.text, fontSize: 14, lineHeight: 20, fontWeight: '500' },
  choicesList: { gap: 8 },
  choiceRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    minHeight: 48,
    paddingHorizontal: 12,
    paddingVertical: 10,
    borderRadius: 10,
    borderWidth: 1,
    borderColor: theme.borderStrong,
    backgroundColor: theme.panel,
  },
  choiceRowSelected: { borderColor: theme.accent, backgroundColor: theme.accentSoft },
  choiceRowPressed: { backgroundColor: theme.surfaceHover },
  choiceRowDisabled: { opacity: 0.6 },
  choiceBadge: {
    width: 24,
    height: 24,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: theme.borderStrong,
    backgroundColor: theme.surface,
    alignItems: 'center',
    justifyContent: 'center',
  },
  choiceBadgeSelected: { borderColor: theme.accent, backgroundColor: theme.accent },
  choiceNum: { color: theme.muted, fontSize: 11, fontWeight: '700', fontVariant: ['tabular-nums'] },
  choiceNumSelected: { color: theme.bg },
  choiceLabel: { flex: 1, color: theme.text, fontSize: 14, lineHeight: 19 },
  customReplyGroup: { gap: 8 },
  input: {
    backgroundColor: theme.panel,
    borderWidth: 1,
    borderColor: theme.borderStrong,
    borderRadius: 10,
    color: theme.text,
    paddingHorizontal: 12,
    paddingVertical: 10,
    fontSize: 14,
    minHeight: 44,
    maxHeight: 110,
  },
  actionRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, alignItems: 'center' },
  codeBox: {
    backgroundColor: theme.bg,
    borderWidth: 1,
    borderColor: theme.border,
    borderRadius: 8,
    paddingHorizontal: 10,
    paddingVertical: 8,
  },
  codeText: { color: theme.text, fontFamily: theme.mono, fontSize: 12, lineHeight: 17 },
  riskBox: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: 8,
    backgroundColor: theme.warnSoft,
    borderWidth: 1,
    borderColor: '#605032',
    borderRadius: 8,
    paddingHorizontal: 10,
    paddingVertical: 8,
  },
  riskText: { flex: 1, color: theme.warn, fontSize: 12, lineHeight: 17 },
});

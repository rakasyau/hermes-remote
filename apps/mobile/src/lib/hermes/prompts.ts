import { sanitizeTerminalText } from '../../components/transcript/ansi';
import type { Language } from '../i18nCore';
import type { RpcSocket } from './rpc';
import type { ClarifyQuestionItem, PendingPrompt } from './types';

type PromptFields = Pick<PendingPrompt, 'kind' | 'description' | 'choices'> & Partial<PendingPrompt>;
export type PromptSubmission = string | Record<string, string | null> | { cancel: true } | { lockQid: string; answer: string };

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};
}

function wireId(value: unknown): string | undefined {
  return typeof value === 'string' && value ? value : typeof value === 'number' ? String(value) : undefined;
}

function clean(value: unknown): string {
  return typeof value === 'string' ? sanitizeTerminalText(value).trim() : '';
}

function readChoices(value: unknown): string[] {
  return Array.isArray(value) ? value.map(clean).filter(Boolean) : [];
}

function clarifyFields(payload: Record<string, unknown>, lang: Language, singleQid?: string): PromptFields {
  const questions: ClarifyQuestionItem[] = [];
  const batch = Array.isArray(payload.questions) ? payload.questions : [];
  for (const entry of batch) {
    const row = record(entry);
    const qid = wireId(row.qid);
    const question = clean(row.question);
    if (!qid || !question) continue;
    questions.push({ qid, question, choices: readChoices(row.choices), multiSelect: row.multi_select === true });
  }
  if (!questions.length && singleQid) {
    questions.push({
      qid: wireId(payload.qid) ?? singleQid,
      question: clean(payload.question),
      choices: readChoices(payload.choices),
      multiSelect: payload.multi_select === true,
    });
  }

  // The wire uses null for a skipped lock. An empty answer keeps that question marked as answered.
  const replayed = Object.entries(record(payload.answers))
    .filter(([, answer]) => typeof answer === 'string' || answer === null)
    .map(([qid, answer]) => [qid, answer ?? '']);

  return {
    kind: 'clarify',
    description: questions.map((row) => row.question).filter(Boolean).join('\n')
      || (lang === 'en' ? 'Hermes needs clarification' : 'Hermes membutuhkan klarifikasi'),
    choices: questions[0]?.choices ?? [],
    questions,
    questionIds: questions.map((row) => row.qid),
    multiSelect: questions.length === 1 && questions[0].multiSelect === true,
    answers: payload.answers && typeof payload.answers === 'object' ? Object.fromEntries(replayed) : undefined,
  };
}

function approvalFields(payload: Record<string, unknown>, lang: Language): PromptFields {
  const command = clean(payload.command) || undefined;
  const path = clean(payload.path) || undefined;
  const host = clean(payload.host) || undefined;
  const risk = clean(payload.risk) || undefined;
  const approvalKind = payload.kind === 'access' || payload.kind === 'network' ? payload.kind : 'command';
  const allowPermanent = payload.allow_permanent !== false;
  const allowed = ['once', 'session', 'always', 'deny'].filter((choice) =>
    (choice !== 'always' || allowPermanent) && (choice !== 'session' || payload.allow_session !== false),
  );
  const offered = readChoices(payload.choices);

  return {
    kind: 'approval',
    description: [...new Set([clean(payload.description), command, path, host].filter(Boolean))].join('\n')
      || (lang === 'en' ? 'Permission required' : 'Izin diperlukan'),
    choices: offered.length ? [...new Set(offered.filter((choice) => allowed.includes(choice)))] : allowed,
    allowPermanent,
    command,
    path,
    host,
    risk,
    approvalKind,
  };
}

export function promptFromServerRequest(
  method: string,
  id: string | number,
  params: unknown,
  sessionId: string,
  lang: Language,
  options?: { fromOpenRequest?: boolean },
): PendingPrompt | null {
  const payload = record(params);
  const base = { key: `req-${id}`, sessionId, frameId: id, fromOpenRequest: options?.fromOpenRequest };
  const en = lang === 'en';
  switch (method) {
    case 'clarify':
      return { ...clarifyFields(payload, lang), ...base, promptId: wireId(payload.request_id) };
    case 'approval':
      return { ...approvalFields(payload, lang), ...base, promptId: wireId(payload.request_id) };
    case 'sudo': {
      const command = clean(payload.command) || undefined;
      return { ...base, kind: 'sudo', command, description: `${en ? 'Sudo password' : 'Kata sandi sudo'}: ${command || 'terminal'}`, choices: [] };
    }
    case 'secret':
      return {
        ...base, kind: 'secret', choices: [],
        description: `${clean(payload.prompt) || (en ? 'Enter a secret' : 'Masukkan rahasia')} (${clean(payload.env_var) || 'SECRET'})`,
      };
    case 'vault.unlock_prompt':
      return {
        ...base, kind: 'vault_unlock', choices: [],
        description: [en ? 'Unlock password manager' : 'Buka pengelola kata sandi', clean(payload.display_name) || clean(payload.backend)]
          .filter(Boolean).join(': '),
      };
    case 'vault.code':
      return {
        ...base, kind: 'vault_code', choices: [],
        description: [en ? 'Enter the one-time code' : 'Masukkan kode sekali pakai', clean(payload.site), clean(payload.hint)]
          .filter(Boolean).join('\n'),
      };
    default:
      return null;
  }
}

export function promptFromCanonicalEvent(
  type: string,
  rawPayload: unknown,
  sessionId: string,
  fallbackGeneration: number,
  lang: Language,
): PendingPrompt | null {
  if (type !== 'approval.request' && type !== 'clarify.request') return null;
  const payload = record(rawPayload);
  const promptId = wireId(payload.prompt_id) ?? wireId(payload.request_id);
  if (!promptId) return null;
  const fields = type === 'approval.request' ? approvalFields(payload, lang) : clarifyFields(payload, lang, 'q1');
  return {
    ...fields,
    key: promptId,
    sessionId,
    promptId,
    executionGeneration: typeof payload.execution_generation === 'number' ? payload.execution_generation : fallbackGeneration,
  };
}

export function promptsFromResumeSnapshot(
  snapshot: unknown,
  sessionId: string,
  fallbackGeneration: number,
  lang: Language,
): PendingPrompt[] {
  const payload = record(snapshot);
  const generation = typeof payload.execution_generation === 'number' ? payload.execution_generation : fallbackGeneration;
  const prompts: PendingPrompt[] = [];

  const upsert = (item: PendingPrompt | null) => {
    if (!item) return;
    const ids = [item.key, item.promptId, wireId(item.frameId)].filter(Boolean);
    const index = prompts.findIndex((current) => current.kind === item.kind &&
      [current.key, current.promptId, wireId(current.frameId)].some((id) => id !== undefined && ids.includes(id)));
    // The replayed request carries the frame ID and locks needed for the owner's batch.
    if (index < 0) prompts.push(item);
    else prompts[index] = item;
  };

  for (const entry of Array.isArray(payload.prompts) ? payload.prompts : []) {
    const prompt = record(entry);
    upsert(promptFromCanonicalEvent(`${prompt.kind}.request`, prompt, sessionId, generation, lang));
  }
  for (const entry of Array.isArray(payload.open_requests) ? payload.open_requests : []) {
    const request = record(entry);
    const id = wireId(request.id);
    if (id !== undefined && typeof request.method === 'string') {
      upsert(promptFromServerRequest(request.method, id, request.params, sessionId, lang, { fromOpenRequest: true }));
    }
  }
  return prompts;
}

export async function submitPromptAnswer(
  rpc: Pick<RpcSocket, 'request' | 'respond'>,
  prompt: PendingPrompt,
  submission: PromptSubmission,
  options?: { qid?: string; profile?: string; onAdoptGeneration?: (generation: number) => void },
): Promise<{ resolved: boolean; lockedAnswers?: Record<string, string> }> {
  const profile = options?.profile ? { profile: options.profile } : {};
  const cancelled = typeof submission !== 'string' && 'cancel' in submission && submission.cancel === true;
  const qid = options?.qid ?? prompt.questionIds?.[0] ?? prompt.questions?.[0]?.qid ?? 'q1';
  const answerForQuestion = record(submission)[qid];
  const value = typeof submission === 'string' ? submission : !cancelled && typeof answerForQuestion === 'string' ? answerForQuestion : '';
  const choice = cancelled ? 'deny' : value;

  if (prompt.kind === 'clarify' && typeof submission !== 'string' && !cancelled && 'lockQid' in submission
    && typeof submission.lockQid === 'string' && 'answer' in submission && typeof submission.answer === 'string') {
    const requestId = wireId(prompt.promptId) ?? wireId(prompt.frameId);
    if (!requestId) throw new Error('Missing prompt identifier');
    const { lockQid, answer } = submission;
    const reply = await rpc.request('clarify.lock', {
      request_id: requestId,
      question_id: lockQid,
      answer,
      ...profile,
    });
    return {
      resolved: reply?.status === 'expired' || (Array.isArray(reply?.remaining) && reply.remaining.length === 0),
      lockedAnswers: { ...prompt.answers, [lockQid]: answer },
    };
  }

  if (prompt.frameId !== undefined) {
    let result: Record<string, unknown>;
    if (prompt.kind === 'clarify') {
      const answers = { ...prompt.answers, ...(typeof submission === 'string' ? { [qid]: submission } : submission) };
      result = cancelled ? { outcome: 'cancelled' } : { answers, outcome: 'submitted' };
    } else {
      result = prompt.kind === 'approval' ? { choice } : { value };
    }
    if (prompt.fromOpenRequest) {
      await rpc.request('request.answer', { id: String(prompt.frameId), result, ...profile });
    } else {
      rpc.respond(prompt.frameId, result);
    }
    return { resolved: true };
  }

  if (!prompt.promptId || (prompt.kind !== 'clarify' && prompt.kind !== 'approval')) {
    throw new Error('Missing prompt identifier');
  }
  const respond = (generation: number) => {
    const params = { session_id: prompt.sessionId, execution_generation: generation, prompt_id: prompt.promptId };
    return prompt.kind === 'clarify'
      ? rpc.request('clarify.respond', { ...params, answer: value })
      : rpc.request('approval.respond', { ...params, choice, ...profile });
  };
  try {
    await respond(prompt.executionGeneration ?? 0);
  } catch (error) {
    if (!String(error).includes('stale_generation')) throw error;
    const fresh = await rpc.request('session.resume', { session_id: prompt.sessionId, omit_messages: true, ...profile });
    if (typeof fresh?.execution_generation !== 'number') throw error;
    options?.onAdoptGeneration?.(fresh.execution_generation);
    await respond(fresh.execution_generation);
  }
  return { resolved: true };
}

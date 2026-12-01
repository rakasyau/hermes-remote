/**
 * Session-scoped model selection for the mobile composer.
 *
 * The pick is a revision-fenced `session.mutate operation=model` on the session the
 * user is looking at. `config.set key=model` is deliberately not used: canonically it
 * answers `use_session_mutation_model` (verified against the installed gateway), and on
 * a legacy gateway its default scope rewrites the profile default.
 */

import type { RpcLike } from './attachments.ts';
export type { RpcLike };

export type ModelProviderRow = {
  slug: string;
  name: string;
  models: string[];
  authenticated: boolean;
  isCurrent: boolean;
};

export type ModelOptions = {
  providers: ModelProviderRow[];
  currentModel: string;
  currentProvider: string;
};

export type ModelSelectionErrorCode =
  | 'bad_response'
  | 'revision_conflict'
  | 'stale_generation'
  | 'session_busy'
  | 'not_found'
  | 'refused'
  | 'offline';

export class ModelSelectionError extends Error {
  readonly code: ModelSelectionErrorCode;

  constructor(code: ModelSelectionErrorCode, message: string) {
    super(message);
    this.name = 'ModelSelectionError';
    this.code = code;
  }
}

export type PickOutcome =
  | { status: 'applied' | 'deferred'; model: string; provider: string; revision?: number; generation?: number }
  | { status: 'confirm_required'; model: string; provider: string; confirmToken: string; message: string }
  | { status: 'noop'; model: string; provider: string; message?: string };

function errorCodeOf(message: string): ModelSelectionErrorCode {
  if (/revision_conflict/.test(message)) return 'revision_conflict';
  if (/stale_generation/.test(message)) return 'stale_generation';
  if (/session_busy/.test(message)) return 'session_busy';
  if (/not_found/.test(message)) return 'not_found';
  if (/gateway terputus|websocket|tidak menjawab|timed out/i.test(message)) return 'offline';
  return 'refused';
}

function selectionErrorMessage(error: unknown): string {
  const text = error instanceof Error ? error.message : String(error ?? '');
  if (/gateway terputus|websocket|timed out|tidak menjawab/i.test(text)) {
    return 'Koneksi ke komputer terputus. Sambungkan ulang lalu coba lagi.';
  }
  if (/revision_conflict/.test(text)) return 'Sesi berubah di tempat lain. Muat ulang lalu pilih lagi.';
  if (/stale_generation/.test(text)) return 'Sesi sedang berganti giliran. Coba lagi sebentar.';
  if (/session_busy/.test(text)) return 'Sesi sedang sibuk. Coba lagi setelah jawaban selesai.';
  if (/model_resolution_failed/.test(text)) return 'Model itu tidak tersedia untuk provider ini.';
  if (/not_found/.test(text)) return 'Sesi tidak ditemukan.';
  return text || 'Gagal mengganti model.';
}

const requestId = (): string =>
  `m-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;

/** Provider/model inventory for the picker, shaped for the list UI. */
export async function fetchModelOptions(
  rpc: RpcLike | null | undefined,
  input: { sessionId: string; profile?: string },
): Promise<ModelOptions> {
  if (!rpc) throw new ModelSelectionError('offline', 'Belum terhubung ke gateway.');
  let raw: any;
  try {
    raw = await rpc.request('model.options', {
      session_id: input.sessionId,
      ...(input.profile ? { profile: input.profile } : {}),
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    throw new ModelSelectionError(errorCodeOf(message), selectionErrorMessage(error));
  }

  const rows = Array.isArray(raw?.providers) ? raw.providers : null;
  if (!rows) throw new ModelSelectionError('bad_response', 'Gateway tidak mengirim daftar model.');

  const currentModel = typeof raw?.model === 'string' ? raw.model : '';
  const currentProvider = typeof raw?.provider === 'string' ? raw.provider : '';
  const providers: ModelProviderRow[] = rows
    .filter((row: any) => row && typeof row.slug === 'string')
    .map((row: any) => ({
      slug: row.slug,
      name: typeof row.name === 'string' && row.name ? row.name : row.slug,
      models: Array.isArray(row.models) ? row.models.filter((m: any): m is string => typeof m === 'string') : [],
      authenticated: row.authenticated !== false,
      isCurrent: row.slug === currentProvider || row.is_current === true,
    }))
    .filter((row: ModelProviderRow) => row.models.length > 0);

  return { providers, currentModel, currentProvider };
}

export type ReasoningEffort = 'low' | 'medium' | 'high';

export type ReasoningOutcome = {
  effort: ReasoningEffort | null;
  revision?: number;
  generation?: number;
};

/**
 * Re-reads session fences (`revision`, `execution_generation`) once when a mutation
 * collides with `revision_conflict` or `stale_generation`, then retries the mutation.
 */
export async function mutateWithFreshFences<T>(
  rpc: RpcLike,
  input: { sessionId: string; expectedRevision: number; expectedGeneration?: number; profile?: string },
  run: (revision: number, generation: number | undefined) => Promise<T>,
): Promise<T> {
  try {
    return await run(input.expectedRevision, input.expectedGeneration);
  } catch (error) {
    const code = error instanceof ModelSelectionError
      ? error.code
      : errorCodeOf(error instanceof Error ? error.message : String(error ?? ''));
    if (code !== 'revision_conflict' && code !== 'stale_generation') throw error;

    const snap = await rpc.request('session.resume', {
      session_id: input.sessionId,
      omit_messages: true,
      ...(input.profile ? { profile: input.profile } : {}),
    }) as any;
    const nextRevision = typeof snap?.revision === 'number' ? snap.revision : input.expectedRevision;
    const nextGeneration = typeof snap?.execution_generation === 'number'
      ? snap.execution_generation
      : input.expectedGeneration;
    return await run(nextRevision, nextGeneration);
  }
}

/**
 * Apply a model to ONE session.
 *
 * Both fences are required by the gateway: `expectedRevision` (session revision) and
 * `expectedGeneration` (execution generation). Callers read them from the last
 * `session.resume`/`session.create` snapshot and refresh on a conflict.
 */
export async function pickSessionModel(
  rpc: RpcLike | null | undefined,
  input: {
    sessionId: string;
    model: string;
    provider: string;
    expectedRevision: number;
    expectedGeneration: number;
    /** Token from a previous `confirm_required` outcome. */
    confirm?: string;
    profile?: string;
    autoRetryFences?: boolean;
  },
): Promise<PickOutcome> {
  if (!rpc) throw new ModelSelectionError('offline', 'Belum terhubung ke gateway.');
  const model = String(input.model ?? '').trim();
  const provider = String(input.provider ?? '').trim();
  if (!model) throw new ModelSelectionError('refused', 'Model belum dipilih.');

  const payload: Record<string, unknown> = { model, ...(provider ? { provider } : {}) };
  if (input.confirm) payload.confirm = input.confirm;

  const sendOnce = async (revision: number, generation: number | undefined): Promise<PickOutcome> => {
    let raw: any;
    try {
      raw = await rpc.request('session.mutate', {
        session_id: input.sessionId,
        request_id: requestId(),
        expected_revision: revision,
        ...(typeof generation === 'number' && Number.isFinite(generation) ? { expected_generation: generation } : {}),
        operation: 'model',
        payload,
        ...(input.profile ? { profile: input.profile } : {}),
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      throw new ModelSelectionError(errorCodeOf(message), selectionErrorMessage(error));
    }

    const status = typeof raw?.status === 'string' ? raw.status : '';
    if (status === 'confirmation_required' || raw?.confirmation_required === true || raw?.confirm_required === true) {
      return {
        status: 'confirm_required',
        model: typeof raw?.target_model === 'string' ? raw.target_model : model,
        provider: typeof raw?.target_provider === 'string' ? raw.target_provider : provider,
        confirmToken: String(raw?.confirm ?? ''),
        message: typeof raw?.confirm_message === 'string' ? raw.confirm_message : 'Model ini butuh konfirmasi.',
      };
    }
    if (status === 'noop') {
      return {
        status: 'noop',
        model: typeof raw?.model === 'string' ? raw.model : model,
        provider: typeof raw?.provider === 'string' ? raw.provider : provider,
        message: typeof raw?.note === 'string' ? raw.note : undefined,
      };
    }
    if (status === 'deferred') {
      return {
        status: 'deferred',
        model: typeof raw?.target_model === 'string' && raw.target_model ? raw.target_model : model,
        provider: typeof raw?.target_provider === 'string' && raw.target_provider ? raw.target_provider : provider,
        ...(typeof raw?.revision === 'number' ? { revision: raw.revision } : {}),
        ...(typeof raw?.execution_generation === 'number' ? { generation: raw.execution_generation } : {}),
      };
    }

    return {
      status: 'applied',
      model: typeof raw?.model === 'string' && raw.model ? raw.model : model,
      provider: typeof raw?.provider === 'string' ? raw.provider : provider,
      ...(typeof raw?.revision === 'number' ? { revision: raw.revision } : {}),
      ...(typeof raw?.execution_generation === 'number' ? { generation: raw.execution_generation } : {}),
    };
  };

  if (input.autoRetryFences) {
    return mutateWithFreshFences(
      rpc,
      {
        sessionId: input.sessionId,
        expectedRevision: input.expectedRevision,
        expectedGeneration: input.expectedGeneration,
        profile: input.profile,
      },
      sendOnce,
    );
  }
  return sendOnce(input.expectedRevision, input.expectedGeneration);
}

/** Update reasoning effort for ONE session (`null` restores profile default). */
export async function pickSessionReasoning(
  rpc: RpcLike | null | undefined,
  input: {
    sessionId: string;
    effort: ReasoningEffort | null;
    expectedRevision: number;
    expectedGeneration?: number;
    profile?: string;
    autoRetryFences?: boolean;
  },
): Promise<ReasoningOutcome> {
  if (!rpc) throw new ModelSelectionError('offline', 'Belum terhubung ke gateway.');

  const sendOnce = async (revision: number, generation: number | undefined): Promise<ReasoningOutcome> => {
    let raw: any;
    try {
      raw = await rpc.request('session.mutate', {
        session_id: input.sessionId,
        request_id: requestId(),
        expected_revision: revision,
        ...(typeof generation === 'number' && Number.isFinite(generation) ? { expected_generation: generation } : {}),
        operation: 'reasoning',
        payload: { effort: input.effort },
        ...(input.profile ? { profile: input.profile } : {}),
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      throw new ModelSelectionError(errorCodeOf(message), selectionErrorMessage(error));
    }
    const effortRaw = typeof raw?.reasoning_effort === 'string'
      ? raw.reasoning_effort
      : typeof raw?.effort === 'string'
        ? raw.effort
        : input.effort;
    const effort = effortRaw === 'low' || effortRaw === 'medium' || effortRaw === 'high' ? effortRaw : null;
    return {
      effort,
      ...(typeof raw?.revision === 'number' ? { revision: raw.revision } : {}),
      ...(typeof raw?.execution_generation === 'number' ? { generation: raw.execution_generation } : {}),
    };
  };

  let revision = input.expectedRevision;
  let generation = input.expectedGeneration;
  if (typeof generation !== 'number' || !Number.isFinite(generation)) {
    const snap = await rpc.request('session.resume', {
      session_id: input.sessionId,
      omit_messages: true,
      ...(input.profile ? { profile: input.profile } : {}),
    }) as any;
    if (typeof snap?.revision === 'number') revision = snap.revision;
    if (typeof snap?.execution_generation === 'number') generation = snap.execution_generation;
  }

  if (input.autoRetryFences) {
    return mutateWithFreshFences(
      rpc,
      {
        sessionId: input.sessionId,
        expectedRevision: revision,
        expectedGeneration: generation,
        profile: input.profile,
      },
      sendOnce,
    );
  }
  return sendOnce(revision, generation);
}

/** Current model for the composer pill, from a `session.resume` / `session.create` snapshot. */
export function currentModelOf(snapshot: any): { model: string; provider: string } {
  const info = snapshot?.info ?? {};
  return {
    model: typeof info.model === 'string' ? info.model : '',
    provider: typeof info.provider === 'string' ? info.provider : '',
  };
}

/** Short label for a pill: keep the vendor, trim the family for narrow screens. */
export function modelLabel(model: string, maxLength = 28): string {
  const value = String(model ?? '').trim();
  if (!value) return 'model default';
  const tail = value.includes('/') ? value.split('/').slice(-1)[0] : value;
  if (tail.length <= maxLength) return tail;
  return `${tail.slice(0, maxLength - 1)}…`;
}

export type GatewayKind = 'remote' | 'local';
export type AuthMode = 'bearer' | 'session' | 'none';
export type NetworkVia = 'lan' | 'tailscale' | 'public' | 'local' | 'relay';
export type GatewayConnectionState = 'idle' | 'connecting' | 'connected' | 'reconnecting' | 'offline';

export type HostStatus = {
  state: 'checking' | 'online' | 'hermes_stopped' | 'offline';
  activeUrl?: string;
  via?: NetworkVia;
  latencyMs?: number;
  checkedAt?: number;
  detail?: string;
};

export type GatewayConfig = {
  id: string;
  name: string;
  kind: GatewayKind;
  /** Primary http(s) origin for remote, ws(s) attach URL for local debug */
  baseUrl: string;
  /** Additional reachable origins (LAN Wi-Fi, Tailscale, Public Tunnel) tried automatically */
  urls?: string[];
  /** Outbound relay origin, kept separate from direct bridge endpoints. */
  relayUrl?: string;
  /** Stable host identifier from ~/.hermes/remote-bridge.json */
  hostId?: string;
  authMode: AuthMode;
  /** short-lived, single-use ticket from `hermes gateway attach --json` (local only) */
  ticket?: string;
  /** profile name, optional; the gateway resolves the active profile by default */
  profile?: string;
};

export type SessionRow = {
  session_id: string;
  id?: string;
  title?: string;
  source?: string;
  preview?: string;
  started_at?: number;
  last_active_at?: number;
  message_count?: number;
  model?: string;
  running?: boolean;
  scope?: 'live' | 'stored';
};

export type ToolMeta = {
  name: string;
  context?: string;
  detail?: string;
  summary?: string;
  args?: Record<string, unknown>;
  status?: 'running' | 'ok' | 'error';
  durationS?: number;
  images?: string[];
};

export type ActivityKind = 'skill' | 'review' | 'subagent' | 'notice' | 'background' | 'status' | 'plugin';

export type ActivityMeta = {
  kind: ActivityKind;
  tone?: 'info' | 'ok' | 'warn' | 'error';
  title?: string;
  detail?: string;
};

export type ChatMessage = {
  key: string;
  role: 'user' | 'assistant' | 'tool' | 'system';
  text: string;
  streaming?: boolean;
  tool?: ToolMeta;
  activity?: ActivityMeta;
  reasoning?: string;
  images?: string[];
};

export type ClarifyQuestionItem = {
  qid: string;
  question: string;
  choices?: string[];
  multiSelect?: boolean;
};

/**
 * Something the gateway is waiting on the user for.
 * - `approval` / `clarify` events (canonical sessions) are answered with
 *   `approval.respond` / `clarify.respond` and need `executionGeneration`.
 * - live server requests are answered on their JSON-RPC id; replayed requests use `request.answer`.
 */
export type PendingPrompt = {
  key: string;
  kind: 'approval' | 'clarify' | 'sudo' | 'secret' | 'vault_unlock' | 'vault_code';
  sessionId: string;
  promptId?: string;
  executionGeneration?: number;
  frameId?: number | string;
  description: string;
  choices: string[];
  /** clarify server request: the question ids to answer */
  questionIds?: string[];
  questions?: ClarifyQuestionItem[];
  answers?: Record<string, string>;
  multiSelect?: boolean;
  fromOpenRequest?: boolean;
  allowPermanent?: boolean;
  command?: string;
  path?: string;
  host?: string;
  risk?: string;
  approvalKind?: 'command' | 'access' | 'network';
};

/** @deprecated kept for older imports */
export type PendingApproval = PendingPrompt;

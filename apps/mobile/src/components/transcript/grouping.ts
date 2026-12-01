import { dedupeImages } from '../../lib/hermes/media';
import type { ActivityMeta, ChatMessage, ToolMeta } from '../../lib/hermes/types';
import type { Language } from '../../lib/i18nContext';
import { describeSkillOrMemoryTool, parseToolHeadline } from './normalize';

export type DisplayTranscriptEntry =
  | { kind: 'message'; key: string; item: ChatMessage }
  | { kind: 'tool_group'; key: string; tools: ChatMessage[] };

export type ToolGroupSummary = {
  totalCount: number;
  runningCount: number;
  errorCount: number;
  totalDurationS?: number;
  headline: string;
  milestones: ActivityMeta[];
  images: string[];
};

export function resolveToolMeta(item: ChatMessage): ToolMeta {
  if (item.tool) return item.tool;
  const parsed = parseToolHeadline(item.text || '');
  if (parsed) {
    return {
      name: parsed.name,
      ...(parsed.context ? { context: parsed.context } : {}),
      status: 'ok',
    };
  }
  return {
    name: 'tool',
    ...(item.text.trim() ? { context: item.text.trim() } : {}),
    status: 'ok',
  };
}

/**
 * Collapse contiguous runs of 1+ `role: 'tool'` items into a single `tool_group`
 * entry so long tool chains don't flood the transcript.
 */
export function groupTranscriptItems(messages: ChatMessage[]): DisplayTranscriptEntry[] {
  const entries: DisplayTranscriptEntry[] = [];
  let toolRun: ChatMessage[] = [];

  const flushTools = () => {
    if (toolRun.length === 0) return;
    entries.push({
      kind: 'tool_group',
      key: `tg-${toolRun[0].key}`,
      tools: toolRun,
    });
    toolRun = [];
  };

  for (const item of messages) {
    if (item.role === 'tool') {
      toolRun.push(item);
      continue;
    }
    flushTools();
    entries.push({
      kind: 'message',
      key: item.key,
      item,
    });
  }
  flushTools();
  return entries;
}

export function summarizeToolGroup(tools: ChatMessage[], lang: Language): ToolGroupSummary {
  if (tools.length === 0) {
    return {
      totalCount: 0,
      runningCount: 0,
      errorCount: 0,
      headline: '',
      milestones: [],
      images: [],
    };
  }

  const metas = tools.map(resolveToolMeta);
  const totalCount = metas.length;
  let runningCount = 0;
  let errorCount = 0;
  let durationSum = 0;
  let hasDuration = false;
  let activeMeta: ToolMeta | undefined;
  const distinctNames: string[] = [];
  const milestoneMap = new Map<string, ActivityMeta>();
  const rawImages: string[] = [];

  for (let i = 0; i < tools.length; i++) {
    const item = tools[i];
    const meta = metas[i];
    if (meta.status === 'running') {
      runningCount += 1;
      activeMeta = meta;
    } else if (meta.status === 'error') {
      errorCount += 1;
    }
    if (typeof meta.durationS === 'number' && Number.isFinite(meta.durationS)) {
      durationSum += meta.durationS;
      hasDuration = true;
    }
    if (!distinctNames.includes(meta.name)) {
      distinctNames.push(meta.name);
    }
    const milestone = describeSkillOrMemoryTool(meta, lang);
    if (milestone) {
      const mKey = `${milestone.kind}|${milestone.title ?? ''}|${milestone.detail ?? ''}`;
      milestoneMap.set(mKey, milestone);
    }
    if (meta.images?.length) rawImages.push(...meta.images);
    if (item.images?.length) rawImages.push(...item.images);
  }

  let headline = '';
  if (totalCount === 1) {
    const single = metas[0];
    headline = single.context ? `${single.name} · ${single.context}` : single.name;
  } else if (runningCount > 0) {
    const doneCount = totalCount - runningCount;
    const focusName = (activeMeta ?? metas[metas.length - 1]).name;
    headline = lang === 'id'
      ? `Menjalankan tool (${doneCount}/${totalCount}) · ${focusName}`
      : `Running tools (${doneCount}/${totalCount}) · ${focusName}`;
  } else {
    const topNames = distinctNames.length <= 3
      ? distinctNames.join(', ')
      : `${distinctNames.slice(0, 2).join(', ')}, +${distinctNames.length - 2}`;
    headline = lang === 'id'
      ? `${totalCount} eksekusi tool · ${topNames}`
      : `${totalCount} tool calls · ${topNames}`;
  }

  return {
    totalCount,
    runningCount,
    errorCount,
    ...(hasDuration ? { totalDurationS: durationSum } : {}),
    headline,
    milestones: Array.from(milestoneMap.values()),
    images: dedupeImages(rawImages),
  };
}

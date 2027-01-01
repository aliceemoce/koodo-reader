/**
 * 章节正文排版体检：识别源站把一个完整句子按窄屏拦腰断行、行间留大段空行的坏排版。
 *
 * 判定只基于取回的正文文本结构，不依赖具体站点；解析/统计异常时保守放行（不阻断阅读）。
 */

/** 句读标点：出现在行尾通常视为段落/句子的自然结束。 */
const SENTENCE_END = "。！？!?…」”’”';：:》」";
/** 句内停顿标点：行尾若是这类，更可能是被硬拆断的句子。 */
const SENTENCE_PAUSE = "，、；,；";

/** 单行过短阈值（去除空白与标点后字符数）：中文正文一行短于该值视为可疑短行。 */
const SHORT_LINE_CHARS = 16;
/** 可疑短行占比阈值：超过则判为断句排版。 */
const SHORT_LINE_RATIO = 0.4;
/** 空行占比阈值：超过则判为大段空行排版。 */
const BLANK_LINE_RATIO = 0.35;

export type LayoutHealthResult = {
  /** true = 判定为坏排版（断句/空行），需要换源重试；false = 排版正常或证据不足。 */
  broken: boolean;
  /** 判定依据，便于日志与后续调参。 */
  reason: string;
  /** 0~1 的坏排版分数，越高越可疑。 */
  score: number;
  shortLineRatio: number;
  blankLineRatio: number;
  lineCount: number;
};

function stripTags(html: string): string {
  return html
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/p\s*>/gi, "\n")
    .replace(/<[^>]+>/g, "")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"');
}

function visibleLen(line: string): number {
  return line.replace(/[\s\p{P}\p{S}]/gu, "").length;
}

/** 行尾是否为非自然结束（句内停顿或普通字符），即句子被硬拆。 */
function endsWithBreakable(line: string): boolean {
  const trimmed = line.trim();
  if (!trimmed) return false;
  const last = trimmed.charAt(trimmed.length - 1);
  if (SENTENCE_END.includes(last)) return false;
  if (SENTENCE_PAUSE.includes(last)) return true;
  return visibleLen(trimmed) > 0;
}

/**
 * 分析正文 HTML/纯文本，判断是否为坏排版。
 * @param content 章节正文（HTML 或纯文本）
 */
export function detectBrokenLayout(content: string): LayoutHealthResult {
  const empty: LayoutHealthResult = {
    broken: false,
    reason: "empty",
    score: 0,
    shortLineRatio: 0,
    blankLineRatio: 0,
    lineCount: 0,
  };
  if (!content || typeof content !== "string") return empty;

  const text = stripTags(content);
  const lines = text.split(/\r?\n/).map((l) => l.trim());
  if (lines.length === 0) return empty;

  const nonBlank = lines.filter((l) => visibleLen(l) > 0);
  if (nonBlank.length === 0) return empty;

  const blankCount = lines.length - nonBlank.length;
  const blankLineRatio = blankCount / lines.length;

  const shortLines = nonBlank.filter((l) => visibleLen(l) < SHORT_LINE_CHARS);
  const shortLineRatio = shortLines.length / nonBlank.length;

  // 断句判定：相邻行里上一行以可断处结束、且整体短行偏多。
  let brokenLinePairs = 0;
  for (let i = 0; i < nonBlank.length - 1; i += 1) {
    if (endsWithBreakable(nonBlank[i])) brokenLinePairs += 1;
  }
  const breakableRatio = nonBlank.length > 1 ? brokenLinePairs / (nonBlank.length - 1) : 0;

  // 空行只在正文本身较密时才算异常：正常多段排版段落间也会有换行，
  // 少量空行不触发回退；坏源那种句间连续大空行才抬升占比。
  const blankDensity = nonBlank.length >= 4;

  const reasons: string[] = [];
  let score = 0;

  if (shortLineRatio >= SHORT_LINE_RATIO) {
    reasons.push(`短行占比 ${shortLineRatio.toFixed(2)}`);
    score += 0.45;
  }
  if (blankDensity && blankLineRatio >= BLANK_LINE_RATIO) {
    reasons.push(`空行占比 ${blankLineRatio.toFixed(2)}`);
    score += 0.3;
  }
  if (breakableRatio >= 0.55 && shortLineRatio >= 0.3) {
    reasons.push(`句内断点占比 ${breakableRatio.toFixed(2)}`);
    score += 0.25;
  }

  const broken = reasons.length > 0;
  return {
    broken,
    reason: broken ? reasons.join("；") : "normal",
    score: Math.min(1, Number(score.toFixed(2))),
    shortLineRatio: Number(shortLineRatio.toFixed(2)),
    blankLineRatio: Number(blankLineRatio.toFixed(2)),
    lineCount: lines.length,
  };
}

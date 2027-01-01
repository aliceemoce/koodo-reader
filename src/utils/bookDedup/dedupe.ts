/**
 * 重复书整理：按章节与正文判断两本书是否重复。
 *
 * 判定口径（用户要求）：
 * 1. 完全相同：两本书章节数相同，且章节正文（忽略空白）完全一致；
 * 2. 覆盖：A 的章节数不少于 B，且 B 的每一章正文（忽略空白）都能在 A 的章节里找到。
 *
 * 只比较章节标题之后的正文：不同来源的章节标题写法可能不同（如「第一章 标题」与
 * 「第1章 第一章 标题」），只有标题没有正文的空章节也不参与比较。
 * 只有能明确判定时才认为可清理，不做模糊相似度判断。
 */

export const DEDUP_FINGERPRINT_VERSION = 2;

export interface ChapterDigest {
  hash: string;
  chars: number;
}

export interface DedupBookInfo {
  key: string;
  name: string;
  format: string;
  size: number;
  chapterCount: number;
  totalChars: number;
  /** 每章正文 hash，';' 连接，按章节顺序 */
  hashes: string;
  hasReading?: boolean;
}

export interface DuplicateGroupMember {
  book: DedupBookInfo;
  role: "keep" | "remove";
  /** remove 时给出与保留本的关系 */
  relation?: "identical" | "covered";
  coveredBy?: string;
  missingChapters?: number;
}

export interface DuplicateGroup {
  id: string;
  name: string;
  keepKeys: string[];
  members: DuplicateGroupMember[];
  removableCount: number;
}

const WHITESPACE_EXTRA = new Set<number>([
  0x00a0, // NBSP
  0x1680,
  0x2000, 0x2001, 0x2002, 0x2003, 0x2004, 0x2005, 0x2006, 0x2007, 0x2008,
  0x2009, 0x200a, 0x200b, 0x200c, 0x200d, 0x2028, 0x2029, 0x202f, 0x205f,
  0x3000, 0xfeff,
]);

const isSkippedWhitespace = (code: number): boolean =>
  code <= 0x20 || WHITESPACE_EXTRA.has(code);

/**
 * 章节正文 hash：忽略所有空白字符（含全角空格、BOM、零宽字符），
 * 用两路 32 位 FNV-1a 拼成 16 位十六进制 + 有效字符数，降低碰撞。
 */
export const digestChapterText = (text: string): ChapterDigest => {
  let h1 = 0x811c9dc5;
  let h2 = 0x9e3779b9;
  let chars = 0;
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    if (isSkippedWhitespace(code)) continue;
    h1 = Math.imul(h1 ^ code, 0x01000193);
    h2 = Math.imul(h2 ^ code, 0x85ebca6b);
    chars += 1;
  }
  const hash =
    (h1 >>> 0).toString(16).padStart(8, "0") +
    (h2 >>> 0).toString(16).padStart(8, "0");
  return { hash, chars };
};

const CHAPTER_HEADING_SOURCE =
  "^[ \\t\\u3000]*(?:第\\s*[0-9零一二三四五六七八九十百千万〇两]+\\s*[章回节卷]|(?:chapter|Chapter|CHAPTER)\\s+\\d+)";

/**
 * TXT 按章节标题切分，返回每章标题行之后的正文（不含章节标题行）。
 * 找不到 2 个以上章节标题时，整篇当作 1 章（保留全文）。
 * 与「正文覆盖」判定保持一致：第一个章节标题之前的前言/卷首不参与比较；
 * 只有标题没有正文的空章节返回空串，由 buildBookFingerprint 忽略。
 */
export const splitTxtChapters = (text: string): string[] => {
  const source = text || "";
  if (!source) return [];
  const regex = new RegExp(CHAPTER_HEADING_SOURCE, "gm");
  const starts: number[] = [];
  let match: RegExpExecArray | null;
  while ((match = regex.exec(source))) {
    if (match[0].length === 0) {
      regex.lastIndex += 1;
      continue;
    }
    starts.push(match.index);
  }
  if (starts.length < 2) {
    return [source];
  }
  const chapters: string[] = [];
  for (let i = 0; i < starts.length; i += 1) {
    const end = i + 1 < starts.length ? starts[i + 1] : source.length;
    const chunk = source.slice(starts[i], end);
    const lineBreak = chunk.indexOf("\n");
    chapters.push(lineBreak >= 0 ? chunk.slice(lineBreak + 1) : "");
  }
  return chapters;
};

export interface BookFingerprintData {
  chapterCount: number;
  totalChars: number;
  hashes: string;
}

/** 由章节正文列表生成整本书的指纹（空章节忽略）。 */
export const buildBookFingerprint = (
  chapterTexts: string[]
): BookFingerprintData => {
  const hashes: string[] = [];
  let totalChars = 0;
  for (const text of chapterTexts) {
    const digest = digestChapterText(text || "");
    if (digest.chars === 0) continue;
    hashes.push(digest.hash);
    totalChars += digest.chars;
  }
  return {
    chapterCount: hashes.length,
    totalChars,
    hashes: hashes.join(";"),
  };
};

/** 书名规范化：去空白 + 小写，用于把同名书放到同一候选组。 */
export const normalizeBookName = (name: string): string => {
  const value = String(name || "")
    .replace(/\s+/g, "")
    .toLocaleLowerCase();
  if (value) return value;
  return "";
};

const coverSets = (bigger: Set<string>, smaller: Set<string>): boolean => {
  if (bigger.size < smaller.size) return false;
  for (const hash of smaller) {
    if (!bigger.has(hash)) return false;
  }
  return true;
};

const compareKeepPriority = (a: DedupBookInfo, b: DedupBookInfo): number => {
  if (Boolean(a.hasReading) !== Boolean(b.hasReading)) {
    return a.hasReading ? -1 : 1;
  }
  if (a.chapterCount !== b.chapterCount) {
    return b.chapterCount - a.chapterCount;
  }
  if (a.totalChars !== b.totalChars) {
    return b.totalChars - a.totalChars;
  }
  if (a.size !== b.size) {
    return b.size - a.size;
  }
  return String(b.key).localeCompare(String(a.key));
};

/**
 * 在同名候选组内按「完全相同 / 覆盖」归并重复书：
 * - 只有跨组比较能明确判定才给出删除建议；
 * - 极大书（不被其他书严格覆盖）保留；互相等价的选一本；
 * - 被覆盖的标 remove，并给出被谁覆盖、少几章。
 */
export const buildDuplicateGroups = (
  books: DedupBookInfo[]
): DuplicateGroup[] => {
  const byName = new Map<string, DedupBookInfo[]>();
  for (const book of books) {
    if (!book || !book.hashes || book.chapterCount <= 0) continue;
    const name = normalizeBookName(book.name);
    if (!name) continue;
    const list = byName.get(name);
    if (list) list.push(book);
    else byName.set(name, [book]);
  }

  const groups: DuplicateGroup[] = [];
  for (const [name, list] of byName) {
    if (list.length < 2) continue;
    const hashSets = list.map((book) => new Set(book.hashes.split(";")));
    const covers = (i: number, j: number): boolean =>
      list[i].chapterCount >= list[j].chapterCount &&
      coverSets(hashSets[i], hashSets[j]);

    const count = list.length;
    // 1. 找出被严格覆盖（被覆盖但不反向覆盖）的书
    const strictlyCovered: boolean[] = new Array(count).fill(false);
    const mutuallyEqual: boolean[][] = Array.from({ length: count }, () =>
      new Array(count).fill(false)
    );
    for (let i = 0; i < count; i += 1) {
      for (let j = 0; j < count; j += 1) {
        if (i === j) continue;
        if (covers(i, j) && covers(j, i)) {
          mutuallyEqual[i][j] = true;
        } else if (covers(i, j)) {
          strictlyCovered[j] = true;
        }
      }
    }

    // 2. 极大书（未被严格覆盖）
    const maximalIndices: number[] = [];
    for (let i = 0; i < count; i += 1) {
      if (!strictlyCovered[i]) maximalIndices.push(i);
    }

    // 3. 极大书里的等价类各选一本代表
    const representatives: number[] = [];
    const visited = new Set<number>();
    for (const i of maximalIndices) {
      if (visited.has(i)) continue;
      visited.add(i);
      const equivalent: number[] = [i];
      for (const j of maximalIndices) {
        if (j === i || visited.has(j)) continue;
        if (mutuallyEqual[i][j]) {
          visited.add(j);
          equivalent.push(j);
        }
      }
      const sorted = [...equivalent].sort((a, b) =>
        compareKeepPriority(list[a], list[b])
      );
      representatives.push(sorted[0]);
    }
    const representativeSet = new Set(representatives);

    // 4. 生成成员
    const members: DuplicateGroupMember[] = [];
    for (const idx of representatives) {
      members.push({ book: list[idx], role: "keep" });
    }
    let removableCount = 0;
    for (let j = 0; j < count; j += 1) {
      if (representativeSet.has(j)) continue;
      const book = list[j];
      // 找一个能明确覆盖它的保留代表：严格覆盖，或同一等价类
      let coverer = -1;
      for (const idx of representatives) {
        if (idx === j) continue;
        if (mutuallyEqual[j][idx]) {
          coverer = idx;
          break;
        }
        if (
          strictlyCovered[j] &&
          book.chapterCount <= list[idx].chapterCount &&
          coverSets(hashSets[idx], hashSets[j])
        ) {
          coverer = idx;
          break;
        }
      }
      if (coverer < 0) continue; // 找不到明确覆盖者就不删除
      const keeper = list[coverer];
      const identical = mutuallyEqual[j][coverer] ||
        (book.chapterCount === keeper.chapterCount &&
          coverSets(hashSets[coverer], hashSets[j]) &&
          coverSets(hashSets[j], hashSets[coverer]));
      members.push({
        book,
        role: "remove",
        relation: identical ? "identical" : "covered",
        coveredBy: keeper.key,
        missingChapters: identical
          ? 0
          : Math.max(0, keeper.chapterCount - book.chapterCount),
      });
      removableCount += 1;
    }

    if (removableCount === 0) continue;
    members.sort((a, b) => {
      if (a.role !== b.role) return a.role === "keep" ? -1 : 1;
      if (a.role === "keep") return compareKeepPriority(a.book, b.book);
      if (a.book.chapterCount !== b.book.chapterCount) {
        return b.book.chapterCount - a.book.chapterCount;
      }
      return String(a.book.key).localeCompare(String(b.book.key));
    });
    groups.push({
      id: name,
      name: list[0].name,
      keepKeys: representatives.map((idx) => list[idx].key),
      members,
      removableCount,
    });
  }
  groups.sort((a, b) => {
    if (a.removableCount !== b.removableCount) {
      return b.removableCount - a.removableCount;
    }
    return a.name.localeCompare(b.name, "zh-CN");
  });
  return groups;
};

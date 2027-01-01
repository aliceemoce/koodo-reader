/**
 * 坏排版回退：原源正文被体检判为断句/空行时，在其余启用书源中检索同名书并回退拉取正文。
 *
 * 设计约束：
 *  - 只在网络书阅读路径使用；本地书不受影响。
 *  - 复用现有 searchBook / getBookInfo / getChapterList / getChapterContentWithCache，不另写规则引擎。
 *  - 候选源逐个尝试，首个通过排版体检者返回；不做跨源批量狂扫，受现有并发/预算约束。
 *  - 任何候选失败都记日志并继续下一个；全部失败则返回 null，由调用方回退原结果。
 */
import type {
  Book,
  BookChapter,
  BookSourceRecord,
} from "@shared/bookSource/types";
import { searchResultRelevance } from "@shared/bookSource/url";

import {
  getBookInfo,
  getChapterList,
  searchBook,
} from "./webBook";
import { getChapterContentWithCache } from "./getChapterContentWithCache";
import { detectBrokenLayout } from "./layoutHealth";

export type FallbackChapterInput = {
  title: string;
  url: string;
  index: number;
  isVolume?: boolean;
  tag?: string;
};

export type FallbackResult = {
  content: string;
  sourceUrl: string;
  sourceName: string;
  fromCache: boolean;
  displayTitle: string;
};

type FallbackOptions = {
  cacheDir?: string;
  chapterUrls?: string[];
  /** 候选源上限，避免坏排版时批量扫源。 */
  maxCandidates?: number;
};

/** 书名/作者是否基本一致：回退只取同一本书，避免串书。 */
function sameBook(nameA: string, authorA: string, nameB: string, authorB: string): boolean {
  const a = (nameA || "").trim();
  const b = (nameB || "").trim();
  if (!a || !b) return false;
  const nameHit = a === b || a.includes(b) || b.includes(a);
  if (!nameHit) return false;
  const au = (authorA || "").trim();
  const bu = (authorB || "").trim();
  // 任一侧作者为空时不强行要求作者一致（部分源作者缺失）。
  if (!au || !bu) return true;
  return au === bu || au.includes(bu) || bu.includes(au);
}

/**
 * 在其余启用源里为指定章节找分段正常的正文。
 *
 * @param sources 全部启用书源（调用方传入，复用 store 列表）
 * @param originSourceUrl 当前绑定的书源（不回退到自身）
 * @param book 当前书元数据
 * @param chapter 目标章节
 * @param logs 尝试日志
 */
export async function findFallbackChapterContent(
  sources: BookSourceRecord[],
  originSourceUrl: string,
  book: Book,
  chapter: FallbackChapterInput,
  logs: string[],
  options: FallbackOptions = {},
): Promise<FallbackResult | null> {
  const maxCandidates = options.maxCandidates ?? 5;
  const candidates = sources.filter(
    (s) => s.bookSourceUrl && s.bookSourceUrl !== originSourceUrl,
  );
  if (!candidates.length) return null;

  const bookName = (book.name || "").trim();
  const bookAuthor = (book.author || "").trim();
  if (!bookName) return null;

  let tried = 0;
  for (const source of candidates) {
    if (tried >= maxCandidates) break;
    let hits: Awaited<ReturnType<typeof searchBook>>;
    try {
      hits = await searchBook(source, bookName, 1, logs);
    } catch (e) {
      logs.push(`[fallback] 搜索失败 ${source.bookSourceName}: ${(e as Error).message}`);
      continue;
    }
    if (!hits.length) continue;
    tried += 1;

    // 按书名/作者相关度排序，只取同一本书的命中。
    const matched = hits
      .filter((item) => sameBook(bookName, bookAuthor, item.name || "", item.author || ""))
      .sort(
        (a, b) =>
          searchResultRelevance(b.name || "", b.author || "", bookName) -
          searchResultRelevance(a.name || "", a.author || "", bookName),
      );
    if (!matched.length) continue;

    const seed = matched[0];
    let detail: Book;
    let chapters: BookChapter[];
    try {
      detail = await getBookInfo(
        source,
        seed.bookUrl,
        seed.name || bookName,
        seed.author || bookAuthor,
        logs,
        {
          kind: seed.kind,
          intro: seed.intro,
          lastChapter: seed.lastChapter,
          coverUrl: seed.coverUrl,
          coverSourceUrl: seed.coverSourceUrl,
          variable: seed.variable,
          infoHtml: seed.infoHtml,
          infoUrl: seed.infoUrl,
          tocUrl: seed.tocUrl,
        },
      );
      chapters = await getChapterList(source, detail, logs);
    } catch (e) {
      logs.push(`[fallback] 详情/目录失败 ${source.bookSourceName}: ${(e as Error).message}`);
      continue;
    }

    // 按章节标题对齐回退章节；找不到同名章节则跳过该源。
    const target = chapters.find(
      (c) =>
        !c.isVolume &&
        (c.title === chapter.title ||
          c.title.includes(chapter.title) ||
          chapter.title.includes(c.title)),
    );
    if (!target) continue;

    let result: Awaited<ReturnType<typeof getChapterContentWithCache>>;
    try {
      result = await getChapterContentWithCache(
        source,
        target.url,
        detail,
        {
          title: target.title,
          url: target.url,
          index: chapter.index,
          isVolume: Boolean(target.isVolume),
          tag: target.tag,
        },
        logs,
        undefined,
        {
          cacheDir: options.cacheDir,
          preferCache: true,
          chapterUrls: options.chapterUrls,
        },
      );
    } catch (e) {
      logs.push(`[fallback] 正文失败 ${source.bookSourceName}: ${(e as Error).message}`);
      continue;
    }

    const health = detectBrokenLayout(result.content);
    if (health.broken) {
      logs.push(
        `[fallback] ${source.bookSourceName} 仍为坏排版（${health.reason}），继续下一个源`,
      );
      continue;
    }

    return {
      content: result.content,
      sourceUrl: source.bookSourceUrl,
      sourceName: source.bookSourceName,
      fromCache: result.fromCache,
      displayTitle: result.displayTitle || target.title,
    };
  }

  return null;
}

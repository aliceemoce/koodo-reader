import {
  ConfigService,
  HighlightUtil,
} from "../../assets/lib/kookit-extra-browser.min";
import { isReadingRawPDF } from "../common";
import type { KeywordJumpTarget } from "./types";
import { getIndexedBookChapters } from "./extract";

const normalizeForCompare = (text: string): string =>
  (text || "")
    .replace(/^…+|…+$/g, "")
    .replace(/\s+/g, "")
    .toLocaleLowerCase();

const collectBigrams = (text: string): Map<string, number> => {
  const map = new Map<string, number>();
  for (let i = 0; i < text.length - 1; i += 1) {
    const key = text.slice(i, i + 2);
    map.set(key, (map.get(key) || 0) + 1);
  }
  return map;
};

const countSharedBigrams = (a: string, b: string): number => {
  if (a.length < 2 || b.length < 2) return 0;
  const aMap = collectBigrams(a);
  const bMap = collectBigrams(b);
  let shared = 0;
  aMap.forEach((count, key) => {
    shared += Math.min(count, bMap.get(key) || 0);
  });
  return shared;
};

interface ParsedSearchResult {
  item: any;
  location: any;
}

interface DomJumpCandidate {
  el: HTMLElement;
  doc: Document;
  iframe: HTMLIFrameElement;
  score: number;
  exact: boolean;
}

const BLOCK_TAG_PATTERN =
  /^(P|DIV|LI|BLOCKQUOTE|H[1-6]|SECTION|ARTICLE|UL|OL|TABLE|TR|TD)$/;

const findBestBlockElementInDocument = (
  doc: Document,
  keyword: string,
  snippetText?: string
): { el: HTMLElement; score: number; exact: boolean } | null => {
  const keywordLower = (keyword || "").toLocaleLowerCase();
  const targetNorm = normalizeForCompare(snippetText || "");
  if (!doc?.body) return null;
  const elements = Array.from(
    doc.querySelectorAll("p,li,blockquote,h1,h2,h3,h4,h5,h6,pre,div")
  ) as HTMLElement[];
  let best: { el: HTMLElement; score: number; exact: boolean } | null =
    null;
  elements.forEach((el) => {
    const text = (el.textContent || "").trim();
    if (!text) return;
    const maxLen = Math.max(4000, (snippetText || "").length * 4);
    if (text.length > maxLen) return;
    if (
      Array.from(el.children).some((child) =>
        BLOCK_TAG_PATTERN.test(child.tagName)
      )
    ) {
      return;
    }
    const lower = text.toLocaleLowerCase();
    if (keywordLower && !lower.includes(keywordLower)) {
      return;
    }
    let score = 0;
    let exact = false;
    if (targetNorm) {
      const norm = normalizeForCompare(text);
      if (norm.includes(targetNorm)) {
        score += 400 + Math.min(norm.length, targetNorm.length);
        exact = true;
      } else if (
        targetNorm.includes(norm) &&
        norm.length >= Math.min(20, targetNorm.length * 0.6)
      ) {
        score += 400 + Math.min(norm.length, targetNorm.length);
        exact = true;
      } else {
        score += countSharedBigrams(norm, targetNorm) * 8;
      }
    } else {
      score += 1;
      exact = true;
    }
    if (
      score > 0 &&
      (!best ||
        (exact && !best.exact) ||
        (exact === best.exact && score > best.score))
    ) {
      best = { el, score, exact };
    }
  });
  return best;
};

const collectDomJumpCandidates = (
  keyword: string,
  snippetText?: string
): DomJumpCandidate[] => {
  const frames = Array.from(document.querySelectorAll("iframe"));
  const candidates: DomJumpCandidate[] = [];
  frames.forEach((frame) => {
    const iframe = frame as HTMLIFrameElement;
    let doc: Document | null = null;
    try {
      doc = iframe.contentDocument;
    } catch (error) {
      return;
    }
    if (!doc?.body) return;
    const best = findBestBlockElementInDocument(
      doc,
      keyword,
      snippetText
    );
    if (best) {
      candidates.push({
        el: best.el,
        doc,
        iframe,
        score: best.score,
        exact: best.exact,
      });
    }
  });
  candidates.sort((a, b) => b.score - a.score);
  return candidates;
};

const loadBudgetChapterDocument = async (
  entry: any
): Promise<Document | null> => {
  try {
    const section = entry?.text;
    if (!section || typeof section.load !== "function") return null;
    const chapterUrl = await section.load();
    if (!chapterUrl) return null;
    const response = await fetch(chapterUrl);
    const html = await response.text();
    return new DOMParser().parseFromString(html, "text/html");
  } catch (error) {
    return null;
  }
};

const estimateChapterIndexBySize = (
  chapterDocList: any[],
  ratio: number
): number => {
  if (!chapterDocList.length) return 0;
  const sizes = chapterDocList.map((entry) => {
    const size = Number(entry?.text?.size);
    return Number.isFinite(size) && size > 0 ? size : 1;
  });
  const total = sizes.reduce((sum, size) => sum + size, 0);
  if (!total) return 0;
  const targetSize = Math.max(0, Math.min(1, ratio)) * total;
  let cumulative = 0;
  for (let index = 0; index < sizes.length; index += 1) {
    cumulative += sizes[index];
    if (cumulative >= targetSize) return index;
  }
  return chapterDocList.length - 1;
};

const findChapterForTarget = async (
  chapterDocList: any[],
  keyword: string,
  snippetText: string,
  indexedChapters: { text: string }[]
): Promise<{
  index: number;
  entry: any;
  paragraphText: string;
  score: number;
  exact: boolean;
} | null> => {
  if (!Array.isArray(chapterDocList) || !chapterDocList.length) {
    return null;
  }
  const fullTextNorm = normalizeForCompare(
    indexedChapters.map((chapter) => chapter.text || "").join("\n")
  );
  if (!fullTextNorm) return null;
  const targetNorm = normalizeForCompare(snippetText || "");
  const keywordLower = (keyword || "").toLocaleLowerCase();
  let position = -1;
  if (targetNorm) {
    position = fullTextNorm.indexOf(targetNorm);
    if (position === -1) {
      const keywordPos = targetNorm.toLocaleLowerCase().indexOf(keywordLower);
      if (keywordPos !== -1) {
        const start = Math.max(0, keywordPos - 24);
        const probe = targetNorm.slice(start, start + 48);
        if (probe) {
          position = fullTextNorm.indexOf(probe);
        }
      }
    }
  }
  // 摘要片段可能来自旧索引、跨段截断或与正文空白格式不同；片段没命中时
  // 必须退回到关键词本身定位，不能据此判定“书籍里没有这个关键词”。
  if (position === -1 && keywordLower) {
    position = fullTextNorm.indexOf(keywordLower);
  }
  if (position === -1) return null;
  const ratio = position / fullTextNorm.length;
  const estimatedIndex = estimateChapterIndexBySize(
    chapterDocList,
    ratio
  );
  type ChapterMatch = {
    index: number;
    entry: any;
    paragraphText: string;
    score: number;
    exact: boolean;
  };
  const offsets = [0, -1, 1, -2, 2, -3, 3, -4, 4, -6, 6, -8, 8];
  const tried = new Set<number>();
  const tryChapter = async (
    index: number
  ): Promise<ChapterMatch | null> => {
    if (index < 0 || index >= chapterDocList.length || tried.has(index)) {
      return null;
    }
    tried.add(index);
    const doc = await loadBudgetChapterDocument(chapterDocList[index]);
    if (!doc) return null;
    const candidate = findBestBlockElementInDocument(
      doc,
      keyword,
      snippetText || undefined
    );
    if (!candidate) return null;
    const exact = snippetText ? candidate.exact : true;
    const score = snippetText ? candidate.score : 1;
    if (snippetText && !exact && candidate.score < 16) {
      return null;
    }
    return {
      index,
      entry: chapterDocList[index],
      paragraphText: (candidate.el.textContent || "").trim(),
      score,
      exact,
    };
  };
  const pickBetterChapter = (
    current: ChapterMatch | null,
    next: ChapterMatch | null
  ): ChapterMatch | null => {
    if (!next) return current;
    if (
      !current ||
      (next.exact && !current.exact) ||
      (next.exact === current.exact && next.score > current.score)
    ) {
      return next;
    }
    return current;
  };
  let best: ChapterMatch | null = null;
  for (const offset of offsets) {
    best = pickBetterChapter(
      best,
      await tryChapter(estimatedIndex + offset)
    );
    if (best?.exact) break;
  }
  // 章节大小差异很大时按比例估算可能偏离实际章节；关键词已经确认在全文
  // 中存在，就继续向两边找完所有章节，避免误报“定位不到”。
  if (!best) {
    for (let distance = 9; distance < chapterDocList.length; distance++) {
      best = pickBetterChapter(
        best,
        await tryChapter(estimatedIndex - distance)
      );
      if (best) break;
      best = pickBetterChapter(
        best,
        await tryChapter(estimatedIndex + distance)
      );
      if (best) break;
    }
  }
  return best;
};

const findJumpScroller = (
  iframe: HTMLIFrameElement
): HTMLElement | null => {
  let parent = iframe.parentElement;
  while (parent) {
    const style = parent.ownerDocument.defaultView?.getComputedStyle(parent);
    if (
      parent.scrollHeight > parent.clientHeight + 4 &&
      (parent.classList.contains("html-viewer-page") ||
        style?.overflowY === "auto" ||
        style?.overflowY === "scroll")
    ) {
      return parent;
    }
    parent = parent.parentElement;
  }
  return null;
};

const clearJumpHighlights = () => {
  const frames = Array.from(document.querySelectorAll("iframe"));
  frames.forEach((frame) => {
    try {
      const doc = (frame as HTMLIFrameElement).contentDocument;
      if (!doc) return;
      doc
        .querySelectorAll('span[data-keyword-jump="1"]')
        .forEach((span) => {
          const parent = span.parentNode;
          if (!parent) return;
          while (span.firstChild) {
            parent.insertBefore(span.firstChild, span);
          }
          parent.removeChild(span);
          (parent as HTMLElement).normalize?.();
        });
    } catch (error) {
      // ignore cross-frame cleanup failures
    }
  });
};

const highlightJumpTarget = (
  candidate: DomJumpCandidate,
  keyword: string,
  styleText: string
) => {
  const keywordLower = (keyword || "").toLocaleLowerCase();
  if (!keywordLower) return;
  clearJumpHighlights();
  const { el, doc } = candidate;
  const walker = doc.createTreeWalker(el, NodeFilter.SHOW_TEXT);
  const textNodes: Text[] = [];
  while (walker.nextNode()) {
    textNodes.push(walker.currentNode as Text);
  }
  textNodes.forEach((node) => {
    const text = node.nodeValue || "";
    const lower = text.toLocaleLowerCase();
    let index = lower.indexOf(keywordLower);
    if (index === -1) return;
    const fragment = doc.createDocumentFragment();
    let position = 0;
    while (index !== -1) {
      if (index > position) {
        fragment.appendChild(
          doc.createTextNode(text.slice(position, index))
        );
      }
      const span = doc.createElement("span");
      span.className =
        "kookit-highlight-text keyword-search-jump-highlight";
      span.setAttribute("data-keyword-jump", "1");
      if (styleText) {
        span.setAttribute("style", styleText);
      }
      span.textContent = text.slice(index, index + keyword.length);
      fragment.appendChild(span);
      position = index + keyword.length;
      index = lower.indexOf(keywordLower, position);
    }
    if (position < text.length) {
      fragment.appendChild(doc.createTextNode(text.slice(position)));
    }
    node.parentNode?.replaceChild(fragment, node);
  });
};

const scrollDomTargetIntoView = (candidate: DomJumpCandidate) => {
  const { el, doc, iframe } = candidate;
  const scroller = findJumpScroller(iframe);
  const rect = el.getBoundingClientRect();
  if (scroller) {
    const scrollerRect = scroller.getBoundingClientRect();
    const iframeRect = iframe.getBoundingClientRect();
    const targetTop =
      scroller.scrollTop +
      (iframeRect.top - scrollerRect.top) +
      rect.top;
    scroller.scrollTop = Math.max(
      0,
      targetTop - scroller.clientHeight * 0.3
    );
    return;
  }
  const win = doc.defaultView;
  if (win) {
    const targetTop = win.scrollY + rect.top;
    win.scrollTo({
      top: Math.max(0, targetTop - win.innerHeight * 0.3),
      behavior: "auto",
    });
  }
  try {
    el.scrollIntoView({ block: "center" });
  } catch (error) {
    // ignore
  }
};

const parseCfi = (item: any): any => {
  try {
    if (typeof item?.cfi === "string") {
      return JSON.parse(item.cfi) || {};
    }
    if (item?.cfi && typeof item.cfi === "object") {
      return item.cfi;
    }
  } catch (error) {
    // 忽略单条异常 cfi，继续匹配其它结果
  }
  return {};
};

export const pickBestSearchResult = (
  searchResults: any[],
  target: { chapter?: string; snippetText?: string }
): ParsedSearchResult | null => {
  if (!Array.isArray(searchResults) || searchResults.length === 0) {
    return null;
  }
  const targetChapter = (target.chapter || "").trim().toLocaleLowerCase();
  const targetText = normalizeForCompare(target.snippetText || "");
  let best: ParsedSearchResult | null = null;
  let bestScore = -1;

  for (const item of searchResults) {
    const location = parseCfi(item);
    const chapter = String(location.chapterTitle || "")
      .trim()
      .toLocaleLowerCase();
    let score = 0;
    if (targetChapter && chapter) {
      if (chapter === targetChapter) {
        score += 1000;
      } else if (
        chapter.includes(targetChapter) ||
        targetChapter.includes(chapter)
      ) {
        score += 600;
      }
    }
    const paragraphText = normalizeForCompare(
      location.text || item?.excerpt || ""
    );
    if (targetText && paragraphText) {
      if (
        paragraphText.includes(targetText) ||
        targetText.includes(paragraphText)
      ) {
        score += 400 + Math.min(paragraphText.length, targetText.length);
      } else {
        score += countSharedBigrams(paragraphText, targetText) * 8;
      }
    } else if (!targetText) {
      score += 1;
    }
    if (score > bestScore) {
      bestScore = score;
      best = { item, location };
    }
  }

  return best;
};

export const resolveSnippetKeyword = (
  snippet: { keyword?: string; text?: string },
  keywords: string[] = []
): string => {
  if (snippet.keyword) return snippet.keyword;
  const lowerText = (snippet.text || "").toLocaleLowerCase();
  return (
    keywords.find((keyword) =>
      lowerText.includes(keyword.toLocaleLowerCase())
    ) ||
    keywords[0] ||
    ""
  );
};

export const jumpToKeywordInBook = async (options: {
  htmlBook: any;
  currentBook?: any;
  target: KeywordJumpTarget;
  keywords?: string[];
}): Promise<boolean> => {
  const { htmlBook, currentBook, target, keywords = [] } = options;
  const rendition = htmlBook?.rendition;
  const keyword =
    target.keyword ||
    resolveSnippetKeyword({ text: target.snippetText }, keywords) ||
    keywords[0] ||
    "";
  if (!keyword) return false;
  let jumpStyle = "";
  try {
    const highlightUtil = new HighlightUtil(ConfigService);
    jumpStyle = highlightUtil.buildSearchHighlightStyle(
      currentBook?.format ? isReadingRawPDF(currentBook) : false,
      ConfigService.getReaderConfig("textOrientation") === "vertical"
    );
  } catch (styleError) {
    jumpStyle = "";
  }
  try {
    const candidates = collectDomJumpCandidates(
      keyword,
      target.snippetText
    );
    const bestCandidate = candidates[0];
    if (bestCandidate) {
      const hasSnippet = Boolean(
        target.snippetText && normalizeForCompare(target.snippetText)
      );
      if (!hasSnippet || bestCandidate.exact) {
        scrollDomTargetIntoView(bestCandidate);
        highlightJumpTarget(bestCandidate, keyword, jumpStyle);
        return true;
      }
    }
    if (document.querySelector(".scrolling-html-viewer-page")) {
      const chapterDocList = rendition?.chapterDocList;
      if (
        currentBook &&
        Array.isArray(chapterDocList) &&
        chapterDocList.length > 0 &&
        typeof rendition?.goToPosition === "function"
      ) {
        try {
          const { chapters } = await getIndexedBookChapters(
            currentBook
          );
          const found = await findChapterForTarget(
            chapterDocList,
            keyword,
            target.snippetText || "",
            chapters
          );
          if (found) {
            await rendition.goToPosition(
              JSON.stringify({
                text: found.paragraphText,
                chapterTitle: found.entry?.label || "",
                chapterDocIndex: found.index,
                chapterHref: found.entry?.href || "",
                count: "ignore",
                percentage: "",
                page: "",
              })
            );
            const after = collectDomJumpCandidates(
              keyword,
              target.snippetText
            )[0];
            if (after) {
              scrollDomTargetIntoView(after);
              highlightJumpTarget(after, keyword, jumpStyle);
            } else {
              try {
                rendition.highlightSearchNode?.(keyword, jumpStyle);
              } catch (highlightError) {
                // ignore
              }
            }
            return true;
          }
        } catch (chapterJumpError) {
          console.warn("按章节定位全书搜索命中失败:", chapterJumpError);
        }
      }
      // 章节估算失败时继续走阅读器自身的搜索定位，不能直接判定为不存在。
    }
    if (rendition && typeof rendition.doSearch === "function") {
      try {
        const searchResults = await rendition.doSearch(keyword);
        const matched = pickBestSearchResult(searchResults, target);
        if (matched) {
          const bookLocation = matched.location;
          await rendition.goToPosition(
            JSON.stringify({
              text: bookLocation.text,
              chapterTitle: bookLocation.chapterTitle,
              chapterDocIndex: bookLocation.chapterDocIndex,
              chapterHref: bookLocation.chapterHref,
              count: Object.prototype.hasOwnProperty.call(bookLocation, "cfi")
                ? "ignore"
                : bookLocation.count,
              percentage: bookLocation.percentage,
              cfi: bookLocation.cfi,
              page: bookLocation.page,
            })
          );
          try {
            rendition.highlightSearchNode(
              bookLocation.keyword || keyword,
              jumpStyle
            );
          } catch (highlightError) {
            console.warn("高亮全书搜索命中词失败:", highlightError);
          }
          return true;
        }
      } catch (searchError) {
        console.warn("调用阅读器搜索定位关键词失败:", searchError);
      }
    }
    if (bestCandidate) {
      scrollDomTargetIntoView(bestCandidate);
      highlightJumpTarget(bestCandidate, keyword, jumpStyle);
      return true;
    }
    return false;
  } catch (error) {
    console.warn("跳转到全书搜索关键词位置失败:", error);
    const fallback = collectDomJumpCandidates(keyword, target.snippetText)[0];
    if (fallback) {
      scrollDomTargetIntoView(fallback);
      highlightJumpTarget(fallback, keyword, jumpStyle);
      return true;
    }
    return false;
  }
};

export const parseKeywordJumpFromHash = (
  hash: string,
  bookKey?: string
): KeywordJumpTarget | null => {
  if (!hash) return null;
  const match = hash.match(/[?&]keywordJump=([^&#]*)/);
  if (!match?.[1]) return null;
  try {
    const parsed = JSON.parse(decodeURIComponent(match[1]));
    if (!parsed || typeof parsed !== "object") return null;
    if (bookKey && parsed.bookKey && parsed.bookKey !== bookKey) return null;
    return {
      bookKey: String(parsed.bookKey || bookKey || ""),
      keyword: String(parsed.keyword || ""),
      chapter: parsed.chapter ? String(parsed.chapter) : undefined,
      snippetText: parsed.snippetText
        ? String(parsed.snippetText)
        : undefined,
    };
  } catch (error) {
    console.warn("解析全书搜索跳转参数失败:", error);
    return null;
  }
};

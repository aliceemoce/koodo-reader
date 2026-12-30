import {
  ConfigService,
  HighlightUtil,
} from "../../assets/lib/kookit-extra-browser.min";
import { isReadingRawPDF } from "../common";
import type { KeywordJumpTarget } from "./types";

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
}

const BLOCK_TAG_PATTERN =
  /^(P|DIV|LI|BLOCKQUOTE|H[1-6]|SECTION|ARTICLE|UL|OL|TABLE|TR|TD)$/;

const collectDomJumpCandidates = (
  keyword: string,
  snippetText?: string
): DomJumpCandidate[] => {
  const keywordLower = (keyword || "").toLocaleLowerCase();
  const targetNorm = normalizeForCompare(snippetText || "");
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
    const elements = Array.from(
      doc.querySelectorAll(
        "p,li,blockquote,h1,h2,h3,h4,h5,h6,pre,div"
      )
    ) as HTMLElement[];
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
      if (targetNorm) {
        const norm = normalizeForCompare(text);
        if (
          norm.includes(targetNorm) ||
          targetNorm.includes(norm)
        ) {
          score += 400 + Math.min(norm.length, targetNorm.length);
        } else {
          score += countSharedBigrams(norm, targetNorm) * 8;
        }
      } else {
        score += 1;
      }
      if (score > 0) {
        candidates.push({ el, doc, iframe, score });
      }
    });
  });
  candidates.sort((a, b) => b.score - a.score);
  return candidates;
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
      if (!hasSnippet || bestCandidate.score >= 16) {
        scrollDomTargetIntoView(bestCandidate);
        highlightJumpTarget(bestCandidate, keyword, jumpStyle);
        return true;
      }
    }
    if (document.querySelector(".scrolling-html-viewer-page")) {
      return false;
    }
    if (!rendition || typeof rendition.doSearch !== "function") {
      if (bestCandidate) {
        scrollDomTargetIntoView(bestCandidate);
        highlightJumpTarget(bestCandidate, keyword, jumpStyle);
        return true;
      }
      return false;
    }
    const searchResults = await rendition.doSearch(keyword);
    const matched = pickBestSearchResult(searchResults, target);
    if (!matched) return false;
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
      rendition.highlightSearchNode(bookLocation.keyword || keyword, jumpStyle);
    } catch (highlightError) {
      console.warn("高亮全书搜索命中词失败:", highlightError);
    }
    return true;
  } catch (error) {
    console.warn("跳转到全书搜索关键词位置失败:", error);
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

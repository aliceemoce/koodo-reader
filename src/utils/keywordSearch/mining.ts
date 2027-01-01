import { requestAICompletion } from "../request/aiCompletion";
import { getSearchAIModel } from "./ai";
import { KeywordSearchBook } from "./types";

export interface KeywordPlan {
  attribute?: string;
  seeds: string[];
  candidates: string[];
}

export type KeywordCandidateRole =
  "seed" | "attribute" | "suggested" | "weak" | "noise";

export interface KeywordCandidateStat {
  keyword: string;
  role: KeywordCandidateRole;
  books: number;
  hits: number;
  targetBooks: number;
  coverage: number;
  precision: number;
  lift: number;
  sample?: {
    bookKey: string;
    bookName: string;
    text: string;
  };
}

export interface KeywordMiningResult {
  requirement: string;
  attribute?: string;
  seeds: string[];
  candidates: KeywordCandidateStat[];
  scannedBooks: number;
  totalBooks: number;
  skippedBooks: number;
  positiveBooks: number;
  baseRate: number;
  minAttributeBooks: number;
  minSuggestedBooks: number;
  minAttributePrecision: number;
  hitBookKeys: Record<string, string[]>;
  updatedAt: number;
}

export interface KeywordMiningProgress {
  current: number;
  total: number;
}

interface WorkerBookResult {
  bookKey: string;
  hits: Record<string, number>;
}

interface WorkerSample {
  bookKey: string;
  keyword: string;
  text: string;
}

const cleanKeyword = (value: unknown): string =>
  String(value || "")
    .replace(/^[\s"'“”‘’`*•\-\d.、)）(（\[\]【】]+/, "")
    .replace(/[\s"'“”‘’`,，。；;：:、)）(（\[\]【】]+$/, "")
    .trim();

// AI 容易把“脚部特写 / 腿部细节 / 足弓描写”这类评论或概括词当成正文词。
// 这些词通常只出现在写作说明里，不能作为正文检索词；优先还原成核心词，
// 还原不了就丢弃。
const META_KEYWORD_SUFFIX =
  /(描写|特写|细节|刻画|镜头|画面|场景|桥段|设定|属性|标签)$/u;

const normalizePlanKeyword = (value: unknown): string => {
  const keyword = cleanKeyword(value);
  if (!keyword) return "";
  const normalized = cleanKeyword(keyword.replace(META_KEYWORD_SUFFIX, ""));
  if (normalized !== keyword) {
    return normalized.length >= 2 && normalized.length <= 8 ? normalized : "";
  }
  return keyword.length <= 12 ? keyword : "";
};

const splitKeywordList = (value: unknown): string[] => {
  const raw = Array.isArray(value) ? value : [value];
  const out: string[] = [];
  raw.forEach((item) => {
    String(item || "")
      .split(/[\s,，、;；\n]+/u)
      .map(cleanKeyword)
      .filter((item) => item.length >= 1 && item.length <= 12)
      .forEach((item) => out.push(item));
  });
  return out;
};

const uniqueKeywords = (items: string[]): string[] => {
  const seen = new Set<string>();
  const result: string[] = [];
  for (const item of items) {
    const keyword = cleanKeyword(item);
    if (!keyword) continue;
    const key = keyword.toLocaleLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    result.push(keyword);
  }
  return result;
};

const cleanAttribute = (value: unknown): string =>
  String(value || "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 140);

// 这些词在多数需求里只是场景/泛身体词，单独拿来做种子会把目标书圈得过大。
// 只有 AI 同时给出了至少两个更具体的核心种子时，才把它们降为候选词。
const GENERIC_SEED_WORDS = new Set([
  "脚",
  "脚部",
  "足部",
  "脚趾",
  "脚趾头",
  "脚踝",
  "脚丫",
  "腿",
  "双腿",
  "小腿",
  "大腿",
  "丝袜",
  "白丝",
  "黑丝",
  "肉丝",
  "袜子",
  "高跟鞋",
  "鞋子",
  "女人",
  "女孩",
  "女性",
  "女主",
  "主角",
]);

const isSeedVariant = (keyword: string, seeds: string[]): boolean => {
  const value = keyword.toLocaleLowerCase();
  return seeds.some((seed) => {
    const anchor = seed.toLocaleLowerCase();
    if (!anchor || anchor === value) return false;
    return value.includes(anchor) || anchor.includes(value);
  });
};

const refinePlanKeywords = (
  seedInput: string[],
  candidateInput: string[]
): KeywordPlan => {
  const allSeeds = uniqueKeywords(seedInput).slice(0, 4);
  const specificSeeds = allSeeds.filter(
    (item) => !GENERIC_SEED_WORDS.has(item.toLocaleLowerCase())
  );
  const demotedSeeds =
    specificSeeds.length >= 2 && specificSeeds.length < allSeeds.length
      ? allSeeds.filter(
          (item) => GENERIC_SEED_WORDS.has(item.toLocaleLowerCase())
        )
      : [];
  const seeds = demotedSeeds.length ? specificSeeds : allSeeds;
  const seedKeys = new Set(seeds.map((item) => item.toLocaleLowerCase()));
  const candidates = uniqueKeywords([...candidateInput, ...demotedSeeds])
    .filter((item) => !seedKeys.has(item.toLocaleLowerCase()))
    .filter((item) => !isSeedVariant(item, allSeeds))
    .slice(0, 18);
  return { seeds, candidates };
};

export const parseAIKeywordPlanResponse = (response: string): KeywordPlan => {
  const cleaned = String(response || "")
    .replace(/<think>[\s\S]*?<\/think>/gi, "")
    .replace(/```(?:json)?/gi, "")
    .trim();
  const start = cleaned.indexOf("{");
  const end = cleaned.lastIndexOf("}");
  if (start >= 0 && end > start) {
    try {
      const parsed = JSON.parse(cleaned.slice(start, end + 1));
      const refined = refinePlanKeywords(
        splitKeywordList(parsed.seeds).map(normalizePlanKeyword),
        splitKeywordList(parsed.candidates).map(normalizePlanKeyword)
      );
      if (refined.seeds.length || refined.candidates.length) {
        return {
          attribute: cleanAttribute(parsed.attribute),
          seeds: refined.seeds.length
            ? refined.seeds
            : refined.candidates.slice(0, 2),
          candidates: refined.candidates.slice(0, 18),
        };
      }
    } catch (error) {
      // 回退到按行解析
    }
  }
  const all = uniqueKeywords(
    splitKeywordList(cleaned).map(normalizePlanKeyword)
  );
  const refined = refinePlanKeywords(all.slice(0, 2), all.slice(2, 20));
  return {
    seeds: refined.seeds,
    candidates: refined.candidates,
  };
};

export const buildFallbackKeywordPlan = (requirement: string): KeywordPlan => {
  const text = String(requirement || "").trim();
  const keywords = uniqueKeywords(
    text
      .split(
        /[\s,，。；;、!?！？]+|关于|描写|情节|主角|有|和|与|找|的|书|小说/u
      )
      .map(cleanKeyword)
      .filter((item) => item.length >= 1 && item.length <= 12)
      .filter(
        (item) => !/^[的了和与及或是有在把被对为以之其这那]+$/u.test(item)
      )
  ).slice(0, 8);
  return {
    seeds: keywords.slice(0, 4),
    candidates: keywords.slice(4),
  };
};

export const hasKeywordMiningAIModel = (): boolean =>
  Boolean(getSearchAIModel());

export const analyzeKeywordRequirementWithAI = async (
  requirement: string
): Promise<KeywordPlan> => {
  const model = getSearchAIModel();
  if (!model) {
    throw new Error("请先在 设置 → AI 服务 中配置本地模型或 API Key");
  }
  const input = String(requirement || "").trim();
  if (!input) {
    throw new Error("请先输入想找的书或属性描述");
  }
  const prompt = `你是电子书全文检索分析助手。用户想找具有某种“目标属性”的小说。只输出 JSON，不要解释、不要 markdown：
{"attribute":"一句话目标属性","seeds":["2到4个高纯度锚点词"],"candidates":["6到12个待验证候选词"]}
标准：
- 只要书里字面出现任意一个 seed，就认为它属于目标书；所以 seeds 必须是精确、有区分度的核心词，不能是场景、服饰或泛身体词。
- 需求里列举多个词时，优先把最具体、最能单独代表属性的词放进 seeds；丝袜、袜子、高跟鞋、脚、腿、脚踝、脚趾这类词应放 candidates，不要放 seeds。
- candidates 不能重复 seed，不能包含 seed 或成为 seed 的子串；必须是小说正文里自然连续出现的字面词，长度 1 到 8 个字。
- 不要输出“脚部特写”“腿部细节”“足弓描写”这类评论、概括或写作术语。
- 示例：需求“找有足控福利描写，重点是玉足、丝袜、足弓、美足、脚趾、脚踝的小说” → {"attribute":"正文有对女性足部的审美或恋足向描写","seeds":["玉足","美足","嫩足"],"candidates":["足弓","脚趾","脚心","脚背","脚踝","脚丫","脚部","足部","丝袜","白丝","高跟鞋"]}
用户需求：${input}`;
  const response = await requestAICompletion(model, prompt, {
    forceDisableThinking: true,
  });
  const plan = parseAIKeywordPlanResponse(response);
  if (!plan.seeds.length && !plan.candidates.length) {
    throw new Error("AI 未返回可用关键词，请换个描述再试");
  }
  return plan;
};

interface BookTextIndexRecord {
  compressedChapters?: Uint8Array | ArrayBuffer;
}

const openBookTextIndexKeys = async (): Promise<string[]> => {
  if (typeof indexedDB === "undefined") return [];
  return await new Promise<string[]>((resolve, reject) => {
    const request = indexedDB.open("koodo-reader-keyword-search");
    request.onerror = () => reject(request.error);
    request.onsuccess = () => {
      const db = request.result;
      try {
        const tx = db.transaction("book_text_index", "readonly");
        const store = tx.objectStore("book_text_index");
        const keyRequest = store.getAllKeys();
        keyRequest.onerror = () => reject(keyRequest.error);
        keyRequest.onsuccess = () => {
          resolve(
            (keyRequest.result || []).map((key) => String(key)).filter(Boolean)
          );
          db.close();
        };
      } catch (error) {
        db.close();
        reject(error);
      }
    };
  });
};

const WORKER_SOURCE = `
let cancelled = false;
self.onmessage = async (event) => {
  const data = event && event.data;
  if (data && data.type === "cancel") {
    cancelled = true;
    return;
  }
  if (!data || !Array.isArray(data.keys)) return;
  const keys = data.keys;
  const keywords = Array.isArray(data.keywords) ? data.keywords : [];
  const hasLatin = keywords.some((keyword) => /[A-Za-z\\u00C0-\\u024F\\u0370-\\u03FF\\u0400-\\u04FF]/.test(keyword));
  const results = [];
  const samples = [];
  const sampleCounts = {};
  let scanned = 0;
  try {
    const db = await new Promise((resolve, reject) => {
      const request = indexedDB.open("koodo-reader-keyword-search");
      request.onerror = () => reject(request.error);
      request.onsuccess = () => resolve(request.result);
    });
    const BATCH_SIZE = 20;
    const fetchBatch = async (batchKeys) => {
      try {
        return await new Promise((resolve) => {
          const tx = db.transaction("book_text_index", "readonly");
          const store = tx.objectStore("book_text_index");
          const out = new Array(batchKeys.length).fill(null);
          let settled = 0;
          batchKeys.forEach((key, index) => {
            try {
              const request = store.get(key);
              request.onsuccess = () => {
                out[index] = request.result || null;
                settled += 1;
                if (settled === batchKeys.length) resolve(out);
              };
              request.onerror = () => {
                settled += 1;
                if (settled === batchKeys.length) resolve(out);
              };
            } catch (error) {
              settled += 1;
              if (settled === batchKeys.length) resolve(out);
            }
          });
          if (!batchKeys.length) resolve(out);
        });
      } catch (error) {
        return new Array(batchKeys.length).fill(null);
      }
    };
    for (let batchStart = 0; batchStart < keys.length; batchStart += BATCH_SIZE) {
      if (cancelled) break;
      const batchKeys = keys.slice(batchStart, batchStart + BATCH_SIZE);
      const records = await fetchBatch(batchKeys);
      for (let indexInBatch = 0; indexInBatch < batchKeys.length; indexInBatch += 1) {
        if (cancelled) break;
        const key = batchKeys[indexInBatch];
        const record = records[indexInBatch];
        try {
          if (record && record.compressedChapters) {
            let chapters = null;
            try {
              const compressed = record.compressedChapters instanceof Uint8Array
                ? record.compressedChapters
                : new Uint8Array(record.compressedChapters);
              const stream = new Blob([compressed]).stream().pipeThrough(new DecompressionStream("deflate"));
              const buffer = await new Response(stream).arrayBuffer();
              const parsed = JSON.parse(new TextDecoder().decode(buffer));
              if (Array.isArray(parsed)) chapters = parsed;
            } catch (error) {
              chapters = null;
            }
            if (chapters && chapters.length) {
              const text = chapters.map((chapter) => (chapter && chapter.text) || "").join("\\n");
              if (text) {
                scanned += 1;
                const haystack = hasLatin ? text.toLocaleLowerCase() : text;
                const hits = {};
                for (const keyword of keywords) {
                  if (!keyword) continue;
                  const needle = hasLatin ? keyword.toLocaleLowerCase() : keyword;
                  let index = haystack.indexOf(needle);
                  if (index === -1) continue;
                  const first = index;
                  let count = 0;
                  while (index !== -1) {
                    count += 1;
                    index = haystack.indexOf(needle, index + needle.length);
                  }
                  if (count > 0) {
                    hits[keyword] = count;
                    const sampleCount = sampleCounts[keyword] || 0;
                    if (sampleCount < 2) {
                      const start = Math.max(0, first - 42);
                      const end = Math.min(text.length, first + needle.length + 66);
                      const snippet = text.slice(start, end).replace(/\\s+/g, " ").trim();
                      if (snippet) {
                        samples.push({
                          bookKey: key,
                          keyword,
                          text: (start > 0 ? "…" : "") + snippet + (end < text.length ? "…" : ""),
                        });
                        sampleCounts[keyword] = sampleCount + 1;
                      }
                    }
                  }
                }
                if (Object.keys(hits).length) {
                  results.push({ bookKey: key, hits });
                }
              }
            }
          }
        } catch (error) {
          // 单本书读取失败不影响整库统计
        }
      }
      const processed = Math.min(keys.length, batchStart + batchKeys.length);
      self.postMessage({ type: "progress", processed, total: keys.length });
    }
    try { db.close(); } catch (error) {}
    self.postMessage({ type: "done", cancelled, results, samples, scanned });
  } catch (error) {
    self.postMessage({ type: "error", message: String((error && error.message) || error) });
  }
};
`;

interface RawScanResult {
  results: WorkerBookResult[];
  samples: WorkerSample[];
  scannedBooks: number;
}

const scanBookTextIndex = async (options: {
  keys: string[];
  keywords: string[];
  onProgress?: (progress: KeywordMiningProgress) => void;
  shouldCancel?: () => boolean;
}): Promise<RawScanResult> => {
  const { keys, keywords, onProgress, shouldCancel } = options;
  if (!keys.length) {
    return { results: [], samples: [], scannedBooks: 0 };
  }
  const cpu =
    (typeof navigator !== "undefined" && navigator.hardwareConcurrency) || 4;
  const workerCount = Math.max(
    1,
    Math.min(8, Math.min(cpu - 1 || 2, Math.ceil(keys.length / 80)))
  );
  const chunkSize = Math.ceil(keys.length / workerCount);
  const slices: string[][] = [];
  for (let i = 0; i < workerCount; i += 1) {
    const slice = keys.slice(i * chunkSize, (i + 1) * chunkSize);
    if (slice.length) slices.push(slice);
  }
  const workerUrl = URL.createObjectURL(
    new Blob([WORKER_SOURCE], { type: "text/javascript" })
  );
  const workers: Worker[] = [];
  const perWorkerProcessed = new Map<Worker, number>();
  let totalProcessed = 0;
  let cancelSent = false;
  const cancelTimer = window.setInterval(() => {
    if (!cancelSent && shouldCancel?.()) {
      cancelSent = true;
      workers.forEach((worker) => {
        try {
          worker.postMessage({ type: "cancel" });
        } catch (error) {}
      });
    }
  }, 300);

  try {
    const results = await Promise.all(
      slices.map(
        (slice) =>
          new Promise<RawScanResult>((resolve, reject) => {
            const worker = new Worker(workerUrl);
            workers.push(worker);
            const finish = (value: RawScanResult) => {
              try {
                worker.terminate();
              } catch (error) {}
              resolve(value);
            };
            worker.onmessage = (event) => {
              const message = event.data;
              if (!message) return;
              if (message.type === "progress") {
                const previous = perWorkerProcessed.get(worker) || 0;
                const processed = Number(message.processed) || 0;
                totalProcessed += Math.max(0, processed - previous);
                perWorkerProcessed.set(worker, processed);
                onProgress?.({
                  current: Math.min(keys.length, totalProcessed),
                  total: keys.length,
                });
                return;
              }
              if (message.type === "done") {
                finish({
                  results: Array.isArray(message.results)
                    ? message.results
                    : [],
                  samples: Array.isArray(message.samples)
                    ? message.samples
                    : [],
                  scannedBooks: Number(message.scanned) || 0,
                });
                return;
              }
              if (message.type === "error") {
                try {
                  worker.terminate();
                } catch (error) {}
                reject(
                  new Error(String(message.message || "扫描正文索引失败"))
                );
              }
            };
            worker.onerror = (error) => {
              try {
                worker.terminate();
              } catch (inner) {}
              reject(new Error(error.message || "扫描正文索引失败"));
            };
            worker.postMessage({ keys: slice, keywords });
          })
      )
    );
    const merged: RawScanResult = {
      results: [],
      samples: [],
      scannedBooks: 0,
    };
    results.forEach((item) => {
      merged.results.push(...item.results);
      merged.samples.push(...item.samples);
      merged.scannedBooks += item.scannedBooks;
    });
    if (cancelSent || shouldCancel?.()) {
      throw new Error("已停止统计");
    }
    return merged;
  } finally {
    window.clearInterval(cancelTimer);
    workers.forEach((worker) => {
      try {
        worker.terminate();
      } catch (error) {}
    });
    URL.revokeObjectURL(workerUrl);
  }
};

export interface ComputeKeywordStatsInput {
  requirement: string;
  attribute?: string;
  seeds: string[];
  candidates: string[];
  books: KeywordSearchBook[];
  totalBooks: number;
  scannedBooks: number;
  bookResults: WorkerBookResult[];
  samples: WorkerSample[];
}

const ROLE_ORDER: Record<KeywordCandidateRole, number> = {
  seed: 0,
  attribute: 1,
  suggested: 2,
  weak: 3,
  noise: 4,
};

export const computeKeywordMiningStats = (
  input: ComputeKeywordStatsInput
): KeywordMiningResult => {
  const refined = refinePlanKeywords(input.seeds, input.candidates);
  const seeds = refined.seeds;
  const seedKeys = new Set(seeds.map((keyword) => keyword.toLocaleLowerCase()));
  const candidates = refined.candidates;
  const keywords = [...seeds, ...candidates];
  const keywordSet = new Set(keywords);
  const bookNameMap = new Map(input.books.map((book) => [book.key, book.name]));

  const hitBookKeys: Record<string, string[]> = {};
  const hitsByKeyword: Record<string, number> = {};
  const booksByKeyword: Record<string, number> = {};
  keywords.forEach((keyword) => {
    hitBookKeys[keyword] = [];
    hitsByKeyword[keyword] = 0;
    booksByKeyword[keyword] = 0;
  });

  const positiveBookKeys = new Set<string>();
  input.bookResults.forEach((item) => {
    if (!item || !item.bookKey || !item.hits) return;
    const entries = Object.entries(item.hits).filter(
      ([keyword, count]) => keywordSet.has(keyword) && Number(count) > 0
    );
    let isPositive = false;
    entries.forEach(([keyword, count]) => {
      hitBookKeys[keyword].push(item.bookKey);
      booksByKeyword[keyword] += 1;
      hitsByKeyword[keyword] += Number(count) || 0;
      if (seedKeys.has(keyword.toLocaleLowerCase())) isPositive = true;
    });
    if (isPositive) positiveBookKeys.add(item.bookKey);
  });

  const scannedBooks = Math.max(0, input.scannedBooks);
  const totalBooks = Math.max(input.totalBooks, scannedBooks);
  const positiveBooks = positiveBookKeys.size;
  const baseRate = scannedBooks > 0 ? positiveBooks / scannedBooks : 0;
  // 目标越泛，越需要更高的精确率才能称为“高置信”；目标很稀有时，
  // 3 到 4 倍基线精确率伴随高提升度已经足以构成强证据。
  const minAttributePrecision = Math.max(
    0.6,
    Math.min(0.9, baseRate * 4)
  );

  const sampleMap = new Map<string, WorkerSample>();
  input.samples.forEach((sample) => {
    if (!sample || !keywordSet.has(sample.keyword)) return;
    if (!sampleMap.has(sample.keyword)) sampleMap.set(sample.keyword, sample);
  });
  const minAttributeBooks = Math.max(
    2,
    Math.min(30, Math.ceil(positiveBooks * 0.005))
  );
  const minSuggestedBooks = Math.max(
    2,
    Math.min(5, Math.ceil(positiveBooks * 0.001))
  );

  const stats: KeywordCandidateStat[] = keywords.map((keyword) => {
    const bookKeys = hitBookKeys[keyword] || [];
    const books = booksByKeyword[keyword] || 0;
    const hits = hitsByKeyword[keyword] || 0;
    const targetBooks = bookKeys.filter((key) =>
      positiveBookKeys.has(key)
    ).length;
    const coverage = positiveBooks > 0 ? targetBooks / positiveBooks : 0;
    const precision = books > 0 ? targetBooks / books : 0;
    const lift = baseRate > 0 ? precision / baseRate : 0;
    let role: KeywordCandidateRole = "weak";
    if (seedKeys.has(keyword.toLocaleLowerCase())) {
      role = "seed";
    } else if (
      books >= minAttributeBooks &&
      targetBooks >= minAttributeBooks &&
      precision >= minAttributePrecision &&
      lift >= 1.5
    ) {
      role = "attribute";
    } else if (
      books >= minSuggestedBooks &&
      targetBooks >= minSuggestedBooks &&
      precision >= 0.65 &&
      lift >= 1.3
    ) {
      role = "suggested";
    } else if (
      books >= Math.max(10, Math.round(scannedBooks * 0.2)) &&
      lift < 1.15
    ) {
      role = "noise";
    }
    const sample = sampleMap.get(keyword);
    return {
      keyword,
      role,
      books,
      hits,
      targetBooks,
      coverage,
      precision,
      lift,
      sample: sample
        ? {
            bookKey: sample.bookKey,
            bookName: bookNameMap.get(sample.bookKey) || sample.bookKey,
            text: sample.text,
          }
        : undefined,
    };
  });

  const visibleStats = stats.filter(
    (item) => item.role === "seed" || item.books > 0
  );
  visibleStats.sort((a, b) => {
    const roleDiff = ROLE_ORDER[a.role] - ROLE_ORDER[b.role];
    if (roleDiff !== 0) return roleDiff;
    if (b.lift !== a.lift) return b.lift - a.lift;
    if (b.targetBooks !== a.targetBooks) return b.targetBooks - a.targetBooks;
    return b.books - a.books;
  });

  return {
    requirement: input.requirement,
    attribute: cleanAttribute(input.attribute),
    seeds,
    candidates: visibleStats,
    scannedBooks,
    totalBooks,
    skippedBooks: Math.max(0, totalBooks - scannedBooks),
    positiveBooks,
    baseRate,
    minAttributeBooks,
    minSuggestedBooks,
    minAttributePrecision,
    hitBookKeys,
    updatedAt: Date.now(),
  };
};

export const buildKeywordMiningResult = async (options: {
  books: KeywordSearchBook[];
  requirement: string;
  plan: KeywordPlan;
  onProgress?: (progress: KeywordMiningProgress) => void;
  shouldCancel?: () => boolean;
}): Promise<KeywordMiningResult> => {
  const { books, requirement, plan, onProgress, shouldCancel } = options;
  const refined = refinePlanKeywords(plan.seeds, plan.candidates);
  const seeds = refined.seeds.slice(0, 4);
  const candidates = refined.candidates.slice(0, 18);
  const keywords = [...seeds, ...candidates];
  if (!keywords.length) {
    throw new Error("没有可用于统计的关键词");
  }
  const keys = await openBookTextIndexKeys();
  if (!keys.length) {
    throw new Error("还没有可统计的正文索引，请先执行一次全书搜索建立索引");
  }
  const scan = await scanBookTextIndex({
    keys,
    keywords,
    onProgress,
    shouldCancel,
  });
  return computeKeywordMiningStats({
    requirement,
    attribute: plan.attribute,
    seeds,
    candidates,
    books,
    totalBooks: books.length,
    scannedBooks: scan.scannedBooks,
    bookResults: scan.results,
    samples: scan.samples,
  });
};

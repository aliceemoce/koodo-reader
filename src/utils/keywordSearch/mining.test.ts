import { describe, expect, it, vi } from "vitest";

vi.mock("../request/aiCompletion", () => ({
  requestAICompletion: vi.fn(),
}));
vi.mock("./ai", () => ({
  getSearchAIModel: vi.fn(() => null),
}));

import {
  buildFallbackKeywordPlan,
  computeKeywordMiningStats,
  parseAIKeywordPlanResponse,
} from "./mining";
import { KeywordSearchBook } from "./types";

const makeBook = (key: string, name: string): KeywordSearchBook => ({
  key,
  name,
  author: "",
  format: "TXT",
});

describe("keyword mining", () => {
  it("parses AI JSON plans and deduplicates seeds and candidates", () => {
    const plan = parseAIKeywordPlanResponse(`<think>hidden</think>
\`\`\`json
{"attribute":"正文有对女性足部的审美描写","seeds":["玉足","美足","玉足","足弓描写"],"candidates":["玉足","嫩足","丝袜","足弓","丝袜","脚部特写","腿部细节","足弓描写","一个"]}
\`\`\``);
    expect(plan.attribute).toBe("正文有对女性足部的审美描写");
    expect(plan.seeds).toEqual(["玉足", "美足", "足弓"]);
    expect(plan.candidates).toEqual([
      "嫩足",
      "丝袜",
      "脚部",
      "腿部",
      "一个",
    ]);
  });

  it("demotes generic seeds and removes candidate variants of a seed", () => {
    const plan = parseAIKeywordPlanResponse(`{
      "attribute":"正文有足控福利描写",
      "seeds":["玉足","美足","丝袜","脚趾"],
      "candidates":["脚趾头","白丝","足弓","美足感","脚心"]
    }`);
    expect(plan.seeds).toEqual(["玉足", "美足"]);
    expect(plan.candidates).toContain("丝袜");
    expect(plan.candidates).toContain("脚趾");
    expect(plan.candidates).toContain("足弓");
    expect(plan.candidates).not.toContain("脚趾头");
    expect(plan.candidates).not.toContain("美足感");
  });

  it("builds a usable fallback plan without an AI model", () => {
    const plan = buildFallbackKeywordPlan("有玉足、嫩足、美足描写的小说");
    expect(plan.seeds).toContain("玉足");
    expect([...plan.seeds, ...plan.candidates]).toEqual(
      expect.arrayContaining(["嫩足", "美足"])
    );
  });

  it("computes coverage, precision, lift and confidence roles from corpus stats", () => {
    const books = Array.from({ length: 10 }, (_, index) =>
      makeBook(String(index + 1), `书${index + 1}`)
    );
    // 种子词命中 4 本目标书（1-4），全库基线 4/10 = 0.4
    const bookResults: Array<{
      bookKey: string;
      hits: Record<string, number>;
    }> = [
      { bookKey: "1", hits: { 种子: 2, 强属性词: 3, 弱属性词: 1, 噪声词: 2 } },
      { bookKey: "2", hits: { 种子: 1, 强属性词: 1, 噪声词: 1 } },
      { bookKey: "3", hits: { 种子: 1, 强属性词: 1, 噪声词: 1 } },
      { bookKey: "4", hits: { 种子: 1, 强属性词: 2, 弱属性词: 1, 噪声词: 1 } },
      { bookKey: "5", hits: { 弱属性词: 1, 噪声词: 1 } },
      { bookKey: "6", hits: { 噪声词: 1 } },
      { bookKey: "7", hits: { 噪声词: 1 } },
      { bookKey: "8", hits: { 噪声词: 1 } },
      { bookKey: "9", hits: { 噪声词: 1 } },
      { bookKey: "10", hits: { 噪声词: 1 } },
    ];
    const result = computeKeywordMiningStats({
      requirement: "有某种属性的书",
      seeds: ["种子"],
      candidates: ["强属性词", "弱属性词", "噪声词"],
      books,
      totalBooks: 10,
      scannedBooks: 10,
      bookResults,
      samples: [{ bookKey: "1", keyword: "强属性词", text: "样例片段" }],
    });
    const strong = result.candidates.find(
      (item) => item.keyword === "强属性词"
    )!;
    expect(strong.books).toBe(4);
    expect(strong.targetBooks).toBe(4);
    expect(strong.precision).toBe(1);
    expect(strong.coverage).toBe(1);
    expect(strong.lift).toBeCloseTo(2.5);
    expect(strong.role).toBe("attribute");
    expect(strong.sample?.bookName).toBe("书1");

    const weak = result.candidates.find((item) => item.keyword === "弱属性词")!;
    expect(weak.books).toBe(3);
    expect(weak.targetBooks).toBe(2);
    expect(weak.precision).toBeCloseTo(2 / 3);
    expect(weak.lift).toBeCloseTo(5 / 3);
    expect(weak.role).toBe("suggested");

    const noise = result.candidates.find((item) => item.keyword === "噪声词")!;
    expect(noise.precision).toBeCloseTo(0.4);
    expect(noise.lift).toBeCloseTo(1);
    expect(noise.role).toBe("noise");

    const seed = result.candidates.find((item) => item.keyword === "种子")!;
    expect(seed.role).toBe("seed");
    expect(result.positiveBooks).toBe(4);
  });

  it("does not treat tiny sample candidates as high-confidence attributes", () => {
    const total = 10000;
    const books = Array.from({ length: total }, (_, index) =>
      makeBook(String(index + 1), `书${index + 1}`)
    );
    const bookResults: Array<{
      bookKey: string;
      hits: Record<string, number>;
    }> = Array.from({ length: total }, (_, index) => ({
      bookKey: String(index + 1),
      hits: (index < 6000
        ? { 种子: 1, 常见属性词: 1 }
        : index < 6004
          ? { 稀有评论词: 1 }
          : {}) as Record<string, number>,
    }));
    const result = computeKeywordMiningStats({
      requirement: "测试稀有词",
      seeds: ["种子"],
      candidates: ["常见属性词", "稀有评论词"],
      books,
      totalBooks: total,
      scannedBooks: total,
      bookResults,
      samples: [],
    });
    const common = result.candidates.find((item) => item.keyword === "常见属性词")!;
    expect(common.role).toBe("attribute");
    const rare = result.candidates.find((item) => item.keyword === "稀有评论词")!;
    expect(rare.books).toBe(4);
    expect(rare.role).not.toBe("attribute");
    expect(rare.role).not.toBe("suggested");
  });
});

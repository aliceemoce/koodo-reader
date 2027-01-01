import { describe, expect, it } from "vitest";
import {
  buildBookFingerprint,
  buildDuplicateGroups,
  DedupBookInfo,
  digestChapterText,
  normalizeBookName,
  splitTxtChapters,
} from "./dedupe";

const makeBook = (
  key: string,
  chapters: string[],
  extra: Partial<DedupBookInfo> = {}
): DedupBookInfo => {
  const fp = buildBookFingerprint(chapters);
  return {
    key,
    name: extra.name ?? "测试书",
    format: "TXT",
    size: 1000,
    chapterCount: fp.chapterCount,
    totalChars: fp.totalChars,
    hashes: fp.hashes,
    ...extra,
  };
};

describe("digestChapterText", () => {
  it("忽略空白字符，正文相同则 hash 相同", () => {
    const a = digestChapterText("第一章 开头\n正文内容  \u3000 结束");
    const b = digestChapterText("第一章开头正文内容结束");
    expect(a.chars).toBe(11);
    expect(b.chars).toBe(11);
    expect(a.hash).toBe(b.hash);
  });

  it("正文不同则 hash 不同", () => {
    expect(digestChapterText("正文A").hash).not.toBe(
      digestChapterText("正文B").hash
    );
  });
});

describe("splitTxtChapters", () => {
  it("按章节标题切分，忽略标题前的前言", () => {
    const text =
      "书名：测试\n作者：某人\n\n第一章 开始\n正文一\n\n第二章 继续\n正文二\n";
    const chapters = splitTxtChapters(text);
    expect(chapters).toHaveLength(2);
    expect(chapters[0]).toContain("正文一");
    expect(chapters[1]).toContain("正文二");
  });

  it("没有章节标题时整篇作为一章", () => {
    const chapters = splitTxtChapters("这是一段没有章节标题的纯文本");
    expect(chapters).toHaveLength(1);
  });

  it("只有一个章节标题时整篇作为一章", () => {
    const chapters = splitTxtChapters("前言\n第一章 只有一章\n内容");
    expect(chapters).toHaveLength(1);
  });
});

describe("buildBookFingerprint", () => {
  it("空章节被忽略", () => {
    const fp = buildBookFingerprint(["正文", "   ", ""]);
    expect(fp.chapterCount).toBe(1);
    expect(fp.totalChars).toBe(2);
  });

  it("章节标题写法不同、或只有标题没有正文的空章节不影响正文比对", () => {
    const withEmptyChapter = splitTxtChapters(
      "第1章 开端\n正文一\n第2章 发展\n正文二\n第3章 多余标题\n第4章 结局\n正文三\n"
    );
    const withDifferentHeadings = splitTxtChapters(
      "第一章 开端\n正文一  \n第二章 发展\n\u3000正文二\n第三章 结局\n正文三\n"
    );
    const a = buildBookFingerprint(withEmptyChapter);
    const b = buildBookFingerprint(withDifferentHeadings);
    expect(a.chapterCount).toBe(3);
    expect(a.hashes).toBe(b.hashes);
    expect(a.totalChars).toBe(b.totalChars);
  });
});

describe("buildDuplicateGroups", () => {
  it("所有章节都一样的多本书只保留一本", () => {
    const books = [
      makeBook("1", ["第一章 A", "第二章 B"]),
      makeBook("2", ["第一章 A", "第二章 B"]),
      makeBook("3", ["第一章 A", "第二章 B"]),
    ];
    const groups = buildDuplicateGroups(books);
    expect(groups).toHaveLength(1);
    expect(groups[0].keepKeys).toHaveLength(1);
    expect(groups[0].removableCount).toBe(2);
    for (const member of groups[0].members) {
      if (member.role === "remove") {
        expect(member.relation).toBe("identical");
        expect(member.coveredBy).toBe(groups[0].keepKeys[0]);
      }
    }
  });

  it("章节数更多且文字覆盖其他本时，只保留最全的一本", () => {
    const books = [
      makeBook("small", ["第一章 A", "第二章 B"]),
      makeBook("big", ["第一章 A", "第二章 B", "第三章 C", "第四章 D"]),
    ];
    const groups = buildDuplicateGroups(books);
    expect(groups).toHaveLength(1);
    expect(groups[0].keepKeys).toEqual(["big"]);
    const removed = groups[0].members.filter((m) => m.role === "remove");
    expect(removed).toHaveLength(1);
    expect(removed[0].book.key).toBe("small");
    expect(removed[0].relation).toBe("covered");
    expect(removed[0].coveredBy).toBe("big");
    expect(removed[0].missingChapters).toBe(2);
  });

  it("互相不覆盖（内容有差异）时不给删除建议", () => {
    const books = [
      makeBook("v1", ["第一章 A", "第二章 B"]),
      makeBook("v2", ["第一章 A", "第二章 B改"]),
    ];
    expect(buildDuplicateGroups(books)).toHaveLength(0);
  });

  it("多本被同一本覆盖时全部列为可清理", () => {
    const books = [
      makeBook("a", ["第一章 A"]),
      makeBook("b", ["第一章 A", "第二章 B"]),
      makeBook("c", ["第一章 A", "第二章 B", "第三章 C"]),
    ];
    const groups = buildDuplicateGroups(books);
    expect(groups).toHaveLength(1);
    expect(groups[0].keepKeys).toEqual(["c"]);
    expect(groups[0].removableCount).toBe(2);
    expect(
      groups[0].members
        .filter((m) => m.role === "remove")
        .map((m) => m.book.key)
        .sort()
    ).toEqual(["a", "b"]);
  });

  it("章节完全相同但顺序不同也视为同一本", () => {
    const books = [
      makeBook("1", ["第一章 A", "第二章 B"]),
      makeBook("2", ["第二章 B", "第一章 A"]),
    ];
    const groups = buildDuplicateGroups(books);
    expect(groups).toHaveLength(1);
    expect(groups[0].removableCount).toBe(1);
  });

  it("等价书优先保留有阅读记录的一本", () => {
    const books = [
      makeBook("new", ["第一章 A"], { hasReading: false }),
      makeBook("read", ["第一章 A"], { hasReading: true }),
    ];
    const groups = buildDuplicateGroups(books);
    expect(groups[0].keepKeys).toEqual(["read"]);
  });

  it("两个互不覆盖的极大版本共存时，只清理被它们覆盖的小版本", () => {
    const books = [
      makeBook("base", ["第一章 A"]),
      makeBook("left", ["第一章 A", "第二章 B"]),
      makeBook("right", ["第一章 A", "第二章 C"]),
    ];
    const groups = buildDuplicateGroups(books);
    expect(groups).toHaveLength(1);
    expect([...groups[0].keepKeys].sort()).toEqual(["left", "right"]);
    expect(groups[0].removableCount).toBe(1);
    expect(
      groups[0].members.find((m) => m.role === "remove")?.book.key
    ).toBe("base");
  });

  it("不同名的书不进入同一候选组", () => {
    const books = [
      makeBook("1", ["第一章 A"], { name: "书一" }),
      makeBook("2", ["第一章 A"], { name: "书二" }),
    ];
    expect(buildDuplicateGroups(books)).toHaveLength(0);
  });

  it("书名规范化去空白和大小写", () => {
    expect(normalizeBookName("  Book  A ")).toBe("booka");
  });
});

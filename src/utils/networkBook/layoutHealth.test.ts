import { describe, expect, it } from "vitest";
import { detectBrokenLayout } from "./layoutHealth";

/**
 * 实测样本对齐：
 *  - 坏源（447.97s8.com）：正文用 <br/> 在句内拦腰断行，句间大段空行。
 *  - 好源（bbxxxx.com）：每个 <p> 整段包裹，句子完整，无空行。
 */

const brokenHtml = [
  "<p>宗的水天城已经人满为患，到处可见前</p>",
  "<p>来寻求一丝仙机的人。</p>",
  "<br/>",
  "<p>一座酒楼中，包间内的纸窗边，站着</p>",
  "<p>一位青衣少女，她虽头戴斗笠看不清容</p>",
  "<p>貌，可从其曼妙的身姿，胸前颇具规</p>",
  "<p>模的隆起，以及那胸口处隐隐漏出的一抹雪</p>",
  "<br/>",
  "<p>白沟壑，足以看出这是一位可令无数</p>",
  "<p>男人失去理智的佳人。</p>",
  "<br/>",
  "<p>我叫方铃，是南山大陆方家嫡系儿</p>",
  "<p>女，如今方家没落，父亲战死于魔潮之</p>",
  "<p>中，</p>",
].join("");

const goodHtml = [
  "<p>宗的水天城已经人满为患，到处可见前来寻求一丝仙机的人。</p>",
  "<p>一座酒楼中，包间内的纸窗边，站着一位青衣少女，她虽头戴斗笠看不清容貌，可从其曼妙的身姿，胸前颇具规模的隆起，以及那胸口处隐隐漏出的一抹雪白沟壑，足以看出这是一位可令无数男人失去理智的佳人。</p>",
  "<p>我叫方铃，是南山大陆方家嫡系儿女，如今方家没落，父亲战死于魔潮之中，方家一时群龙无首，母亲悲痛之下一夜之间不知所踪。</p>",
].join("");

describe("detectBrokenLayout", () => {
  it("坏源句内断行 + 大段空行应判为坏排版", () => {
    const result = detectBrokenLayout(brokenHtml);
    expect(result.broken).toBe(true);
    expect(result.shortLineRatio).toBeGreaterThan(0.35);
    expect(result.lineCount).toBeGreaterThan(0);
  });

  it("好源整段包裹应放行，不误判回退", () => {
    const result = detectBrokenLayout(goodHtml);
    expect(result.broken).toBe(false);
  });

  it("空内容保守放行", () => {
    expect(detectBrokenLayout("").broken).toBe(false);
    expect(detectBrokenLayout("   \n ").broken).toBe(false);
  });

  it("纯长段落、无空行不判坏排版", () => {
    const text = "夜色深沉，街巷里灯火稀疏，远处更鼓敲过三更。她倚在窗边望着院中那株老槐树，想起临行前父亲反复叮嘱的话，一时心绪难平。";
    expect(detectBrokenLayout(text).broken).toBe(false);
  });
});

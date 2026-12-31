import { describe, expect, it } from "vitest";
import {
  SCROLL_TURN_ENGINE_OVERLAP,
  SCROLL_TURN_EXTRA_LINES,
  calcScrollTurnDistance,
  calcScrollTurnOverlap,
  isEngineScrollTurnTop,
  resolveLineHeightPx,
  rewriteScrollTurnArgs,
} from "./scrollTurn";

describe("scrollTurn", () => {
  it("按实际文本块样式解析行高，normal 时按字号 × 1.25 估算", () => {
    expect(resolveLineHeightPx(34, 68)).toBe(68);
    expect(resolveLineHeightPx(18, NaN)).toBe(22.5);
    expect(resolveLineHeightPx(0, 0)).toBeNull();
    expect(resolveLineHeightPx(NaN, NaN)).toBeNull();
  });

  it("在引擎 50px 回看基础上再多留两行", () => {
    expect(calcScrollTurnOverlap(30)).toBe(
      SCROLL_TURN_ENGINE_OVERLAP + SCROLL_TURN_EXTRA_LINES * 30
    );
    expect(calcScrollTurnDistance(800, 30)).toBe(800 - 50 - 60);
    expect(calcScrollTurnDistance(800, 22.5)).toBe(800 - 50 - 45);
  });

  it("行高缺失时回退为引擎原始步长，不扩大翻页距离", () => {
    expect(calcScrollTurnDistance(800, 0)).toBe(800 - 50);
    expect(calcScrollTurnDistance(800, NaN)).toBe(800 - 50);
    expect(calcScrollTurnDistance(0, 30)).toBe(0);
  });

  it("超大行高下至少保留半页可读高度", () => {
    expect(calcScrollTurnDistance(800, 500)).toBe(400);
  });

  it("只识别引擎整页翻页的 ±(clientHeight - 50)", () => {
    expect(isEngineScrollTurnTop(750, 800)).toBe(true);
    expect(isEngineScrollTurnTop(-750, 800)).toBe(true);
    expect(isEngineScrollTurnTop(780, 800)).toBe(false);
    expect(isEngineScrollTurnTop(4800, 800)).toBe(false);
    expect(isEngineScrollTurnTop(0, 800)).toBe(false);
    expect(isEngineScrollTurnTop(NaN, 800)).toBe(false);
  });

  it("正向/反向整页翻页都改写为收短后的距离，且不修改原参数", () => {
    const nextArgs: any[] = [
      { left: 0, top: 750, behavior: "smooth" },
    ];
    const rewrittenNext = rewriteScrollTurnArgs(nextArgs, {
      pageHeight: 800,
      lineHeight: 30,
      instant: true,
      adjustDistance: true,
    });
    expect(rewrittenNext[0]).toEqual({
      left: 0,
      top: 690,
      behavior: "auto",
    });
    expect(nextArgs[0].top).toBe(750);

    const rewrittenPrev = rewriteScrollTurnArgs(
      [{ left: 0, top: -750, behavior: "smooth" }],
      { pageHeight: 800, lineHeight: 30, instant: false, adjustDistance: true }
    );
    expect(rewrittenPrev[0]).toEqual({
      left: 0,
      top: -690,
      behavior: "smooth",
    });
  });

  it("平滑滚动设置下只收短距离，不改 behavior", () => {
    const rewritten = rewriteScrollTurnArgs(
      [{ left: 0, top: 750, behavior: "smooth" }],
      { pageHeight: 800, lineHeight: 30, instant: false, adjustDistance: true }
    );
    expect(rewritten[0].behavior).toBe("smooth");
    expect(rewritten[0].top).toBe(690);
  });

  it("章节跳转等其它滚动量保持原样", () => {
    const args = [{ left: 0, top: 4980, behavior: "smooth" }];
    expect(
      rewriteScrollTurnArgs(args, {
        pageHeight: 800,
        lineHeight: 30,
        instant: false,
        adjustDistance: true,
      })
    ).toBe(args);
    const instantArgs = [{ left: 0, top: 4980, behavior: "smooth" }];
    const rewrittenInstant = rewriteScrollTurnArgs(instantArgs, {
      pageHeight: 800,
      lineHeight: 30,
      instant: true,
      adjustDistance: true,
    });
    expect(rewrittenInstant[0].top).toBe(4980);
    expect(rewrittenInstant[0].behavior).toBe("auto");
    const numeric = [0, 750];
    expect(
      rewriteScrollTurnArgs(numeric, {
        pageHeight: 800,
        lineHeight: 30,
        instant: true,
        adjustDistance: true,
      })
    ).toBe(numeric);
  });

  it("非滚动模式不改距离，仅在瞬时翻页时去掉 smooth", () => {
    const args = [{ left: 0, top: 750, behavior: "smooth" }];
    const rewritten = rewriteScrollTurnArgs(args, {
      pageHeight: 800,
      lineHeight: 30,
      instant: true,
      adjustDistance: false,
    });
    expect(rewritten[0]).toEqual({ left: 0, top: 750, behavior: "auto" });
  });
});

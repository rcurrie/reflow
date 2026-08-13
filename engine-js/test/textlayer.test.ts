import { describe, expect, it } from "vitest";
import { textLayerParagraphs } from "../src/core/textlayer.js";
import type { TextToken } from "../src/core/types.js";

/** A token on a notional 10pt line, positioned in page fractions. */
function tok(str: string, l: number, top: number, width: number, h = 0.02): TextToken {
  return { str, bbox: { l, t: top, r: l + width, b: top + h } };
}

describe("textLayerParagraphs", () => {
  it("joins runs split by typesetting without inventing spaces", () => {
    // Small caps arrive as separate runs with no gap between them: "K" then
    // "IMI". Joining every run with a space would produce "K IMI K3".
    const line = [tok("K", 0.1, 0.1, 0.02), tok("IMI", 0.12, 0.1, 0.05), tok("K3", 0.185, 0.1, 0.04)];
    expect(textLayerParagraphs(line)).toBe("KIMI K3");
  });

  it("keeps the space between words that are actually apart", () => {
    const line = [tok("Kimi", 0.1, 0.1, 0.06), tok("Team", 0.17, 0.1, 0.06)];
    expect(textLayerParagraphs(line)).toBe("Kimi Team");
  });

  it("breaks lines on vertical movement and paragraphs on a wider gap", () => {
    const tokens = [
      tok("first line", 0.1, 0.10, 0.2),
      tok("second line", 0.1, 0.125, 0.2), // tight leading — same paragraph
      tok("new paragraph", 0.1, 0.18, 0.2), // wide gap — new one
    ];
    expect(textLayerParagraphs(tokens)).toBe("first line second line\n\nnew paragraph");
  });

  it("skips text inside regions the model already cropped as pictures", () => {
    // A chart's axis labels are text in the layer and noise in a paragraph; the
    // note already shows that region as an image.
    const tokens = [
      tok("Real prose here", 0.1, 0.1, 0.3),
      tok("DeepSWE", 0.2, 0.6, 0.1),
      tok("73.0", 0.5, 0.62, 0.05),
    ];
    const chart = [{ l: 0.15, t: 0.55, r: 0.9, b: 0.8 }];
    expect(textLayerParagraphs(tokens, chart)).toBe("Real prose here");
    expect(textLayerParagraphs(tokens)).toContain("DeepSWE");
  });

  it("separates a centred label from the block below it, which the leading does not", () => {
    // Real geometry, off page 1 of 2607.24653v1 (Kimi K3). The gap under
    // "ABSTRACT" is 0.0081 against a 0.75 × 0.0126 = 0.00945 threshold, so the
    // vertical rule holds them together and the label lands inside the first
    // sentence. Horizontally they are nothing alike: the label spans
    // 0.453–0.547, the body block 0.176–0.824.
    const tokens = [
      tok("ABSTRACT", 0.453, 0.2412, 0.094, 0.0151),
      tok("We introduce Kimi K3, a 2.8T parameter", 0.176, 0.2644, 0.648, 0.0126),
      tok("model with 104 billion activated", 0.176, 0.2782, 0.648, 0.0126),
    ];
    expect(textLayerParagraphs(tokens)).toBe(
      "ABSTRACT\n\nWe introduce Kimi K3, a 2.8T parameter model with 104 billion activated",
    );
  });

  it("separates a centred line from the block above it too", () => {
    const tokens = [
      tok("the paragraph before it", 0.176, 0.10, 0.648, 0.0126),
      tok("runs to both margins", 0.176, 0.1138, 0.648, 0.0126),
      tok("CENTRED", 0.453, 0.1276, 0.094, 0.0151),
      tok("and the paragraph after", 0.176, 0.1439, 0.648, 0.0126),
    ];
    expect(textLayerParagraphs(tokens)).toBe(
      "the paragraph before it runs to both margins\n\nCENTRED\n\nand the paragraph after",
    );
  });

  it("keeps a hanging-indented bibliography entry together", () => {
    // The case that made an inset-only rule useless: a continuation line is
    // inset on the left by the hanging indent and on the right by wherever the
    // citation ends, so it clears any floor. The insets are nothing like equal
    // — 0.024 against 0.224 — which is what rules it out.
    const tokens = [
      tok("[1] Jonathan Ho, Ajay Jain, and Pieter Abbeel. Denoising diffusion models. In", 0.176, 0.10, 0.648, 0.0126),
      tok("Advances in Neural Information Processing Systems, 2020.", 0.20, 0.1138, 0.40, 0.0126),
    ];
    expect(textLayerParagraphs(tokens)).toBe(
      "[1] Jonathan Ho, Ajay Jain, and Pieter Abbeel. Denoising diffusion models. In " +
        "Advances in Neural Information Processing Systems, 2020.",
    );
  });

  it("keeps a running head with the margin stamp that follows it", () => {
    // Real geometry, off page 1 of 2605.27734v1. Two unrelated fragments that
    // the content stream happens to put next to each other — a running head and
    // the rotated arXiv stamp down the left margin — at 2.5x the size of each
    // other, so the size step alone would split them. Their insets are 0.124
    // against 0.409: inset on both sides, nothing like centred.
    const tokens = [
      tok("Preprint.", 0.176, 0.9244, 0.046, 0.0101),
      tok("arXiv:2605.27734v1 [cs.LG] 26 May 2026", 0.052, 0.6985, 0.579, 0.0253),
    ];
    expect(textLayerParagraphs(tokens)).toBe("Preprint. arXiv:2605.27734v1 [cs.LG] 26 May 2026");
  });

  it("keeps the lines of a centred title together", () => {
    // A title's second line is shorter than its first and therefore symmetric
    // about it, so centring alone splits the title in two. Its lines are set at
    // one size, which is what a label is not.
    const tokens = [
      tok("Learn from your own latents and not from tokens:", 0.20, 0.10, 0.60, 0.0217),
      tok("A sample-complexity theory", 0.30, 0.1229, 0.40, 0.0217),
    ];
    expect(textLayerParagraphs(tokens)).toBe(
      "Learn from your own latents and not from tokens: A sample-complexity theory",
    );
  });

  it("keeps a short last line with its paragraph", () => {
    // The case the inset rule must not catch: a justified paragraph's last line
    // falls well short on the right, but it starts flush left, so it is a line
    // of the block and not a label over it.
    const tokens = [
      tok("a paragraph whose final line", 0.176, 0.10, 0.648, 0.0126),
      tok("stops early.", 0.176, 0.1138, 0.12, 0.0126),
    ];
    expect(textLayerParagraphs(tokens)).toBe("a paragraph whose final line stops early.");
  });

  it("keeps an indented first line with its paragraph", () => {
    // The other near miss: a first-line indent moves the left edge, but only by
    // about an em, and the line still reaches the right margin.
    const tokens = [
      tok("Indented, then full width", 0.20, 0.10, 0.624, 0.0126),
      tok("and flush from here on.", 0.176, 0.1138, 0.648, 0.0126),
    ];
    expect(textLayerParagraphs(tokens)).toBe("Indented, then full width and flush from here on.");
  });

  it("returns nothing for a page with no text at all", () => {
    expect(textLayerParagraphs([])).toBe("");
    expect(textLayerParagraphs([tok("   ", 0.1, 0.1, 0.05)])).toBe("");
  });

  it("ignores tokens that are only whitespace between real ones", () => {
    const tokens = [tok("alpha", 0.1, 0.1, 0.06), tok(" ", 0.17, 0.1, 0.01), tok("beta", 0.2, 0.1, 0.05)];
    expect(textLayerParagraphs(tokens)).toBe("alpha beta");
  });
});

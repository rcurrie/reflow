/**
 * Offline unit tests for the EPUB builder. No model, no network, no filesystem —
 * `buildEpub` takes the note text and an asset callback, so a whole book can be
 * built in memory.
 *
 * The maths cases are the point. Everything else in an EPUB either validates or
 * does not, and epubcheck says which; the maths is where we make judgement calls
 * about what can be rendered honestly without shipping a renderer.
 */

import { describe, expect, it } from "vitest";

import { buildEpub, trivialMathToXhtml } from "../src/epub.js";

/**
 * Read one file back out of a generated EPUB.
 *
 * Tests used to assert only on the returned counts, which is how a book that
 * referenced images it never shipped passed everything we had: the manifest was
 * right, the counts were right, and the *markup* still pointed at a file that
 * was not in the container. Anything about rendered output has to be checked
 * against the bytes we actually produce.
 */
async function readFromEpub(bytes: Uint8Array, name: string): Promise<string | null> {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let at = 0;
  while (at + 30 <= bytes.length && view.getUint32(at, true) === 0x04034b50) {
    const method = view.getUint16(at + 8, true);
    const compSize = view.getUint32(at + 18, true);
    const nameLen = view.getUint16(at + 26, true);
    const extraLen = view.getUint16(at + 28, true);
    const entry = new TextDecoder().decode(bytes.subarray(at + 30, at + 30 + nameLen));
    const dataAt = at + 30 + nameLen + extraLen;
    const data = bytes.subarray(dataAt, dataAt + compSize);
    if (entry === name) {
      if (method === 0) return new TextDecoder().decode(data);
      const stream = new Blob([data as BlobPart])
        .stream()
        .pipeThrough(new DecompressionStream("deflate-raw"));
      return await new Response(stream).text();
    }
    at = dataAt + compSize;
  }
  return null;
}

const PNG_BYTES = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]);

const NOTE = ["---", 'title: "Test note"', "---", "", "## Section", "", "Body text.", ""].join("\n");

const build = (markdown: string, formulas?: Parameters<typeof buildEpub>[0]["formulas"]) =>
  buildEpub({
    markdown,
    titleFallback: "test",
    formulas,
    readAsset: (rel) =>
      Promise.resolve(rel.endsWith(".png") ? new Uint8Array([0x89, 0x50, 0x4e, 0x47]) : null),
  });

describe("trivial maths → HTML", () => {
  it("handles the shape the VLM emits (base outside the maths)", () => {
    expect(trivialMathToXhtml("_{t}")).toBe("<sub>t</sub>");
    expect(trivialMathToXhtml("^{*}")).toBe("<sup>*</sup>");
  });

  it("handles the shape a human types (base inside the maths)", () => {
    expect(trivialMathToXhtml("h_t")).toBe("<em>h</em><sub>t</sub>");
    expect(trivialMathToXhtml("h_{t-1}")).toBe("<em>h</em><sub>t-1</sub>");
    expect(trivialMathToXhtml("d_{model}")).toBe("<em>d</em><sub>model</sub>");
    expect(trivialMathToXhtml("x^2")).toBe("<em>x</em><sup>2</sup>");
    expect(trivialMathToXhtml("x_i^2")).toBe("<em>x</em><sub>i</sub><sup>2</sup>");
  });

  it("refuses anything it cannot render honestly", () => {
    // Commands, operators, nested braces, repeated scripts: all real maths.
    expect(trivialMathToXhtml("\\alpha + \\beta")).toBeNull();
    expect(trivialMathToXhtml("\\frac{a}{b}")).toBeNull();
    expect(trivialMathToXhtml("a_{b_{c}}")).toBeNull();
    expect(trivialMathToXhtml("x_i_j")).toBeNull();
    expect(trivialMathToXhtml("E = mc^2")).toBeNull();
  });
});

describe("display formulas", () => {
  it("uses the crop when the sidecar has one", async () => {
    const r = await build(`${NOTE}\n$$e = mc^2$$\n`, [
      { id: "formula-1", tex: "e = mc^2", page: 1 },
    ]);
    expect(r.formulasAsCrop).toBe(1);
    expect(r.formulasAsText).toBe(0);
  });

  it("says so, rather than dropping a bare code span, when there is no crop", async () => {
    const r = await build(`${NOTE}\n$$e = mc^2$$\n`);
    expect(r.formulasAsCrop).toBe(0);
    expect(r.formulasAsText).toBe(1);
    expect(r.warnings.join(" ")).toContain("could not be rendered");
  });

  it("does not use a crop whose LaTeX no longer matches the note", async () => {
    // The reader edited the equation after conversion; the crop is now a
    // picture of something else, which is worse than showing the source.
    const r = await build(`${NOTE}\n$$e = mc^3$$\n`, [
      { id: "formula-1", tex: "e = mc^2", page: 1 },
    ]);
    expect(r.formulasAsCrop).toBe(0);
    expect(r.formulasAsText).toBe(1);
  });

  it("keys crops by position, so repeated LaTeX still maps one-to-one", async () => {
    const r = await build(`${NOTE}\n$$x = 1$$\n\ntext\n\n$$x = 1$$\n`, [
      { id: "formula-1", tex: "x = 1", page: 1 },
      { id: "formula-2", tex: "x = 1", page: 2 },
    ]);
    expect(r.formulasAsCrop).toBe(2);
  });
});

describe("the container", () => {
  it("puts an uncompressed `mimetype` first, as EPUB requires", async () => {
    const { bytes } = await build(NOTE);
    // 30-byte local header + the 8-byte name, so the content starts at 38.
    const head = new TextDecoder().decode(bytes.slice(0, 60));
    expect(head).toContain("mimetype");
    expect(head).toContain("application/epub+zip");
    // Stored, not deflated: compression method 0 at offset 8.
    expect(new DataView(bytes.buffer, bytes.byteOffset).getUint16(8, true)).toBe(0);
  });

  it("is byte-identical across runs", async () => {
    const [a, b] = await Promise.all([build(NOTE), build(NOTE)]);
    expect(Array.from(a.bytes)).toEqual(Array.from(b.bytes));
  });

  it("reports a missing image instead of manifesting a file it never wrote", async () => {
    const r = await buildEpub({
      markdown: `${NOTE}\n![fig](images/missing.gif)\n`,
      titleFallback: "test",
      readAsset: () => Promise.resolve(null),
    });
    expect(r.images).toBe(0);
    expect(r.warnings.join(" ")).toContain("missing image");
  });

  it("never leaves an <img> pointing at a file it did not ship", async () => {
    // The regression: the tag was written during parsing, the asset was dropped
    // later when it could not be read, and the two were never reconciled. Every
    // figure in the book then rendered as a broken-image placeholder on the
    // device, while the manifest and the counts both looked correct.
    const r = await buildEpub({
      markdown: `${NOTE}\n![fig](images/missing.png)\n\nText mentioning it.\n`,
      titleFallback: "test",
      readAsset: () => Promise.resolve(null),
    });
    const xhtml = await readFromEpub(r.bytes, "OEBPS/ch001.xhtml");
    expect(xhtml).not.toBeNull();
    expect(xhtml).not.toContain("<img");
    expect(xhtml).not.toContain("missing.png");
    // Left visible rather than deleted: the prose still refers to the figure.
    expect(xhtml).toContain("Image not available");
  });

  it("does ship the <img> when the asset resolves", async () => {
    const r = await buildEpub({
      markdown: `${NOTE}\n![fig](images/there.png)\n`,
      titleFallback: "test",
      readAsset: () => Promise.resolve(new Uint8Array([0x89, 0x50, 0x4e, 0x47])),
    });
    const xhtml = await readFromEpub(r.bytes, "OEBPS/ch001.xhtml");
    expect(xhtml).toContain('<img src="images/there.png"');
    expect(r.images).toBe(1);
  });
});

/**
 * Notes clipped from the web link their images rather than storing them, and an
 * e-reader is offline. Leaving the URL in the markup is what produced a book
 * where every figure was a broken-image placeholder on a Kindle.
 */
describe("images linked by URL", () => {
  it("downloads them and stores them under a local name", async () => {
    const r = await buildEpub({
      markdown: `${NOTE}\n![d](https://example.com/render?id=42)\n`,
      titleFallback: "test",
      readAsset: () => Promise.resolve(null),
      fetchRemote: () => Promise.resolve(PNG_BYTES),
    });
    const xhtml = await readFromEpub(r.bytes, "OEBPS/ch001.xhtml");
    expect(xhtml).not.toContain("https://");
    // The URL has no extension; the type has to come from the bytes.
    expect(xhtml).toContain('<img src="images/remote-1.png"');
    const opf = await readFromEpub(r.bytes, "OEBPS/package.opf");
    expect(opf).toContain('href="images/remote-1.png" media-type="image/png"');
    expect(r.images).toBe(1);
  });

  it("declares them missing when downloading is switched off", async () => {
    const r = await buildEpub({
      markdown: `${NOTE}\n![d](https://example.com/a.png)\n`,
      titleFallback: "test",
      readAsset: () => Promise.resolve(null),
      // no fetchRemote
    });
    const xhtml = await readFromEpub(r.bytes, "OEBPS/ch001.xhtml");
    expect(xhtml).not.toContain("https://");
    expect(xhtml).not.toContain("<img");
    expect(xhtml).toContain("Image not available");
    expect(r.warnings.join(" ")).toContain("linked by URL");
  });

  it("keeps a download failure from failing the export", async () => {
    const r = await buildEpub({
      markdown: `${NOTE}\n![a](https://example.com/a.png)\n\n![b](https://example.com/b.png)\n`,
      titleFallback: "test",
      readAsset: () => Promise.resolve(null),
      fetchRemote: (url) => Promise.resolve(url.endsWith("a.png") ? PNG_BYTES : null),
    });
    expect(r.images).toBe(1);
    const xhtml = await readFromEpub(r.bytes, "OEBPS/ch001.xhtml");
    expect(xhtml).toContain("<img");
    expect(xhtml).toContain("Image not available");
  });
});

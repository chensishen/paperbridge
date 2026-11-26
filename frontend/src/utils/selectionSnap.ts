/**
 * Smart selection snapping (word / sentence / paragraph) and exact PDF.js textLayer rect matching.
 */

export type SelectionUnit = "word" | "sentence" | "paragraph";

export interface SelectionUnitCandidates {
  word: string;
  sentence: string;
  paragraph: string;
  defaultUnit: SelectionUnit;
}

const WORD_CHAR_RE = /[A-Za-z0-9\u4e00-\u9fff'-]/;
const ABBREV_END_RE = /\b(?:e\.g|i\.e|et\s+al|Fig|Figs|Eq|Eqs|Tab|Sec|vs|Dr|Prof|No|cf|al)\.$/i;

function normalizeSpaces(s: string): string {
  return s.replace(/\s+/g, " ").trim();
}

function isSentenceBoundary(text: string, dotIdx: number): boolean {
  const ch = text[dotIdx];
  if (ch === "!" || ch === "?" || ch === "。" || ch === "！" || ch === "？") {
    return true;
  }
  if (ch !== ".") return false;
  const prev = dotIdx > 0 ? text[dotIdx - 1] : "";
  const next = dotIdx + 1 < text.length ? text[dotIdx + 1] : "";
  // Decimal or section number like 28.4 or 3.2.1
  if (/\d/.test(prev) && /\d/.test(next)) return false;
  // Next char should be whitespace, quote/paren, or end of string
  if (next && !/[\s"')\]}]/.test(next)) return false;
  // Common academic abbreviations
  const sliceBefore = text.slice(Math.max(0, dotIdx - 12), dotIdx + 1);
  if (ABBREV_END_RE.test(sliceBefore)) return false;
  return true;
}

function extractWordAt(text: string, start: number, end: number): string {
  // Expand around the first word inside [start, end]
  let s = Math.max(0, Math.min(text.length - 1, start));
  while (s < end && s < text.length && !WORD_CHAR_RE.test(text[s])) {
    s++;
  }
  let e = s;
  while (s > 0 && WORD_CHAR_RE.test(text[s - 1])) {
    s--;
  }
  while (e < text.length && WORD_CHAR_RE.test(text[e])) {
    e++;
  }
  const word = text.slice(s, e).replace(/^['-]+|['-]+$/g, "").trim();
  return word || text.slice(start, end).trim();
}

function extractSentenceAt(text: string, start: number, end: number): string {
  let s = start;
  for (let i = start - 1; i >= 0; i--) {
    if (isSentenceBoundary(text, i)) {
      s = i + 1;
      break;
    }
    if (i === 0) s = 0;
  }
  let e = end;
  for (let i = Math.max(start, end - 1); i < text.length; i++) {
    if (isSentenceBoundary(text, i)) {
      e = i + 1;
      break;
    }
    if (i === text.length - 1) e = text.length;
  }
  return text.slice(s, e).trim() || text.trim();
}

/**
 * Given raw user selection and containing paragraph text, compute clean Word / Sentence / Paragraph
 * candidates and choose the most natural default unit.
 */
export function computeSelectionUnits(
  rawSelected: string,
  paragraphText: string
): SelectionUnitCandidates {
  const normRaw = normalizeSpaces(rawSelected);
  const normPara = normalizeSpaces(paragraphText);
  if (!normPara) {
    return {
      word: normRaw,
      sentence: normRaw,
      paragraph: normRaw,
      defaultUnit: "sentence",
    };
  }

  let idx = normPara.indexOf(normRaw);
  if (idx === -1) {
    idx = normPara.toLowerCase().indexOf(normRaw.toLowerCase());
  }
  if (idx === -1 && normRaw.length >= 12) {
    // Match first 20 chars as anchor when PDF.js ligature/hyphen differs slightly
    idx = normPara.toLowerCase().indexOf(normRaw.slice(0, 20).toLowerCase());
  }

  if (idx === -1) {
    const isSingleWord = !/\s/.test(normRaw) && normRaw.length <= 32;
    return {
      word: isSingleWord ? normRaw : normRaw.split(/\s+/)[0] || normRaw,
      sentence: normRaw,
      paragraph: normPara,
      defaultUnit: isSingleWord ? "word" : "sentence",
    };
  }

  const end = Math.min(normPara.length, idx + normRaw.length);
  const word = extractWordAt(normPara, idx, end);
  const sentence = extractSentenceAt(normPara, idx, end);

  const isSingleWord = !/\s/.test(normRaw) && normRaw.length <= 32;
  // Count internal sentence boundaries inside raw selection
  let boundaryCount = 0;
  for (let i = idx; i < Math.max(idx, end - 2); i++) {
    if (isSentenceBoundary(normPara, i)) boundaryCount++;
  }
  const coversMostOfPara = normRaw.length >= normPara.length * 0.72 || boundaryCount >= 1;

  let defaultUnit: SelectionUnit;
  if (isSingleWord) {
    defaultUnit = "word";
  } else if (coversMostOfPara) {
    defaultUnit = "paragraph";
  } else {
    defaultUnit = "sentence";
  }

  return {
    word,
    sentence,
    paragraph: normPara,
    defaultUnit,
  };
}

export interface PageRelativeRect {
  left: number;
  top: number;
  width: number;
  height: number;
}

function findQuoteRangeInTextLayer(textContainer: HTMLElement, quote: string): Range | null {
  const targetNorm = normalizeSpaces(quote).toLowerCase();
  if (!targetNorm) return null;

  const spans = Array.from(textContainer.querySelectorAll<HTMLElement>("span"));
  if (!spans.length) return null;

  // Build normalized text stream with char -> (node, offset) map
  const normChars: string[] = [];
  const charMap: Array<{ node: Text; offset: number }> = [];
  let prevWasSpace = true;

  for (const sp of spans) {
    const firstChild = sp.firstChild;
    if (!firstChild || firstChild.nodeType !== Node.TEXT_NODE) continue;
    const textNode = firstChild as Text;
    const val = textNode.nodeValue || "";
    if (!val) continue;

    // Insert virtual space between adjacent spans if needed
    if (!prevWasSpace && val[0] && !/\s/.test(val[0])) {
      normChars.push(" ");
      charMap.push({ node: textNode, offset: 0 });
      prevWasSpace = true;
    }

    for (let i = 0; i < val.length; i++) {
      const ch = val[i];
      if (/\s/.test(ch)) {
        if (!prevWasSpace) {
          normChars.push(" ");
          charMap.push({ node: textNode, offset: i });
          prevWasSpace = true;
        }
      } else {
        normChars.push(ch.toLowerCase());
        charMap.push({ node: textNode, offset: i });
        prevWasSpace = false;
      }
    }
  }

  const fullNorm = normChars.join("");
  let matchIdx = fullNorm.indexOf(targetNorm);
  let matchLen = targetNorm.length;

  // Fallback for minor hyphenation/ligature differences: match prefix + suffix or first 28 chars
  if (matchIdx === -1 && targetNorm.length > 24) {
    const probe = targetNorm.slice(0, 28);
    const pIdx = fullNorm.indexOf(probe);
    if (pIdx !== -1) {
      matchIdx = pIdx;
      const tail = targetNorm.slice(-18);
      const tIdx = fullNorm.indexOf(tail, pIdx + probe.length - 4);
      if (tIdx !== -1 && tIdx - pIdx < targetNorm.length + 40) {
        matchLen = tIdx + tail.length - pIdx;
      } else {
        matchLen = Math.min(targetNorm.length, fullNorm.length - pIdx);
      }
    }
  }

  if (matchIdx === -1) return null;

  const startEntry = charMap[matchIdx];
  const endEntry = charMap[Math.min(charMap.length - 1, matchIdx + matchLen - 1)];
  if (!startEntry || !endEntry) return null;

  try {
    const range = document.createRange();
    range.setStart(startEntry.node, startEntry.offset);
    range.setEnd(
      endEntry.node,
      Math.min((endEntry.node.nodeValue || "").length, endEntry.offset + 1)
    );
    return range;
  } catch {
    return null;
  }
}

/**
 * Visually snap the browser's active text selection to `quote` inside `textContainer`
 * so the highlighted selection matches the snapped word/sentence/paragraph cleanly.
 */
export function snapDomSelectionToQuote(textContainer: HTMLElement, quote: string): void {
  const range = findQuoteRangeInTextLayer(textContainer, quote);
  if (!range) return;
  const sel = window.getSelection();
  if (!sel) return;
  sel.removeAllRanges();
  sel.addRange(range);
}

/**
 * Find exact page-relative highlight rects for `quote` inside a rendered PDF.js `.textLayer`.
 * Works down to single words, sentences, or full paragraphs.
 */
export function findQuoteRectsInTextLayer(
  textContainer: HTMLElement,
  pageEl: HTMLElement,
  quote: string
): PageRelativeRect[] {
  const range = findQuoteRangeInTextLayer(textContainer, quote);
  if (!range) return [];
  try {
    const pageRect = pageEl.getBoundingClientRect();
    const rawRects = Array.from(range.getClientRects()).filter(
      (r) => r.width >= 2 && r.height >= 2
    );
    if (!rawRects.length) return [];

    // Merge overlapping/adjacent rects on the same visual line
    const merged: PageRelativeRect[] = [];
    for (const r of rawRects) {
      const rel: PageRelativeRect = {
        left: r.left - pageRect.left,
        top: r.top - pageRect.top,
        width: r.width,
        height: r.height,
      };
      const prev = merged[merged.length - 1];
      if (
        prev &&
        Math.abs(prev.top - rel.top) <= 4 &&
        Math.abs(prev.height - rel.height) <= 5 &&
        rel.left <= prev.left + prev.width + 6
      ) {
        const right = Math.max(prev.left + prev.width, rel.left + rel.width);
        const bottom = Math.max(prev.top + prev.height, rel.top + rel.height);
        prev.left = Math.min(prev.left, rel.left);
        prev.top = Math.min(prev.top, rel.top);
        prev.width = right - prev.left;
        prev.height = bottom - prev.top;
      } else {
        merged.push(rel);
      }
    }
    return merged;
  } catch {
    return [];
  }
}

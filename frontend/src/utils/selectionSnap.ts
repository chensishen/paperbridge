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

export interface QuoteMatchHint {
  /** Client coordinates (e.g. click/double-click pointer) to disambiguate repeated words on a page. */
  clientPoint?: { x: number; y: number };
  /** Page element + scale + paragraph bboxes (in PDF points) to keep match strictly inside target paragraph. */
  pageEl?: HTMLElement;
  scale?: number;
  bboxes?: number[][];
}

function buildRangeFromCharMap(
  charMap: Array<{ node: Text; offset: number }>,
  matchIdx: number,
  matchLen: number
): Range | null {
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

function scoreRangeAgainstHint(range: Range, hint?: QuoteMatchHint): number {
  if (!hint) return 0;
  const r = range.getBoundingClientRect();
  if (r.width === 0 && r.height === 0) return Infinity;
  const cx = (r.left + r.right) / 2;
  const cy = (r.top + r.bottom) / 2;

  if (hint.clientPoint) {
    const dx =
      hint.clientPoint.x < r.left
        ? r.left - hint.clientPoint.x
        : hint.clientPoint.x > r.right
          ? hint.clientPoint.x - r.right
          : 0;
    const dy =
      hint.clientPoint.y < r.top
        ? r.top - hint.clientPoint.y
        : hint.clientPoint.y > r.bottom
          ? hint.clientPoint.y - r.bottom
          : 0;
    return Math.hypot(dx, dy);
  }

  if (hint.pageEl && hint.scale && hint.bboxes && hint.bboxes.length > 0) {
    const pageRect = hint.pageEl.getBoundingClientRect();
    const px = (cx - pageRect.left) / hint.scale;
    const py = (cy - pageRect.top) / hint.scale;
    let best = Infinity;
    for (const bb of hint.bboxes) {
      const dx = px < bb[0] ? bb[0] - px : px > bb[2] ? px - bb[2] : 0;
      const dy = py < bb[1] ? bb[1] - py : py > bb[3] ? py - bb[3] : 0;
      const d = Math.hypot(dx, dy);
      if (d < best) best = d;
    }
    return best;
  }
  return 0;
}

function findQuoteRangeInTextLayer(
  textContainer: HTMLElement,
  quote: string,
  hint?: QuoteMatchHint
): Range | null {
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

  // Collect all exact occurrences and pick the one closest to hint (prevents jumping to wrong paragraph!)
  const matches: Array<{ idx: number; len: number }> = [];
  let searchFrom = 0;
  while (searchFrom <= fullNorm.length - targetNorm.length) {
    const found = fullNorm.indexOf(targetNorm, searchFrom);
    if (found === -1) break;
    matches.push({ idx: found, len: targetNorm.length });
    searchFrom = found + Math.max(1, targetNorm.length);
    if (matches.length >= 40) break;
  }

  // Fallback for minor hyphenation/ligature differences OR cross-page quotes (prefix on page N / suffix on page N+1)
  if (matches.length === 0 && targetNorm.length > 20) {
    const probeLen = Math.min(28, targetNorm.length);
    const headProbe = targetNorm.slice(0, probeLen);
    const hIdx = fullNorm.indexOf(headProbe);
    if (hIdx !== -1) {
      const tail = targetNorm.slice(-Math.min(18, targetNorm.length));
      const tIdx = fullNorm.indexOf(tail, hIdx + headProbe.length - 4);
      if (tIdx !== -1 && tIdx - hIdx < targetNorm.length + 40) {
        matches.push({ idx: hIdx, len: tIdx + tail.length - hIdx });
      } else {
        // Cross-page first half: expand from headProbe while words match targetNorm
        let endIdx = hIdx + headProbe.length;
        const maxEnd = Math.min(fullNorm.length, hIdx + targetNorm.length + 24);
        const targetWords = targetNorm.split(" ");
        for (let w = 4; w <= targetWords.length; w++) {
          const seg = targetWords.slice(Math.max(0, w - 3), w).join(" ");
          if (seg.length < 6) continue;
          const pos = fullNorm.indexOf(seg, endIdx - Math.min(24, seg.length));
          if (pos !== -1 && pos <= maxEnd && pos - endIdx < 60) {
            endIdx = Math.max(endIdx, pos + seg.length);
          } else if (pos === -1 && w > 8) {
            break;
          }
        }
        matches.push({ idx: hIdx, len: endIdx - hIdx });
      }
    } else {
      // Cross-page second half: match tailProbe at end of quote on page N+1 and walk backward
      const tailProbe = targetNorm.slice(-probeLen);
      const tIdx = fullNorm.indexOf(tailProbe);
      if (tIdx !== -1) {
        let startIdx = tIdx;
        const endIdx = tIdx + tailProbe.length;
        const targetWords = targetNorm.split(" ");
        for (let w = targetWords.length - 4; w >= 0; w--) {
          const seg = targetWords.slice(w, Math.min(targetWords.length, w + 3)).join(" ");
          if (seg.length < 6) continue;
          const searchStart = Math.max(0, startIdx - 60);
          const pos = fullNorm.indexOf(seg, searchStart);
          if (pos !== -1 && pos < startIdx) {
            startIdx = pos;
          } else if (pos === -1 && targetWords.length - w > 8) {
            break;
          }
        }
        matches.push({ idx: startIdx, len: endIdx - startIdx });
      }
    }
  }

  if (matches.length === 0) return null;
  if (matches.length === 1 || !hint) {
    return buildRangeFromCharMap(charMap, matches[0].idx, matches[0].len);
  }

  let bestRange: Range | null = null;
  let bestScore = Infinity;
  for (const m of matches) {
    const rng = buildRangeFromCharMap(charMap, m.idx, m.len);
    if (!rng) continue;
    const sc = scoreRangeAgainstHint(rng, hint);
    if (sc < bestScore) {
      bestScore = sc;
      bestRange = rng;
    }
  }
  return bestRange;
}

/**
 * Visually snap the browser's active text selection to `quote` inside `textContainer`
 * so the highlighted selection matches the snapped word/sentence/paragraph cleanly.
 */
export function snapDomSelectionToQuote(
  textContainer: HTMLElement,
  quote: string,
  hint?: QuoteMatchHint
): void {
  const range = findQuoteRangeInTextLayer(textContainer, quote, hint);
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
  quote: string,
  hint?: QuoteMatchHint
): PageRelativeRect[] {
  const range = findQuoteRangeInTextLayer(textContainer, quote, hint);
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

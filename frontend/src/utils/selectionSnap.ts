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
const CANON_CHAR_RE = /[a-z0-9\u4e00-\u9fff]/;
const ABBREV_END_RE = /\b(?:e\.g|i\.e|et\s+al|Fig|Figs|Eq|Eqs|Tab|Sec|vs|Dr|Prof|No|cf|al)\.$/i;

function normalizeSpaces(s: string): string {
  return s.replace(/\s+/g, " ").trim();
}

export function canonicalAlnum(s: string): string {
  let out = "";
  const lower = s.toLowerCase();
  for (let i = 0; i < lower.length; i++) {
    if (CANON_CHAR_RE.test(lower[i])) out += lower[i];
  }
  return out;
}

function isSentenceBoundary(text: string, dotIdx: number): boolean {
  const ch = text[dotIdx];
  if (ch === "!" || ch === "?" || ch === "。" || ch === "！" || ch === "？") {
    return true;
  }
  if (ch !== ".") return false;
  const prev = dotIdx > 0 ? text[dotIdx - 1] : "";
  const next = dotIdx + 1 < text.length ? text[dotIdx + 1] : "";
  // Decimal or section number like 28.4 or 3.2.1 (NOT footnote superscript like "model.7 We" or "A.3 We")
  if (/\d/.test(prev) && /\d/.test(next)) return false;
  // Allow optional trailing footnote digits/markers right after period (e.g. "library.1 Because", "model.7 We")
  let afterIdx = dotIdx + 1;
  while (afterIdx < text.length && /["'”’)\]]/.test(text[afterIdx])) {
    afterIdx++;
  }
  if (afterIdx < text.length && /\d/.test(text[afterIdx])) {
    // Only treat as footnote marker if preceded by non-digit and followed by whitespace/end
    let dEnd = afterIdx;
    while (dEnd < text.length && /\d/.test(text[dEnd]) && dEnd - afterIdx < 2) {
      dEnd++;
    }
    if (!/\d/.test(prev) && (dEnd >= text.length || /\s/.test(text[dEnd]))) {
      const sliceBefore = text.slice(Math.max(0, dotIdx - 12), dotIdx + 1);
      if (!ABBREV_END_RE.test(sliceBefore)) return true;
    }
  }
  // Next char should be whitespace, quote/paren, or end of string
  if (next && !/[\s"'”’)\]}]/.test(next)) return false;
  // Common academic abbreviations
  const sliceBefore = text.slice(Math.max(0, dotIdx - 12), dotIdx + 1);
  if (ABBREV_END_RE.test(sliceBefore)) return false;
  return true;
}

function advancePastTrailingFootnote(text: string, endIdx: number): number {
  let e = endIdx;
  while (e < text.length && /["'”’)\]]/.test(text[e])) e++;
  let d = e;
  while (d < text.length && /\d/.test(text[d]) && d - e < 2) d++;
  if (d > e && (d >= text.length || /\s/.test(text[d]))) {
    return d;
  }
  return e;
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
      s = advancePastTrailingFootnote(text, i + 1);
      break;
    }
    if (i === 0) s = 0;
  }
  let e = end;
  for (let i = Math.max(start, end - 1); i < text.length; i++) {
    if (isSentenceBoundary(text, i)) {
      e = advancePastTrailingFootnote(text, i + 1);
      break;
    }
    if (i === text.length - 1) e = text.length;
  }
  return text.slice(s, e).trim() || text.trim();
}

/**
 * Given raw user selection and containing paragraph text, compute clean Word / Sentence / Paragraph
 * candidates and choose the most natural default unit. Optional prefix/suffix disambiguates repeated words.
 */
export function computeSelectionUnits(
  rawSelected: string,
  paragraphText: string,
  context?: { prefix?: string; suffix?: string }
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

  const lowerPara = normPara.toLowerCase();
  const lowerRaw = normRaw.toLowerCase();
  const ctxPrefix = canonicalAlnum(context?.prefix || "").slice(-16);
  const ctxSuffix = canonicalAlnum(context?.suffix || "").slice(0, 16);

  // Find all occurrences of lowerRaw and score by surrounding context so repeated words pick the clicked one!
  let idx = -1;
  let matchLen = normRaw.length;
  if (lowerRaw) {
    let bestScore = -1;
    let pos = 0;
    while (pos <= lowerPara.length - lowerRaw.length) {
      const found = lowerPara.indexOf(lowerRaw, pos);
      if (found === -1) break;
      let score = 0;
      if (ctxPrefix) {
        const before = canonicalAlnum(normPara.slice(Math.max(0, found - 32), found));
        for (let k = 1; k <= Math.min(ctxPrefix.length, before.length); k++) {
          if (before.endsWith(ctxPrefix.slice(-k))) score = Math.max(score, k);
        }
      }
      if (ctxSuffix) {
        const after = canonicalAlnum(
          normPara.slice(found + lowerRaw.length, found + lowerRaw.length + 32)
        );
        for (let k = 1; k <= Math.min(ctxSuffix.length, after.length); k++) {
          if (after.startsWith(ctxSuffix.slice(0, k))) score += k;
        }
      }
      if (idx === -1 || score > bestScore) {
        idx = found;
        bestScore = score;
      }
      pos = found + 1;
    }
  }

  // Canonical alphanumeric fallback (handles hyphenated word clicks like "rep-" / "token-" -> "representations" / "tokenlevel")
  if (idx === -1) {
    const canonRaw = canonicalAlnum(normRaw);
    if (canonRaw.length >= 2) {
      const canonChars: string[] = [];
      const origIdxMap: number[] = [];
      for (let i = 0; i < lowerPara.length; i++) {
        if (CANON_CHAR_RE.test(lowerPara[i])) {
          canonChars.push(lowerPara[i]);
          origIdxMap.push(i);
        }
      }
      const canonPara = canonChars.join("");
      const cIdx = canonPara.indexOf(canonRaw);
      if (cIdx !== -1) {
        idx = origIdxMap[cIdx];
        const endOrig = origIdxMap[Math.min(origIdxMap.length - 1, cIdx + canonRaw.length - 1)];
        matchLen = Math.max(1, endOrig - idx + 1);
      }
    }
  }

  if (idx === -1 && normRaw.length >= 12) {
    idx = lowerPara.indexOf(lowerRaw.slice(0, 20));
    matchLen = Math.min(normRaw.length, normPara.length - Math.max(0, idx));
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

  const end = Math.min(normPara.length, idx + matchLen);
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

  // Collect exact whitespace-normalized matches first
  const matches: Array<{ idx: number; len: number; map: Array<{ node: Text; offset: number }> }> = [];
  let searchFrom = 0;
  while (searchFrom <= fullNorm.length - targetNorm.length) {
    const found = fullNorm.indexOf(targetNorm, searchFrom);
    if (found === -1) break;
    matches.push({ idx: found, len: targetNorm.length, map: charMap });
    searchFrom = found + Math.max(1, targetNorm.length);
    if (matches.length >= 40) break;
  }

  // Canonical alphanumeric stream: immune to PDF.js line-break hyphens ("en- tailment", "token- level", "Param- eters"),
  // subscript splits ("BERT BASE"), typographic quotes, and math symbol spacing!
  if (matches.length === 0) {
    const canonChars: string[] = [];
    const canonMap: Array<{ node: Text; offset: number }> = [];
    for (let i = 0; i < normChars.length; i++) {
      if (CANON_CHAR_RE.test(normChars[i])) {
        canonChars.push(normChars[i]);
        canonMap.push(charMap[i]);
      }
    }
    const fullCanon = canonChars.join("");
    const targetCanon = canonicalAlnum(quote);

    if (targetCanon.length >= 2) {
      let cFrom = 0;
      while (cFrom <= fullCanon.length - targetCanon.length) {
        const found = fullCanon.indexOf(targetCanon, cFrom);
        if (found === -1) break;
        matches.push({ idx: found, len: targetCanon.length, map: canonMap });
        cFrom = found + Math.max(1, targetCanon.length);
        if (matches.length >= 40) break;
      }

      // Cross-page partial paragraph fallback on the canonical stream (prefix on page N OR suffix on page N+1)
      if (matches.length === 0 && targetCanon.length >= 24) {
        const probeLen = Math.min(24, Math.floor(targetCanon.length * 0.4));
        const headCanon = targetCanon.slice(0, probeLen);
        const hIdx = fullCanon.indexOf(headCanon);
        if (hIdx !== -1) {
          // Walk forward matching as much of targetCanon as exists on this page (tolerating tiny 1-2 char symbol diffs)
          let endC = hIdx + headCanon.length;
          let tPos = headCanon.length;
          const chunk = 12;
          while (tPos + chunk <= targetCanon.length) {
            const seg = targetCanon.slice(tPos, tPos + chunk);
            const nextPos = fullCanon.indexOf(seg, Math.max(hIdx, endC - 4));
            if (nextPos !== -1 && nextPos - endC <= 32) {
              endC = nextPos + chunk;
              tPos += chunk;
            } else {
              // Advance slowly to check remaining tail on this page
              const tailSeg = targetCanon.slice(tPos, Math.min(targetCanon.length, tPos + 6));
              const tinyPos =
                tailSeg.length >= 4 ? fullCanon.indexOf(tailSeg, Math.max(hIdx, endC - 2)) : -1;
              if (tinyPos !== -1 && tinyPos - endC <= 12) {
                endC = tinyPos + tailSeg.length;
                tPos += tailSeg.length;
              } else {
                break;
              }
            }
          }
          // Consume any final matching suffix chars
          while (
            tPos < targetCanon.length &&
            endC < fullCanon.length &&
            fullCanon[endC] === targetCanon[tPos]
          ) {
            endC++;
            tPos++;
          }
          matches.push({ idx: hIdx, len: Math.max(headCanon.length, endC - hIdx), map: canonMap });
        } else {
          // Second half on page N+1: match tailCanon and walk backward cleanly
          const tailCanon = targetCanon.slice(-probeLen);
          const tIdx = fullCanon.indexOf(tailCanon);
          if (tIdx !== -1) {
            let startC = tIdx;
            const endC = tIdx + tailCanon.length;
            let tPos = targetCanon.length - tailCanon.length;
            const chunk = 12;
            while (tPos - chunk >= 0) {
              const seg = targetCanon.slice(tPos - chunk, tPos);
              const searchStart = Math.max(0, startC - chunk - 32);
              const prevPos = fullCanon.lastIndexOf(seg, startC);
              if (prevPos !== -1 && prevPos >= searchStart) {
                startC = prevPos;
                tPos -= chunk;
              } else {
                break;
              }
            }
            while (tPos > 0 && startC > 0 && fullCanon[startC - 1] === targetCanon[tPos - 1]) {
              startC--;
              tPos--;
            }
            matches.push({ idx: startC, len: endC - startC, map: canonMap });
          }
        }
      }
    }
  }

  if (matches.length === 0) return null;
  if (matches.length === 1 || !hint) {
    return buildRangeFromCharMap(matches[0].map, matches[0].idx, matches[0].len);
  }

  let bestRange: Range | null = null;
  let bestScore = Infinity;
  for (const m of matches) {
    const rng = buildRangeFromCharMap(m.map, m.idx, m.len);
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

/**
 * Find exact page-relative highlight rectangles for search terms ONLY inside the target paragraph's bboxes.
 * Keeps search highlights pinpoint-accurate on matched words instead of washing out the entire paragraph.
 */
export function findSearchTermRectsInBboxes(
  textContainer: HTMLElement,
  pageEl: HTMLElement,
  terms: string[],
  bboxesOnPage: number[][],
  scale: number
): PageRelativeRect[] {
  const cleanTerms = Array.from(
    new Set(
      terms
        .map((t) => normalizeSpaces(t).toLowerCase())
        .filter((t) => t.length >= 2)
    )
  ).sort((a, b) => b.length - a.length);
  if (!cleanTerms.length || !bboxesOnPage.length) return [];

  const pageRect = pageEl.getBoundingClientRect();
  const minX = Math.min(...bboxesOnPage.map((b) => b[0])) - 8;
  const maxX = Math.max(...bboxesOnPage.map((b) => b[2])) + 8;
  const minY = Math.min(...bboxesOnPage.map((b) => b[1])) - 8;
  const maxY = Math.max(...bboxesOnPage.map((b) => b[3])) + 8;

  // Filter spans strictly inside the matched paragraph bounding box
  const allSpans = Array.from(textContainer.querySelectorAll<HTMLElement>("span"));
  const scopedSpans = allSpans.filter((sp) => {
    const r = sp.getBoundingClientRect();
    if (r.width < 1 || r.height < 1) return false;
    const cx = (r.left + r.right) / 2;
    const cy = (r.top + r.bottom) / 2;
    const px = (cx - pageRect.left) / scale;
    const py = (cy - pageRect.top) / scale;
    return px >= minX && px <= maxX && py >= minY && py <= maxY;
  });
  if (!scopedSpans.length) return [];

  // Build normalized stream restricted to scopedSpans
  const normChars: string[] = [];
  const charMap: Array<{ node: Text; offset: number }> = [];
  let prevWasSpace = true;

  for (const sp of scopedSpans) {
    const firstChild = sp.firstChild;
    if (!firstChild || firstChild.nodeType !== Node.TEXT_NODE) continue;
    const textNode = firstChild as Text;
    const val = textNode.nodeValue || "";
    if (!val) continue;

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
  const canonChars: string[] = [];
  const canonMap: Array<{ node: Text; offset: number }> = [];
  for (let i = 0; i < normChars.length; i++) {
    if (CANON_CHAR_RE.test(normChars[i])) {
      canonChars.push(normChars[i]);
      canonMap.push(charMap[i]);
    }
  }
  const fullCanon = canonChars.join("");

  const rawRects: PageRelativeRect[] = [];
  const pushRangeRects = (rng: Range | null) => {
    if (!rng) return;
    for (const r of Array.from(rng.getClientRects())) {
      if (r.width >= 2 && r.height >= 2) {
        rawRects.push({
          left: r.left - pageRect.left,
          top: r.top - pageRect.top,
          width: r.width,
          height: r.height,
        });
      }
    }
  };

  for (const term of cleanTerms) {
    let foundAny = false;
    let pos = 0;
    while (pos <= fullNorm.length - term.length) {
      const idx = fullNorm.indexOf(term, pos);
      if (idx === -1) break;
      foundAny = true;
      pushRangeRects(buildRangeFromCharMap(charMap, idx, term.length));
      pos = idx + term.length;
    }
    if (!foundAny) {
      const cTerm = canonicalAlnum(term);
      if (cTerm.length >= 2) {
        let cPos = 0;
        while (cPos <= fullCanon.length - cTerm.length) {
          const cIdx = fullCanon.indexOf(cTerm, cPos);
          if (cIdx === -1) break;
          pushRangeRects(buildRangeFromCharMap(canonMap, cIdx, cTerm.length));
          cPos = cIdx + cTerm.length;
        }
      }
    }
  }

  // Deduplicate/merge overlapping rects on the same line
  rawRects.sort((a, b) => a.top - b.top || a.left - b.left);
  const merged: PageRelativeRect[] = [];
  for (const rel of rawRects) {
    const prev = merged[merged.length - 1];
    if (
      prev &&
      Math.abs(prev.top - rel.top) <= 4 &&
      Math.abs(prev.height - rel.height) <= 5 &&
      rel.left <= prev.left + prev.width + 2
    ) {
      const right = Math.max(prev.left + prev.width, rel.left + rel.width);
      const bottom = Math.max(prev.top + prev.height, rel.top + rel.height);
      prev.left = Math.min(prev.left, rel.left);
      prev.top = Math.min(prev.top, rel.top);
      prev.width = right - prev.left;
      prev.height = bottom - prev.top;
    } else {
      merged.push({ ...rel });
    }
  }
  return merged;
}

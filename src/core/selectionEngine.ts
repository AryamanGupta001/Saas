import { classifyWordInk } from './colorDetector';
import { colorMatches } from './colors';
import { describeQuery, typeLabel } from './promptParser';
import { findTyped } from './textTypes';
import type {
  AnalysisResult,
  Box,
  ColorName,
  OcrLine,
  OcrResult,
  OcrWord,
  SelectionQuery,
  SelectionResult,
} from './types';

export interface SelectionContext {
  ocr: OcrResult;
  analysis: AnalysisResult;
}

const LOW_CONF = 40;
const WORD_COVERAGE = 0.4;

const centerOf = (b: Box) => ({ x: (b.x0 + b.x1) / 2, y: (b.y0 + b.y1) / 2 });
const inBox = (px: number, py: number, b: Box) => px >= b.x0 && px <= b.x1 && py >= b.y0 && py <= b.y1;
const intersect = (a: Box, b: Box): Box | null => {
  const r = { x0: Math.max(a.x0, b.x0), y0: Math.max(a.y0, b.y0), x1: Math.min(a.x1, b.x1), y1: Math.min(a.y1, b.y1) };
  return r.x1 > r.x0 && r.y1 > r.y0 ? r : null;
};

/** Histogram of map ids inside a word box: id -> pixel count, plus the box pixel area. */
function mapCoverage(map: Uint8Array, w: number, h: number, box: Box): { counts: Map<number, number>; area: number } {
  const x0 = Math.max(0, Math.floor(box.x0 * w));
  const x1 = Math.min(w, Math.ceil(box.x1 * w));
  const y0 = Math.max(0, Math.floor(box.y0 * h));
  const y1 = Math.min(h, Math.ceil(box.y1 * h));
  const counts = new Map<number, number>();
  for (let y = y0; y < y1; y++) {
    for (let x = x0; x < x1; x++) {
      const id = map[y * w + x];
      if (id) counts.set(id, (counts.get(id) ?? 0) + 1);
    }
  }
  return { counts, area: Math.max(1, (x1 - x0) * (y1 - y0)) };
}

/** Reading order: block -> paragraph -> line -> word, as produced by the OCR engine. */
function lineMedianHeight(lines: OcrLine[]): number {
  const hs = lines.map((l) => l.box.y1 - l.box.y0).sort((a, b) => a - b);
  return hs.length ? hs[Math.floor(hs.length / 2)] : 0;
}

/**
 * Applies a parsed instruction (and/or a manual rectangle) to OCR output and returns ONLY the
 * matching text. Every condition is a filter on word boxes, conditions are AND-ed together.
 */
export interface ManualSelection {
  /** Rectangle the user dragged on the image (normalised). */
  region?: Box | null;
  /** Words (or whole lines) the user clicked. */
  wordIds?: Set<number> | null;
}

export function selectText(
  ctx: SelectionContext,
  query: SelectionQuery,
  manual: ManualSelection = {},
): SelectionResult {
  const { ocr, analysis } = ctx;
  const manualRegion = manual.region ?? null;
  const picked = manual.wordIds && manual.wordIds.size ? manual.wordIds : null;
  const isManual = !!manualRegion || !!picked;
  const messages: string[] = [];
  let uncertain = false;
  const fail = (status: 'empty' | 'unsupported', ...msgs: string[]): SelectionResult => ({
    status,
    text: '',
    wordIds: [],
    items: [],
    messages: [...messages, ...msgs],
    uncertain: false,
    confidence: 0,
  });

  if (ocr.words.length === 0 && !isManual) {
    return fail('empty', 'No text was found in this image. Try a larger or sharper image, or draw a region manually.');
  }
  if (!query.understood && !isManual) {
    return fail(
      'unsupported',
      `I could not turn that into a filter I support${query.unrecognized.length ? ` (didn't understand: ${query.unrecognized.join(', ')})` : ''}.`,
      'Supported: all text · positions (top-right, bottom half…) · highlight colours · text colour · circled / boxed text · phone, email, date, URL, currency, ID · heading. Or drag a rectangle on the image to select a region yourself.',
    );
  }
  messages.push(...query.notes);

  let words: OcrWord[] = ocr.words;
  const keepIf = (fn: (w: OcrWord) => boolean) => (words = words.filter(fn));
  const before = () => words.length;

  // ---- manual region -----------------------------------------------------------------------------
  if (manualRegion) {
    keepIf((w) => {
      const c = centerOf(w.box);
      return inBox(c.x, c.y, manualRegion);
    });
    messages.push(`Limited to the region you selected (${words.length} word${words.length === 1 ? '' : 's'}).`);
  }

  if (picked) {
    keepIf((w) => picked.has(w.id));
    messages.push(`Limited to the ${picked.size} word${picked.size === 1 ? '' : 's'} you clicked.`);
  }
  if (isManual && words.length === 0) {
    return fail('empty', 'No recognised text lies inside your selection.');
  }

  // ---- positions ---------------------------------------------------------------------------------
  if (query.positions.length) {
    let region: Box | null = query.positions[0].region;
    for (const p of query.positions.slice(1)) region = region && intersect(region, p.region);
    const regions = region ? [region] : query.positions.map((p) => p.region);
    if (!region) messages.push('Those positions do not overlap, so words from any of them were included.');
    keepIf((w) => {
      const c = centerOf(w.box);
      return regions.some((r) => inBox(c.x, c.y, r));
    });
    if (before() === 0) {
      return fail('empty', `No text found in the ${query.positions.map((p) => p.label).join(' + ')}.`);
    }
  }

  // ---- highlight ---------------------------------------------------------------------------------
  if (query.highlightColors.length || query.anyHighlight) {
    const found = analysis.highlights;
    const wanted = (c: ColorName) => query.highlightColors.some((q) => colorMatches(q, c));
    const useful = new Set(found.filter((r) => query.anyHighlight || wanted(r.color)).map((r) => r.id));
    if (useful.size === 0) {
      const have = [...new Set(found.map((r) => r.color))];
      return fail(
        'empty',
        `No ${query.highlightColors.join('/') || ''} highlighted area was detected.`.replace('  ', ' '),
        have.length
          ? `Highlight colours I did find: ${have.join(', ')}.`
          : 'No highlighted areas were found at all. If the text has a coloured background, try drawing a region manually.',
      );
    }
    keepIf((w) => {
      const { counts, area } = mapCoverage(analysis.highlightMap, analysis.width, analysis.height, w.box);
      for (const [id, n] of counts) if (useful.has(id) && n / area >= WORD_COVERAGE) return true;
      return false;
    });
    if (before() === 0) {
      return fail('empty', 'A highlighted area was detected, but no recognised text lies inside it. Try a manual region.');
    }
  }

  // ---- text (ink) colour -------------------------------------------------------------------------
  if (query.textColors.length) {
    keepIf((w) => {
      const ink = classifyWordInk(analysis.colorImage, w.box);
      if (!ink) return false;
      return query.textColors.some((c) => ink.color === c || colorMatches(c, ink.color as ColorName));
    });
    if (before() === 0) return fail('empty', `No ${query.textColors.join('/')} coloured text was found.`);
    messages.push('Text colour matches are based on the dominant pen colour of each word and can be wrong for anti-aliased or tiny text.');
    uncertain = true;
  }

  // ---- enclosure ---------------------------------------------------------------------------------
  if (query.enclosure) {
    const q = query.enclosure;
    if (q.neutral) {
      return fail(
        'empty',
        `A ${q.neutral} ${q.shape === 'any' ? 'outline' : q.shape} cannot be detected automatically: black or grey ink looks exactly like the text itself.`,
        'Drag a rectangle over the text you want (or turn on "Show detected text" and click the lines), then press Extract.',
      );
    }
    const ok = analysis.enclosures.filter((e) => {
      if (q.color && !colorMatches(q.color, e.color as ColorName)) return false;
      if (q.shape === 'circle') return e.shape === 'circle' || e.shape === 'ellipse' || e.shape === 'loop';
      if (q.shape === 'rectangle') return e.shape === 'rectangle';
      return true;
    });
    if (ok.length === 0) {
      const have = analysis.enclosures.map((e) => `${e.color} ${e.shape}`);
      return fail(
        'empty',
        `No ${q.color ?? ''} ${q.shape === 'any' ? 'enclosed area' : q.shape} was detected.`.replace('  ', ' '),
        have.length
          ? `Closed shapes I did find: ${have.join(', ')}.`
          : 'Automatic detection only finds coloured outlines (red, blue, green, …) that form a closed loop. For black or broken outlines, drag a rectangle over the text instead.',
      );
    }
    const useful = new Set(ok.map((e) => e.id));
    keepIf((w) => {
      const { counts, area } = mapCoverage(analysis.enclosureMap, analysis.width, analysis.height, w.box);
      for (const [id, n] of counts) if (useful.has(id) && n / area >= 0.5) return true;
      return false;
    });
    if (before() === 0) {
      return fail('empty', 'A shape was detected, but no recognised text lies inside it. Try a manual region.');
    }
    if (ok.some((e) => e.shape === 'loop')) {
      messages.push('The marking is not a clean circle, so it was treated as a free-form loop; check the highlighted result.');
      uncertain = true;
    }
  }

  // ---- heading -----------------------------------------------------------------------------------
  if (query.heading) {
    const lines = ocr.lines.filter((l) => l.wordIds.some((id) => words.some((w) => w.id === id)));
    const med = lineMedianHeight(ocr.lines);
    let heads = lines.filter((l) => l.box.y1 - l.box.y0 >= med * 1.35);
    if (heads.length === 0 && lines.length) {
      // No visibly larger line: fall back to the first line and say so.
      heads = [lines.slice().sort((a, b) => a.box.y0 - b.box.y0)[0]];
      messages.push('No clearly larger heading was found; returned the first line instead.');
      uncertain = true;
    }
    const ids = new Set(heads.flatMap((l) => l.wordIds));
    keepIf((w) => ids.has(w.id));
  }

  // ---- de-duplicate overlapping reads of the same word -------------------------------------------
  words = dedupe(words);

  // ---- manual region that the full-image OCR missed entirely is handled by the caller ------------
  if (words.length === 0) {
    return fail('empty', `Nothing matched: ${describeQuery(query)}.`);
  }

  // ---- text types ------------------------------------------------------------------------------
  const lineGroups = groupIntoLines(words, ocr.lines);
  let items: string[];
  let selectedIds: number[];
  if (query.textTypes.length) {
    const found: { value: string; wordIds: number[] }[] = [];
    const seen = new Set<string>();
    let duplicates = 0;
    for (const g of lineGroups) {
      const text = g.words.map((w) => w.text).join(' ');
      // character offsets of each word in `text`
      const spans: { start: number; end: number; id: number }[] = [];
      let pos = 0;
      for (const w of g.words) {
        spans.push({ start: pos, end: pos + w.text.length, id: w.id });
        pos += w.text.length + 1;
      }
      for (const m of findTyped(text, query.textTypes)) {
        const key = m.type + '|' + m.value.toLowerCase();
        if (seen.has(key)) {
          duplicates++;
          continue;
        }
        seen.add(key);
        found.push({ value: m.value, wordIds: spans.filter((s) => s.start < m.end && s.end > m.start).map((s) => s.id) });
      }
    }
    if (duplicates) messages.push(`${duplicates} repeated value${duplicates === 1 ? '' : 's'} listed once.`);
    if (found.length === 0) {
      return fail('empty', `No ${query.textTypes.map(typeLabel).join(' / ')} found${query.positions.length || query.highlightColors.length ? ' in the selected area' : ''}.`);
    }
    items = found.map((f) => f.value);
    selectedIds = found.flatMap((f) => f.wordIds);
    messages.push('Pattern matches rely on OCR; check characters such as 0/O and 1/l before using them.');
  } else {
    const { text, lineTexts } = assemble(lineGroups, ocr);
    items = lineTexts;
    selectedIds = words.map((w) => w.id);
    return finish(text, items, selectedIds, words, messages, uncertain, ocr);
  }
  return finish(items.join('\n'), items, selectedIds, words, messages, uncertain, ocr);
}

function finish(
  text: string,
  items: string[],
  selectedIds: number[],
  words: OcrWord[],
  messages: string[],
  uncertain: boolean,
  ocr: OcrResult,
): SelectionResult {
  const byId = new Map(ocr.words.map((w) => [w.id, w]));
  const sel = selectedIds.map((i) => byId.get(i)).filter((w): w is OcrWord => !!w);
  const confidence = sel.length ? sel.reduce((s, w) => s + w.confidence, 0) / sel.length : 0;
  const low = sel.filter((w) => w.confidence < LOW_CONF);
  if (low.length) {
    messages.push(`${low.length} word${low.length === 1 ? '' : 's'} read with low confidence (${low.slice(0, 4).map((w) => `"${w.text}"`).join(', ')}${low.length > 4 ? '…' : ''}); please double-check.`);
    uncertain = true;
  }
  if (confidence > 0 && confidence < 65) uncertain = true;
  void words;
  return { status: 'ok', text, wordIds: [...new Set(selectedIds)], items, messages, uncertain, confidence };
}

/** Drops a word if another already-kept word with the same text overlaps it by > 70%. */
function dedupe(words: OcrWord[]): OcrWord[] {
  const kept: OcrWord[] = [];
  for (const w of words) {
    const dup = kept.some((k) => {
      if (k.text !== w.text) return false;
      const i = intersect(k.box, w.box);
      if (!i) return false;
      const ia = (i.x1 - i.x0) * (i.y1 - i.y0);
      const wa = (w.box.x1 - w.box.x0) * (w.box.y1 - w.box.y0);
      return ia / wa > 0.7;
    });
    if (!dup) kept.push(w);
  }
  return kept;
}

interface LineGroup {
  line: OcrLine;
  words: OcrWord[];
}

/** Groups selected words back into their OCR lines, preserving OCR reading order. */
function groupIntoLines(words: OcrWord[], lines: OcrLine[]): LineGroup[] {
  const byLine = new Map<number, OcrWord[]>();
  for (const w of words) {
    const arr = byLine.get(w.lineId);
    if (arr) arr.push(w);
    else byLine.set(w.lineId, [w]);
  }
  const out: LineGroup[] = [];
  for (const line of lines) {
    const ws = byLine.get(line.id);
    // Keep the OCR engine's own word order: it is the reading order even when the image was rotated.
    if (ws?.length) out.push({ line, words: ws.sort((a, b) => a.id - b.id) });
  }
  return out;
}

/**
 * Joins lines into text. A blank line separates paragraphs / blocks (or a large vertical gap when the
 * image is upright); a tab separates words far apart on one line (side-by-side columns / cards).
 */
function assemble(groups: LineGroup[], ocr: OcrResult): { text: string; lineTexts: string[] } {
  const upright = ocr.rotation === 0;
  const med = lineMedianHeight(ocr.lines) || 0.02;
  const lineTexts: string[] = [];
  let text = '';
  groups.forEach((g, i) => {
    let t = '';
    g.words.forEach((w, k) => {
      if (k > 0) {
        const gap = upright ? w.box.x0 - g.words[k - 1].box.x1 : 0;
        // line height is in normalised y units; scale to x using the line's aspect (approximate): 2.5 line-heights
        t += gap > med * 2.5 * ASPECT_HINT ? '\t' : ' ';
      }
      t += w.text;
    });
    lineTexts.push(t);
    if (i > 0) {
      const prev = groups[i - 1];
      const gap = upright ? g.line.box.y0 - prev.line.box.y1 : 0;
      const newPara = g.line.paragraphId !== prev.line.paragraphId || g.line.blockId !== prev.line.blockId;
      text += newPara || gap > med * 1.1 ? '\n\n' : '\n';
    }
    text += t;
  });
  return { text, lineTexts };
}

/** Normalised x units are wider than y units on landscape images; this keeps the tab threshold sensible. */
const ASPECT_HINT = 0.6;

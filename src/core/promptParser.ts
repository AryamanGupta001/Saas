import { colorFromWord } from './colors';
import type { ColorName, PositionConstraint, PositionId, SelectionQuery, TextType } from './types';

/** Region (normalised) that a word's CENTRE must fall in for each position phrase. */
const REGIONS: Record<PositionId, { region: [number, number, number, number]; label: string }> = {
  top: { region: [0, 0, 1, 0.34], label: 'top third' },
  bottom: { region: [0, 0.66, 1, 1], label: 'bottom third' },
  left: { region: [0, 0, 0.34, 1], label: 'left third' },
  right: { region: [0.66, 0, 1, 1], label: 'right third' },
  center: { region: [0.25, 0.25, 0.75, 0.75], label: 'centre' },
  'top-left': { region: [0, 0, 0.5, 0.5], label: 'top-left quarter' },
  'top-right': { region: [0.5, 0, 1, 0.5], label: 'top-right quarter' },
  'bottom-left': { region: [0, 0.5, 0.5, 1], label: 'bottom-left quarter' },
  'bottom-right': { region: [0.5, 0.5, 1, 1], label: 'bottom-right quarter' },
  'upper-half': { region: [0, 0, 1, 0.5], label: 'upper half' },
  'lower-half': { region: [0, 0.5, 1, 1], label: 'lower half' },
  'left-half': { region: [0, 0, 0.5, 1], label: 'left half' },
  'right-half': { region: [0.5, 0, 1, 1], label: 'right half' },
};

function position(id: PositionId): PositionConstraint {
  const r = REGIONS[id];
  return { id, region: { x0: r.region[0], y0: r.region[1], x1: r.region[2], y1: r.region[3] }, label: r.label };
}

const STOP = new Set(
  (
    'a an the of in on at to from with by for and or only just please give get me my extract extracting extraction ' +
    'text texts words word that which is are it its this these those all any every each find show pull grab copy ' +
    'read out into inside within around enclosed circled drawn marked area part section side region corner ' +
    'image picture screenshot photo there then also but not ignore everything else rest other others ' +
    'i want need would like can you could do be as one ones line lines paragraph paragraphs sentence sentences ' +
    'highlighted highlight highlights highlighting marker marked colour color coloured colored'
  ).split(/\s+/),
);

/**
 * Deterministic parser: instruction -> structured SelectionQuery. No network, no LLM.
 * Anything it cannot map to a supported condition ends up in `unrecognized`, so the UI can say so
 * instead of guessing.
 */
export function parsePrompt(raw: string): SelectionQuery {
  const q: SelectionQuery = {
    raw,
    all: false,
    positions: [],
    highlightColors: [],
    anyHighlight: false,
    textColors: [],
    enclosure: null,
    textTypes: [],
    heading: false,
    unrecognized: [],
    notes: [],
    understood: false,
  };
  let s = ' ' + raw.toLowerCase().replace(/[“”"]/g, ' ').replace(/[’']/g, '') + ' ';
  s = s.replace(/[,;:!?]/g, ' ').replace(/\s+/g, ' ');
  const consume = (re: RegExp, fn: (m: RegExpExecArray) => void) => {
    const m = re.exec(s);
    if (!m) return false;
    fn(m);
    s = s.slice(0, m.index) + ' ' + s.slice(m.index + m[0].length);
    return true;
  };
  const addPos = (id: PositionId) => {
    if (!q.positions.some((p) => p.id === id)) q.positions.push(position(id));
  };

  // ---- "all text" -------------------------------------------------------------------------------
  const allRe = /\b(?:all|everything|entire|whole|full|complete)(?: of)?(?: the)?(?: (?:text|words|content|image))?\b/;
  const hadAll = allRe.test(s) && !/\b(?:everything else|all (?:the )?(?:other|rest))\b/.test(s);

  // ---- positions (specific phrases before generic ones) -------------------------------------------
  const vert = '(?:top|upper|bottom|lower)';
  const horiz = '(?:left|right)';
  const corner = new RegExp(`\\b(${vert})[- ]?(?:hand )?(${horiz})(?:[- ]hand)?(?: corner| quarter| quadrant| side)?\\b`);
  const corner2 = new RegExp(`\\b(${horiz})[- ]?(?:hand )?(${vert})(?:[- ]hand)?(?: corner| quarter| quadrant| side)?\\b`);
  const cornerHandler = (v: string, h: string) => {
    const vv = v === 'top' || v === 'upper' ? 'top' : 'bottom';
    addPos(`${vv}-${h}` as PositionId);
  };
  while (consume(corner, (m) => cornerHandler(m[1], m[2])));
  while (consume(corner2, (m) => cornerHandler(m[2], m[1])));

  consume(/\b(?:upper|top) (?:half|part|portion|section)\b|\bfirst half\b|\bhalf (?:at|on) the top\b/, () => addPos('upper-half'));
  consume(/\b(?:lower|bottom) (?:half|part|portion|section)\b|\bsecond half\b|\bhalf (?:at|on) the bottom\b/, () => addPos('lower-half'));
  consume(/\bleft (?:half|part|portion|section|column)\b/, () => addPos('left-half'));
  consume(/\bright (?:half|part|portion|section|column)\b/, () => addPos('right-half'));
  consume(/\b(?:the )?(?:center|centre|middle)\b/, () => addPos('center'));
  consume(/\b(?:top|upper|above|header)\b/, () => addPos('top'));
  consume(/\b(?:bottom|lower|below|footer|foot)\b/, () => addPos('bottom'));
  consume(/\bleft\b/, () => addPos('left'));
  consume(/\bright\b/, () => addPos('right'));

  // ---- enclosure (circle / box) -------------------------------------------------------------------
  const colorAlt = '(?:red|crimson|scarlet|orange|yellow|amber|gold|green|lime|cyan|teal|turquoise|aqua|blue|navy|purple|violet|pink|magenta)';
  const shapeAlt = '(circle|circled|oval|ellipse|round|rectangle|box|boxed|square|bordered|framed|outlined|loop|ring|enclosed|surrounded)';
  // Neutral pen colours can be NAMED here so the engine can say they are unsupported instead of ignoring them.
  const penAlt = `(?:${colorAlt}|black|grey|gray|brown|dark|pencil|pen|ink|white)`;
  const shapeRe = new RegExp(`(?:\\b(${penAlt}) )?\\b${shapeAlt}\\b(?: (?:in|with|around|using) (${penAlt}))?`);
  consume(shapeRe, (m) => {
    const word = m[2];
    const shape = /circle|oval|ellipse|round|ring/.test(word)
      ? 'circle'
      : /rectangle|box|square|border|frame|outline/.test(word)
        ? 'rectangle'
        : 'any';
    const c = m[1] ?? m[3];
    const named = c ? colorFromWord(c) : null;
    q.enclosure = { shape, color: named, ...(c && !named ? { neutral: c } : {}) };
  });

  // ---- highlight / text colour --------------------------------------------------------------------
  // "<colour> highlight(ed)" / "highlighted in <colour>" => background colour
  const hlA = new RegExp(`\\b(${colorAlt})[- ](?:highlight(?:ed|s|ing)?|marker|marked|shaded|background|backgrounded)\\b`, 'g');
  const hlB = new RegExp(`\\b(?:highlight(?:ed|s|ing)?|marked|shaded|marker)(?: (?:in|with|using|by|as))?(?: (?:a|the))? (${colorAlt})\\b`, 'g');
  const hlC = new RegExp(`\\b(?:on|with|over|against)(?: a| an| the)? (${colorAlt})(?: background| highlight| marker)\\b`, 'g');
  for (const re of [hlA, hlB, hlC]) {
    for (let m = re.exec(s); m; m = re.exec(s)) {
      const c = colorFromWord(m[1]);
      if (c && !q.highlightColors.includes(c)) q.highlightColors.push(c);
    }
    s = s.replace(re, ' ');
  }
  if (/\bhighlight(?:ed|s|ing)?\b|\bmarker\b/.test(s)) {
    if (q.highlightColors.length === 0) q.anyHighlight = true;
    s = s.replace(/\bhighlight(?:ed|s|ing)?\b|\bmarker\b/g, ' ');
  }
  // remaining "<colour> text/font/ink/words" => text colour
  const tc = new RegExp(`\\b(${colorAlt})(?: |-)?(?:coloured |colored )?(?:text|texts|font|ink|words|letters|writing|print)\\b|\\b(?:text|font|writing) (?:in|that is|thats) (${colorAlt})\\b`, 'g');
  for (let m = tc.exec(s); m; m = tc.exec(s)) {
    const c = colorFromWord(m[1] ?? m[2]);
    if (c && !q.textColors.includes(c)) q.textColors.push(c);
  }
  s = s.replace(tc, ' ');
  // a bare colour with nothing else is ambiguous: treated as a highlight colour, with a note
  const bare = new RegExp(`\\b${colorAlt}\\b`, 'g');
  for (let m = bare.exec(s); m; m = bare.exec(s)) {
    const c = colorFromWord(m[0]);
    if (c && !q.highlightColors.includes(c) && !q.textColors.includes(c) && !(q.enclosure && q.enclosure.color === c)) {
      q.highlightColors.push(c);
      q.notes.push(`"${m[0]}" was read as a highlight colour; say "${m[0]} text" if you meant the font colour.`);
    }
  }
  s = s.replace(bare, ' ');

  // ---- text types ---------------------------------------------------------------------------------
  const types: Array<[RegExp, TextType]> = [
    [/\b(?:phone|telephone|tel|mobile|cell|contact) ?(?:numbers?|nos?|digits)?\b|\bphones?\b/, 'phone'],
    [/\be-?mails?(?: addresses| address| ids?)?\b/, 'email'],
    [/\b(?:dates?|dated|birthdays?|deadlines?)\b/, 'date'],
    [/\b(?:urls?|links?|web ?(?:sites?|addresses?|pages?)|hyperlinks?|domains?)\b/, 'url'],
    [/\b(?:currency|currencies|prices?|amounts?|costs?|totals?|money|dollar amounts?|monetary(?: values?)?)\b|\bcurrency values?\b/, 'currency'],
    [/\b(?:numeric )?(?:identifiers?|ids?|id numbers?|invoice numbers?|order numbers?|order ids?|ticket numbers?|reference numbers?|serial numbers?|account numbers?|numbers?)\b/, 'identifier'],
  ];
  for (const [re, t] of types) {
    if (consume(re, () => undefined) && !q.textTypes.includes(t)) q.textTypes.push(t);
  }

  // ---- heading ------------------------------------------------------------------------------------
  if (consume(/\b(?:heading|headings|headline|title|titles|header|caption)\b/, () => undefined)) q.heading = true;

  // ---- leftovers ----------------------------------------------------------------------------------
  const leftovers = s
    .split(/\s+/)
    .filter(Boolean)
    .filter((w) => !STOP.has(w) && !/^[\W_]+$/.test(w));

  const hasCondition =
    q.positions.length > 0 ||
    q.highlightColors.length > 0 ||
    q.anyHighlight ||
    q.textColors.length > 0 ||
    q.enclosure !== null ||
    q.textTypes.length > 0 ||
    q.heading;

  if (hadAll && !hasCondition) q.all = true;
  // "heading" + "ignore everything else" etc. is fine; plain nothing-at-all prompts mean "all".
  if (!hasCondition && !q.all && raw.trim() === '') q.all = true;

  q.unrecognized = leftovers;
  q.understood = q.all || hasCondition;
  if (!q.understood && leftovers.length === 0) {
    // e.g. "extract text" -> user wants everything
    q.all = true;
    q.understood = true;
  }
  if (hasCondition && leftovers.length > 0) {
    q.notes.push(`Ignored words I could not map to a filter: ${leftovers.join(', ')}.`);
  }
  return q;
}

/** One-line, human description of what the parser understood (shown to the user). */
export function describeQuery(q: SelectionQuery): string {
  if (q.all) return 'All text';
  const parts: string[] = [];
  if (q.textTypes.length) parts.push(q.textTypes.map(typeLabel).join(' / '));
  if (q.heading) parts.push('heading');
  if (q.highlightColors.length) parts.push(`${q.highlightColors.join(' / ')} highlight`);
  if (q.anyHighlight) parts.push('any highlight');
  if (q.textColors.length) parts.push(`${q.textColors.join(' / ')} text colour`);
  if (q.enclosure) {
    const sh = q.enclosure.shape === 'any' ? 'marked area' : q.enclosure.shape;
    parts.push(`inside ${q.enclosure.color ? q.enclosure.color + ' ' : ''}${sh}`);
  }
  for (const p of q.positions) parts.push(p.label);
  return parts.join(' · ');
}

export function typeLabel(t: TextType): string {
  return { phone: 'phone numbers', email: 'email addresses', date: 'dates', url: 'URLs', currency: 'currency values', identifier: 'identifiers' }[t];
}

export type { ColorName };

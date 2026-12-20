import { describe, expect, it } from 'vitest';
import { parsePrompt } from '../../src/core/promptParser';
import { findTyped } from '../../src/core/textTypes';

const pos = (p: string) => parsePrompt(p).positions.map((x) => x.id);

describe('promptParser', () => {
  it('all text', () => {
    for (const p of ['Extract all text.', 'extract everything', 'Extract text', 'get all the text from the image'])
      expect(parsePrompt(p).all, p).toBe(true);
  });
  it('blue highlight', () => {
    const q = parsePrompt('Only extract the text highlighted in blue.');
    expect(q.highlightColors).toEqual(['blue']);
    expect(q.all).toBe(false);
    expect(q.textColors).toEqual([]);
  });
  it('colour before highlight word', () => {
    expect(parsePrompt('Extract the yellow-highlighted paragraphs.').highlightColors).toEqual(['yellow']);
    expect(parsePrompt('Only blue highlighted text in the upper half').highlightColors).toEqual(['blue']);
  });
  it('text colour vs highlight colour', () => {
    expect(parsePrompt('extract the red text').textColors).toEqual(['red']);
    expect(parsePrompt('extract the red text').highlightColors).toEqual([]);
  });
  it('corners', () => {
    expect(pos('Extract only the text in the top-right corner.')).toEqual(['top-right']);
    expect(pos('Get the text from the bottom-left section.')).toEqual(['bottom-left']);
    expect(pos('text in the upper left')).toEqual(['top-left']);
    expect(pos('bottom right corner')).toEqual(['bottom-right']);
    expect(pos('right top corner')).toEqual(['top-right']);
  });
  it('halves and edges', () => {
    expect(pos('only the upper half')).toEqual(['upper-half']);
    expect(pos('text from the bottom half')).toEqual(['lower-half']);
    expect(pos('the footer')).toEqual(['bottom']);
    expect(pos('left side')).toEqual(['left']);
  });
  it('circle', () => {
    const q = parsePrompt('Give me the text inside the red circle.');
    expect(q.enclosure).toEqual({ shape: 'circle', color: 'red' });
    expect(q.highlightColors).toEqual([]);
    expect(q.textColors).toEqual([]);
  });
  it('neutral pen colours are recognised, not ignored', () => {
    const q = parsePrompt('text inside the black circle');
    expect(q.enclosure).toEqual({ shape: 'circle', color: null, neutral: 'black' });
    expect(parsePrompt('text in the pencil circle').enclosure?.neutral).toBe('pencil');
    expect(parsePrompt('text inside the circle').enclosure).toEqual({ shape: 'circle', color: null });
  });
  it('circle + position', () => {
    const q = parsePrompt('Give me text inside the circle in the bottom-right corner.');
    expect(q.enclosure?.shape).toBe('circle');
    expect(q.positions.map((p) => p.id)).toEqual(['bottom-right']);
  });
  it('combined: highlight + position', () => {
    const q = parsePrompt('Extract yellow-highlighted text from the bottom half.');
    expect(q.highlightColors).toEqual(['yellow']);
    expect(q.positions.map((p) => p.id)).toEqual(['lower-half']);
  });
  it('text types', () => {
    expect(parsePrompt('Extract only the phone numbers.').textTypes).toEqual(['phone']);
    expect(parsePrompt('extract only email addresses').textTypes).toEqual(['email']);
    expect(parsePrompt('get the dates').textTypes).toEqual(['date']);
    expect(parsePrompt('all urls').textTypes).toEqual(['url']);
    expect(parsePrompt('prices').textTypes).toEqual(['currency']);
    expect(parsePrompt('order id').textTypes).toEqual(['identifier']);
  });
  it('heading', () => {
    const q = parsePrompt('Extract the heading and ignore everything else.');
    expect(q.heading).toBe(true);
    expect(q.all).toBe(false);
  });
  it('unsupported is flagged, not guessed', () => {
    const q = parsePrompt('translate the sarcastic bits into French');
    expect(q.understood).toBe(false);
    expect(q.unrecognized.length).toBeGreaterThan(0);
  });
});

describe('textTypes', () => {
  const t = (s: string, k: Parameters<typeof findTyped>[1]) => findTyped(s, k).map((m) => m.value);
  it('emails', () => {
    expect(t('Mail jane.miller@acme-corp.com or help@example.org.', ['email'])).toEqual(['jane.miller@acme-corp.com', 'help@example.org']);
  });
  it('phones', () => {
    expect(t('Phone: (415) 555-0132 and +44 20 7946 0958', ['phone'])).toEqual(['(415) 555-0132', '+44 20 7946 0958']);
  });
  it('phone is not a date, price or id', () => {
    expect(t('2026-03-14 $1,249.50 88421907', ['phone'])).toEqual([]);
  });
  it('dates', () => {
    expect(t('on 2026-03-14, 14/03/2026 and March 14, 2026', ['date'])).toEqual(['2026-03-14', '14/03/2026', 'March 14, 2026']);
    expect(t('1/1/1', ['date'])).toEqual([]);
  });
  it('urls (and e-mail host is not a URL)', () => {
    expect(t('Visit https://www.example.com/pricing. Mail a@b.com', ['url'])).toEqual(['https://www.example.com/pricing']);
  });
  it('currency', () => {
    expect(t('Total due: $1,249.50 and €20', ['currency'])).toEqual(['$1,249.50', '€20']);
  });
  it('identifiers', () => {
    expect(t('Order ID: 88421907 in 2026 of 12 items', ['identifier'])).toEqual(['88421907']);
  });
});

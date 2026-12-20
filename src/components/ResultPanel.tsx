import { useRef, useState } from 'react';
import type { SelectionQuery, SelectionResult } from '../core/types';
import { describeQuery } from '../core/promptParser';

interface Props {
  result: SelectionResult;
  query: SelectionQuery;
  usedManual: boolean;
  onClear: () => void;
}

async function copyText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    // Fallback for insecure contexts / older browsers
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.select();
    let ok = false;
    try {
      ok = document.execCommand('copy');
    } catch {
      ok = false;
    }
    ta.remove();
    return ok;
  }
}

export default function ResultPanel({ result, query, usedManual, onClear }: Props) {
  const area = useRef<HTMLTextAreaElement>(null);
  const [copied, setCopied] = useState<'ok' | 'fail' | null>(null);
  const ok = result.status === 'ok';

  const copy = async () => {
    const good = await copyText(result.text);
    setCopied(good ? 'ok' : 'fail');
    setTimeout(() => setCopied(null), 1800);
  };
  const selectAll = () => {
    area.current?.focus();
    area.current?.select();
  };

  const interpreted = usedManual && !query.understood ? 'Your selection' : describeQuery(query);
  const btn =
    'rounded-lg border border-stone-300 bg-white px-3 py-1.5 text-sm font-medium text-stone-700 hover:bg-stone-100 dark:border-stone-700 dark:bg-stone-900 dark:text-stone-200 dark:hover:bg-stone-800';

  return (
    <section aria-label="Result" className="rounded-2xl border border-stone-200 bg-white p-4 dark:border-stone-800 dark:bg-stone-900" data-testid="result">
      <div className="mb-3 flex flex-wrap items-center gap-2">
        <h2 className="text-sm font-semibold">{ok ? 'Extracted text' : result.status === 'unsupported' ? 'Not understood' : 'Nothing found'}</h2>
        {interpreted && (
          <span className="rounded-full bg-stone-100 px-2.5 py-0.5 text-xs text-stone-600 dark:bg-stone-800 dark:text-stone-300" data-testid="interpretation">
            {interpreted}
          </span>
        )}
        {ok && result.uncertain && (
          <span className="rounded-full bg-amber-100 px-2.5 py-0.5 text-xs font-medium text-amber-800 dark:bg-amber-900/40 dark:text-amber-200" data-testid="uncertain">
            Uncertain, please verify
          </span>
        )}
        {ok && (
          <span className="ml-auto text-xs text-stone-500 dark:text-stone-400">
            OCR confidence {Math.round(result.confidence)}%
          </span>
        )}
      </div>

      {ok ? (
        <textarea
          ref={area}
          readOnly
          value={result.text}
          rows={Math.min(14, Math.max(3, result.text.split('\n').length + 1))}
          className="w-full resize-y rounded-lg border border-stone-200 bg-stone-50 p-3 font-mono text-sm leading-relaxed dark:border-stone-800 dark:bg-stone-950"
          aria-label="Extracted text"
          data-testid="result-text"
        />
      ) : (
        <p className="rounded-lg bg-stone-50 p-3 text-sm dark:bg-stone-950" data-testid="empty-msg">
          {result.messages[0]}
        </p>
      )}

      {(ok ? result.messages : result.messages.slice(1)).length > 0 && (
        <ul className="mt-3 space-y-1 text-xs text-stone-600 dark:text-stone-400" data-testid="messages">
          {(ok ? result.messages : result.messages.slice(1)).map((m, i) => (
            <li key={i}>• {m}</li>
          ))}
        </ul>
      )}

      <div className="mt-4 flex flex-wrap items-center gap-2">
        {ok && (
          <>
            <button type="button" onClick={copy} className="rounded-lg bg-indigo-600 px-4 py-1.5 text-sm font-semibold text-white hover:bg-indigo-700" data-testid="copy">
              {copied === 'ok' ? 'Copied ✓' : copied === 'fail' ? 'Copy failed, use Select all' : 'Copy'}
            </button>
            <button type="button" onClick={selectAll} className={btn} data-testid="select-all">
              Select all
            </button>
          </>
        )}
        <button type="button" onClick={onClear} className={btn} data-testid="clear">
          Clear &amp; try another prompt
        </button>
      </div>
    </section>
  );
}

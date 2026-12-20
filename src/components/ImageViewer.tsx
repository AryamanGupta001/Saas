import { useRef, useState } from 'react';
import type { AnalysisResult, Box, OcrResult } from '../core/types';

interface Props {
  url: string;
  alt: string;
  ocr: OcrResult | null;
  analysis: AnalysisResult | null;
  selectedWordIds: Set<number>;
  region: Box | null;
  picks: Set<number>;
  showDetections: boolean;
  drawMode: boolean;
  onRegion: (b: Box | null) => void;
  onTogglePick: (lineId: number) => void;
}

const clamp = (v: number) => Math.max(0, Math.min(1, v));

/** Image with a normalised-coordinate SVG overlay: verification boxes + drag-to-select + click-to-pick. */
export default function ImageViewer(p: Props) {
  const wrap = useRef<HTMLDivElement>(null);
  const [drag, setDrag] = useState<{ x0: number; y0: number; x1: number; y1: number } | null>(null);
  const start = useRef<{ x: number; y: number; px: number; py: number } | null>(null);

  const norm = (e: React.PointerEvent) => {
    const r = wrap.current!.getBoundingClientRect();
    return { x: clamp((e.clientX - r.left) / r.width), y: clamp((e.clientY - r.top) / r.height) };
  };
  const interactive = true;

  const down = (e: React.PointerEvent) => {
    if (e.pointerType === 'touch' && !p.drawMode) return;
    if (e.button !== 0) return;
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
    const n = norm(e);
    start.current = { x: n.x, y: n.y, px: e.clientX, py: e.clientY };
    setDrag({ x0: n.x, y0: n.y, x1: n.x, y1: n.y });
  };
  const move = (e: React.PointerEvent) => {
    if (!start.current) return;
    const n = norm(e);
    setDrag({ x0: start.current.x, y0: start.current.y, x1: n.x, y1: n.y });
  };
  const up = (e: React.PointerEvent) => {
    const s = start.current;
    start.current = null;
    if (!s) return;
    const n = norm(e);
    setDrag(null);
    const moved = Math.hypot(e.clientX - s.px, e.clientY - s.py);
    if (moved < 6) {
      // A click: pick the text line under the pointer (only while detections are shown).
      if (p.showDetections && p.ocr) {
        const line = p.ocr.lines.find((l) => n.x >= l.box.x0 && n.x <= l.box.x1 && n.y >= l.box.y0 && n.y <= l.box.y1);
        if (line) p.onTogglePick(line.id);
      }
      return;
    }
    const b = { x0: Math.min(s.x, n.x), y0: Math.min(s.y, n.y), x1: Math.max(s.x, n.x), y1: Math.max(s.y, n.y) };
    if (b.x1 - b.x0 > 0.004 && b.y1 - b.y0 > 0.004) p.onRegion(b);
  };

  const rect = (b: Box) => ({ x: b.x0, y: b.y0, width: b.x1 - b.x0, height: b.y1 - b.y0 });
  const pickedWordIds = new Set<number>();
  if (p.ocr) for (const l of p.ocr.lines) if (p.picks.has(l.id)) l.wordIds.forEach((i) => pickedWordIds.add(i));

  return (
    <div
      ref={wrap}
      className="relative mx-auto inline-block max-w-full select-none overflow-hidden rounded-xl border border-stone-200 bg-white leading-[0] dark:border-stone-800 dark:bg-stone-900"
      data-testid="viewer"
    >
      <img src={p.url} alt={p.alt} draggable={false} className="block max-h-[62vh] max-w-full" />
      <svg
        className="absolute inset-0 h-full w-full"
        viewBox="0 0 1 1"
        preserveAspectRatio="none"
        aria-hidden="true"
        data-testid="overlay"
      >
        {p.showDetections && p.analysis && (
          <>
            {p.analysis.highlights.map((h) => (
              <rect key={'h' + h.id} {...rect(h.box)} fill={`rgb(${h.rgb.join(',')})`} fillOpacity={0.18} stroke={`rgb(${h.rgb.join(',')})`} strokeDasharray="4 3" strokeWidth={1.5} vectorEffect="non-scaling-stroke" />
            ))}
            {p.analysis.enclosures.map((e) => (
              <rect key={'e' + e.id} {...rect(e.box)} fill="none" stroke="#a855f7" strokeDasharray="2 3" strokeWidth={1.5} vectorEffect="non-scaling-stroke" rx={e.shape === 'rectangle' ? 0 : 0.02} />
            ))}
          </>
        )}
        {p.showDetections &&
          p.ocr?.words.map((w) => (
            <rect key={'w' + w.id} {...rect(w.box)} fill="none" stroke="#64748b" strokeOpacity={0.55} strokeWidth={1} vectorEffect="non-scaling-stroke" />
          ))}
        {p.ocr?.words
          .filter((w) => p.selectedWordIds.has(w.id))
          .map((w) => (
            <rect key={'s' + w.id} {...rect(w.box)} fill="#22c55e" fillOpacity={0.22} stroke="#16a34a" strokeWidth={1.5} vectorEffect="non-scaling-stroke" data-testid="sel-box" />
          ))}
        {p.ocr?.words
          .filter((w) => pickedWordIds.has(w.id))
          .map((w) => (
            <rect key={'p' + w.id} {...rect(w.box)} fill="#6366f1" fillOpacity={0.25} stroke="#4f46e5" strokeWidth={1.5} vectorEffect="non-scaling-stroke" />
          ))}
        {p.region && (
          <rect {...rect(p.region)} fill="#3b82f6" fillOpacity={0.12} stroke="#2563eb" strokeWidth={2} strokeDasharray="6 4" vectorEffect="non-scaling-stroke" data-testid="region" />
        )}
        {drag && (
          <rect
            {...rect({ x0: Math.min(drag.x0, drag.x1), y0: Math.min(drag.y0, drag.y1), x1: Math.max(drag.x0, drag.x1), y1: Math.max(drag.y0, drag.y1) })}
            fill="#3b82f6"
            fillOpacity={0.15}
            stroke="#2563eb"
            strokeWidth={2}
            vectorEffect="non-scaling-stroke"
          />
        )}
      </svg>
      {interactive && (
        <div
          className="absolute inset-0 cursor-crosshair"
          style={{ touchAction: p.drawMode ? 'none' : 'pan-y pinch-zoom' }}
          onPointerDown={down}
          onPointerMove={move}
          onPointerUp={up}
          onPointerCancel={() => {
            start.current = null;
            setDrag(null);
          }}
          data-testid="surface"
        />
      )}
    </div>
  );
}

/// <reference lib="webworker" />
import { analyzeImage } from './imageAnalysis';
import type { AnalysisResult, PixelImage } from './types';

export interface AnalysisRequest {
  id: number;
  image: PixelImage;
}
export type AnalysisResponse =
  | { id: number; ok: true; result: AnalysisResult }
  | { id: number; ok: false; error: string };

self.onmessage = (e: MessageEvent<AnalysisRequest>) => {
  const { id, image } = e.data;
  try {
    const result = analyzeImage(image);
    const transfer: Transferable[] = [
      result.highlightMap.buffer,
      result.enclosureMap.buffer,
      result.ocrImage.data.buffer,
      result.colorImage.data.buffer,
    ];
    (self as unknown as Worker).postMessage({ id, ok: true, result } satisfies AnalysisResponse, transfer);
  } catch (err) {
    (self as unknown as Worker).postMessage({
      id,
      ok: false,
      error: err instanceof Error ? err.message : String(err),
    } satisfies AnalysisResponse);
  }
};

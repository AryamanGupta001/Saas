/** Shared types for the SnapText pipeline. */

/** Axis-aligned box in NORMALISED image coordinates (0..1), so it is independent of any resizing. */
export interface Box {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

/** RGBA pixel buffer (same layout as the browser's ImageData). */
export interface PixelImage {
  width: number;
  height: number;
  data: Uint8ClampedArray;
}

export type ColorName = 'red' | 'orange' | 'yellow' | 'green' | 'cyan' | 'blue' | 'purple' | 'pink';

/** Colour classes for ink (text) colour: includes neutral classes. */
export type InkColor = ColorName | 'black' | 'gray' | 'white';

export type ShapeKind = 'circle' | 'ellipse' | 'rectangle' | 'loop';

export interface HighlightRegion {
  /** 1-based id; value stored in AnalysisResult.highlightMap. */
  id: number;
  color: ColorName;
  box: Box;
  /** Median RGB of the highlight background. */
  rgb: [number, number, number];
  /** Pixel area in working resolution. */
  area: number;
}

export interface Enclosure {
  /** 1-based id; value stored in AnalysisResult.enclosureMap. */
  id: number;
  color: ColorName | 'neutral';
  shape: ShapeKind;
  box: Box;
  rgb: [number, number, number];
}

/** Everything the colour / shape analysis learned about an image. */
export interface AnalysisResult {
  /** Working resolution (the size every map and the OCR image share). */
  width: number;
  height: number;
  /** Working size / original size. */
  scale: number;
  /** Estimated glyph (cap/ascender) height in working pixels. */
  glyphHeight: number;
  highlights: HighlightRegion[];
  /** width*height; 0 = none, otherwise HighlightRegion.id. */
  highlightMap: Uint8Array;
  enclosures: Enclosure[];
  /** width*height; 0 = none, otherwise Enclosure.id (interior + stroke). */
  enclosureMap: Uint8Array;
  /** Normalised greyscale RGBA copy of the image for OCR (same size as the maps). */
  ocrImage: PixelImage;
  /** The colour image at working resolution (used to classify the ink colour of words). */
  colorImage: PixelImage;
}

export interface OcrWord {
  id: number;
  text: string;
  /** 0..100 */
  confidence: number;
  box: Box;
  lineId: number;
  paragraphId: number;
  blockId: number;
}

export interface OcrLine {
  id: number;
  text: string;
  box: Box;
  wordIds: number[];
  paragraphId: number;
  blockId: number;
}

export interface OcrResult {
  words: OcrWord[];
  lines: OcrLine[];
  /** Mean word confidence, 0..100 (0 when there are no words). */
  meanConfidence: number;
  /** Rotation (degrees clockwise) that had to be applied to read the image; 0 normally. */
  rotation: 0 | 90 | 180 | 270;
}

export type PositionId =
  | 'top'
  | 'bottom'
  | 'left'
  | 'right'
  | 'center'
  | 'top-left'
  | 'top-right'
  | 'bottom-left'
  | 'bottom-right'
  | 'upper-half'
  | 'lower-half'
  | 'left-half'
  | 'right-half';

export type TextType = 'phone' | 'email' | 'date' | 'url' | 'currency' | 'identifier';

export interface PositionConstraint {
  id: PositionId;
  /** The region in normalised coordinates words must fall in. */
  region: Box;
  /** Human-readable description of how the phrase was interpreted. */
  label: string;
}

/** Structured interpretation of a natural-language instruction. */
export interface SelectionQuery {
  raw: string;
  /** True when the user wants all text (and nothing else was asked). */
  all: boolean;
  positions: PositionConstraint[];
  /** Background highlight colours (any of). */
  highlightColors: ColorName[];
  /** "highlighted" with no colour named. */
  anyHighlight: boolean;
  /** Font colours (any of): "blue text" as opposed to "blue highlighted text". */
  textColors: ColorName[];
  /** Enclosure (circle / box) constraint. */
  enclosure: { shape: 'circle' | 'rectangle' | 'any'; color: ColorName | null; neutral?: string } | null;
  textTypes: TextType[];
  /** "heading" / "title" */
  heading: boolean;
  /** Words from the instruction that were not understood. */
  unrecognized: string[];
  /** Plain-language notes about how the instruction was interpreted. */
  notes: string[];
  /** True when at least one actionable condition (or "all") was recognised. */
  understood: boolean;
}

export interface Region {
  box: Box;
}

export type SelectionStatus = 'ok' | 'empty' | 'unsupported';

export interface SelectionResult {
  status: SelectionStatus;
  /** Final text, reading order preserved. */
  text: string;
  /** Selected word ids (for the overlay). */
  wordIds: number[];
  /** One entry per matched item (type filters) or per selected line. */
  items: string[];
  /** Messages for the user (what was understood, what is uncertain). */
  messages: string[];
  /** True when the selection should be treated as approximate. */
  uncertain: boolean;
  /** Mean OCR confidence of the selected words (0..100). */
  confidence: number;
}

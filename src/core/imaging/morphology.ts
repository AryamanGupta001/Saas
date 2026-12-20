/**
 * Binary-image primitives on flat Uint8Array masks (1 = set). Pure typed-array code with no DOM
 * dependency, so it runs identically in a Web Worker, the main thread and Node (unit tests).
 */

/** Square-window dilation with half-size r. Separable, O(n) regardless of r. */
export function dilate(mask: Uint8Array, w: number, h: number, r: number): Uint8Array {
  if (r <= 0) return mask.slice();
  const tmp = new Uint8Array(w * h);
  const out = new Uint8Array(w * h);
  // Horizontal pass
  for (let y = 0; y < h; y++) {
    const row = y * w;
    let count = 0;
    for (let x = 0; x < Math.min(r, w); x++) count += mask[row + x];
    for (let x = 0; x < w; x++) {
      const add = x + r;
      if (add < w) count += mask[row + add];
      const rem = x - r - 1;
      if (rem >= 0) count -= mask[row + rem];
      tmp[row + x] = count > 0 ? 1 : 0;
    }
  }
  // Vertical pass
  for (let x = 0; x < w; x++) {
    let count = 0;
    for (let y = 0; y < Math.min(r, h); y++) count += tmp[y * w + x];
    for (let y = 0; y < h; y++) {
      const add = y + r;
      if (add < h) count += tmp[add * w + x];
      const rem = y - r - 1;
      if (rem >= 0) count -= tmp[rem * w + x];
      out[y * w + x] = count > 0 ? 1 : 0;
    }
  }
  return out;
}

/**
 * Square-window erosion with half-size r. Pixels outside the image count as SET, so a shape that
 * touches the image border is not eroded away from that side.
 */
export function erode(mask: Uint8Array, w: number, h: number, r: number): Uint8Array {
  if (r <= 0) return mask.slice();
  const inv = new Uint8Array(w * h);
  for (let i = 0; i < inv.length; i++) inv[i] = mask[i] ? 0 : 1;
  const d = dilate(inv, w, h, r);
  for (let i = 0; i < d.length; i++) d[i] = d[i] ? 0 : 1;
  return d;
}

/** Morphological closing (dilate then erode). */
export function close(mask: Uint8Array, w: number, h: number, r: number): Uint8Array {
  // Erosion treats outside-the-image as set, so shapes touching the border are not clipped.
  return erode(dilate(mask, w, h, r), w, h, r);
}

export interface Components {
  /** Per-pixel label, 0 = background, labels start at 1. */
  labels: Int32Array;
  count: number;
  /** Indexed by label (index 0 unused). */
  area: Int32Array;
  minX: Int32Array;
  minY: Int32Array;
  maxX: Int32Array;
  maxY: Int32Array;
}

/** Connected-component labelling (two-pass union-find). connectivity: 4 or 8. */
export function connectedComponents(
  mask: Uint8Array,
  w: number,
  h: number,
  connectivity: 4 | 8 = 8,
): Components {
  const labels = new Int32Array(w * h);
  const parent: number[] = [0];
  const find = (a: number): number => {
    while (parent[a] !== a) {
      parent[a] = parent[parent[a]];
      a = parent[a];
    }
    return a;
  };
  const union = (a: number, b: number) => {
    const ra = find(a);
    const rb = find(b);
    if (ra !== rb) {
      if (ra < rb) parent[rb] = ra;
      else parent[ra] = rb;
    }
  };
  let next = 1;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = y * w + x;
      if (!mask[i]) continue;
      const neighbours: number[] = [];
      if (x > 0 && labels[i - 1]) neighbours.push(labels[i - 1]);
      if (y > 0) {
        if (labels[i - w]) neighbours.push(labels[i - w]);
        if (connectivity === 8) {
          if (x > 0 && labels[i - w - 1]) neighbours.push(labels[i - w - 1]);
          if (x < w - 1 && labels[i - w + 1]) neighbours.push(labels[i - w + 1]);
        }
      }
      if (neighbours.length === 0) {
        labels[i] = next;
        parent.push(next);
        next++;
      } else {
        let m = neighbours[0];
        for (const n of neighbours) if (n < m) m = n;
        labels[i] = m;
        for (const n of neighbours) union(m, n);
      }
    }
  }
  // Resolve to compact labels
  const remap = new Int32Array(next);
  let count = 0;
  for (let l = 1; l < next; l++) {
    const r = find(l);
    if (r === l) remap[l] = ++count;
  }
  for (let l = 1; l < next; l++) remap[l] = remap[find(l)];
  const area = new Int32Array(count + 1);
  const minX = new Int32Array(count + 1).fill(w);
  const minY = new Int32Array(count + 1).fill(h);
  const maxX = new Int32Array(count + 1).fill(-1);
  const maxY = new Int32Array(count + 1).fill(-1);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = y * w + x;
      if (!labels[i]) continue;
      const l = remap[labels[i]];
      labels[i] = l;
      area[l]++;
      if (x < minX[l]) minX[l] = x;
      if (x > maxX[l]) maxX[l] = x;
      if (y < minY[l]) minY[l] = y;
      if (y > maxY[l]) maxY[l] = y;
    }
  }
  return { labels, count, area, minX, minY, maxX, maxY };
}

/**
 * Fills enclosed holes (background regions not connected to the image border) whose area is
 * <= maxHoleArea. Returns a new mask.
 */
export function fillHoles(mask: Uint8Array, w: number, h: number, maxHoleArea: number): Uint8Array {
  const out = mask.slice();
  const outside = floodFromBorder(mask, w, h);
  // Components of unvisited background (4-connected)
  const holeMask = new Uint8Array(w * h);
  for (let i = 0; i < holeMask.length; i++) holeMask[i] = !mask[i] && !outside[i] ? 1 : 0;
  const cc = connectedComponents(holeMask, w, h, 4);
  for (let i = 0; i < holeMask.length; i++) {
    if (holeMask[i] && cc.area[cc.labels[i]] <= maxHoleArea) out[i] = 1;
  }
  return out;
}

/** Marks every background pixel (mask == 0) reachable from the image border (4-connected). */
export function floodFromBorder(mask: Uint8Array, w: number, h: number): Uint8Array {
  const seen = new Uint8Array(w * h);
  const stack = new Int32Array(w * h);
  let sp = 0;
  const push = (i: number) => {
    if (!mask[i] && !seen[i]) {
      seen[i] = 1;
      stack[sp++] = i;
    }
  };
  for (let x = 0; x < w; x++) {
    push(x);
    push((h - 1) * w + x);
  }
  for (let y = 0; y < h; y++) {
    push(y * w);
    push(y * w + w - 1);
  }
  while (sp > 0) {
    const i = stack[--sp];
    const x = i % w;
    const y = (i - x) / w;
    if (x > 0) push(i - 1);
    if (x < w - 1) push(i + 1);
    if (y > 0) push(i - w);
    if (y < h - 1) push(i + w);
  }
  return seen;
}

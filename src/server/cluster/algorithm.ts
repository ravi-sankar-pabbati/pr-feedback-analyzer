/** Pure vector maths for clustering; no I/O so it can be tested with synthetic vectors. */

export function normalize(v: ArrayLike<number>): Float32Array {
  const out = new Float32Array(v.length);
  let sum = 0;
  for (let i = 0; i < v.length; i++) sum += v[i] * v[i];
  const norm = Math.sqrt(sum) || 1;
  for (let i = 0; i < v.length; i++) out[i] = v[i] / norm;
  return out;
}

export function dot(a: ArrayLike<number>, b: ArrayLike<number>): number {
  let s = 0;
  for (let i = 0; i < a.length; i++) s += a[i] * b[i];
  return s;
}

export function toBuffer(v: ArrayLike<number>): Buffer {
  const f = Float32Array.from(v as ArrayLike<number>);
  return Buffer.from(f.buffer, f.byteOffset, f.byteLength);
}

export function fromBuffer(b: Buffer): Float32Array {
  const copy = new Uint8Array(b).buffer; // copy so alignment is guaranteed
  return new Float32Array(copy);
}

function centroidOf(vectors: Float32Array[], members: number[]): Float32Array {
  const c = new Float32Array(vectors[0].length);
  for (const m of members) for (let i = 0; i < c.length; i++) c[i] += vectors[m][i];
  return normalize(c);
}

/**
 * Threshold-based grouping on cosine similarity. Each vector joins the most similar existing group if it is at least
 * `threshold` similar to that group's centroid, otherwise it starts a new group; a few refinement passes then re-assign
 * every vector to its nearest centroid, which fixes the order-dependence of the first pass. Deterministic for a given
 * input order. Cost is O(n * groups), so it stays fast for thousands of comments.
 *
 * Returns groups of indices into `vectors` (largest first), singletons included.
 */
export function clusterVectors(rawVectors: ArrayLike<number>[], threshold: number, passes = 3): number[][] {
  const n = rawVectors.length;
  if (n === 0) return [];
  const vectors = rawVectors.map(normalize);

  let centroids: Float32Array[] = [];
  const sums: Float32Array[] = [];
  let assign = new Array<number>(n).fill(-1);
  for (let i = 0; i < n; i++) {
    let best = -1;
    let bestSim = -Infinity;
    for (let c = 0; c < centroids.length; c++) {
      const s = dot(vectors[i], centroids[c]);
      if (s > bestSim) {
        bestSim = s;
        best = c;
      }
    }
    if (best >= 0 && bestSim >= threshold) {
      assign[i] = best;
      for (let k = 0; k < sums[best].length; k++) sums[best][k] += vectors[i][k];
      centroids[best] = normalize(sums[best]);
    } else {
      assign[i] = centroids.length;
      centroids.push(vectors[i]);
      sums.push(Float32Array.from(vectors[i]));
    }
  }

  for (let pass = 0; pass < passes; pass++) {
    const groups = new Map<number, number[]>();
    assign.forEach((a, i) => groups.set(a, [...(groups.get(a) ?? []), i]));
    const ids = [...groups.keys()];
    centroids = ids.map((g) => centroidOf(vectors, groups.get(g)!));
    const next = new Array<number>(n);
    let moved = 0;
    for (let i = 0; i < n; i++) {
      let best = 0;
      let bestSim = -Infinity;
      for (let c = 0; c < centroids.length; c++) {
        const s = dot(vectors[i], centroids[c]);
        if (s > bestSim) {
          bestSim = s;
          best = c;
        }
      }
      // A vector that no longer fits anywhere becomes its own group.
      next[i] = bestSim >= threshold ? best : centroids.length + i;
      if (ids[best] !== assign[i] || bestSim < threshold) moved++;
    }
    // compact group ids
    const remap = new Map<number, number>();
    assign = next.map((g) => {
      if (!remap.has(g)) remap.set(g, remap.size);
      return remap.get(g)!;
    });
    if (moved === 0) break;
  }

  const groups = new Map<number, number[]>();
  assign.forEach((a, i) => groups.set(a, [...(groups.get(a) ?? []), i]));
  return [...groups.values()].sort((a, b) => b.length - a.length || a[0] - b[0]);
}

/** Index (into `members`) of the vector closest to the group's centroid: the most typical comment. */
export function mostCentral(vectors: ArrayLike<number>[], members: number[]): number {
  const norm = members.map((m) => normalize(vectors[m]));
  const c = centroidOf(norm, members.map((_, i) => i));
  let best = members[0];
  let bestSim = -Infinity;
  members.forEach((m, i) => {
    const s = dot(norm[i], c);
    if (s > bestSim) {
      bestSim = s;
      best = m;
    }
  });
  return best;
}

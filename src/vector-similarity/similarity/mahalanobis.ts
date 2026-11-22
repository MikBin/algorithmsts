/**
 * Mahalanobis distance and inverse-covariance (precision-matrix) estimation.
 *
 * The distance is a metric-aware generalization of Euclidean distance: it
 * whitens the feature space by the cohort covariance, so correlated
 * dimensions are not counted as independent evidence.
 */

import { validateVectors } from "./internal/validateVectors";

/** Options accepted by the inverse-covariance estimators. */
export interface MahalanobisOptions {
  /**
   * Tikhonov ridge strength applied when the exact inversion fails on a
   * singular or near-singular sample covariance. The effective diagonal
   * shift is `ridgeLambda * mean(diag(Σ))` — i.e. relative to the cohort's
   * average variance, so the default `1e-6` regularizes large-scale
   * covariances where an absolute shift would be lost to floating-point
   * rounding. Pass `0` to disable regularization, in which case a singular
   * covariance yields `null` / `NaN` instead of a matrix.
   */
  ridgeLambda?: number;
}

/** Detailed outcome of {@link estimateInverseCovarianceDetailed}. */
export interface InverseCovarianceResult {
  /** Unbiased (N−1) K×K sample covariance Σ that was estimated (never ridge-shifted). */
  covariance: number[][];
  /** K×K precision matrix Σ⁻¹, or `null` when Σ is singular and `ridgeLambda` is 0. */
  inverseCovariance: number[][] | null;
  /** Whether the exact (unregularized) inversion failed. */
  singular: boolean;
  /** Whether the returned `inverseCovariance` came from the ridge-regularized retry. */
  regularized: boolean;
  /** Effective ridge strength (the resolved default when `options` omits it). */
  ridgeLambda: number;
}

const DEFAULT_RIDGE_LAMBDA = 1e-6;
const SINGULAR_QUADRATIC_TOLERANCE = 1e-12;
const SINGULAR_PIVOT_TOLERANCE = 1e-12;

/**
 * Mahalanobis distance between two equal-length vectors under a precomputed
 * inverse covariance (precision) matrix:
 *
 *   D_M(a, b) = sqrt( (a − b)ᵀ Σ⁻¹ (a − b) )
 *
 * **Why Mahalanobis over Euclidean (L2) or cosine:** vectors often mix
 * strongly correlated dimensions, so Euclidean and cosine distance count the
 * same underlying signal several times and inflate the weight of redundant
 * columns. Σ⁻¹ whitens the space: it is equivalent to PCA-whitening followed
 * by Euclidean distance, down-weighting high-variance/covariance directions
 * and up-weighting independent signals. It is invariant under any invertible
 * linear reparameterization of the feature space.
 *
 * The caller owns `invCov`: estimate it once per cohort with
 * {@link estimateInverseCovariance} / {@link estimateInverseCovarianceDetailed}
 * and reuse it across many pairwise evaluations. `a` and `b` must share the
 * exact dimension ordering used to build the precision matrix.
 *
 * Numeric-degeneracy policy (non-throwing): `invCov === null` or a materially
 * negative quadratic form (< −1e-12, i.e. a non-positive-definite caller
 * matrix) returns `NaN`; floating-point noise in [−1e-12, 0) clamps to `0`.
 * Malformed inputs (length mismatch, empty vectors, non-finite elements, or a
 * non-square / wrong-size / non-finite `invCov`) throw.
 *
 * @param a - Query vector (K finite elements).
 * @param b - Target vector (K finite elements, same ordering as `a`).
 * @param invCov - K×K inverse covariance matrix, or `null` when Σ was singular
 *   and unregularized — yields `NaN`.
 * @returns Non-negative distance, or `NaN` on the documented degeneracy paths.
 * @throws {TypeError} If `a` or `b` contains a non-finite element, or
 *   `invCov` is malformed / contains a non-finite entry.
 * @throws {RangeError} If `a` and `b` differ in length or are empty, or
 *   `invCov` is not a K×K square matrix.
 *
 * Time complexity: O(K²). Space complexity: O(1).
 */
export function mahalanobisDistance(
  a: number[],
  b: number[],
  invCov: ReadonlyArray<ReadonlyArray<number>> | null,
): number {
  validateVectors(a, b);
  const k = a.length;
  if (invCov === null) {
    return Number.NaN;
  }
  assertInverseCovariance(invCov, k);

  // Quadratic form (a−b)ᵀ Σ⁻¹ (a−b) accumulated inline — no per-call
  // allocation, sized for worker-scale pairwise scans.
  let quad = 0;
  for (let i = 0; i < k; i++) {
    const diffI = a[i] - b[i];
    const invRow = invCov[i];
    for (let j = 0; j < k; j++) {
      quad += diffI * invRow[j] * (a[j] - b[j]);
    }
  }

  if (quad < -SINGULAR_QUADRATIC_TOLERANCE) {
    return Number.NaN;
  }
  return quad <= 0 ? 0 : Math.sqrt(quad);
}

/**
 * Estimates the K×K inverse covariance (precision) matrix of a cohort of
 * sample vectors and returns it, or `null` when the sample covariance is
 * singular and regularization is disabled.
 *
 * **Input contract:**
 * - `samples` is an N×K matrix (`N >= 2` rows, `K >= 1` columns) of finite
 *   numbers. Every row must have identical length and ordering.
 * - All rows — and any query/target vectors later passed to
 *   {@link mahalanobisDistance} — must share the SAME dimension indexing.
 *   Covariance is meaningless across misaligned columns.
 * - `NaN`/`Infinity` elements or rows must be EXCLUDED or IMPUTED by the
 *   caller before calling; this function rejects them rather than silently
 *   dropping data.
 *
 * The unbiased sample covariance uses Bessel's correction (denominator
 * N−1): Σ_ij = (1/(N−1)) Σ_n (x_ni − x̄_i)(x_nj − x̄_j).
 *
 * Singular / near-singular Σ (collinear columns, constant columns, or
 * N ≤ K): exact Gauss-Jordan inversion is attempted first; on failure the
 * estimator retries once on Σ + λ̄I where λ̄ = `ridgeLambda · mean(diag(Σ))`
 * (default `ridgeLambda = 1e-6`) and reports the regularized result. With
 * `ridgeLambda = 0` the function returns `null` instead of throwing or
 * fabricating a matrix.
 *
 * @param samples - N×K finite sample vectors under shared column indexing.
 * @param options - Optional `{ ridgeLambda }` (default `1e-6`, must be finite ≥ 0).
 * @returns K×K precision matrix, or `null` on unregularized singular Σ.
 * @throws {TypeError} If `samples` is not an array, a row is missing or has a
 *   non-finite element, or an element is not a number.
 * @throws {RangeError} If fewer than 2 samples or fewer than 1 dimension are
 *   provided, rows have mismatched lengths, covariance overflows to a
 *   non-finite value, or `ridgeLambda` is negative / non-finite.
 *
 * Time complexity: O(N·K² + K³). Space complexity: O(K²).
 */
export function estimateInverseCovariance(
  samples: ReadonlyArray<ReadonlyArray<number>>,
  options?: MahalanobisOptions,
): number[][] | null {
  return estimateInverseCovarianceDetailed(samples, options).inverseCovariance;
}

/**
 * Same estimation as {@link estimateInverseCovariance} but returns the full
 * diagnostic record: the unregularized covariance, the precision matrix (or
 * `null`), and `{ singular, regularized, ridgeLambda }` flags so callers can
 * distinguish exact, ridge-regularized, and missing-precision outcomes.
 *
 * @param samples - N×K finite sample vectors under shared column indexing.
 * @param options - Optional `{ ridgeLambda }` (default `1e-6`, must be finite ≥ 0).
 * @returns Covariance, precision matrix, and regularization diagnostics.
 * @throws {TypeError} If `samples` is not an array, a row is missing or has a
 *   non-finite element, or an element is not a number.
 * @throws {RangeError} If fewer than 2 samples or fewer than 1 dimension are
 *   provided, rows have mismatched lengths, covariance overflows to a
 *   non-finite value, or `ridgeLambda` is negative / non-finite.
 *
 * Time complexity: O(N·K² + K³). Space complexity: O(K²).
 */
export function estimateInverseCovarianceDetailed(
  samples: ReadonlyArray<ReadonlyArray<number>>,
  options?: MahalanobisOptions,
): InverseCovarianceResult {
  const ridgeLambda = options?.ridgeLambda ?? DEFAULT_RIDGE_LAMBDA;
  if (!Number.isFinite(ridgeLambda) || ridgeLambda < 0) {
    throw new RangeError(
      `estimateInverseCovariance: ridgeLambda must be a finite non-negative number, received ${String(
        ridgeLambda,
      )}.`,
    );
  }
  assertSampleMatrix(samples);

  const covariance = sampleCovariance(samples);
  const k = covariance.length;
  const meanVariance = covariance.reduce((sum, row, i) => sum + row[i], 0) / k;
  if (!covariance.every((row) => row.every(Number.isFinite)) || !Number.isFinite(meanVariance)) {
    throw new RangeError(
      "estimateInverseCovariance: covariance computation overflowed to a non-finite value.",
    );
  }

  const exact = invertMatrix(covariance);
  if (exact !== null) {
    return {
      covariance,
      inverseCovariance: exact,
      singular: false,
      regularized: false,
      ridgeLambda,
    };
  }

  const ridgeShift = ridgeLambda * meanVariance;
  if (ridgeLambda === 0 || !Number.isFinite(ridgeShift)) {
    return {
      covariance,
      inverseCovariance: null,
      singular: true,
      regularized: false,
      ridgeLambda,
    };
  }

  const regularizedInverse = invertMatrix(addRidge(covariance, ridgeShift));
  if (regularizedInverse === null) {
    return {
      covariance,
      inverseCovariance: null,
      singular: true,
      regularized: false,
      ridgeLambda,
    };
  }
  return {
    covariance,
    inverseCovariance: regularizedInverse,
    singular: true,
    regularized: true,
    ridgeLambda,
  };
}

/**
 * Unbiased (N−1) sample covariance with symmetric fill.
 *
 * Time complexity: O(N·K²). Space complexity: O(K²).
 */
function sampleCovariance(samples: ReadonlyArray<ReadonlyArray<number>>): number[][] {
  const n = samples.length;
  const k = samples[0].length;
  const means = new Array<number>(k).fill(0);
  for (let r = 0; r < n; r++) {
    const row = samples[r];
    for (let j = 0; j < k; j++) {
      means[j] += row[j];
    }
  }
  for (let j = 0; j < k; j++) {
    means[j] /= n;
  }

  const covariance: number[][] = Array.from({ length: k }, () => new Array<number>(k).fill(0));
  for (let r = 0; r < n; r++) {
    const row = samples[r];
    for (let i = 0; i < k; i++) {
      const diffI = row[i] - means[i];
      for (let j = i; j < k; j++) {
        covariance[i][j] += diffI * (row[j] - means[j]);
      }
    }
  }
  for (let i = 0; i < k; i++) {
    for (let j = i; j < k; j++) {
      covariance[i][j] /= n - 1;
      covariance[j][i] = covariance[i][j];
    }
  }
  return covariance;
}

/**
 * Fresh copy of `matrix` with `shift` added to every diagonal entry.
 *
 * Time complexity: O(K²). Space complexity: O(K²).
 */
function addRidge(matrix: ReadonlyArray<ReadonlyArray<number>>, shift: number): number[][] {
  return matrix.map((row, i) => row.map((value, j) => (i === j ? value + shift : value)));
}

/**
 * Gauss-Jordan matrix inversion with partial pivoting.
 *
 * @param matrix - Square matrix to invert.
 * @returns The inverse, or `null` if the matrix is numerically singular.
 *
 * Time complexity: O(K³). Space complexity: O(K²).
 */
function invertMatrix(matrix: ReadonlyArray<ReadonlyArray<number>>): number[][] | null {
  const n = matrix.length;
  // Augment [matrix | I].
  const augmented: number[][] = matrix.map((row, i) => {
    const identity = new Array<number>(n).fill(0);
    identity[i] = 1;
    return [...row, ...identity];
  });

  for (let col = 0; col < n; col++) {
    // Partial pivot: largest magnitude in this column at/below the diagonal.
    let pivot = col;
    for (let r = col + 1; r < n; r++) {
      if (Math.abs(augmented[r][col]) > Math.abs(augmented[pivot][col])) {
        pivot = r;
      }
    }
    if (Math.abs(augmented[pivot][col]) < SINGULAR_PIVOT_TOLERANCE) {
      return null;
    }
    if (pivot !== col) {
      const tmp = augmented[pivot];
      augmented[pivot] = augmented[col];
      augmented[col] = tmp;
    }
    const pivotValue = augmented[col][col];
    for (let j = 0; j < 2 * n; j++) {
      augmented[col][j] /= pivotValue;
    }
    for (let r = 0; r < n; r++) {
      if (r === col) {
        continue;
      }
      const factor = augmented[r][col];
      if (factor === 0) {
        continue;
      }
      for (let j = 0; j < 2 * n; j++) {
        augmented[r][j] -= factor * augmented[col][j];
      }
    }
  }

  return augmented.map((row) => row.slice(n));
}

/**
 * N×K rectangular, all-finite sample-matrix contract (N ≥ 2, K ≥ 1).
 *
 * Time complexity: O(N·K). Space complexity: O(1).
 */
function assertSampleMatrix(samples: ReadonlyArray<ReadonlyArray<number>>): void {
  if (!Array.isArray(samples)) {
    throw new TypeError("estimateInverseCovariance: samples must be an array of numeric vectors.");
  }
  const n = samples.length;
  if (n < 2) {
    throw new RangeError(
      `estimateInverseCovariance: need at least 2 sample vectors, received ${n}.`,
    );
  }
  const first = samples[0];
  if (!Array.isArray(first)) {
    throw new TypeError("estimateInverseCovariance: each sample row must be an array.");
  }
  const k = first.length;
  if (k < 1) {
    throw new RangeError(
      `estimateInverseCovariance: sample vectors must have at least 1 dimension (K >= 1), received ${k}.`,
    );
  }
  for (let r = 0; r < n; r++) {
    const row = samples[r];
    if (!Array.isArray(row)) {
      throw new TypeError(`estimateInverseCovariance: sample row ${r} must be an array.`);
    }
    if (row.length !== k) {
      throw new RangeError(
        `estimateInverseCovariance: sample row ${r} has ${row.length} dimensions, expected ${k}.`,
      );
    }
    for (let j = 0; j < k; j++) {
      if (!Number.isFinite(row[j])) {
        throw new TypeError(
          `estimateInverseCovariance: non-finite sample value at row ${r}, column ${j}.`,
        );
      }
    }
  }
}

/**
 * Non-null `invCov` must be a finite K×K square matrix.
 *
 * Time complexity: O(K²). Space complexity: O(1).
 */
function assertInverseCovariance(invCov: ReadonlyArray<ReadonlyArray<number>>, k: number): void {
  if (!Array.isArray(invCov)) {
    throw new TypeError(
      "mahalanobisDistance: inverse covariance must be an array of numeric rows.",
    );
  }
  if (invCov.length !== k) {
    throw new RangeError(
      `mahalanobisDistance: inverse covariance must be a square K x K matrix (expected ${k} x ${k}, received ${invCov.length} rows).`,
    );
  }
  for (let i = 0; i < k; i++) {
    const row = invCov[i];
    if (!Array.isArray(row) || row.length !== k) {
      throw new RangeError(
        `mahalanobisDistance: inverse covariance must be a square K x K matrix (row ${i} has ${
          Array.isArray(row) ? `${row.length} columns` : "no row"
        }, expected ${k}).`,
      );
    }
    for (let j = 0; j < k; j++) {
      if (!Number.isFinite(row[j])) {
        throw new TypeError(
          `mahalanobisDistance: inverse covariance has non-finite entry at [${i}][${j}].`,
        );
      }
    }
  }
}

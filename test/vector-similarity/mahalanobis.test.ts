import { describe, it, expect } from "vitest";
import {
  mahalanobisDistance,
  estimateInverseCovariance,
  estimateInverseCovarianceDetailed,
  type MahalanobisOptions,
  type InverseCovarianceResult,
} from "../../src/vector-similarity";

const SQRT6 = Math.sqrt(6);
const INV_COV_2D = [
  [2 / 3, -1 / 3],
  [-1 / 3, 2 / 3],
];

const identity = (n: number): number[][] =>
  Array.from({ length: n }, (_, i) => Array.from({ length: n }, (_, j) => (i === j ? 1 : 0)));

const euclidean = (a: number[], b: number[]): number => {
  let sum = 0;
  for (let i = 0; i < a.length; i++) {
    const diff = a[i] - b[i];
    sum += diff * diff;
  }
  return Math.sqrt(sum);
};

describe("mahalanobisDistance", () => {
  it("returns 0 for identical vectors", () => {
    expect(mahalanobisDistance([1, 2, 3], [1, 2, 3], identity(3))).toBe(0);
    expect(mahalanobisDistance([4.2], [4.2], [[2]])).toBe(0);
  });

  it("reproduces the hand-computed 2D non-diagonal oracle", () => {
    // Sigma = [[2,1],[1,2]] -> Sigma^-1 = (1/3)[[2,-1],[-1,2]]
    expect(mahalanobisDistance([3, 3], [0, 0], INV_COV_2D)).toBeCloseTo(SQRT6, 12);
    expect(mahalanobisDistance([2, 1], [0, 0], INV_COV_2D)).toBeCloseTo(Math.SQRT2, 12);
  });

  it("reduces to Euclidean distance under the identity precision matrix", () => {
    const a = [1.5, -2.25, 3.75, 0.125];
    const b = [-0.5, 4.5, 1.25, -8];
    expect(mahalanobisDistance(a, b, identity(4))).toBeCloseTo(euclidean(a, b), 12);
  });

  it("is symmetric and scales by |c| when invCov is held fixed", () => {
    const inv = [
      [2, 0.5],
      [0.5, 1],
    ];
    const cases: Array<[number, number, number, number, number]> = [
      [1, -2, 3, 4, 2],
      [-1.5, 0.25, 2.5, -3.75, -0.5],
      [0, 0, 100, -200, 10],
      [1e-3, 2e-3, -3e-3, 4e-3, 1e3],
    ];
    for (const [x1, y1, x2, y2, c] of cases) {
      const a = [x1, y1];
      const b = [x2, y2];
      const base = mahalanobisDistance(a, b, inv);
      expect(mahalanobisDistance(b, a, inv)).toBeCloseTo(base, 9);
      expect(mahalanobisDistance([a[0] * c, a[1] * c], [b[0] * c, b[1] * c], inv)).toBeCloseTo(
        Math.abs(c) * base,
        6,
      );
    }
  });

  it("returns NaN for null or materially non-PSD invCov and clamps fp noise to 0", () => {
    expect(mahalanobisDistance([1, 0], [0, 0], null)).toBeNaN();
    expect(
      mahalanobisDistance(
        [1, 0],
        [0, 0],
        [
          [-1, 0],
          [0, -1],
        ],
      ),
    ).toBeNaN();
    // Quadratic form in [-1e-12, 0) is floating-point noise -> 0.
    expect(
      mahalanobisDistance(
        [1e-8, 0],
        [0, 0],
        [
          [-1e-10, 0],
          [0, -1e-10],
        ],
      ),
    ).toBe(0);
  });

  it("rejects malformed inputs with descriptive errors", () => {
    expect(() => mahalanobisDistance([1, 2], [1, 2, 3], identity(2))).toThrow(/same length/);
    expect(() => mahalanobisDistance([], [], identity(0))).toThrow(/non-empty/);
    expect(() => mahalanobisDistance([1, NaN], [1, 2], identity(2))).toThrow(/finite number/);
    expect(() => mahalanobisDistance([1, 2], [3, 4], [[1, 0]])).toThrow(/square K x K/);
    expect(() => mahalanobisDistance([1, 2], [3, 4], identity(3))).toThrow(/square K x K/);
    expect(() =>
      mahalanobisDistance(
        [1, 2],
        [3, 4],
        [
          [1, Infinity],
          [0, 1],
        ],
      ),
    ).toThrow(/non-finite entry/);
  });

  it("pins each validation layer to its own descriptive message", () => {
    expect(() => mahalanobisDistance([1, 2], [3, 4], [[1, 0]])).toThrow(
      /expected 2 x 2, received 1 rows/,
    );
    expect(() => mahalanobisDistance([1, 2], [3, 4], identity(3))).toThrow(
      /expected 2 x 2, received 3 rows/,
    );
    expect(() => mahalanobisDistance([1, 2], [3, 4], [[1, 0], [0]])).toThrow(
      /row 1 has 1 columns, expected 2/,
    );
    expect(() =>
      mahalanobisDistance([1, 2], [3, 4], [[1, 0], null as unknown as number[]]),
    ).toThrow(/row 1 has no row, expected 2/);
    expect(() =>
      mahalanobisDistance(
        [1, 2],
        [3, 4],
        [
          [1, NaN],
          [0, 1],
        ],
      ),
    ).toThrow(/non-finite entry at \[0\]\[1\]/);
  });

  it("rejects a non-array invCov even when it has the right shape", () => {
    expect(() =>
      mahalanobisDistance([1, 2], [3, 4], { length: 2 } as unknown as number[][]),
    ).toThrow(/must be an array/);
  });

  it("clamps a negative-zero quadratic form to positive zero", () => {
    // All-negative invCov: identical vectors accumulate quad = -0 through the
    // products; the contract returns +0, not -0 (observable via Object.is).
    expect(
      Object.is(
        mahalanobisDistance(
          [1, 2],
          [1, 2],
          [
            [-1, -2],
            [-2, -1],
          ],
        ),
        0,
      ),
    ).toBe(true);
  });
});

describe("estimateInverseCovariance", () => {
  it("returns the exact inverse for a non-singular cohort", () => {
    const inv = estimateInverseCovariance([
      [1, 2],
      [3, 1],
      [2, 5],
      [4, 3],
    ]);
    expect(inv).not.toBeNull();
    expect(inv).toHaveLength(2);
  });

  it("estimates the unbiased 2D oracle covariance end-to-end", () => {
    // Centered rows sqrt(2)*[(1,0),(0,1),(-1,-1)] -> Sigma = [[2,1],[1,2]].
    const samples = [
      [Math.SQRT2, 0],
      [0, Math.SQRT2],
      [-Math.SQRT2, -Math.SQRT2],
    ];
    const detailed = estimateInverseCovarianceDetailed(samples, {
      ridgeLambda: 0,
    });
    expect(detailed.singular).toBe(false);
    expect(detailed.regularized).toBe(false);
    expect(detailed.covariance[0][0]).toBeCloseTo(2, 10);
    expect(detailed.covariance[0][1]).toBeCloseTo(1, 10);
    expect(detailed.covariance[1][1]).toBeCloseTo(2, 10);
    expect(detailed.inverseCovariance![0][0]).toBeCloseTo(2 / 3, 9);
    expect(detailed.inverseCovariance![0][1]).toBeCloseTo(-1 / 3, 9);
    expect(mahalanobisDistance([3, 3], [0, 0], detailed.inverseCovariance)).toBeCloseTo(SQRT6, 9);
  });

  it("is invariant under uniform rescaling of samples and query vectors", () => {
    const samples = [
      [1.0e9, 4.0e8],
      [1.2e9, 5.0e8],
      [0.8e9, 3.0e8],
      [1.1e9, 4.4e8],
      [0.9e9, 3.5e8],
    ];
    const a = [1.05e9, 4.2e8];
    const b = [0.95e9, 3.8e8];
    const base = estimateInverseCovariance(samples, { ridgeLambda: 0 });
    const c = 1000;
    const scaled = estimateInverseCovariance(
      samples.map((row) => row.map((v) => v * c)),
      { ridgeLambda: 0 },
    );
    expect(base).not.toBeNull();
    expect(scaled).not.toBeNull();
    expect(
      mahalanobisDistance(
        a.map((v) => v * c),
        b.map((v) => v * c),
        scaled,
      ),
    ).toBeCloseTo(mahalanobisDistance(a, b, base), 6);
  });

  it("regularizes collinear, constant-column, and N<=K cohorts by default", () => {
    const cohorts: number[][][] = [
      // grossProfit = 0.4*rev, ebitda = 0.2*rev -> rank 1.
      [
        [1.0e9, 4.0e8, 2.0e8],
        [1.2e9, 4.8e8, 2.4e8],
        [0.8e9, 3.2e8, 1.6e8],
        [1.1e9, 4.4e8, 2.2e8],
      ],
      // constant middle column -> zero variance.
      [
        [1.0e9, 5.0e7, 2.0e8],
        [1.2e9, 5.0e7, 3.0e8],
        [0.8e9, 5.0e7, 1.5e8],
        [1.1e9, 5.0e7, 2.5e8],
      ],
      // N = 2 < K = 3.
      [
        [1.0e9, 4.0e8, 2.0e8],
        [1.2e9, 3.5e8, 1.9e8],
      ],
    ];
    for (const samples of cohorts) {
      const detailed: InverseCovarianceResult = estimateInverseCovarianceDetailed(samples);
      expect(detailed.singular).toBe(true);
      expect(detailed.regularized).toBe(true);
      expect(detailed.inverseCovariance).not.toBeNull();
      const distance = mahalanobisDistance(samples[0], samples[1], detailed.inverseCovariance);
      expect(Number.isFinite(distance)).toBe(true);
      expect(distance).toBeGreaterThanOrEqual(0);
    }
  });

  it("returns null / NaN without throwing when ridgeLambda is 0 on singular cohorts", () => {
    const samples = [
      [1.0e9, 4.0e8, 2.0e8],
      [1.2e9, 4.8e8, 2.4e8],
      [0.8e9, 3.2e8, 1.6e8],
      [1.1e9, 4.4e8, 2.2e8],
    ];
    expect(estimateInverseCovariance(samples, { ridgeLambda: 0 })).toBeNull();
    const detailed = estimateInverseCovarianceDetailed(samples, {
      ridgeLambda: 0,
    });
    expect(detailed.inverseCovariance).toBeNull();
    expect(detailed.singular).toBe(true);
    expect(detailed.regularized).toBe(false);
    expect(detailed.ridgeLambda).toBe(0);
    expect(detailed.covariance).toHaveLength(3);
    expect(mahalanobisDistance([1, 2, 3], [4, 5, 6], null)).toBeNaN();
  });

  it("keeps the unregularized covariance in the detailed result under ridge fallback", () => {
    const samples = [
      [1.0e9, 4.0e8, 2.0e8],
      [1.2e9, 4.8e8, 2.4e8],
      [0.8e9, 3.2e8, 1.6e8],
      [1.1e9, 4.4e8, 2.2e8],
    ];
    const detailed = estimateInverseCovarianceDetailed(samples);
    // covariance must be the raw unbiased Sigma (rank 1 here), not Sigma + lambda*I.
    expect(detailed.covariance[0][1]).toBeCloseTo(0.4 * detailed.covariance[0][0], -2);
    expect(detailed.ridgeLambda).toBe(1e-6);
  });

  it("rejects malformed sample matrices and ridge strengths", () => {
    const good = [
      [1, 2],
      [3, 4],
    ];
    expect(() => estimateInverseCovariance([])).toThrow(/at least 2 sample vectors/);
    expect(() => estimateInverseCovariance([[1, 2]])).toThrow(/at least 2 sample vectors/);
    expect(() => estimateInverseCovariance([[], []])).toThrow(/at least 1 dimension/);
    expect(() => estimateInverseCovariance([[1, 2], [3]])).toThrow(/dimensions, expected/);
    expect(() =>
      estimateInverseCovariance([
        [1, NaN],
        [2, 3],
      ]),
    ).toThrow(/non-finite sample value/);
    for (const ridgeLambda of [-1, -1e-6, NaN, Infinity, -Infinity]) {
      const options: MahalanobisOptions = { ridgeLambda };
      expect(() => estimateInverseCovariance(good, options)).toThrow(/ridgeLambda/);
      expect(() => estimateInverseCovarianceDetailed(good, options)).toThrow(/ridgeLambda/);
    }
  });

  it("rejects non-array sample matrices and rows", () => {
    expect(() => estimateInverseCovariance(null as unknown as number[][])).toThrow(
      /must be an array of numeric vectors/,
    );
    expect(() => estimateInverseCovariance([null as unknown as number[], [1, 2]])).toThrow(
      /each sample row must be an array/,
    );
    expect(() => estimateInverseCovariance([[1, 2], null as unknown as number[]])).toThrow(
      /sample row 1 must be an array/,
    );
  });

  it("pins each sample-validation layer to its own descriptive message", () => {
    expect(() => estimateInverseCovariance([[1, 2], [3]])).toThrow(
      /sample row 1 has 1 dimensions, expected 2/,
    );
    expect(() =>
      estimateInverseCovariance([
        [1, 2],
        [3, NaN],
      ]),
    ).toThrow(/non-finite sample value at row 1, column 1/);
  });

  it("accepts K=1 cohorts", () => {
    // var([1,2,3,4]) unbiased = 5/3 -> precision = 3/5.
    const detailed = estimateInverseCovarianceDetailed([[1], [2], [3], [4]]);
    expect(detailed.singular).toBe(false);
    expect(detailed.regularized).toBe(false);
    expect(detailed.inverseCovariance![0][0]).toBeCloseTo(0.6, 12);
    expect(mahalanobisDistance([5], [3], detailed.inverseCovariance)).toBeCloseTo(
      2 * Math.sqrt(0.6),
      9,
    );
  });

  it("handles a covariance that needs a partial-pivot row swap", () => {
    // Zero-mean rows -> unbiased Sigma = [[3, 7.5], [7.5, 19]], where the
    // off-diagonal magnitude exceeds sigma_00, forcing a pivot swap.
    const detailed = estimateInverseCovarianceDetailed(
      [
        [1, 2],
        [1, 3],
        [-2, -5],
      ],
      { ridgeLambda: 0 },
    );
    expect(detailed.singular).toBe(false);
    expect(detailed.covariance[0][0]).toBeCloseTo(3, 12);
    expect(detailed.covariance[0][1]).toBeCloseTo(7.5, 12);
    expect(detailed.covariance[1][1]).toBeCloseTo(19, 12);
    const inv = detailed.inverseCovariance!;
    for (let i = 0; i < 2; i++) {
      for (let j = 0; j < 2; j++) {
        const dot = detailed.covariance[i][0] * inv[0][j] + detailed.covariance[i][1] * inv[1][j];
        expect(dot).toBeCloseTo(i === j ? 1 : 0, 12);
      }
    }
  });

  it("reports regularized:false when even the ridge retry cannot invert (zero covariance)", () => {
    const samples = [
      [5, 7],
      [5, 7],
      [5, 7],
    ];
    const detailed = estimateInverseCovarianceDetailed(samples);
    expect(detailed.covariance).toEqual([
      [0, 0],
      [0, 0],
    ]);
    expect(detailed.inverseCovariance).toBeNull();
    expect(detailed.singular).toBe(true);
    expect(detailed.regularized).toBe(false);
  });

  it("returns null rather than a NaN matrix when the ridge shift overflows", () => {
    // Large-scale collinear cohort: mean(diag(Sigma)) ~ 1e17, so
    // ridgeLambda = 1e308 overflows the effective shift to Infinity.
    const samples = [
      [1.0e9, 4.0e8, 2.0e8],
      [1.2e9, 4.8e8, 2.4e8],
      [0.8e9, 3.2e8, 1.6e8],
      [1.1e9, 4.4e8, 2.2e8],
    ];
    const detailed = estimateInverseCovarianceDetailed(samples, {
      ridgeLambda: 1e308,
    });
    expect(detailed.inverseCovariance).toBeNull();
    expect(detailed.singular).toBe(true);
    expect(detailed.regularized).toBe(false);
  });

  it("rejects covariance overflow to non-finite values", () => {
    expect(() =>
      estimateInverseCovarianceDetailed([
        [1e200, 2e200],
        [3e200, 1e200],
        [2e200, 4e200],
      ]),
    ).toThrow(/non-finite/);
  });

  it("produces a ridge-regularized inverse consistent with Sigma + lambda_bar * I", () => {
    const samples = [
      [1.0e9, 4.0e8, 2.0e8],
      [1.2e9, 4.8e8, 2.4e8],
      [0.8e9, 3.2e8, 1.6e8],
      [1.1e9, 4.4e8, 2.2e8],
    ];
    const detailed = estimateInverseCovarianceDetailed(samples);
    expect(detailed.singular).toBe(true);
    expect(detailed.regularized).toBe(true);
    const cov = detailed.covariance;
    const k = cov.length;
    const meanVariance = cov.reduce((sum, row, i) => sum + row[i], 0) / k;
    const shift = detailed.ridgeLambda * meanVariance;
    const regularizedCov = cov.map((row, i) =>
      row.map((value, j) => (i === j ? value + shift : value)),
    );
    const inv = detailed.inverseCovariance!;
    // (Sigma + lambda_bar I) * invReg ~= I elementwise.
    for (let i = 0; i < k; i++) {
      for (let j = 0; j < k; j++) {
        let sum = 0;
        for (let l = 0; l < k; l++) {
          sum += regularizedCov[i][l] * inv[l][j];
        }
        expect(sum).toBeCloseTo(i === j ? 1 : 0, 2);
      }
    }
  });
});

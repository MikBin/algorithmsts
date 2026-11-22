/**
 * Shared metric metadata for the vector-similarity analysis dashboard and
 * benchmark generator.
 *
 * This module is intentionally not re-exported from the public package entry
 * point: it describes how the analysis tooling should interpret each public
 * metric, not how library consumers should call it.
 */

export type MetricKind = "similarity" | "distance" | "divergence" | "correlation" | "dependence";

export interface MetricMetadata {
  /** Metric family, used to explain direction and display grouping. */
  kind: MetricKind;
  /** True when larger values mean "more alike"; false for distances/divergences. */
  higherIsBetter: boolean;
}

/**
 * Public exports that are not pairwise vector metrics and therefore are not
 * benchmarked or shown in the interactive comparison tables:
 * - distance-to-measure needs a sample set, not a second vector
 * - distance-to-similarity is a scalar utility
 * - dot product is an unnormalised utility
 * - inverse-covariance estimators are cohort-level precomputation helpers
 */
export const NON_PAIRWISE_FUNCTIONS = [
  "distanceToMeasure",
  "distanceToSimilarity",
  "dotProduct",
  "estimateInverseCovariance",
  "estimateInverseCovarianceDetailed",
] as const;

const NON_PAIRWISE_SET = new Set<string>(NON_PAIRWISE_FUNCTIONS);

/**
 * Returns true when an export is a pairwise `(a, b) => number` metric that
 * should participate in benchmarking and the comparison dashboard.
 *
 * Time complexity: O(1). Space complexity: O(1).
 */
export function isPairwiseMetric(name: string): boolean {
  return !NON_PAIRWISE_SET.has(name);
}

/**
 * Classifies a pairwise metric by family and score direction.
 *
 * Time complexity: O(1). Space complexity: O(1).
 */
export function classifyMetric(name: string): MetricMetadata {
  if (name === "distanceCorrelation") {
    // A dependence measure despite the "distance" prefix: 0 = independent,
    // 1 = fully dependent, so larger is more related.
    return { kind: "dependence", higherIsBetter: true };
  }
  if (name.endsWith("Distance")) {
    return { kind: "distance", higherIsBetter: false };
  }
  if (name.endsWith("Divergence") || name === "crossEntropy") {
    return { kind: "divergence", higherIsBetter: false };
  }
  if (name.includes("Correlation")) {
    return { kind: "correlation", higherIsBetter: true };
  }
  return { kind: "similarity", higherIsBetter: true };
}

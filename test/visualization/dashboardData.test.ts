import { describe, it, expect } from "vitest";
import { analysisResults } from "../../visualization/vector-similarity/similarity-data.js";
import * as VectorSimilarity from "../../src/vector-similarity/index.ts";
import {
  NON_PAIRWISE_FUNCTIONS,
  classifyMetric,
  isPairwiseMetric,
} from "../../src/vector-similarity/metric-metadata.ts";

const PAIRWISE_NAMES = Object.keys(VectorSimilarity)
  .filter(
    (key) =>
      typeof (VectorSimilarity as Record<string, unknown>)[key] === "function" &&
      !NON_PAIRWISE_FUNCTIONS.includes(key as (typeof NON_PAIRWISE_FUNCTIONS)[number]),
  )
  .sort();

const BENCHMARK_NAMES = analysisResults.benchmark
  .map((entry: { name: string }) => entry.name)
  .sort();

const comparisonMaps: Array<[string, Record<string, unknown>]> = [
  ...analysisResults.outliersResiliencyTest.map(
    (test: { testCase: string; similarities: Record<string, unknown> }) =>
      [`outlier: ${test.testCase}`, test.similarities] as [string, Record<string, unknown>],
  ),
  ...analysisResults.stressTests.map(
    (test: { testCase: string; similarities: Record<string, unknown> }) =>
      [`stress: ${test.testCase}`, test.similarities] as [string, Record<string, unknown>],
  ),
  ...Object.entries(
    analysisResults.similarityCompare as Record<string, { similarities: Record<string, unknown> }>,
  ).map(
    ([type, data]) => [`compare: ${type}`, data.similarities] as [string, Record<string, unknown>],
  ),
];

const DEMO_COMPARISONS = analysisResults.comparisonDemo.comparisons as Record<
  string,
  Record<string, unknown>
>;

const DEMO_PAIRS: Array<[string, unknown]> = Object.entries(DEMO_COMPARISONS).flatMap(
  ([name, pairs]) =>
    Object.entries(pairs).map(([pair, value]) => [`${name} / ${pair}`, value] as [string, unknown]),
);

describe("vector similarity dashboard data", () => {
  it("benchmarks every pairwise metric exactly once", () => {
    expect(BENCHMARK_NAMES).toEqual(PAIRWISE_NAMES);
    expect(new Set(BENCHMARK_NAMES).size).toBe(BENCHMARK_NAMES.length);
    expect(BENCHMARK_NAMES).toContain("mahalanobisDistance");
  });

  it("reports finite benchmark timings", () => {
    for (const entry of analysisResults.benchmark as Array<{
      name: string;
      avgTime: number;
      iterations: number;
    }>) {
      expect(Number.isFinite(entry.avgTime), entry.name).toBe(true);
      expect(entry.avgTime, entry.name).toBeGreaterThan(0);
      expect(entry.iterations, entry.name).toBe(20);
    }
  });

  it("includes every benchmarked metric in every comparison table", () => {
    for (const [label, values] of comparisonMaps) {
      expect(Object.keys(values).sort(), label).toEqual(BENCHMARK_NAMES);
    }
    expect(Object.keys(DEMO_COMPARISONS).sort()).toEqual(BENCHMARK_NAMES);
    for (const [name, pairs] of Object.entries(DEMO_COMPARISONS)) {
      expect(Object.keys(pairs).sort(), name).toEqual(["A_vs_B", "A_vs_C", "A_vs_D", "A_vs_E"]);
    }
  });

  it("stores numbers or explicit non-finite markers, never errors", () => {
    for (const [label, values] of comparisonMaps) {
      for (const [name, value] of Object.entries(values)) {
        if (typeof value === "string") {
          expect(value, `${label} / ${name}`).toBe("N/A (Infinite)");
        } else {
          expect(typeof value, `${label} / ${name}`).toBe("number");
        }
      }
    }
    for (const [label, value] of DEMO_PAIRS) {
      if (typeof value === "string") {
        expect(value, label).toBe("N/A (Infinite)");
      } else {
        expect(typeof value, label).toBe("number");
      }
    }
  });

  it("publishes metadata for every benchmarked metric", () => {
    const metadata = analysisResults.metricMetadata as Record<
      string,
      { kind: string; higherIsBetter: boolean }
    >;
    expect(Object.keys(metadata).sort()).toEqual(BENCHMARK_NAMES);
    const kinds = new Set(["similarity", "distance", "divergence", "correlation", "dependence"]);
    for (const name of BENCHMARK_NAMES) {
      expect(kinds.has(metadata[name].kind), name).toBe(true);
      expect(typeof metadata[name].higherIsBetter, name).toBe("boolean");
    }
  });

  it("scores all thirteen nonlinear metrics for every generated case", () => {
    const detailedResults = analysisResults.nonLinearAnalysis.detailedResults as Array<{
      metrics: Record<string, unknown>;
    }>;
    const metricNames = Array.from(
      new Set(detailedResults.flatMap((item) => Object.keys(item.metrics))),
    ).sort();
    expect(metricNames).toHaveLength(13);
    expect(metricNames).toContain("vectorSimilarityItakuraSaito");
    for (const item of detailedResults) {
      expect(Object.keys(item.metrics).sort()).toEqual(metricNames);
    }
  });

  it("classifies metric direction and excludes non-pairwise utilities", () => {
    expect(isPairwiseMetric("mahalanobisDistance")).toBe(true);
    for (const name of NON_PAIRWISE_FUNCTIONS) {
      expect(isPairwiseMetric(name), name).toBe(false);
    }

    expect(classifyMetric("euclideanDistance")).toEqual({
      kind: "distance",
      higherIsBetter: false,
    });
    expect(classifyMetric("kullbackLeiblerDivergence")).toEqual({
      kind: "divergence",
      higherIsBetter: false,
    });
    expect(classifyMetric("crossEntropy")).toEqual({
      kind: "divergence",
      higherIsBetter: false,
    });
    expect(classifyMetric("pearsonCorrelation")).toEqual({
      kind: "correlation",
      higherIsBetter: true,
    });
    expect(classifyMetric("vectorSimilarityCorrelationNoStd")).toEqual({
      kind: "correlation",
      higherIsBetter: true,
    });
    expect(classifyMetric("distanceCorrelation")).toEqual({
      kind: "dependence",
      higherIsBetter: true,
    });
    expect(classifyMetric("cosineSimilarity")).toEqual({
      kind: "similarity",
      higherIsBetter: true,
    });
  });
});

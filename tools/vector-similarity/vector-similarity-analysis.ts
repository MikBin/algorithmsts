/* eslint-env node */
import * as fs from "fs";
import * as path from "path";
import { fileURLToPath } from "url";

import * as vectorSimilarity from "../../src/vector-similarity/index";
import {
  VectorGenerationService,
  GenerationParams,
  GeneratorType,
  NoiseType,
} from "./vectorGenerationService";
import { classifyMetric, isPairwiseMetric } from "../../src/vector-similarity/metric-metadata";

/**
 * Dimension-matched SPD precision matrices for the Mahalanobis benchmark.
 * A dominant diagonal (1.0–1.9) plus a small symmetric band keeps every
 * matrix strictly diagonally dominant, hence positive definite. Matrices are
 * built once per vector length and reused across all analysis sections.
 */
const precisionCache = new Map<number, number[][]>();
const getPrecisionMatrix = (dimension: number): number[][] => {
  const cached = precisionCache.get(dimension);
  if (cached) {
    return cached;
  }
  const matrix = Array.from({ length: dimension }, (_, i) =>
    Array.from({ length: dimension }, (_, j) => {
      if (i === j) {
        return 1 + (i % 10) / 10;
      }
      const distance = Math.abs(i - j);
      return distance <= 2 ? 0.01 / distance : 0;
    }),
  );
  precisionCache.set(dimension, matrix);
  return matrix;
};

const similarityFunctions: Record<string, (a: number[], b: number[]) => number> = {};
for (const [name, value] of Object.entries(vectorSimilarity)) {
  if (typeof value !== "function" || !isPairwiseMetric(name)) {
    continue;
  }
  if (name === "mahalanobisDistance") {
    similarityFunctions[name] = (a: number[], b: number[]) =>
      (value as typeof vectorSimilarity.mahalanobisDistance)(a, b, getPrecisionMatrix(a.length));
  } else if (name === "gowerDistance" || name === "gowerSimilarity") {
    similarityFunctions[name] = (a: number[], b: number[]) =>
      (value as (a: number[], b: number[], ranges: number[]) => number)(
        a,
        b,
        new Array(a.length).fill(1),
      );
  } else {
    similarityFunctions[name] = value as (a: number[], b: number[]) => number;
  }
}

const metricMetadata = Object.fromEntries(
  Object.keys(similarityFunctions).map((name) => [name, classifyMetric(name)]),
);

/** A similarity score or a human-readable marker ('N/A (Invalid Input)' / 'Error: ...'). */
type SimilarityOutcome = number | string;

/** Rounds finite scores to four decimals; non-finite results become a marker. */
const roundScore = (value: number): SimilarityOutcome =>
  Number.isFinite(value) ? parseFloat(value.toFixed(4)) : "N/A (Infinite)";

/** Per-metric score and wall-clock timing produced by the non-linear analysis. */
interface MetricOutcome {
  score: SimilarityOutcome;
  timeMs: number;
}

/** Analysis case record: generation params plus label and metric outcomes. */
interface AnalysisCase extends GenerationParams {
  label: string;
  metrics: Record<string, MetricOutcome>;
}

const runOutliersResiliencyTest = () => {
  const results = [];
  const vecA = [1, 34000, -0.0001];
  const vecB = [1.1, 37800, -0.00015];
  const testCase1 = {
    testCase: "Short Vectors with a Single Outlier",
    vecA,
    vecB,
    similarities: {} as Record<string, SimilarityOutcome>,
  };
  for (const name in similarityFunctions) {
    try {
      testCase1.similarities[name] = roundScore(similarityFunctions[name](vecA, vecB));
    } catch (e) {
      const msg = (e as Error).message;
      testCase1.similarities[name] = msg.includes("must be non-negative")
        ? "N/A (Invalid Input)"
        : `Error: ${msg}`;
    }
  }
  results.push(testCase1);
  const vecC = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10];
  const vecD = [1.1, 2.2, 3.3, 4.4, 50000, 6.6, 7.7, -20000, 9.9, 10.1];
  const testCase2 = {
    testCase: "Longer Vectors with Multiple Outliers",
    vecC,
    vecD,
    similarities: {} as Record<string, SimilarityOutcome>,
  };
  for (const name in similarityFunctions) {
    try {
      testCase2.similarities[name] = roundScore(similarityFunctions[name](vecC, vecD));
    } catch (e) {
      const msg = (e as Error).message;
      testCase2.similarities[name] = msg.includes("must be non-negative")
        ? "N/A (Invalid Input)"
        : `Error: ${msg}`;
    }
  }
  results.push(testCase2);
  return results;
};

const runBenchmark = () => {
  // Mulberry32: small deterministic PRNG so benchmark inputs are reproducible
  // across runs (timing still varies with the host/JIT).
  const createSeededRandom = (seed: number): (() => number) => {
    let state = seed >>> 0;
    return () => {
      state = (state + 0x6d2b79f5) >>> 0;
      let value = state;
      value = Math.imul(value ^ (value >>> 15), value | 1);
      value ^= value + Math.imul(value ^ (value >>> 7), value | 61);
      return ((value ^ (value >>> 14)) >>> 0) / 4294967296;
    };
  };

  const generateRandomVector = (n: number, random: () => number): number[] => {
    const vector: number[] = [];
    for (let i = 0; i < n; i++) {
      vector.push(random());
    }
    return vector;
  };

  const runSingleBenchmark = (
    name: string,
    func: (a: number[], b: number[]) => number,
    vecA: number[],
    vecB: number[],
    iterations: number,
  ): { name: string; avgTime: number; iterations: number } => {
    // Warm up the JIT and any lazily built metric state outside the timed loop.
    func(vecA, vecB);

    const timings: number[] = [];
    for (let i = 0; i < iterations; i++) {
      const startTime = process.hrtime();
      func(vecA, vecB);
      const endTime = process.hrtime(startTime);
      timings.push(endTime[0] * 1e9 + endTime[1]);
    }
    const avgTime = timings.reduce((a, b) => a + b, 0) / iterations;

    return {
      name: name,
      avgTime: avgTime / 1e6,
      iterations: iterations,
    };
  };

  const vectorSize = 1000;
  const iterations = 20;
  const random = createSeededRandom(0x9e3779b9);
  const vecA = generateRandomVector(vectorSize, random);
  const vecB = generateRandomVector(vectorSize, random);

  const results = [];
  for (const name in similarityFunctions) {
    try {
      results.push(runSingleBenchmark(name, similarityFunctions[name], vecA, vecB, iterations));
    } catch (e) {
      console.log(`Error benchmarking ${name}: ${(e as Error).message}`);
    }
  }
  return results;
};

const runSimilarityCompare = () => {
  const vecA = [1, 1, 0, 1];
  const vecB = [1, 0, 1, 1];
  const vecC = [0.5, 0.8, 0.2, 0.9];
  const vecD = [0.6, 0.7, 0.1, 1.0];

  const results = {
    binary: {
      vecA,
      vecB,
      similarities: {} as Record<string, SimilarityOutcome>,
    },
    continuous: {
      vecC,
      vecD,
      similarities: {} as Record<string, SimilarityOutcome>,
    },
  };

  for (const name in similarityFunctions) {
    try {
      results.binary.similarities[name] = roundScore(similarityFunctions[name](vecA, vecB));
    } catch (e) {
      const msg = (e as Error).message;
      results.binary.similarities[name] = msg.includes("must be non-negative")
        ? "N/A (Invalid Input)"
        : `Error: ${msg}`;
    }
  }

  for (const name in similarityFunctions) {
    try {
      results.continuous.similarities[name] = roundScore(similarityFunctions[name](vecC, vecD));
    } catch (e) {
      const msg = (e as Error).message;
      results.continuous.similarities[name] = msg.includes("must be non-negative")
        ? "N/A (Invalid Input)"
        : `Error: ${msg}`;
    }
  }

  return results;
};

const runComparisonDemo = () => {
  const vecA = [1, 2, 3, 4, 5];
  const vecB = [1.1, 2.2, 3.3, 4.4, 5.5];
  const vecC = [1, 2, 100, 4, 5];
  const vecD = [5, 4, 3, 2, 1];
  const vecE = [1, 2, 3, 4, 5];

  const vectors: Record<string, number[]> = {
    A: vecA,
    B: vecB,
    C: vecC,
    D: vecD,
    E: vecE,
  };

  const results = {
    vectors,
    comparisons: {} as Record<string, Record<string, number | string>>,
  };

  for (const name in similarityFunctions) {
    results.comparisons[name] = {};
    for (const vecName in vectors) {
      if (vecName !== "A") {
        try {
          const result = similarityFunctions[name](vecA, vectors[vecName]);
          results.comparisons[name][`A_vs_${vecName}`] = roundScore(result);
        } catch (e) {
          const msg = (e as Error).message;
          results.comparisons[name][`A_vs_${vecName}`] = msg.includes("must be non-negative")
            ? "N/A (Invalid Input)"
            : `Error: ${msg}`;
        }
      }
    }
  }
  return results;
};

const addNoise = (vector: number[], noiseLevel: number): number[] => {
  return vector.map((x) => x + (Math.random() - 0.5) * noiseLevel);
};

const runNoiseResilienceLevelsTest = () => {
  const baseVector = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10];
  const noiseLevels = [0.1, 0.5, 1.0, 2.0, 5.0];

  const results = {
    baseVector,
    noiseLevels: {} as Record<string, Record<string, number[] | SimilarityOutcome>>,
  };

  noiseLevels.forEach((noiseLevel) => {
    const noisyVector = addNoise(baseVector, noiseLevel);
    const similarities: Record<string, number[] | SimilarityOutcome> = {
      noisyVector: noisyVector.map((x) => parseFloat(x.toFixed(4))),
    };

    for (const name in similarityFunctions) {
      try {
        similarities[name] = roundScore(similarityFunctions[name](baseVector, noisyVector));
      } catch (e) {
        const msg = (e as Error).message;
        similarities[name] = msg.includes("must be non-negative")
          ? "N/A (Invalid Input)"
          : `Error: ${msg}`;
      }
    }
    results.noiseLevels[noiseLevel] = similarities;
  });

  return results;
};

const runStressTests = () => {
  const results = [];

  // Test case 1: Noise Resilience
  const baseVec = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10];
  const noisyVec = baseVec.map((x) => x + (Math.random() - 0.5) * 0.1);
  const noiseTest = {
    testCase: "Noise Resilience",
    baseVec,
    noisyVec,
    similarities: {} as Record<string, SimilarityOutcome>,
  };
  for (const name in similarityFunctions) {
    try {
      noiseTest.similarities[name] = roundScore(similarityFunctions[name](baseVec, noisyVec));
    } catch (e) {
      const msg = (e as Error).message;
      noiseTest.similarities[name] = msg.includes("must be non-negative")
        ? "N/A (Invalid Input)"
        : `Error: ${msg}`;
    }
  }
  results.push(noiseTest);

  // Test case 2: Scale Invariance
  const scaleVec = baseVec.map((x) => x * 100);
  const scaleTest = {
    testCase: "Scale Invariance",
    baseVec,
    scaleVec,
    similarities: {} as Record<string, SimilarityOutcome>,
  };
  for (const name in similarityFunctions) {
    try {
      scaleTest.similarities[name] = roundScore(similarityFunctions[name](baseVec, scaleVec));
    } catch (e) {
      const msg = (e as Error).message;
      scaleTest.similarities[name] = msg.includes("must be non-negative")
        ? "N/A (Invalid Input)"
        : `Error: ${msg}`;
    }
  }
  results.push(scaleTest);

  // Test case 3: Sparse Vectors
  const sparseVecA = [1, 0, 0, 0, 5, 0, 0, 8, 0, 10];
  const sparseVecB = [0, 0, 3, 0, 5, 0, 7, 0, 9, 0];
  const sparseTest = {
    testCase: "Sparse Vectors",
    sparseVecA,
    sparseVecB,
    similarities: {} as Record<string, SimilarityOutcome>,
  };
  for (const name in similarityFunctions) {
    try {
      sparseTest.similarities[name] = roundScore(similarityFunctions[name](sparseVecA, sparseVecB));
    } catch (e) {
      const msg = (e as Error).message;
      sparseTest.similarities[name] = msg.includes("must be non-negative")
        ? "N/A (Invalid Input)"
        : `Error: ${msg}`;
    }
  }
  results.push(sparseTest);

  // Test case 4: High Dynamic Range
  const highRangeVecA = [1e-9, 1e-6, 1e-3, 1, 1e3, 1e6, 1e9];
  const highRangeVecB = [1.1e-9, 1.1e-6, 1.1e-3, 1.1, 1.1e3, 1.1e6, 1.1e9];
  const highRangeTest = {
    testCase: "High Dynamic Range",
    highRangeVecA,
    highRangeVecB,
    similarities: {} as Record<string, SimilarityOutcome>,
  };
  for (const name in similarityFunctions) {
    try {
      highRangeTest.similarities[name] = roundScore(
        similarityFunctions[name](highRangeVecA, highRangeVecB),
      );
    } catch (e) {
      const msg = (e as Error).message;
      highRangeTest.similarities[name] = msg.includes("must be non-negative")
        ? "N/A (Invalid Input)"
        : `Error: ${msg}`;
    }
  }
  results.push(highRangeTest);

  return results;
};

const runNonLinearAnalysis = () => {
  const service = new VectorGenerationService();
  const results: AnalysisCase[] = [];

  // 1. Functional & Geometric Diversity (Standard Noise)
  // Reduced set of types to run by default, but includes new ones
  const standardTypes: GeneratorType[] = [
    "quadratic",
    "cubic",
    "exponential",
    "logarithmic",
    "sqrt",
    "sin",
    "cos",
    "tan",
    "csc",
    "sec",
    "cot",
    "asin",
    "acos",
    "atan",
    "sinh",
    "cosh",
    "tanh",
    "circle",
    "ellipse",
    "spiral_archimedean",
    "spiral_logarithmic",
    "lemniscate",
    "rose",
    "cardioid",
    "lissajous",
    "sphere",
    "toroid",
    "helix",
  ];

  const sizes = [100, 50, 10]; // Restrict to requested sizes
  const standardNoiseLevels = [0.1, 0.5]; // Restrict to requested noise levels

  const targetMetrics = [
    "normalizedCosineSimilarity",
    "pearsonCorrelationSimilarity",
    "euclideanSimilarity",
    "polynomialKernelSimilarity",
    "rbfKernelSimilarity",
    "vectorSimilarityMeanStdPowerArithmeticMean",
    "vectorSimilarityMeanStdPowerArithmeticMeanNoStd",
    "vectorSimilarityCorrelation",
    "vectorSimilarityCorrelationNoStd",
    "madPenalizedRelativeAgreementSimilarity",
    "maxRelativeAgreementMedianMadPowerSimilarity",
    "maxRelativeAgreementMedianMadPowerSimilarityNoMad",
    "vectorSimilarityItakuraSaito",
  ];

  const runAnalysisCase = (service: VectorGenerationService, params: GenerationParams) => {
    const { vecA, vecB, label } = service.generateVectorPair(params);
    const caseResult: AnalysisCase = {
      ...params,
      label,
      metrics: {},
    };

    targetMetrics.forEach((metricName) => {
      if (similarityFunctions[metricName]) {
        try {
          const start = process.hrtime();
          const score = similarityFunctions[metricName](vecA, vecB);
          const end = process.hrtime(start);
          const timeMs = (end[0] * 1e9 + end[1]) / 1e6;

          caseResult.metrics[metricName] = {
            score: roundScore(score),
            timeMs: parseFloat(timeMs.toFixed(4)),
          };
        } catch (e) {
          const msg = (e as Error).message;
          caseResult.metrics[metricName] = {
            score: msg.includes("must be non-negative") ? "N/A (Invalid Input)" : `Error: ${msg}`,
            timeMs: 0,
          };
        }
      }
    });
    return caseResult;
  };

  // 1. Standard Coverage
  standardTypes.forEach((type) => {
    sizes.forEach((size) => {
      standardNoiseLevels.forEach((level) => {
        const params: GenerationParams = {
          type,
          size,
          noiseSettings: { type: "gaussian", level: level },
        };
        results.push(runAnalysisCase(service, params));
      });
    });
  });

  // 2. Noise Robustness (Varying Noise Types on a subset)
  const robustnessTypes: GeneratorType[] = ["sin", "circle", "sphere"];
  const noiseTypes: NoiseType[] = ["gaussian", "uniform", "impulsive"];
  const noiseLevels = [0.1, 0.5];

  robustnessTypes.forEach((type) => {
    noiseTypes.forEach((nType) => {
      noiseLevels.forEach((level) => {
        const params: GenerationParams = {
          type,
          size: 200,
          noiseSettings: { type: nType, level: level, probability: 0.1 },
        };
        results.push(runAnalysisCase(service, params));
      });
    });
  });

  // 3. Anomaly Resilience
  const anomalies: ("peak" | "discontinuity" | "high_freq_oscillation")[] = [
    "peak",
    "discontinuity",
    "high_freq_oscillation",
  ];

  robustnessTypes.forEach((type) => {
    anomalies.forEach((anomaly) => {
      const params: GenerationParams = {
        type,
        size: 200,
        noiseSettings: { type: "gaussian", level: 0.05 }, // Low base noise
        anomalySettings: { type: anomaly, intensity: 5, probability: 0.02 },
      };
      results.push(runAnalysisCase(service, params));
    });
  });

  // Generate insights
  const insights = generateInsights(results);

  return {
    detailedResults: results,
    insights,
  };
};

const generateInsights = (results: AnalysisCase[]) => {
  const insights: string[] = [];

  // 1. Find Best Metric for Non-Linear Geometry (Circle/Helix)
  // Filter for 'circle' with standard gaussian noise
  const circleTests = results.filter(
    (r) => r.type === "circle" && r.noiseSettings?.type === "gaussian" && !r.anomalySettings,
  );
  if (circleTests.length > 0) {
    // Grab one case
    const c = circleTests[0].metrics;
    // Compare Cosine vs Kernel
    const cos = c.normalizedCosineSimilarity?.score;
    const poly = c.polynomialKernelSimilarity?.score;
    if (typeof cos === "number" && typeof poly === "number") {
      if (poly > cos) {
        insights.push(
          `Polynomial Kernel Similarity (${poly}) outperformed Cosine Similarity (${cos}) on circular geometry.`,
        );
      }
    }
  }

  // 2. Robustness to Impulsive Noise
  const impulsiveTests = results.filter(
    (r) => r.noiseSettings?.type === "impulsive" && r.noiseSettings?.level === 1.0,
  );
  if (impulsiveTests.length > 0) {
    let bestMetric = "";
    let bestScore = -Infinity;
    const sums: Record<string, number> = {};
    const counts: Record<string, number> = {};

    impulsiveTests.forEach((test) => {
      for (const [m, data] of Object.entries(test.metrics)) {
        const score = data.score;
        if (typeof score === "number") {
          sums[m] = (sums[m] || 0) + score;
          counts[m] = (counts[m] || 0) + 1;
        }
      }
    });

    for (const m in sums) {
      const avg = sums[m] / counts[m];
      if (avg > bestScore && avg <= 1.0) {
        bestScore = avg;
        bestMetric = m;
      }
    }
    insights.push(
      `Metric '${bestMetric}' showed highest resilience to impulsive noise (Avg Score: ${bestScore.toFixed(4)}).`,
    );
  }

  return insights;
};

const main = () => {
  const nonLinearResults = runNonLinearAnalysis();

  const allResults = {
    metricMetadata,
    outliersResiliencyTest: runOutliersResiliencyTest(),
    benchmark: runBenchmark(),
    similarityCompare: runSimilarityCompare(),
    comparisonDemo: runComparisonDemo(),
    stressTests: runStressTests(),
    noiseResilienceLevelsTest: runNoiseResilienceLevelsTest(),
    nonLinearAnalysis: nonLinearResults,
  };

  const __filename = fileURLToPath(import.meta.url);
  const __dirname = path.dirname(__filename);
  const outputDir = path.resolve(__dirname, "../../tmp");
  if (!fs.existsSync(outputDir)) {
    fs.mkdirSync(outputDir, { recursive: true });
  }

  fs.writeFileSync(
    path.join(outputDir, "vector-similarity-analysis.json"),
    JSON.stringify(allResults, null, 2),
  );
  console.log("Test results saved to tmp/vector-similarity-analysis.json");

  const visualizationDir = path.resolve(__dirname, "../../visualization/vector-similarity");
  if (!fs.existsSync(visualizationDir)) {
    fs.mkdirSync(visualizationDir, { recursive: true });
  }

  const jsContent = `export const analysisResults = ${JSON.stringify(allResults, null, 2)};`;
  fs.writeFileSync(path.join(visualizationDir, "similarity-data.js"), jsContent);
  console.log("Visualization data saved to visualization/vector-similarity/similarity-data.js");
};

main();

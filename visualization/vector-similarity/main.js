import Chart from 'chart.js/auto';
window.Chart = Chart;
/* eslint-env browser */
import { createApp, ref, computed, onMounted, watch, h } from 'vue';
import { analysisResults } from './similarity-data.js';
import { MethodologySection } from './methodology-section.js';
import * as VectorSimilarity from '../../src/vector-similarity/index.ts';
import {
  NON_PAIRWISE_FUNCTIONS,
  classifyMetric,
} from '../../src/vector-similarity/metric-metadata.ts';

const _style = getComputedStyle(document.documentElement);
const COLOR_SORTED = _style.getPropertyValue('--color-sorted').trim();
const COLOR_COMPARING = _style.getPropertyValue('--color-comparing').trim();
const COLOR_ACTIVE = _style.getPropertyValue('--color-active').trim();
const COLOR_DEFAULT = _style.getPropertyValue('--color-default').trim();
const COLOR_PRIMARY_DARK = _style.getPropertyValue('--color-primary-dark').trim();
const COLOR_VISITED = _style.getPropertyValue('--color-visited').trim();
const COLOR_HIGHLIGHT = _style.getPropertyValue('--color-highlight').trim();
const COLOR_SUCCESS = _style.getPropertyValue('--color-success').trim();
const COLOR_VISITED_BG = _style.getPropertyValue('--color-visited-bg').trim();
const COLOR_DANGER = _style.getPropertyValue('--color-danger').trim();
const COLOR_BACKGROUND_HOVER = _style.getPropertyValue('--color-background-hover').trim();
const COLOR_TEXT_MUTED = _style.getPropertyValue('--color-text-muted').trim();
const COLOR_TEXT_DARK = _style.getPropertyValue('--color-text-dark').trim();


// --- Helpers ---

const formatNumber = (num) => {
  if (num === null || num === undefined) return 'N/A';
  if (typeof num === 'string') return num;
  if (!Number.isFinite(num)) return 'N/A';
  if (Math.abs(num) < 0.0001 && num !== 0) return num.toExponential(2);
  return num.toFixed(4);
};

const metricMetadata = analysisResults.metricMetadata || {};
const getMetricMetadata = (name) => metricMetadata[name] || classifyMetric(name);
const kindLabel = (name) => {
  const meta = getMetricMetadata(name);
  return `${meta.kind} (${meta.higherIsBetter ? '↑ better' : '↓ better'})`;
};

const clamp01 = (value) => Math.min(1, Math.max(0, value));

/**
 * Maps a raw metric result onto a comparable [0, 1] closeness scale.
 * Similarities use their score; correlations map [-1, 1]; distances and
 * divergences use 1 / (1 + d). Non-finite results become 0.
 */
const closeness = (name, value) => {
  const meta = getMetricMetadata(name);
  if (typeof value !== 'number' || !Number.isFinite(value)) return 0;
  if (meta.higherIsBetter) {
    return meta.kind === 'correlation' || meta.kind === 'dependence'
      ? clamp01((value + 1) / 2)
      : clamp01(value);
  }
  return 1 / (1 + Math.max(0, value));
};

// --- Components ---

const ChartComponent = {
  props: ['type', 'data', 'options'],
  setup(props) {
    const canvasRef = ref(null);
    let chartInstance = null;

    const renderChart = () => {
      if (chartInstance) {
        chartInstance.destroy();
        chartInstance = null;
      }
      if (!canvasRef.value || !props.data) return;

      const ctx = canvasRef.value.getContext('2d');
      chartInstance = new Chart(ctx, {
        type: props.type,
        data: props.data,
        options: props.options || { responsive: true, maintainAspectRatio: false }
      });
    };

    onMounted(renderChart);

    watch(() => props.data, renderChart, { deep: true });

    return { canvasRef };
  },
  template: `<canvas ref="canvasRef"></canvas>`
};

const SortableTable = {
  props: ['title', 'vectors', 'headers', 'rows'],
  setup(props) {
    const sortColumn = ref(null); // Index of the column being sorted. Null initially.
    const sortDirection = ref('asc'); // 'asc' or 'desc'

    const toggleSort = (index) => {
      if (sortColumn.value === index) {
        sortDirection.value = sortDirection.value === 'asc' ? 'desc' : 'asc';
      } else {
        sortColumn.value = index;
        sortDirection.value = 'asc'; // Default to asc for new column
      }
    };

    const sortedRows = computed(() => {
      if (!props.rows) return [];

      // Clone rows to avoid mutating original prop
      const rows = [...props.rows];

      if (sortColumn.value === null) return rows;

      // We assume rows are arrays of values matching headers
      // e.g., ['Pearson', 0.9]

      rows.sort((rowA, rowB) => {
        const valA = rowA[sortColumn.value];
        const valB = rowB[sortColumn.value];

        // Helper to get sortable value
        const getVal = (v) => {
           if (v && typeof v === 'object' && 'value' in v) {
             v = v.value;
           }
           if (v === null || v === undefined || v === 'N/A') return -Infinity; // Push N/A to bottom or top? let's treat as very small
           if (typeof v === 'string' && !isNaN(parseFloat(v)) && isFinite(v)) return parseFloat(v);
           return v;
        };

        const a = getVal(valA);
        const b = getVal(valB);

        if (a === b) return 0;

        let comparison = 0;
        if (a < b) comparison = -1;
        else if (a > b) comparison = 1;

        // String comparison
        if (typeof a === 'string' && typeof b === 'string') {
            comparison = a.localeCompare(b);
        }

        return sortDirection.value === 'asc' ? comparison : -comparison;
      });
      return rows;
    });

    const formatValue = (val) => {
        // If it's a number, format it. If string, leave it.
        if (typeof val === 'number') return formatNumber(val);
        return val;
    };

    const formatVector = (vec) => {
        let s = JSON.stringify(vec);
        if (s.length > 100) s = s.substring(0, 100) + '...';
        return s;
    }

    // New prop for cell styling logic?
    // Alternatively, let's make the calculator pass HTML strings or objects?
    // But SortableTable renders {{ formatValue(cell) }}.

    // Let's upgrade SortableTable to support custom rendering or style.
    // We can check if `cell` is an object { value, style, class }.
    const getCellDisplayValue = (cell) => {
        if (cell && typeof cell === 'object' && 'value' in cell) {
            return formatValue(cell.value);
        }
        return formatValue(cell);
    };

    const getCellAttributes = (cell) => {
         if (cell && typeof cell === 'object' && ('style' in cell || 'class' in cell)) {
             return { style: cell.style, class: cell.class };
         }
         return {};
    };

    return {
      sortColumn,
      sortDirection,
      sortedRows,
      toggleSort,
      getCellDisplayValue,
      getCellAttributes,
      formatVector
    };
  },
  template: `
    <div style="margin-bottom: 30px;">
      <h3 v-if="title">{{ title }}</h3>
      <div v-if="vectors" class="vector-info">
        <div v-for="(vec, key) in vectors" :key="key">{{ key }}: {{ formatVector(vec) }}</div>
      </div>
      <table>
        <thead>
          <tr>
            <th v-for="(header, index) in headers" :key="index" @click="toggleSort(index)" :data-testid="'header-' + index">
              {{ header }}
              <span v-if="sortColumn === index" class="sort-icon">{{ sortDirection === 'asc' ? '↑' : '↓' }}</span>
            </th>
          </tr>
        </thead>
        <tbody>
          <tr v-for="(row, rIndex) in sortedRows" :key="rIndex">
            <td v-for="(cell, cIndex) in row" :key="cIndex" v-bind="getCellAttributes(cell)">
              {{ getCellDisplayValue(cell) }}
            </td>
          </tr>
        </tbody>
      </table>
    </div>
  `
};

// --- Similarity Calculator Component ---

const SimilarityCalculator = {
  components: { SortableTable },
  setup() {
    const vectorA = ref("1, 2, 3, 4, 5");
    const vectorB = ref("5, 4, 3, 2, 1");
    const precisionMatrix = ref("");
    const error = ref(null);
    const results = ref([]);
    const headers = ['Function', 'Result', 'Kind / Direction'];

    const parseVector = (input) => {
      const cleaned = input.trim();
      if (!cleaned) return [];
      const parts = cleaned.split(/[\s,]+/);
      const nums = parts.map(p => parseFloat(p));
      if (nums.some(isNaN)) {
        throw new Error("Invalid number in vector input");
      }
      return nums;
    };

    const identityMatrix = (dimension) =>
      Array.from({ length: dimension }, (_, i) =>
        Array.from({ length: dimension }, (_, j) => (i === j ? 1 : 0))
      );

    const parsePrecisionMatrix = (input, dimension) => {
      const cleaned = input.trim();
      if (!cleaned) return identityMatrix(dimension);

      let parsed;
      try {
        parsed = JSON.parse(cleaned);
      } catch {
        throw new Error("Precision matrix must be valid JSON.");
      }
      if (
        !Array.isArray(parsed) ||
        parsed.length !== dimension ||
        parsed.some(
          (row) => !Array.isArray(row) || row.length !== dimension
        )
      ) {
        throw new Error(
          `Precision matrix must be a ${dimension} × ${dimension} array of numbers.`
        );
      }
      for (let i = 0; i < dimension; i++) {
        for (let j = 0; j < dimension; j++) {
          if (!Number.isFinite(parsed[i][j])) {
            throw new Error(
              `Precision matrix entry [${i}][${j}] must be a finite number.`
            );
          }
        }
      }
      return parsed;
    };

    const calculate = () => {
      error.value = null;
      results.value = [];

      try {
        const vecA = parseVector(vectorA.value);
        const vecB = parseVector(vectorB.value);

        if (vecA.length === 0 || vecB.length === 0) {
           error.value = "Vectors cannot be empty";
           return;
        }

        if (vecA.length !== vecB.length) {
          error.value = `Dimension mismatch: Vector A (${vecA.length}) vs Vector B (${vecB.length})`;
          return;
        }

        const precision = parsePrecisionMatrix(precisionMatrix.value, vecA.length);
        const computedResults = [];
        const unitRanges = new Array(vecA.length).fill(1);

        for (const [name, func] of Object.entries(VectorSimilarity)) {
          if (typeof func !== 'function' || NON_PAIRWISE_FUNCTIONS.includes(name)) {
            continue;
          }

          let args;
          if (name === 'mahalanobisDistance') {
            args = [vecA, vecB, precision];
          } else if (name === 'gowerDistance' || name === 'gowerSimilarity') {
            args = [vecA, vecB, unitRanges];
          } else if (func.length >= 2) {
            args = [vecA, vecB];
          } else {
            continue;
          }

          const meta = getMetricMetadata(name);
          try {
            const res = func(...args);
            let style = {};

            if (Number.isFinite(res)) {
              let color = null;
              if (meta.higherIsBetter) {
                color = res >= 0.8
                  ? COLOR_VISITED_BG
                  : res >= 0.5
                    ? COLOR_BACKGROUND_HOVER
                    : COLOR_DANGER;
              } else {
                color = res <= 0.1
                  ? COLOR_VISITED_BG
                  : res <= 0.5
                    ? COLOR_BACKGROUND_HOVER
                    : COLOR_DANGER;
              }
              style = { backgroundColor: color };
            }

            computedResults.push([
              name,
              { value: res, style },
              kindLabel(name),
            ]);
          } catch (e) {
            computedResults.push([name, `Error: ${e.message}`, kindLabel(name)]);
          }
        }

        results.value = computedResults;

      } catch (e) {
        error.value = e.message;
      }
    };

    onMounted(() => {
        calculate();
    });

    return {
      vectorA,
      vectorB,
      precisionMatrix,
      error,
      results,
      headers,
      calculate
    };
  },
  template: `
    <div class="calculator-container">
      <h2>Interactive Similarity Calculator</h2>
      <div class="input-group">
        <div class="input-wrapper">
          <label>Vector A (comma separated):</label>
          <textarea v-model="vectorA" placeholder="e.g. 1.0, 2.0, 3.0"></textarea>
        </div>
        <div class="input-wrapper">
          <label>Vector B (comma separated):</label>
          <textarea v-model="vectorB" placeholder="e.g. 0.5, 1.5, 2.5"></textarea>
        </div>
      </div>

      <div class="input-wrapper" style="margin-top: 10px;">
        <label>Precision matrix for Mahalanobis (optional JSON, K×K):</label>
        <textarea v-model="precisionMatrix" placeholder="Leave empty for identity (Mahalanobis then equals Euclidean)"></textarea>
      </div>

      <button @click="calculate" class="calc-btn" aria-label="Calculate Similarities">Calculate Similarities</button>

      <div v-if="error" class="error-msg">
        {{ error }}
      </div>

      <div v-if="results.length" style="margin-top: 20px;">
         <sortable-table
            :headers="headers"
            :rows="results"
            data-testid="calculator-results"
         ></sortable-table>
      </div>
    </div>
  `
};

// --- Main App ---

const App = {
  components: {
    ChartComponent,
    SortableTable,
    SimilarityCalculator,
    MethodologySection
  },
  setup() {
    // --- Data Prep helpers ---

    const prepareTableData = (similarities) => {
       // Convert object { func: score } to array of arrays [[func, score, kind]]
       return Object.entries(similarities).map(([k, v]) => [k, v, kindLabel(k)]);
    };

    // --- Outliers ---
    const outlierTests = computed(() => {
      return analysisResults.outliersResiliencyTest.map(test => ({
        testCase: test.testCase,
        vectors: Object.keys(test)
           .filter(k => k.startsWith('vec'))
           .reduce((obj, k) => { obj[k] = test[k]; return obj; }, {}),
        rows: prepareTableData(test.similarities)
      }));
    });

    // --- Stress Tests ---
    const stressTests = computed(() => {
        return analysisResults.stressTests.map(test => ({
            testCase: test.testCase,
            vectors: Object.keys(test)
                .filter(k => k.includes('Vec'))
                .reduce((obj, k) => { obj[k] = test[k]; return obj; }, {}),
            rows: prepareTableData(test.similarities)
        }));
    });

    // --- Comparison ---
    const comparisonTests = computed(() => {
        const result = {};
        Object.entries(analysisResults.similarityCompare).forEach(([type, data]) => {
             result[type] = {
                 vectors: Object.keys(data)
                    .filter(k => k.startsWith('vec'))
                    .reduce((obj, k) => { obj[k] = data[k]; return obj; }, {}),
                 rows: prepareTableData(data.similarities)
             };
        });
        return result;
    });

    // --- Demo Matrix ---
    const demoMatrixData = computed(() => {
        const comparisons = analysisResults.comparisonDemo.comparisons;
        const funcs = Object.keys(comparisons).sort();
        const pairs = Object.keys(comparisons[funcs[0]]).sort();

        const headers = ['Function', ...pairs, 'Kind / Direction'];
        const rows = funcs.map(funcName => {
            const row = [funcName];
            pairs.forEach(pair => {
                row.push(comparisons[funcName][pair]);
            });
            row.push(kindLabel(funcName));
            return row;
        });

        return { headers, rows };
    });

    // --- Precision & Robustness Ranking ---

    const precisionRobustnessHeaders = [
        'Metric',
        'Kind',
        'Speed (ms) ↓',
        'Precision ↑',
        'Identity error ↓',
        'Discrimination ↑',
        'Outlier ↑',
        'Noise ↑',
        'Sparse ↑',
        'High range ↑',
        'Overall robust ↑',
        'Scale ↑',
    ];

    const precisionRobustnessRows = computed(() => {
        const demo = analysisResults.comparisonDemo.comparisons;
        const outliers = analysisResults.outliersResiliencyTest;
        const stress = Object.fromEntries(
            analysisResults.stressTests.map(test => [test.testCase, test.similarities])
        );
        const noiseLevels = Object.values(
            analysisResults.noiseResilienceLevelsTest.noiseLevels
        );

        return analysisResults.benchmark.map(({ name, avgTime }) => {
            const meta = getMetricMetadata(name);
            const ideal = meta.higherIsBetter ? 1 : 0;
            const identity = demo[name].A_vs_E;
            const identityError =
                typeof identity === 'number' && Number.isFinite(identity)
                    ? Math.abs(identity - ideal)
                    : 'N/A';
            const identityPrecision =
                typeof identityError === 'number'
                    ? clamp01(1 - Math.min(1, identityError))
                    : 0;

            const discrimination =
                closeness(name, demo[name].A_vs_B) -
                closeness(name, demo[name].A_vs_D);
            const precision =
                0.5 * identityPrecision + 0.5 * clamp01(discrimination);

            const outlier =
                outliers.reduce(
                    (sum, test) => sum + closeness(name, test.similarities[name]),
                    0
                ) / outliers.length;
            const noise =
                noiseLevels.reduce(
                    (sum, level) => sum + closeness(name, level[name]),
                    0
                ) / noiseLevels.length;
            const sparse = closeness(name, stress['Sparse Vectors'][name]);
            const highRange = closeness(name, stress['High Dynamic Range'][name]);
            const scale = closeness(name, stress['Scale Invariance'][name]);
            const overall = (outlier + noise + sparse + highRange) / 4;

            return [
                name,
                meta.kind,
                avgTime,
                precision,
                identityError,
                discrimination,
                outlier,
                noise,
                sparse,
                highRange,
                overall,
                scale,
            ];
        });
    });

    // --- Nonlinear Metric Ranking ---

    const nonlinearRankingRows = computed(() => {
        if (!analysisResults.nonLinearAnalysis) return [];
        const stats = new Map();
        analysisResults.nonLinearAnalysis.detailedResults.forEach(item => {
            Object.entries(item.metrics).forEach(([name, data]) => {
                const entry = stats.get(name) || { scores: [], times: [] };
                if (typeof data.score === 'number') entry.scores.push(data.score);
                if (typeof data.timeMs === 'number') entry.times.push(data.timeMs);
                stats.set(name, entry);
            });
        });

        return Array.from(stats.entries())
            .map(([name, entry]) => {
                const average =
                    entry.scores.reduce((a, b) => a + b, 0) / entry.scores.length;
                const variance =
                    entry.scores.reduce((a, b) => a + (b - average) ** 2, 0) /
                    entry.scores.length;
                const averageTime =
                    entry.times.reduce((a, b) => a + b, 0) / entry.times.length;
                return [name, average, Math.sqrt(variance), averageTime];
            })
            .sort((a, b) => b[1] - a[1]);
    });

    // --- Charts Data ---


    const vectorChartData = computed(() => {
        const vectors = analysisResults.comparisonDemo.vectors;
        const colors = [COLOR_COMPARING, COLOR_DEFAULT, COLOR_SORTED, COLOR_VISITED, COLOR_HIGHLIGHT];
        const maxLength = Math.max(...Object.values(vectors).map((v) => v.length));
        const labels = Array.from({ length: maxLength }, (_, i) => i);

        return {
            labels,
            datasets: Object.entries(vectors).map(([key, data], index) => ({
                label: `Vector ${key}`,
                data: data,
                borderColor: colors[index % colors.length],
                backgroundColor: colors[index % colors.length],
                tension: 0.4,
                pointRadius: 4
            }))
        };
    });

    const vectorChartOptions = {
        responsive: true,
        maintainAspectRatio: false,
        interaction: { mode: 'index', intersect: false },
        plugins: { tooltip: { callbacks: { label: (ctx) => `${ctx.dataset.label}: ${ctx.raw}` } } },
        scales: {
            x: { title: { display: true, text: 'Index' } },
            y: { title: { display: true, text: 'Value' } }
        }
    };

    const benchmarkChartData = computed(() => {
        const data = [...analysisResults.benchmark].sort((a, b) => a.avgTime - b.avgTime);
        return {
            labels: data.map(d => d.name),
            datasets: [{
                label: 'Execution Time (ms)',
                data: data.map(d => d.avgTime),
                backgroundColor: COLOR_DEFAULT,
                borderColor: COLOR_PRIMARY_DARK,
                borderWidth: 1
            }]
        };
    });

    const benchmarkChartOptions = {
        responsive: true,
        maintainAspectRatio: false,
        plugins: { legend: { display: false } },
        scales: {
            y: { beginAtZero: true, title: { display: true, text: 'Time (ms)' } },
            x: { ticks: { autoSkip: false, maxRotation: 45, minRotation: 45 } }
        }
    };

    // --- Nonlinear Analysis ---

    const filters = ref({
        type: 'all',
        size: 'all',
        noise: 'all'
    });

    // Debug visibility
    const showDebug = ref(false);

    // Parse query params on mount
    onMounted(() => {
        const params = new URLSearchParams(window.location.search);
        if (params.get('debug') === 'true') {
            showDebug.value = true;
        }
    });

    const toggleDebug = () => {
        showDebug.value = !showDebug.value;
    };

    const nonlinearInsights = computed(() => {
        return analysisResults.nonLinearAnalysis ? analysisResults.nonLinearAnalysis.insights : [];
    });

    // Computed options derived from data
    const availableTypes = computed(() => {
      if (!analysisResults.nonLinearAnalysis) return [];
      const types = new Set(analysisResults.nonLinearAnalysis.detailedResults.map(item => item.type));
      return Array.from(types).sort();
    });

    const availableSizes = computed(() => {
      if (!analysisResults.nonLinearAnalysis) return [];
      const sizes = new Set(analysisResults.nonLinearAnalysis.detailedResults.map(item => item.size));
      return Array.from(sizes).sort((a, b) => a - b);
    });

    const availableNoiseLevels = computed(() => {
      if (!analysisResults.nonLinearAnalysis) return [];
      const levels = new Set(analysisResults.nonLinearAnalysis.detailedResults.map(item =>
        item.noiseSettings && item.noiseSettings.level ? item.noiseSettings.level : null
      ).filter(l => l !== null));
      return Array.from(levels).sort((a, b) => a - b);
    });

    const filteredNonlinearData = computed(() => {
         if (!analysisResults.nonLinearAnalysis) return [];
         return analysisResults.nonLinearAnalysis.detailedResults.filter(item => {
            const typeMatch = filters.value.type === 'all' || item.type === filters.value.type;
            const sizeMatch = filters.value.size === 'all' || item.size.toString() === filters.value.size;
            const noiseMatch = filters.value.noise === 'all' ||
                (item.noiseSettings && item.noiseSettings.level && item.noiseSettings.level.toString() === filters.value.noise);
            return typeMatch && sizeMatch && noiseMatch;
         });
    });

    // Debug info
    const debugInfo = computed(() => {
        return {
            filters: filters.value,
            totalItems: analysisResults.nonLinearAnalysis ? analysisResults.nonLinearAnalysis.detailedResults.length : 0,
            filteredItems: filteredNonlinearData.value.length,
            availableTypes: availableTypes.value,
            availableSizes: availableSizes.value,
            availableNoiseLevels: availableNoiseLevels.value
        };
    });

    // Derived table data for nonlinear analysis (flat structure for sorting)
    const nonlinearTableRows = computed(() => {
        const rows = [];
        filteredNonlinearData.value.forEach(item => {
            const noiseType = item.noiseSettings ? item.noiseSettings.type : 'N/A';
            const noiseLevel = item.noiseSettings ? item.noiseSettings.level : 'N/A';

            Object.entries(item.metrics).forEach(([metricName, metricData]) => {
                rows.push([
                    item.type,
                    item.size,
                    noiseType,
                    noiseLevel,
                    metricName,
                    metricData.score,
                    metricData.timeMs
                ]);
            });
        });
        return rows;
    });

    const applyFilters = () => {
        // Trigger reactivity if needed, though computed properties handle it automatically.
        // This method might be redundant with v-model but good for explicit "Apply" action UX
        console.log('Filters applied:', debugInfo.value);
    };

    const nonlinearMetricNames = computed(() => {
        if (!analysisResults.nonLinearAnalysis) return [];
        const names = new Set();
        analysisResults.nonLinearAnalysis.detailedResults.forEach(item => {
            Object.keys(item.metrics).forEach(name => names.add(name));
        });
        return Array.from(names).sort();
    });

    const nonlinearScoresData = computed(() => {
        const data = filteredNonlinearData.value;
        const labels = data.map(item => item.label);
        const similarityFunctions = nonlinearMetricNames.value;
        const colors = [COLOR_DEFAULT, COLOR_COMPARING, COLOR_SORTED, COLOR_HIGHLIGHT, COLOR_VISITED, COLOR_SUCCESS, COLOR_TEXT_MUTED, COLOR_VISITED, COLOR_ACTIVE, COLOR_TEXT_DARK];

        const datasets = similarityFunctions.map((funcName, index) => ({
            label: funcName.replace(/([A-Z])/g, ' $1').trim(),
            data: data.map(item => item.metrics[funcName] ? item.metrics[funcName].score : null),
            backgroundColor: colors[index % colors.length]
        }));

        return { labels, datasets };
    });

    const nonlinearScoresOptions = {
        responsive: true,
        maintainAspectRatio: false,
        plugins: { legend: { position: 'top' } },
        scales: {
            y: { beginAtZero: true, max: 1, title: { display: true, text: 'Similarity Score' } },
            x: { ticks: { maxRotation: 60, minRotation: 60 } }
        }
    };

    const nonlinearPerformanceData = computed(() => {
        // Group by function type and avg performance
        const data = filteredNonlinearData.value;
        const performanceData = {};

        data.forEach(item => {
            if (!performanceData[item.type]) performanceData[item.type] = {};
            Object.entries(item.metrics).forEach(([func, metrics]) => {
                if (!performanceData[item.type][func]) performanceData[item.type][func] = [];
                performanceData[item.type][func].push(metrics.timeMs);
            });
        });

        const functionTypes = Object.keys(performanceData);
        const similarityFunctions = nonlinearMetricNames.value;
        const colors = [COLOR_DEFAULT, COLOR_COMPARING, COLOR_SORTED, COLOR_HIGHLIGHT, COLOR_VISITED, COLOR_SUCCESS, COLOR_TEXT_MUTED, COLOR_VISITED, COLOR_ACTIVE, COLOR_TEXT_DARK];

        const datasets = similarityFunctions.map((funcName, index) => ({
            label: funcName.replace(/([A-Z])/g, ' $1').trim(),
            data: functionTypes.map(type => {
                const times = performanceData[type][funcName];
                if (!times) return 0;
                return times.reduce((a, b) => a + b, 0) / times.length;
            }),
            backgroundColor: colors[index % colors.length]
        }));

        return {
            labels: functionTypes.map(t => t.charAt(0).toUpperCase() + t.slice(1)),
            datasets
        };
    });

    const nonlinearPerformanceOptions = {
        responsive: true,
        maintainAspectRatio: false,
        plugins: { legend: { position: 'top' } },
        scales: {
            y: { beginAtZero: true, title: { display: true, text: 'Average Execution Time (ms)' } }
        }
    };

    return {
        vectorChartData,
        vectorChartOptions,
        benchmarkChartData,
        benchmarkChartOptions,
        outlierTests,
        stressTests,
        comparisonTests,
        demoMatrixHeaders: demoMatrixData.value.headers,
        demoMatrixRows: demoMatrixData.value.rows,
        precisionRobustnessHeaders,
        precisionRobustnessRows,
        nonlinearRankingRows,
        nonlinearScoresData,
        nonlinearScoresOptions,
        nonlinearPerformanceData,
        nonlinearPerformanceOptions,
        nonlinearInsights,
        nonlinearTableRows,
        filters,
        applyFilters,
        availableTypes,
        availableSizes,
        availableNoiseLevels,
        debugInfo,
        showDebug,
        toggleDebug
    };
  }
};

createApp(App).mount('#app');

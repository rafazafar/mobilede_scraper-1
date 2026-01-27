import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const outputDir = path.join(__dirname, 'output', 'rate_limit');

function loadAllLogs() {
  const logs = [];
  if (!fs.existsSync(outputDir)) {
    console.error('No rate_limit output directory found. Run experiments first.');
    return logs;
  }
  
  const files = fs.readdirSync(outputDir);
  const jsonlFiles = files.filter(f => f.endsWith('.jsonl'));
  
  for (const file of jsonlFiles) {
    const filePath = path.join(outputDir, file);
    const lines = fs.readFileSync(filePath, 'utf8').split('\n').filter(Boolean);
    for (const line of lines) {
      try {
        logs.push(JSON.parse(line));
      } catch (e) {
        // Skip invalid JSON
      }
    }
  }
  
  return logs;
}

function loadSummaries() {
  const summaries = [];
  if (!fs.existsSync(outputDir)) {
    return summaries;
  }
  
  const files = fs.readdirSync(outputDir);
  const summaryFiles = files.filter(f => f.endsWith('_summary.json'));
  
  for (const file of summaryFiles) {
    const filePath = path.join(outputDir, file);
    try {
      summaries.push(JSON.parse(fs.readFileSync(filePath, 'utf8')));
    } catch (e) {
      // Skip invalid JSON
    }
  }
  
  return summaries;
}

function analyzeExperiment(logs, experimentId) {
  const experimentLogs = logs.filter(l => l.experimentId === experimentId);
  if (experimentLogs.length === 0) return null;
  
  const sorted = experimentLogs.sort((a, b) => new Date(a.timestamp) - new Date(b.timestamp));
  const firstTime = sorted[0].timestamp;
  const lastTime = sorted[sorted.length - 1].timestamp;
  
  const durationMinutes = (new Date(lastTime) - new Date(firstTime)) / (1000 * 60);
  const rpm = durationMinutes > 0 ? sorted.length / durationMinutes : 0;
  
  const blockTypes = {};
  sorted.forEach(log => {
    const type = log.blockType || 'Unknown';
    blockTypes[type] = (blockTypes[type] || 0) + 1;
  });
  
  const successRate = (blockTypes.OK || 0) / sorted.length;
  
  const firstBlock = sorted.find(l => l.blockType !== 'OK');
  const firstBlockIndex = firstBlock ? firstBlock.requestIndex : null;
  
  const okLogs = sorted.filter(l => l.blockType === 'OK' && l.timing?.total);
  const avgResponseTime = okLogs.length > 0
    ? okLogs.reduce((sum, l) => sum + l.timing.total, 0) / okLogs.length
    : null;
  
  return {
    experimentId,
    mode: sorted[0].mode,
    surface: sorted[0].urlType,
    concurrency: sorted[0].concurrency || 1,
    totalRequests: sorted.length,
    requestsPerMinute: rpm,
    successRate,
    blockTypes,
    firstBlockIndex,
    averageResponseTime: avgResponseTime,
    durationMinutes
  };
}

// Main analysis
(async () => {
  console.log('=== Rate Limit Analysis ===\n');
  
  const logs = loadAllLogs();
  const summaries = loadSummaries();
  
  if (summaries.length === 0 && logs.length === 0) {
    console.log('No experiment data found. Run experiments first.');
    process.exit(0);
  }
  
  console.log(`Loaded ${summaries.length} experiment summaries`);
  console.log(`Loaded ${logs.length} log entries\n`);
  
  // Get unique experiment IDs
  const experimentIds = [...new Set(logs.map(l => l.experimentId).filter(Boolean))];
  
  if (experimentIds.length === 0) {
    console.log('No valid experiment data found.');
    process.exit(0);
  }
  
  // Analyze each experiment
  const experiments = experimentIds.map(id => analyzeExperiment(logs, id)).filter(Boolean);
  
  console.log('=== Experiment Results ===\n');
  experiments.forEach(exp => {
    console.log(`${exp.experimentId}:`);
    console.log(`  Mode: ${exp.mode}, Surface: ${exp.surface}, Concurrency: ${exp.concurrency}`);
    console.log(`  Requests: ${exp.totalRequests}, RPM: ${exp.requestsPerMinute.toFixed(2)}`);
    console.log(`  Success Rate: ${(exp.successRate * 100).toFixed(1)}%`);
    console.log(`  Block Types:`, exp.blockTypes);
    if (exp.firstBlockIndex !== null) {
      console.log(`  First Block: Request #${exp.firstBlockIndex}`);
    }
    if (exp.averageResponseTime) {
      console.log(`  Avg Response Time: ${exp.averageResponseTime.toFixed(0)}ms`);
    }
    console.log('');
  });
  
  // Generate recommendations
  const recommendations = {
    perIPLimits: {},
    backoffStrategy: {
      on429: {
        initialDelay: 60000,
        maxDelay: 300000,
        backoffMultiplier: 2,
        jitter: true
      },
      on403: {
        action: 'Quarantine IP/proxy for 30 minutes',
        retryAfter: 1800000
      },
      onSoftBlock: {
        action: 'Reduce concurrency by 50%, wait 5 minutes',
        retryAfter: 300000
      }
    },
    generalGuidelines: [
      'Start with concurrency=1 and delay=3-6s per request',
      'Monitor for consecutive blocks - stop after 5 consecutive blocks',
      'Use rotating proxies with per-proxy concurrency cap of 1',
      'Implement exponential backoff on 429 responses',
      'Quarantine proxies/IPs that return 403 for at least 30 minutes',
      'Save HTML/screenshots on block detection for debugging',
      'Track success rate per IP/proxy to identify bad actors'
    ]
  };
  
  // Calculate safe limits from successful experiments
  const successfulExps = experiments.filter(e => e.successRate > 0.5);
  if (successfulExps.length > 0) {
    successfulExps.forEach(exp => {
      const key = `${exp.mode}_${exp.surface}`;
      recommendations.perIPLimits[key] = {
        maxConcurrency: exp.concurrency,
        maxRequestsPerMinute: exp.requestsPerMinute,
        recommendedDelay: exp.requestsPerMinute > 0 ? Math.ceil(60000 / exp.requestsPerMinute) : 3000
      };
    });
  }
  
  console.log('=== Recommendations ===\n');
  if (Object.keys(recommendations.perIPLimits).length > 0) {
    console.log('Per-IP Limits:');
    for (const [key, limit] of Object.entries(recommendations.perIPLimits)) {
      console.log(`  ${key}:`);
      console.log(`    Max Concurrency: ${limit.maxConcurrency}`);
      console.log(`    Max RPM: ${limit.maxRequestsPerMinute.toFixed(2)}`);
      console.log(`    Recommended Delay: ${limit.recommendedDelay}ms`);
    }
    console.log('');
  }
  
  console.log('Backoff Strategy:');
  console.log(JSON.stringify(recommendations.backoffStrategy, null, 2));
  console.log('');
  
  console.log('General Guidelines:');
  recommendations.generalGuidelines.forEach((guideline, i) => {
    console.log(`  ${i + 1}. ${guideline}`);
  });
  
  // Save recommendations
  const recommendationsFile = path.join(outputDir, 'recommendations.json');
  fs.writeFileSync(recommendationsFile, JSON.stringify({
    experiments,
    recommendations,
    generatedAt: new Date().toISOString()
  }, null, 2));
  
  console.log(`\nRecommendations saved to: ${recommendationsFile}`);
})();

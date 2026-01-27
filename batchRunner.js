import fs from 'fs';
import { spawn } from 'child_process';
import path from 'path';
import { fileURLToPath } from 'url';
import { getDb } from './db/index.js';
import pLimit from 'p-limit';

// ESモジュール用の__filename, __dirname
const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const modelsPath = path.join(__dirname, 'models.json');
const progressPath = path.join(__dirname, 'progress.json');

const carModels = JSON.parse(fs.readFileSync(modelsPath, 'utf-8'));

let progress = {};
if (fs.existsSync(progressPath)) {
  progress = JSON.parse(fs.readFileSync(progressPath, 'utf-8'));
}

function runModelWithRetry(modelName, modelCode, retryCount = 0, maxRetries = 3) {
  return new Promise((resolve) => {
    if (progress[modelName] === 'done') {
      console.log(`[SKIP] ${modelName} is already done`);
      resolve({ modelName, success: true });
      return;
    }

    // failedの場合は再実行
    if (progress[modelName] === 'failed' && retryCount === 0) {
      console.log(`[RETRY] Retrying ${modelName} (previously failed)`);
    }

    console.log(`[START] Processing ${modelName}${retryCount > 0 ? ` (retry ${retryCount}/${maxRetries})` : ''}`);

    const args = [
      path.join(__dirname, 'listings_scraper.js'),
      modelName,
      modelCode
    ];

    const proc = spawn('node', args, { stdio: 'inherit' });
    
    // タイムアウトタイマー（5分でタイムアウト）
    const timeout = setTimeout(() => {
      console.error(`[TIMEOUT] ${modelName} timed out after 5 minutes`);
      proc.kill('SIGTERM');
      
      // リトライ可能なら再試行
      if (retryCount < maxRetries) {
        console.log(`[RETRY] Retrying ${modelName}...`);
        setTimeout(() => {
          runModelWithRetry(modelName, modelCode, retryCount + 1, maxRetries).then(resolve);
        }, 2000);
      } else {
        progress[modelName] = 'failed';
        fs.writeFileSync(progressPath, JSON.stringify(progress, null, 2));
        resolve({ modelName, success: false });
      }
    }, 5 * 60 * 1000); // 5分

    proc.on('error', (err) => {
      clearTimeout(timeout);
      console.error(`[ERROR] Failed to start process for ${modelName}:`, err.message);
      
      // リトライ可能なら再試行
      if (retryCount < maxRetries) {
        console.log(`[RETRY] Retrying ${modelName}...`);
        setTimeout(() => {
          runModelWithRetry(modelName, modelCode, retryCount + 1, maxRetries).then(resolve);
        }, 2000);
      } else {
        progress[modelName] = 'failed';
        fs.writeFileSync(progressPath, JSON.stringify(progress, null, 2));
        resolve({ modelName, success: false });
      }
    });

    proc.on('exit', (code) => {
      clearTimeout(timeout);
      if (code === 0) {
        console.log(`[SUCCESS] ${modelName} completed successfully`);
        progress[modelName] = 'done';
        fs.writeFileSync(progressPath, JSON.stringify(progress, null, 2));
        resolve({ modelName, success: true });
      } else {
        console.error(`[FAILED] ${modelName} exited with code ${code}`);
        
        // リトライ可能なら再試行
        if (retryCount < maxRetries) {
          console.log(`[RETRY] Retrying ${modelName}...`);
          setTimeout(() => {
            runModelWithRetry(modelName, modelCode, retryCount + 1, maxRetries).then(resolve);
          }, 2000);
        } else {
          progress[modelName] = 'failed';
          fs.writeFileSync(progressPath, JSON.stringify(progress, null, 2));
          resolve({ modelName, success: false });
        }
      }
    });
  });
}

function runStage2() {
  return new Promise((resolve) => {
    console.log('\n=== Stage 2: Starting details scraping ===');
    const args = [path.join(__dirname, 'details_scraper.js')];
    const proc = spawn('node', args, { stdio: 'inherit' });
    
    proc.on('exit', (code) => {
      if (code === 0) {
        console.log('\n[SUCCESS] Stage 2 (details scraping) completed successfully');
        resolve(true);
      } else {
        console.error('\n[FAILED] Stage 2 (details scraping) exited with code', code);
        resolve(false);
      }
    });
    
    proc.on('error', (err) => {
      console.error('\n[ERROR] Failed to start Stage 2:', err.message);
      resolve(false);
    });
  });
}

// Main orchestration
(async () => {
  console.log('=== Stage 1: Starting listings scraping (parallel) ===\n');
  
  // Limit maximum concurrent Playwright browsers (Stage 1 launches one browser per model process).
  // Note: Stage 2 is started only after Stage 1 completes, so they don't overlap.
  const MAX_PLAYWRIGHT_BROWSERS_RAW =
    process.env.MAX_PLAYWRIGHT_BROWSERS ?? process.env.STAGE1_CONCURRENCY ?? '2';
  const MAX_PLAYWRIGHT_BROWSERS = Number.parseInt(MAX_PLAYWRIGHT_BROWSERS_RAW, 10);
  const maxBrowsers =
    Number.isFinite(MAX_PLAYWRIGHT_BROWSERS) && MAX_PLAYWRIGHT_BROWSERS > 0 ? MAX_PLAYWRIGHT_BROWSERS : 2;

  console.log(
    `Max concurrent Playwright browsers: ${maxBrowsers} (set MAX_PLAYWRIGHT_BROWSERS to override)`
  );

  const limit = pLimit(maxBrowsers);
  const stage1Promises = Object.entries(carModels).map(([modelName, modelCode]) =>
    limit(() => runModelWithRetry(modelName, modelCode))
  );
  
  const stage1Results = await Promise.all(stage1Promises);
  
  const successful = stage1Results.filter(r => r.success).length;
  const failed = stage1Results.filter(r => !r.success).length;
  
  console.log(`\n=== Stage 1 Complete: ${successful} successful, ${failed} failed ===`);
  
  // Check if we have any successful listings to process (DB-backed)
  const db = getDb();
  const totalListings = db.prepare('SELECT COUNT(*) AS cnt FROM listings').get()?.cnt ?? 0;
  if (totalListings === 0) {
    console.error('\n[ERROR] No listings found in DB. Stage 1 may have failed completely.');
    process.exit(1);
  }
  
  // Run Stage 2 automatically
  const stage2Success = await runStage2();
  
  if (stage2Success) {
    console.log('\n🎉 All stages completed successfully!');
    process.exit(0);
  } else {
    console.error('\n❌ Stage 2 failed. Check logs above.');
    process.exit(1);
  }
})();

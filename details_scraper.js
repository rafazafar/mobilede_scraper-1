import 'dotenv/config';
import { chromium } from 'playwright';
import fs from 'fs';
import path from 'path';
import { publicIpv4 } from 'public-ip';
import { getDb } from './db/index.js';

// Log Network IP using 'public-ip' lib
async function logNetworkIp() {
  const ip = await publicIpv4();
  console.log('Network IP:', ip);
}

const outputDir = path.resolve('./output');
if (!fs.existsSync(outputDir)) fs.mkdirSync(outputDir, { recursive: true });

// 🎯 **従来の英語ヘッダー（変更なし）**
const HEADERS = [
  'car_name', 'price', 'maker', 'image', 'detail_url',
  'vehicle_condition', 'category', 'model_range', 'availability',
  'mileage', 'cubic_capacity', 'drive_type', 'fuel',
  'number_of_seats', 'door_count', 'transmission', 'first_registration',
  'number_of_owners', 'hu', 'climatisation', 'airbags',
  'interior_design', 'cylinders'
];


const BATCH_SIZE = 50;
const MAX_RETRIES_PER_URL = 3;

let consecutiveEmpty = 0;
const MAX_CONSECUTIVE_EMPTY = 3;

const db = getDb();
const nowIso = () => new Date().toISOString();

const listListingsStmt = db.prepare(`
  SELECT modelName, detail_url, car_name, maker, price, image
  FROM listings
  ORDER BY id
`);
const getDetailsStmt = db.prepare('SELECT data_json FROM car_details WHERE detail_url = ?');
const getStage2Stmt = db.prepare('SELECT status, retries FROM stage2_progress WHERE detail_url = ?');
const upsertStage2Stmt = db.prepare(`
  INSERT INTO stage2_progress (detail_url, status, retries, lastError, updatedAt, lastAttemptAt)
  VALUES (@detail_url, @status, @retries, @lastError, @updatedAt, @lastAttemptAt)
  ON CONFLICT(detail_url) DO UPDATE SET
    status = excluded.status,
    retries = excluded.retries,
    lastError = excluded.lastError,
    updatedAt = excluded.updatedAt,
    lastAttemptAt = excluded.lastAttemptAt
`);
const upsertDetailsStmt = db.prepare(`
  INSERT INTO car_details (detail_url, data_json, scrapedAt)
  VALUES (@detail_url, @data_json, @scrapedAt)
  ON CONFLICT(detail_url) DO UPDATE SET
    data_json = excluded.data_json,
    scrapedAt = excluded.scrapedAt
`);

const carList = listListingsStmt.all().map(row => ({
  car_name: row.car_name || '',
  price: row.price || '',
  maker: row.maker || '',
  image: row.image || '',
  detail_url: row.detail_url
}));

console.log(`合計 ${carList.length}件読み込み完了 (DB)`);
if (carList.length === 0) process.exit(1);

let currentContext = null;
let successCount = 0;

// Single persistent browser context folder
const PERSISTENT_USER_DATA_DIR = path.join(outputDir, 'browser_context');

const csvFilePath = path.resolve(outputDir, `mobilede_output_${Date.now()}.csv`);
let isFirstWrite = true;

function sleep(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

async function handleConsentModal(page) {
  const selectors = [
    'button[data-testid="uc-accept-all-button"]',
    'button[aria-label="Accept all"]',
    'button:has-text("Alle akzeptieren")',
    'button:has-text("Accept all")',
    'button:has-text("OK")'
  ];
  for (const sel of selectors) {
    try {
      await page.click(sel, { timeout: 3000 });
      await sleep(1000);
      return;
    } catch {}
  }
}

async function extractCarDetails(page) {
  return await page.evaluate(() => {
    function getDdValue(labelText) {
      const dts = Array.from(document.querySelectorAll('dt'));
      for (const dt of dts) {
        if (dt.textContent.trim().toLowerCase().includes(labelText.toLowerCase())) {
          const dd = dt.nextElementSibling;
          if (dd?.tagName.toLowerCase() === 'dd') return dd.textContent.trim();
        }
      }
      return '';
    }
    
    function getDataGridValue(labelText) {
      const rows = Array.from(document.querySelectorAll('[data-testid*="vehicle-detail"] dt, .DataGrid dt'));
      for (const dt of rows) {
        if (dt.textContent.trim().toLowerCase().includes(labelText.toLowerCase())) {
          const dd = dt.nextElementSibling;
          return dd ? dd.textContent.trim() : '';
        }
      }
      return '';
    }
    
    return {
      vehicle_condition: getDdValue('Vehicle condition') || getDataGridValue('Vehicle condition'),
      category: getDdValue('Category') || getDataGridValue('Category'),
      model_range: getDdValue('Model range'),
      availability: getDdValue('Availability'),
      mileage: getDdValue('Mileage'),
      cubic_capacity: getDdValue('Cubic capacity'),
      drive_type: getDdValue('Drive type'),
      fuel: getDdValue('Fuel'),
      number_of_seats: getDdValue('Number of seats'),
      door_count: getDdValue('Door count'),
      transmission: getDdValue('Transmission'),
      first_registration: getDdValue('First registration'),
      number_of_owners: getDdValue('Number of vehicle owners'),
      hu: getDdValue('HU'),
      climatisation: getDdValue('Climatisation'),
      airbags: getDdValue('Airbags'),
      interior_design: getDdValue('Interior design'),
      cylinders: getDdValue('Cylinders')
    };
  });
}

function carToCsvRow(car) {
  // Store data as-is without translation
  return HEADERS.map(header => {
    let value = car[header] ?? '';
    const str = String(value).replace(/"/g, '""');
    return /[,\"\n]/.test(str) ? `"${str}"` : str;
  }).join(',');
}

function appendCarToCsv(car) {
  const row = carToCsvRow(car);
  try {
    if (isFirstWrite) {
      fs.writeFileSync(csvFilePath, '\ufeff' + HEADERS.join(',') + '\n' + row + '\n', 'utf8');
      isFirstWrite = false;
      console.log(`📄 CSV開始（${HEADERS.length}項目）`);
    } else {
      fs.appendFileSync(csvFilePath, row + '\n', 'utf8');
    }
  } catch (e) {
    console.error('CSV書き込みエラー:', e.message);
  }
}

async function clearBrowserState(context) {
  if (!context) return;
  try {
    console.log('🧹 ブラウザ状態をクリア中...');
    // Clear cookies
    await context.clearCookies().catch(() => {});
    // Clear permissions
    await context.clearPermissions().catch(() => {});
    // Clear all pages' storage
    const pages = context.pages();
    for (const page of pages) {
      await page.evaluate(() => {
        localStorage.clear();
        sessionStorage.clear();
      }).catch(() => {});
    }
    console.log('✅ ブラウザ状態クリア完了');
  } catch (e) {
    console.warn('⚠️ ブラウザ状態クリアエラー:', e.message);
  }
}

async function safeCloseContext() {
  if (!currentContext) return;
  console.log('🔄 コンテキスト終了...');
  try {
    const pages = currentContext.pages();
    for (const page of pages) await page.close().catch(() => {});
    await Promise.race([
      currentContext.close(),
      sleep(10000).then(() => console.warn('⚠️ コンテキストタイムアウト'))
    ]);
  } catch (e) {
    console.warn('コンテキスト終了エラー:', e.message);
  } finally {
    currentContext = null;
    consecutiveEmpty = 0;
  }
  console.log('✅ コンテキスト終了完了');
}

async function getOrCreateContext() {
  if (currentContext) return { context: currentContext };
  
  // Use single persistent folder instead of creating new ones
  const userDataDir = PERSISTENT_USER_DATA_DIR;
  if (!fs.existsSync(userDataDir)) {
    fs.mkdirSync(userDataDir, { recursive: true });
  }
  
  const result = await launchBrowser(userDataDir);
  currentContext = result.context;
  console.log(`🆕 コンテキスト作成 (再利用可能フォルダ)`);
  return result;
}

async function resetBrowserContext() {
  // Clear browser state and close context, then create a new one
  if (currentContext) {
    await clearBrowserState(currentContext);
    await safeCloseContext();
  }
  // Context will be recreated on next getOrCreateContext() call
}

async function launchBrowser(userDataDir) {
  try {
    const launchOptions = {
      headless: true,
      userDataDir,
      channel: 'chrome',
      args: [
        '--no-sandbox',
        '--disable-setuid-sandbox',
        '--disable-dev-shm-usage',
        '--disable-blink-features=AutomationControlled',
        '--disable-extensions',
        '--no-first-run'
      ]
    };

    const context = await Promise.race([
      chromium.launchPersistentContext(userDataDir, launchOptions),
      sleep(30000).then(() => { throw new Error('ブラウザ起動タイムアウト'); })
    ]);
    
    console.log(`✅ ブラウザ起動成功`);
    return { context };
  } catch (e) {
    console.error(`❌ ブラウザ起動失敗:`, e.message);
    throw new Error('ブラウザ起動失敗');
  }
}

async function isAccessDenied(response) {
  if (!response) return false;
  try {
    const status = response.status();
    return [403, 429, 503, 401].includes(status);
  } catch {
    return false;
  }
}

async function fetchCarDataWithRetry(car, currentIndex) {
  let urlRetries = 0;
  let retriesSoFar = getStage2Stmt.get(car.detail_url)?.retries ?? 0;
  const recordStage2 = (status, lastError) => {
    upsertStage2Stmt.run({
      detail_url: car.detail_url,
      status,
      retries: retriesSoFar,
      lastError: lastError || null,
      updatedAt: nowIso(),
      lastAttemptAt: nowIso()
    });
  };
  
  while (urlRetries < MAX_RETRIES_PER_URL) {
    urlRetries++;
    console.log(`🔄 URLリトライ ${urlRetries}/${MAX_RETRIES_PER_URL}: ${car.detail_url.slice(0, 80)}...`);
    
    let detailPage = null;
    try {
      recordStage2('running', null);
      const { context } = await getOrCreateContext();
      detailPage = await context.newPage();

      const response = await Promise.race([
        detailPage.goto(car.detail_url, { waitUntil: 'domcontentloaded', timeout: 60000 }),
        sleep(60000).then(() => { throw new Error('ページ読み込みタイムアウト（60秒）'); })
      ]);

      if (await isAccessDenied(response)) {
        console.warn(`🚫 アクセス拒否`);
        retriesSoFar++;
        recordStage2('failed', 'access denied');
        await detailPage.close();
        await sleep(5000);
        continue;
      }

      const hasContent = await detailPage.waitForSelector('dt, dd, h1', { timeout: 10000 }).catch(() => false);
      if (!hasContent) {
        consecutiveEmpty++;
        console.warn(`🚫 コンテンツなし (${consecutiveEmpty}/${MAX_CONSECUTIVE_EMPTY})`);
        retriesSoFar++;
        recordStage2('failed', 'empty content');
        await detailPage.close();
        if (consecutiveEmpty >= MAX_CONSECUTIVE_EMPTY) {
          await resetBrowserContext();
        }
        await sleep(5000);
        continue;
      }

      consecutiveEmpty = 0;
      await handleConsentModal(detailPage);
      await sleep(4000 + Math.random() * 3000);
      
      const details = await extractCarDetails(detailPage);
      Object.assign(car, details);

      upsertDetailsStmt.run({
        detail_url: car.detail_url,
        data_json: JSON.stringify(details),
        scrapedAt: nowIso()
      });
      recordStage2('ok', null);
      
      await detailPage.close();
      console.log(`✅ 取得成功: ${car.car_name}`);
      return car;

    } catch (e) {
      console.warn(`💥 エラー: ${e.message}`);
      retriesSoFar++;
      recordStage2('failed', e.message);
      await detailPage?.close().catch(() => {});
      if (e.message.includes('TIMED_OUT') || e.message.includes('net::ERR')) {
        await resetBrowserContext();
      }
      await sleep(5000);
    }
  }
  
  console.error(`💥 ${MAX_RETRIES_PER_URL}回リトライ失敗 → スキップ: ${car.detail_url}`);
  recordStage2('failed', 'max retries exceeded');
  return null;
}

// 🎯 メイン実行
(async () => {

  await logNetworkIp();
  const startIndex = 0;
  let cachedCount = 0;
  let scrapedCount = 0;
  let failedCount = 0;
  console.log(`📍 開始: ${startIndex}/${carList.length}`);

  try {
    for (let i = startIndex; i < carList.length; i++) {
      const car = carList[i];

      const existing = getDetailsStmt.get(car.detail_url);
      if (existing?.data_json) {
        try {
          Object.assign(car, JSON.parse(existing.data_json));
        } catch {}
        cachedCount++;
        successCount++;
        appendCarToCsv(car);
        console.log(`✅ [${i + 1}/${carList.length}] (cached) ${car.car_name} (成功:${successCount})`);
        if ((i + 1) % BATCH_SIZE === 0) {
          console.log('🔄 定期リフレッシュ');
          await resetBrowserContext();
        }
        await sleep(3000 + Math.random() * 3000);
        continue;
      }
      
      const result = await fetchCarDataWithRetry(car, i);
      
      if (result) {
        scrapedCount++;
        successCount++;
        appendCarToCsv(result);
        
        console.log(`✅ [${i + 1}/${carList.length}] ${result.car_name} (成功:${successCount})`);
      } else {
        failedCount++;
        console.log(`⏭️  [${i + 1}/${carList.length}] スキップ`);
      }
      
      if ((i + 1) % BATCH_SIZE === 0) {
        console.log('🔄 定期リフレッシュ');
        await resetBrowserContext();
      }
      
      await sleep(3000 + Math.random() * 3000);
    }
  } finally {
    await safeCloseContext();
    
    // Clean up persistent browser context folder (optional - comment out if you want to keep it)
    if (fs.existsSync(PERSISTENT_USER_DATA_DIR)) {
      try {
        fs.rmSync(PERSISTENT_USER_DATA_DIR, { recursive: true, force: true });
        console.log('🧹 ブラウザコンテキストフォルダを削除しました');
      } catch (e) {
        console.warn('⚠️  ブラウザコンテキストフォルダ削除エラー:', e.message);
      }
    }
  }
  
  console.log(`\n🎉 処理完了！`);
  console.log(`✅ 成功: ${successCount}/${carList.length}件`);
  console.log(`📋 失敗: ${failedCount}件`);
  console.log(`🧠 キャッシュ: ${cachedCount}件`);
  console.log(`🕷️  新規取得: ${scrapedCount}件`);
  console.log(`📄 CSV: ${path.basename(csvFilePath)} (${HEADERS.length}項目)`);
})();

import 'dotenv/config';
import { chromium } from 'playwright';
import path from 'path';
import { fileURLToPath } from 'url';
import { getDb } from './db/index.js';
const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const [,, modelName, modelCode] = process.argv;

const SEARCH_URL_BASE =
  'https://suchen.mobile.de/fahrzeuge/search.html?con=USED&dam=false&fr=1900%3A2005&isSearchRequest=true&ms={car_model}&ref=srp&s=Car&vc=Car&pageNumber={PAGE}&lang=en';
const MAX_PAGES = 100;

async function extractCarDataFromPage(page) {
  return await page.evaluate(() => {
    const containers = document.querySelectorAll('div.mN_WC');
    return Array.from(containers).map(container => {
      const carNameElement = container.querySelector('span.eO87w');
      const priceElement = container.querySelector('span[data-testid="price-label"]');
      const imageElement = container.querySelector('img.Qj_9F');
      const linkElement = container.querySelector('a.FWtU1.YIC4W.rqEvz') || container.querySelector('a[data-testid^="result-listing-"]');
      const carName = carNameElement ? carNameElement.textContent.trim() : '';
      const maker = carName ? carName.split(' ')[0] : '';
      let detail_url = linkElement ? linkElement.getAttribute('href') : null;
      if (detail_url && !detail_url.startsWith('http')) {
        detail_url = 'https://suchen.mobile.de' + detail_url;
      }
      return {
        car_name: carName,
        maker: maker,
        price: priceElement ? priceElement.textContent.trim() : null,
        image: imageElement ? imageElement.getAttribute('src') : null,
        detail_url: detail_url
      };
    });
  });
}

(async () => {
  const db = getDb();
  const nowIso = () => new Date().toISOString();

  const getProgressStmt = db.prepare(
    'SELECT modelName, modelCode, lastPage, totalCars, status FROM stage1_progress WHERE modelName = ?'
  );
  const upsertProgressStmt = db.prepare(`
    INSERT INTO stage1_progress (modelName, modelCode, lastPage, totalCars, status, updatedAt)
    VALUES (@modelName, @modelCode, @lastPage, @totalCars, @status, @updatedAt)
    ON CONFLICT(modelName) DO UPDATE SET
      modelCode = excluded.modelCode,
      lastPage = excluded.lastPage,
      totalCars = excluded.totalCars,
      status = excluded.status,
      updatedAt = excluded.updatedAt
  `);
  const upsertListingStmt = db.prepare(`
    INSERT INTO listings (modelName, detail_url, car_name, maker, price, image, createdAt, updatedAt)
    VALUES (@modelName, @detail_url, @car_name, @maker, @price, @image, @createdAt, @updatedAt)
    ON CONFLICT(detail_url) DO UPDATE SET
      modelName = excluded.modelName,
      car_name = excluded.car_name,
      maker = excluded.maker,
      price = excluded.price,
      image = excluded.image,
      updatedAt = excluded.updatedAt
  `);
  const countListingsStmt = db.prepare('SELECT COUNT(*) AS cnt FROM listings WHERE modelName = ?');

  const launchOptions = {
    channel: 'chrome',
    headless: true,
  };

  console.log(`\n=== ${modelName} (${modelCode}) のスクレイピング開始 ===`);

  const existingProgress = getProgressStmt.get(modelName);
  if (existingProgress?.status === 'done') {
    console.log(`[SKIP] ${modelName} is already done in DB`);
    process.exit(0);
  }

  let startPage = (existingProgress?.lastPage ?? 0) + 1;
  if (startPage < 1) startPage = 1;
  let lastPage = existingProgress?.lastPage ?? 0;
  console.log(`[RESUME] ページ ${startPage} から再開します（最後に処理したページ: ${existingProgress?.lastPage ?? 0}）`);

  // ブラウザ起動時のタイムアウトを短縮（30秒）
  let browser;
  try {
    browser = await Promise.race([
      chromium.launchPersistentContext('', launchOptions),
      new Promise((_, reject) => setTimeout(() => reject(new Error('Browser launch timeout')), 30000))
    ]);
  } catch (err) {
    console.error(`[ERROR] Failed to launch browser for ${modelName}:`, err.message);
    upsertProgressStmt.run({
      modelName,
      modelCode,
      lastPage: existingProgress?.lastPage ?? 0,
      totalCars: existingProgress?.totalCars ?? 0,
      status: 'failed',
      updatedAt: nowIso()
    });
    process.exit(1);
  }

  let consecutiveEmptyPages = 0;
  const MAX_CONSECUTIVE_EMPTY = 2; // 連続で2ページ空なら終了

  // 既に処理済みのページをスキップ
  for (let pageNum = startPage; pageNum <= MAX_PAGES; pageNum++) {
    const page = await browser.newPage();
    const url = SEARCH_URL_BASE
      .replace('{car_model}', modelCode)
      .replace('{PAGE}', pageNum);

    console.log(`Fetching page: ${pageNum} -> ${url}`);

    try {
      // タイムアウトを30秒に短縮
      await Promise.race([
        page.goto(url, { waitUntil: 'domcontentloaded', timeout: 30000 }),
        new Promise((_, reject) => setTimeout(() => reject(new Error('Page load timeout')), 30000))
      ]);
      
      // Cookie同意モーダル処理（無ければスキップ）
      await page.click('button[data-testid="uc-accept-all-button"]', { timeout: 3000 }).catch(() => {});
      
      // 結果が非同期ロードされるのを待つ
      const hasContent = await page.waitForSelector('div.mN_WC', { timeout: 10000 }).catch(() => false);
      
      if (!hasContent) {
        console.error(`[ERROR] Page ${pageNum} did not load content properly`);
        consecutiveEmptyPages++;
        await page.close();
        if (consecutiveEmptyPages >= MAX_CONSECUTIVE_EMPTY) {
          throw new Error('Multiple consecutive empty pages - content may not be available');
        }
        continue;
      }
      
      await new Promise(r => setTimeout(r, 3000 + Math.random() * 3000));
      const cars = await extractCarDataFromPage(page);

      console.log('Found:', cars.length, 'cars');

      if (cars.length === 0) {
        consecutiveEmptyPages++;
        await page.close();
        if (consecutiveEmptyPages >= MAX_CONSECUTIVE_EMPTY) {
          break; // 正常な終了（データが終わった）
        }
        continue;
      }

      consecutiveEmptyPages = 0; // リセット

      const createdAt = nowIso();
      const updatedAt = createdAt;
      const tx = db.transaction((items) => {
        for (const car of items) {
          if (!car?.detail_url) continue;
          upsertListingStmt.run({
            modelName,
            detail_url: car.detail_url,
            car_name: car.car_name || null,
            maker: car.maker || null,
            price: car.price || null,
            image: car.image || null,
            createdAt,
            updatedAt
          });
        }
      });
      tx(cars);

      const totalCars = countListingsStmt.get(modelName)?.cnt ?? 0;
      lastPage = pageNum;
      upsertProgressStmt.run({
        modelName,
        modelCode,
        lastPage: pageNum,
        totalCars,
        status: 'running',
        updatedAt: nowIso()
      });
      
      await page.close();
    } catch (err) {
      console.error(`Error on ${modelName} page ${pageNum}:`, err.message);
      await page.close().catch(() => {});

      const totalCars = countListingsStmt.get(modelName)?.cnt ?? (existingProgress?.totalCars ?? 0);
      lastPage = Math.max(0, pageNum - 1);
      upsertProgressStmt.run({
        modelName,
        modelCode,
        lastPage,
        totalCars,
        status: 'failed',
        updatedAt: nowIso()
      });
      
      await browser.close().catch(() => {});
      process.exit(1); // batchRunner.jsが進捗管理（再試行）
    }
  }

  await browser.close();
  
  // 結果が空の場合もエラーとして扱う
  const finalTotal = countListingsStmt.get(modelName)?.cnt ?? 0;
  if (finalTotal === 0) {
    console.error(`[ERROR] No cars extracted for ${modelName}`);
    upsertProgressStmt.run({
      modelName,
      modelCode,
      lastPage: existingProgress?.lastPage ?? 0,
      totalCars: 0,
      status: 'failed',
      updatedAt: nowIso()
    });
    process.exit(1);
  }
  
  upsertProgressStmt.run({
    modelName,
    modelCode,
    lastPage,
    totalCars: finalTotal,
    status: 'done',
    updatedAt: nowIso()
  });

  console.log(`${modelName}: 抽出完了 (${finalTotal} 件)`);
  process.exit(0); // batchRunner.jsが進捗管理
})();

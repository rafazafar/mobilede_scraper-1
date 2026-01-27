# Mobile.de スクレイパー

Mobile.de の検索結果から詳細ページの URL を抽出し、その詳細情報をスクレイピングして CSV に出力するための Node.js スクリプト群です。


## スクリプト構成

- `listings_scraper.js`  
  検索結果ページから車両詳細ページの URL を一覧抽出します。

- `details_scraper.js`  
  `listings_scraper.js` で取得した詳細ページ URL を基に、各ページをスクレイピングし、結果を CSV に出力します。

- `batchRunner.js`  
  複数の車種モデルを並列で処理するオーケストレーターです。

## 状態管理 (SQLite)

本プロジェクトは **ローカルの SQLite ファイル (`state.db`)** に進捗・URL一覧などの状態を保存します（後で本番DBに置き換えやすい形）。

- **Stage 1**: `stage1_progress` / `listings` に保存
- **Stage 2**: `stage2_progress` / `car_details` に保存

※ 以前の `input/` と `extraction_progress/` は **レガシー**（今は使用しません）。


## 前提環境

- Node.js 18 以上
- npm もしくは yarn

## インストール

```bash
git clone https://github.com/Cotin1029/mobilede_scraper.git
cd mobilede_scraper
npm install


## 実行方法

```bash
# 推奨: 全工程を自動実行（Stage 1 → Stage 2）
node batchRunner.js

# または、個別に実行する場合:
# Stage 1: 詳細ページの URL を一覧抽出（単一モデル）
node listings_scraper.js <modelName> <modelCode>

# Stage 2: ページ URLをスクレイピングし、CSV作成
node details_scraper.js
```

## 注意事項

- Mobile.de の利用規約・robots.txt を確認した上で利用してください。
- アクセス頻度が高すぎるとブロックされる可能性があります。必要に応じてディレイやプロキシを設定してください。


---

# Mobile.de Scraper (English)

This project provides Node.js scripts to extract vehicle detail URLs from Mobile.de search results and scrape each detail page into a CSV file.

## Scripts

- `listings_scraper.js`  
  Extracts vehicle detail page URLs from a search result page.

- `details_scraper.js`  
  Scrapes each detail page based on the extracted URLs and exports the data as a CSV file.

- `batchRunner.js`  
  Orchestrator that processes multiple car models in parallel.

## Requirements

- Node.js 18 or later
- npm or yarn

## Installation

```bash
git clone https://github.com/Cotin1029/mobilede_scraper.git
cd mobilede_scraper
npm install

## Usage
```bash
# Recommended: Run full pipeline automatically (Stage 1 → Stage 2)
node batchRunner.js

# Control max concurrent Playwright browsers (Stage 1)
MAX_PLAYWRIGHT_BROWSERS=2 node batchRunner.js

# Or, run stages individually:
# Stage 1: Extract detail URLs (single model)
node listings_scraper.js <modelName> <modelCode>

# Stage 2: Scrape detail pages
node details_scraper.js
```
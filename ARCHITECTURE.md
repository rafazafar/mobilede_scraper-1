# Mobile.de Scraper Architecture

## Current Flow (2-Stage Process)

```
┌─────────────────┐
│  batchRunner.js │  ← Orchestrator (parallel execution)
└────────┬────────┘
         │ spawns multiple processes
         ▼
┌─────────────────────┐
│ listings_scraper.js │  ← Stage 1: Listings Scraper
│                     │     • Scrapes search result pages
└──────────┬──────────┘     • Extracts: car_name, price, maker, image, detail_url
           │                • Output: input/{modelName}.json
           │                • Uses: playwright
           │                • Progress: extraction_progress/{modelName}_progress.json
           │
           ▼
    [input/*.json files]
           │
           ▼
┌─────────────────┐
│ details_scraper.js│  ← Stage 2: Detail Scraper
└─────────┬───────┘     • Reads all input/*.json files
          │             • Visits each car's detail_url
          │             • Extracts full details (mileage, fuel, etc.)
          │             • Output: output/mobilede_output_*.csv
          │             • Uses: playwright
          │             • Progress: output/progress.json
          ▼
    [Final CSV file]
```

## File Roles

### `batchRunner.js`
- **Purpose**: Orchestrates both Stage 1 and Stage 2 of the scraping pipeline
- **Input**: `models.json` (car models to scrape)
- **Output**: 
  - Stage 1: Spawns `listings_scraper.js` processes (parallel)
  - Stage 2: Automatically runs `details_scraper.js` after Stage 1 completes
- **Progress**: `progress.json` (tracks which models are done/failed in Stage 1)
- **Features**: 
  - Retry logic, timeout handling, parallel execution for Stage 1
  - Automatic progression to Stage 2 after Stage 1 completes
  - Validates that listing files exist before running Stage 2

### `listings_scraper.js` (Stage 1)
- **Purpose**: Scrapes search result pages for a single car model
- **Input**: CLI args `modelName`, `modelCode`
- **Output**: `input/{modelName}.json` (array of car listings with basic info)
- **Progress**: `extraction_progress/{modelName}_progress.json`
- **Library**: `playwright`
- **What it does**: 
  - Paginates through search results
  - Extracts basic car info from listing cards
  - Saves progress incrementally

### `details_scraper.js` (Stage 2)
- **Purpose**: Enriches car listings with detailed information
- **Input**: All `input/*.json` files
- **Output**: `output/mobilede_output_*.csv` (final enriched data)
- **Progress**: `output/progress.json`
- **Library**: `playwright`
- **What it does**:
  - Loads all listings from input files
  - Visits each car's detail page
  - Extracts detailed specs (mileage, fuel, transmission, etc.)
  - Combines basic + detailed info into CSV

## Issues & Redundancy

### 1. **Inconsistent Libraries** ✅ FIXED
- `listings_scraper.js` uses `playwright` 1.55.1
- `details_scraper.js` uses `playwright` 1.55.1
- **Status**: Both now use the same library

### 2. **Proxy Handling** ✅ FIXED
- `batchRunner.js`: No proxy support (removed)
- `listings_scraper.js`: No proxy support (removed)
- `details_scraper.js`: No proxy support (removed)
- **Status**: Proxy support removed across the pipeline

### 3. **Naming** ✅ FIXED
- `listings_scraper.js` - clearly Stage 1 (listings)
- `details_scraper.js` - clearly Stage 2 (details)
- **Status**: Names now reflect their purpose

### 4. **Progress Tracking**
- `batchRunner.js` → `progress.json` (model-level)
- `listings_scraper.js` → `extraction_progress/{modelName}_progress.json` (page-level)
- `details_scraper.js` → `output/progress.json` (car-level)
- **Note**: Three different progress systems for different granularities

### 5. **Output Directory Naming**
- `listings_scraper.js` writes to `input/` (intermediate output)
- `details_scraper.js` reads from `input/` and writes to `output/`
- **Note**: `input/` is actually intermediate output, not input (could be renamed for clarity)

## Recommended Improvements

### Option 1: Keep 2-Stage (Clean Up)
1. ✅ Rename files for clarity:
   - `mobilede_extractor.js` → `listings_scraper.js`
   - `mobilede_main.js` → `details_scraper.js`
2. ✅ Standardize on one library (`playwright` 1.55.1)
3. ✅ Remove proxy arg from `listings_scraper.js` (already done in batchRunner)
4. Rename `input/` → `listings/` or `intermediate/` for clarity (optional)

### Option 2: Merge into One Script
- Combine both stages into a single script that:
  1. Scrapes listings
  2. Immediately scrapes details
  3. Outputs CSV
- **Pros**: Simpler, no intermediate files
- **Cons**: Less resumable, harder to parallelize

### Option 3: Keep Separate but Improve
- Keep 2-stage architecture (good for resumability)
- Fix naming and consistency issues
- Add a unified progress dashboard

## Current Usage

```bash
# Run both stages automatically (orchestrated)
node batchRunner.js

# Or run stages individually if needed:
# Stage 1 only: node listings_scraper.js <modelName> <modelCode>
# Stage 2 only: node details_scraper.js
```

**Note**: `batchRunner.js` now automatically runs Stage 2 after Stage 1 completes, making it a true orchestrator for the entire pipeline.

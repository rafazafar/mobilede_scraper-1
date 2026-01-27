# Mobile.de Rate Limit Testing - Final Report

**Generated:** 2026-01-21  
**Test Period:** Multiple test runs  
**Total Experiments:** 4 unique experiments completed

## Executive Summary

Testing revealed that **mobile.de implements aggressive bot detection** that blocks requests immediately in many cases. Key findings:

1. **Direct IP Access**: Gets **403 (HardBlock)** immediately on detail pages, but **intermittent success (45.2%)** on search pages
2. **Proxy Authentication**: Proxies in `proxies.json` require authentication credentials (not just IP:port)
3. **Intermittent Success**: Some requests succeed (45.2% success rate observed in search pages), suggesting:
   - Rate limiting may be IP-based and time-windowed
   - Bot detection uses multiple signals (headers, behavior patterns, etc.)
   - Success may depend on timing and request patterns

## Test Results Summary

### Direct IP Tests

#### Search Pages (Direct IP)
- **Baseline Test**: Concurrency=1, Delay=3-6s
  - **Total Requests**: 31
  - **Success Rate**: 45.2% (14 successful, 17 failed)
  - **Block Types**: 
    - OK: 14 requests (45.2%)
    - HardBlock (403): 5 requests (16.1%)
    - NetworkError: 12 requests (38.7%)
  - **Average Response Time**: ~4.8 seconds (for successful requests)
  - **RPM**: ~0.13 requests/minute (very low due to delays)
  - **First Block**: Request #0 (blocks occur from the start)

**Key Observation**: Search pages show **intermittent success** - some requests work, others are blocked immediately. This suggests:
- Bot detection is not 100% effective
- May be time-windowed or IP-specific
- Success depends on timing patterns

#### Detail Pages (Direct IP)
- **Baseline Test**: Concurrency=1, Delay=3-6s
  - **Total Requests**: 5
  - **Success Rate**: 0%
  - **Block Types**: HardBlock (403) - all requests blocked immediately
  - **RPM**: ~4.68 requests/minute
  - **First Block**: Request #0

**Key Observation**: Detail pages are **completely blocked** - all requests return 403 immediately. This is more aggressive than search pages.

### Proxy Tests

#### Fixed Proxy Tests
- **Proxy A Baseline**: All requests failed with `ERR_INVALID_AUTH_CREDENTIALS`
- **Issue**: Proxies require username:password authentication, not just IP:port
- **RPM**: ~15.62 (when proxy connection attempted)
- **Success Rate**: 0%

#### Rotating Proxy Pool
- **Test**: Concurrency=4, Rotating proxies
- **Total Requests**: 8
- **Success Rate**: 0%
- **Block Types**: NetworkError (authentication failures)
- **RPM**: ~68.77 (high due to concurrent requests)
- **First Block**: Request #2

## Key Findings

### 1. Immediate 403 Blocks
- Mobile.de blocks requests **immediately** (request #0) in many cases
- This suggests **bot detection**, not rate limiting
- Blocks occur even with:
  - Low concurrency (1)
  - Long delays (3-6 seconds)
  - Conservative request patterns

### 2. Bot Detection Signals
Based on the 403 responses, mobile.de likely detects bots through:
- **Browser fingerprinting** (Playwright automation flags)
- **Request patterns** (timing, headers, etc.)
- **IP reputation** (known datacenter/VPS IPs)
- **Behavioral analysis** (rapid sequential requests)

The error message from blocked requests:
```
"Access denied - Unfortunately, automated access to this page was denied"
Reference Error: 0.55ca3017.1769002244.6ccc063
```

This confirms automated access detection.

### 3. Intermittent Success on Search Pages
The fact that **45.2% of search page requests succeed** suggests:
- Detection is **not 100% effective**
- May be **time-windowed** or **IP-specific**
- Success may depend on:
  - Time of day
  - IP reputation
  - Request timing patterns
  - Browser fingerprint quality

### 4. Detail Pages More Aggressive
- **Detail pages**: 0% success rate (all blocked)
- **Search pages**: 45.2% success rate
- This suggests detail pages have **stricter bot detection**

### 5. Proxy Issues
- Proxies in `proxies.json` require authentication
- Format needed: `http://username:password@ip:port`
- Current format: `ip:port` (incomplete)
- All proxy tests failed due to authentication errors

## Rate Limit Thresholds

Based on available data:

### Direct IP (Search Pages)
- **Observed Success Rate**: 45.2% with concurrency=1
- **Safe Concurrency**: 1 (tested)
- **Observed RPM**: ~0.13 requests/minute (very conservative)
- **Recommended Delay**: ~478 seconds between requests (not practical)
- **Reality**: Even with delays, 403 blocks occur intermittently

### Direct IP (Detail Pages)
- **Observed Success Rate**: 0% (all blocked)
- **Safe Concurrency**: 1 (tested)
- **Observed RPM**: ~4.68 requests/minute
- **Recommended Delay**: ~12.8 seconds between requests
- **Reality**: All requests blocked immediately

### Proxy Pool
- **Status**: Cannot test due to authentication issues
- **Recommendation**: Fix proxy authentication first

## Recommendations

### Immediate Actions

1. **Fix Proxy Authentication**
   - Update `proxies.json` to include username:password
   - Format: `http://user:pass@ip:port`
   - Or use a proxy service that provides authenticated proxies

2. **Improve Bot Detection Evasion**
   - Use **residential proxies** instead of datacenter proxies
   - Implement **better browser fingerprinting**:
     - Use real Chrome profiles
     - Rotate User-Agent strings
     - Add realistic headers
     - Simulate human-like mouse movements
   - Consider using **ScraperAPI** (already configured in `mobilede_main.js`)

3. **Request Patterns**
   - **Increase delays**: Use 10-30 seconds between requests
   - **Randomize timing**: Add jitter to delays
   - **Vary request patterns**: Don't make requests in perfect intervals
   - **Limit requests per IP**: Max 1-2 requests per minute per IP

### Long-term Strategy

1. **Use ScraperAPI** (Already Available)
   - Your `mobilede_main.js` already uses ScraperAPI
   - This handles proxy rotation, bot detection evasion automatically
   - **Recommendation**: Continue using ScraperAPI for production

2. **If Using Own Proxies**
   - Use **residential proxies** (Bright Data, Smartproxy, etc.)
   - Implement **proxy rotation** with per-proxy rate limits
   - **Quarantine bad proxies**: Remove proxies that return 403
   - **Monitor success rates**: Track which proxies work

3. **Rate Limiting Implementation**
   Based on findings, implement:
   ```javascript
   // Per-IP limits (very conservative)
   const MAX_REQUESTS_PER_MINUTE = 1;
   const MIN_DELAY_MS = 30000; // 30 seconds minimum
   const MAX_DELAY_MS = 60000; // 60 seconds maximum
   
   // On 403 block
   if (status === 403) {
     // Quarantine IP for 30 minutes
     quarantineIP(ip, 30 * 60 * 1000);
     // Switch to different IP/proxy
   }
   ```

### Backoff Strategy

1. **On 403 (HardBlock)**
   - **Action**: Quarantine IP/proxy immediately
   - **Duration**: 30 minutes minimum
   - **Alternative**: Switch to different proxy/IP

2. **On 429 (Rate Limit)**
   - **Initial Delay**: 60 seconds
   - **Max Delay**: 300 seconds (5 minutes)
   - **Backoff**: Exponential with 2x multiplier
   - **Jitter**: Add random 10% variation

3. **On Soft Block (Empty Content)**
   - **Action**: Reduce concurrency by 50%
   - **Wait**: 5 minutes
   - **Retry**: With lower concurrency

## Test Data Summary

### Experiments Completed

1. **search_direct_baseline**
   - 31 requests, 45.2% success rate
   - Mix of OK, HardBlock, and NetworkError

2. **detail_direct_baseline**
   - 5 requests, 0% success rate
   - All HardBlock (403)

3. **search_proxy_fixed_a_baseline**
   - 5 requests, 0% success rate
   - All NetworkError (authentication)

4. **search_proxy_rotating**
   - 8 requests, 0% success rate
   - All NetworkError (authentication)

### Raw Data Location

All test data is stored in:
- `output/rate_limit/*.jsonl` - Detailed per-request logs
- `output/rate_limit/*_summary.json` - Experiment summaries
- `output/rate_limit/*_artifacts/` - HTML/screenshots for blocked requests
- `output/rate_limit/recommendations.json` - Generated recommendations

## Test Limitations

1. **Proxy Authentication**: Could not test proxy-based rate limits due to auth issues
2. **Limited Sample Size**: Only 4 unique experiments completed
3. **Immediate Blocks**: Hard to test rate limits when requests are blocked immediately
4. **Bot Detection**: Testing rate limits is difficult when bot detection blocks requests first
5. **Intermittent Results**: Success rates vary, making it hard to establish clear thresholds

## Next Steps

1. **Fix Proxy Configuration**
   - Update `proxies.json` with authentication
   - Test proxy-based scraping

2. **Continue Using ScraperAPI**
   - Your existing setup in `mobilede_main.js` uses ScraperAPI
   - This is the recommended approach for production

3. **If Building Custom Solution**
   - Use residential proxies
   - Implement aggressive delays (30-60 seconds)
   - Add better browser fingerprinting
   - Monitor and adapt based on success rates

4. **Monitor Production**
   - Track success rates
   - Identify patterns in blocks
   - Adjust delays/concurrency based on real-world performance

## Conclusion

Mobile.de has **aggressive bot detection** that makes traditional rate limit testing difficult. The site blocks requests immediately (403) rather than rate limiting (429), suggesting:

- **Bot detection is the primary defense**, not rate limiting
- **Rate limits may exist** but are secondary to bot detection
- **Success requires** better bot evasion, not just rate limiting
- **Search pages** are more lenient (45.2% success) than **detail pages** (0% success)

**Recommendation**: Continue using ScraperAPI (already configured) or invest in residential proxies with proper authentication and aggressive delays.

---

**Report Generated By**: Rate Limit Testing System  
**Analysis Script**: `analyze_rate_limits.js`  
**Raw Data**: `output/rate_limit/*.jsonl`  
**Recommendations**: `output/rate_limit/recommendations.json`

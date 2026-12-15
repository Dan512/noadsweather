const functions = require('@google-cloud/functions-framework');
const zlib = require('zlib');

const CACHE = new Map(); // key: "pollen:lat,lon" or "forecast:<query>" → { at, data }
const CACHE_TTL_MS = 60 * 60 * 1000; // 1 hour (pollen data is daily; longer cache is fine)
// Open-Meteo's current conditions update every 15 min, so 10 min is never noticeably stale.
const FORECAST_TTL_MS = 10 * 60 * 1000;
const MAX_CACHE_ENTRIES = 1000; // prevent unbounded growth on long-lived instances

// Origin/Referer gate — CORS only protects browsers. Without this, any
// server-side caller can drain the metered Google Pollen API quota tied to
// our API key. OPTIONS preflight is whitelisted earlier (browsers may
// omit Origin on preflight).
const ALLOWED_HOSTS = new Set(['noadsweather.com', 'www.noadsweather.com']);

function isAllowedRequest(req) {
    const origin = req.headers.origin || '';
    const referer = req.headers.referer || '';
    try {
        if (origin) {
            const host = new URL(origin).hostname;
            if (ALLOWED_HOSTS.has(host)) return true;
        }
        if (referer) {
            const host = new URL(referer).hostname;
            if (ALLOWED_HOSTS.has(host)) return true;
        }
    } catch (e) { /* malformed URL — fall through to deny */ }
    return false;
}

// The Origin gate is only a header, which any script can send. So the paid
// Open-Meteo key buys nothing but the query shape the site itself sends: known
// parameters, one location, bounded size. A list of locations in one request
// would bill as many calls and fill the cache with huge answers.
const FORECAST_PARAMS = new Set(['latitude', 'longitude', 'current', 'hourly', 'daily',
    'temperature_unit', 'wind_speed_unit', 'precipitation_unit', 'pressure_unit',
    'timezone', 'forecast_days']);

function isForecastQuery(params) {
    const keys = [...params.keys()];
    const oneNumber = v => v.trim() !== '' && Number.isFinite(Number(v)); // "1,2" is NaN
    return keys.length === new Set(keys).size
        && keys.every(k => FORECAST_PARAMS.has(k))
        && oneNumber(params.get('latitude') || '')
        && oneNumber(params.get('longitude') || '')
        && Number(params.get('forecast_days') || 7) <= 16
        && String(params).length <= 1500;
}

function cacheSet(key, data) {
    // Evict oldest (insertion order) if at capacity
    if (CACHE.size >= MAX_CACHE_ENTRIES && !CACHE.has(key)) {
        CACHE.delete(CACHE.keys().next().value);
    }
    CACHE.set(key, { at: Date.now(), data });
}

// The forecast is ~18 KB of JSON; gzip makes it ~4 KB, as Open-Meteo itself sends it.
function sendForecast(req, res, data) {
    res.type('application/json').set('Vary', 'Accept-Encoding');
    if (/\bgzip\b/.test(req.headers['accept-encoding'] || '')) {
        res.set('Content-Encoding', 'gzip').send(data.gz);
    } else {
        res.send(data.text);
    }
}

functions.http('pollenProxy', async (req, res) => {
    // CORS
    res.set('Access-Control-Allow-Origin', 'https://noadsweather.com');
    res.set('Access-Control-Allow-Methods', 'GET, OPTIONS');
    res.set('Access-Control-Allow-Headers', 'Content-Type');
    res.set('Access-Control-Max-Age', '3600');
    if (req.method === 'OPTIONS') { res.status(204).send(''); return; }
    if (!isAllowedRequest(req)) { res.status(403).json({ error: 'Forbidden' }); return; }
    if (req.method !== 'GET') { res.status(405).json({ error: 'Method not allowed' }); return; }

    // Main forecast route: the browser sends its Open-Meteo query here so the
    // paid key (reserved servers) stays server-side. Without a key it uses the free API.
    if (req.query.type === 'forecast') {
        const params = new URL(req.originalUrl || req.url, 'http://localhost').searchParams;
        params.delete('type');
        params.delete('apikey');
        if (!isForecastQuery(params)) { res.status(400).json({ error: 'Unsupported forecast query' }); return; }
        const cacheKey = `forecast:${params}`;
        const cached = CACHE.get(cacheKey);
        // These two lines feed the forecast_cache_hit / forecast_cache_miss log-based metrics.
        // Keep them free of location and IP. A hit's age (seconds since the answer was
        // cached) tells reload loops (seconds) apart from different visitors (minutes).
        const age = cached ? Date.now() - cached.at : Infinity;
        if (age < FORECAST_TTL_MS) {
            console.log(`forecast-cache hit ${Math.round(age / 1000)}s`);
            sendForecast(req, res, cached.data);
            return;
        }
        console.log('forecast-cache miss');
        const key = process.env.OPEN_METEO_API_KEY;
        if (key) params.set('apikey', key);
        const host = key ? 'customer-api.open-meteo.com' : 'api.open-meteo.com';
        try {
            const upstream = await fetch(`https://${host}/v1/forecast?${params}`,
                { signal: AbortSignal.timeout(8000) });
            const text = await upstream.text();
            if (!upstream.ok) {
                console.error(`pollen-proxy: open-meteo status ${upstream.status}`);
                res.status(upstream.status).type('application/json').send(text);
                return;
            }
            const data = { text, gz: zlib.gzipSync(text) };
            cacheSet(cacheKey, data);
            sendForecast(req, res, data);
        } catch (err) {
            console.error('pollen-proxy: open-meteo error:', err?.name, err?.message);
            res.status(502).json({ error: 'Failed to fetch forecast' });
        }
        return;
    }

    const lat = parseFloat(req.query.lat);
    const lon = parseFloat(req.query.lon);
    if (!Number.isFinite(lat) || !Number.isFinite(lon) ||
        lat < -90 || lat > 90 || lon < -180 || lon > 180) {
        res.status(400).json({ error: 'valid lat/lon required' });
        return;
    }

    const cacheKey = `pollen:${lat.toFixed(2)},${lon.toFixed(2)}`;
    const cached = CACHE.get(cacheKey);
    if (cached && Date.now() - cached.at < CACHE_TTL_MS) {
        res.json(cached.data);
        return;
    }

    const apiKey = process.env.POLLEN_API_KEY;
    if (!apiKey) {
        console.error('pollen-proxy: POLLEN_API_KEY not set');
        res.status(500).json({ error: 'API key not configured' });
        return;
    }

    const url = `https://pollen.googleapis.com/v1/forecast:lookup?key=${apiKey}&location.latitude=${lat}&location.longitude=${lon}&days=1`;

    try {
        const controller = new AbortController();
        const timeout = setTimeout(() => controller.abort(), 5000);
        const upstream = await fetch(url, { signal: controller.signal });
        clearTimeout(timeout);

        if (!upstream.ok) {
            // Note: deliberately omit lat/lon so coordinates aren't persisted
            // alongside Cloud Run's auto-captured remoteIp.
            console.error(`pollen-proxy: upstream status ${upstream.status}`);
            if (cached) { res.json(cached.data); return; }
            res.status(502).json({ error: 'Failed to fetch pollen data' });
            return;
        }

        const data = await upstream.json();
        cacheSet(cacheKey, data);
        res.json(data);
    } catch (err) {
        console.error('pollen-proxy: upstream error:', err?.name, err?.message);
        if (cached) { res.json(cached.data); return; }
        res.status(500).json({ error: 'Failed to fetch pollen data' });
    }
});

#!/usr/bin/env node
// Run from anywhere:  node scripts/test.js
// No dependencies and no network. Checks three things:
//   1. every script parses,
//   2. what the search box resolves a query to (canned geocoder answers),
//   3. the forecast proxy accepts the query the site sends and rejects others.

const fs = require('fs');
const path = require('path');
const assert = require('assert');
const { execFileSync } = require('child_process');

const ROOT = path.resolve(__dirname, '..');
const read = f => fs.readFileSync(path.join(ROOT, f), 'utf8');
// Cut a block of top-level code out of a file, from one marker up to another.
function slice(src, from, to) {
    const a = src.indexOf(from), b = src.indexOf(to, a);
    assert(a >= 0 && b > a, `markers not found: "${from}" .. "${to}"`);
    return src.slice(a, b);
}

// 1. Syntax
for (const f of ['js/app.js', 'js/share.js', 'js/i18n.js', 'pollen-proxy/index.js', 'alerts-proxy/index.js', 'tally/index.js']) {
    execFileSync(process.execPath, ['--check', path.join(ROOT, f)]);
}

const app = read('js/app.js');

// 2. Search
const CC = { 'United States': 'US', France: 'FR', 'United Kingdom': 'GB', Canada: 'CA', Australia: 'AU', Argentina: 'AR', Spain: 'ES', Ireland: 'IE' };
const place = (name, admin1, country = 'United States') => ({ name, admin1, country, country_code: CC[country], latitude: 1, longitude: 2 });
const many = (name, n) => Array.from({ length: n }, (_, i) => place(name, `Region ${i}`, 'France'));
const city = (name, population, feature_code = 'PPL') => ({ ...place(name, ''), population, feature_code });
const GEOCODER = {
    'Green': [place('Greensboro', 'North Carolina'), place('Green', 'Ohio'), place('Green Bay', 'Wisconsin')],
    'Green Bay': [place('Green Bay', 'Wisconsin')],
    'Austin': [place('Austin', 'Texas'), place('Austin Park', 'Texas'), place('Austin', 'Minnesota'), place('Ardmore', 'Tennessee')],
    'Munchen': [place('Munich', 'Bavaria', 'Germany'), place('Münchenstein', 'Basel', 'Switzerland')],
    'Paris': [...many('Paris', 9), place('Paris', 'Texas'), place('Paris', 'Ohio')], // Ohio is number 11
    'Portland': [place('Portland', 'Oregon'), place('Portland', 'Maine')],
    'Portland ME': [place('Portland Meadows', 'Oregon')],
    'London': [place('London', 'England', 'United Kingdom'), place('London', 'Ontario', 'Canada')],
    'Perth': [place('Perth', 'Scotland', 'United Kingdom'), place('Perth', 'Western Australia', 'Australia')],
    'Vancouver': [place('Vancouver', 'Washington'), place('Vancouver', 'British Columbia', 'Canada')],
    'Charlotte': [place('Charlotte', 'Michigan'), place('Charlotte', 'North Carolina')],
    'Santa': [place('Santa Cruz de Tenerife', 'Canary Islands', 'Spain'), place('Santa Fe', 'Santa Fe', 'Argentina')],
    'Santa Fe': [place('Santa Fe', 'Santa Fe', 'Argentina'), place('Santa Fe', 'New Mexico')],
    'Santa Ana': [place('Santa Ana', 'California'), place('Santa Ana', 'Sonora', 'Mexico')],
    'Washington': [place('Washington', 'Pennsylvania'), place('Washington D.C.', 'District of Columbia')],
    'Sligo': [place('Sligo', 'Pennsylvania'), place('Sligo', 'Connacht', 'Ireland')],
    'Dublin': [place('Dublin', 'Ohio'), place('Dublin', 'Leinster', 'Ireland')],
    'Lifford': [place('Lifford', 'Ohio')],
    'chi': [city('Chiba', 980), city('China', 1406585, 'PCLI'), city('Yantai', 7102), city('Chicago', 2664)],
    '부산': [place('Pusan', 'Gyeongsangbuk-do', 'South Korea')],
    'nyc': [city('New York', 8804), city('Nyckleby', 1)],
};
let zipDown = []; // countries whose postal lookup fails
const ZIPS = { 'us/90210': 'Beverly Hills', 'mx/90210': 'San Mateo', 'gb/SW1A': 'Westminster', 'fi/00100': 'Helsinki' };
const fetchStub = async (url) => {
    const u = new URL(url);
    if (u.host === 'api.zippopotam.us') {
        const key = u.pathname.slice(1);
        if (zipDown.includes(key.slice(0, 2))) throw new TypeError('Failed to fetch');
        return ZIPS[key]
            ? { ok: true, json: async () => ({ places: [{ 'place name': ZIPS[key], latitude: '1', longitude: '2' }] }) }
            : { ok: false };
    }
    const name = u.searchParams.get('name'), lang = u.searchParams.get('language');
    if (lang !== 'en') return { ok: true, json: async () => ({ results: LOCAL[`${lang}:${name}`] }) };
    return { ok: true, json: async () => ({ results: GEOCODER[name]?.slice(0, u.searchParams.get('count')) }) };
};
// What the geocoder knows only when asked in that language.
const LOCAL = {
    'ru:Москва': [{ id: 1, name: 'Москва', admin1: 'Москва', country: 'Россия', country_code: 'RU' }],
    'ru:Париж': [{ id: 2, name: 'Париж', admin1: 'Иль-де-Франс', country: 'Франция', country_code: 'FR' },
        { id: 3, name: 'Париж', admin1: 'Техас', country: 'США', country_code: 'US' }],
    'ko:부산광역시': [{ id: 7, name: '부산광역시', admin1: '부산광역시', country: '대한민국', country_code: 'KR', population: 3285147 }],
    'ja:東京都': [{ id: 4, name: '東京都', admin1: '東京都', country: '日本', country_code: 'JP', population: 9733276 }],
    'ja:横浜': [{ id: 5, name: '横浜', admin1: '青森県', country: '日本', country_code: 'JP', population: 4412 }],
    'ja:横浜市': [{ id: 6, name: '横浜市', admin1: '神奈川県', country: '日本', country_code: 'JP', population: 3777491 }],
};
let siteLang = 'en';
const { geocode, searchBigCities, findPlaces } = new Function('fetch', 't', 'showLocationPicker', 'getCurrentLang',
    slice(app, 'const COUNTRY_NAMES', 'function normalizeCountry')
    + slice(app, 'function fetchTimeout', 'function showLocationPicker') + '; return { geocode, searchBigCities, findPlaces };'
)(fetchStub, key => key, async results => ({ picker: results.length }), () => siteLang);

async function testSearch() {
    const found = async q => { const r = await geocode(q); return r.picker ? `picker:${r.picker}` : `${r.name}, ${r.region}`; };
    const cases = {
        'Green Bay': 'Green Bay, Wisconsin', // last word is not a state
        'Austin TX': 'Austin, Texas',        // the park is not offered
        'Austin, MN': 'Austin, Minnesota',
        'Austin Texas': 'Austin, Texas',
        'Paris, TX': 'Paris, Texas',
        'Paris, Ohio': 'Paris, Ohio',        // only in the longer list
        'Paris, Narnia': 'picker:10',        // unknown region: ask, never guess
        'Paris': 'picker:10',
        'Portland ME': 'Portland, Maine',
        'Portland Oregon': 'Portland, Oregon',
        'London ON': 'London, Ontario',
        'London, UK': 'London, England',
        'London England': 'London, England',
        'Perth WA': 'Perth, Western Australia',
        'Vancouver WA': 'Vancouver, Washington',
        'Vancouver BC': 'Vancouver, British Columbia',
        'Charlotte North Carolina': 'Charlotte, North Carolina',
        'Santa Fe': 'picker:2',
        'Santa Fe NM': 'Santa Fe, New Mexico',
        'Santa Ana': 'picker:2',
        'Washington DC': 'Washington D.C., District of Columbia',
        'SW1A1AA': 'Westminster, ',
        'SW1A 1AA': 'Westminster, ',
        'F91 X293': 'Sligo, Connacht',
        'D02 X285': 'Dublin, Leinster',
        'D6W X285': 'Dublin, Leinster',
        '90210': 'picker:2',
    };
    for (const [q, want] of Object.entries(cases)) assert.strictEqual(await found(q), want, q);
    await assert.rejects(() => geocode('Nowhereville'), /locationNotFound/);
    await assert.rejects(() => geocode('F93 X293'), /locationNotFound/); // Lifford, but none in Ireland
    zipDown = ['sm'];
    assert.strictEqual(await found('90210'), 'picker:2');  // one country down: the rest still work
    zipDown = ['us'];
    assert.strictEqual(await found('90210'), 'picker:1');  // US down: Mexico is offered, not loaded
    zipDown = [];

    await assert.rejects(() => geocode('Москва'), /locationNotFound/); // English site
    siteLang = 'ru';
    assert.strictEqual((await geocode('Москва')).country, 'Russia');
    assert.strictEqual((await geocode('Париж, Франция')).country, 'France'); // country typed in Russian
    const texas = await geocode('Париж Техас');
    assert.strictEqual(`${texas.country}/${texas.localCountry}`, 'United States/США'); // units and NWS alerts need the English name
    assert.strictEqual(await found('Austin TX'), 'Austin, Texas');
    siteLang = 'ja';
    assert.strictEqual(await found('東京'), '東京都, 東京都');
    assert.strictEqual((await findPlaces('横浜')).places.map(p => p.name).join(), '横浜市,横浜'); // the big one first
    assert.strictEqual(await found('부산'), 'Pusan, Gyeongsangbuk-do'); // not known in Japanese: English is the backup
    siteLang = 'ko';
    assert.strictEqual(await found('부산'), '부산광역시, 부산광역시');    // the city, not the village English knows
    siteLang = 'en';

    const names = async q => (await findPlaces(q)).places.map(p => p.name).join();
    assert.strictEqual(await names('Austin T'), 'Austin,Austin Park');   // Ardmore, once called Austin, is hidden
    assert.strictEqual(await names('Austin'), 'Austin,Austin Park,Austin');
    assert.strictEqual(await names('Austin, Tennessee'), 'Ardmore');     // the only match: still offered
    assert.strictEqual(await names('Munchen'), 'Munich,Münchenstein');   // another spelling of the top place

    const big = async q => (await searchBigCities(q)).map(p => p.name).join();
    assert.strictEqual(await big('chi'), 'Chicago,Chiba,Yantai'); // by size, no country, other names last
    assert.strictEqual(await big('nyc'), 'New York,Nyckleby');    // alias stays first
}

// 3. Forecast proxy allowlist, against the query fetchOpenMeteo really builds
function testForecastQuery() {
    const isForecastQuery = new Function(
        slice(read('pollen-proxy/index.js'), 'const FORECAST_PARAMS', 'function cacheSet') + '; return isForecastQuery;'
    )();
    const fn = slice(app, 'async function fetchOpenMeteo', '// Our proxy holds');
    const siteQuery = new Function('lat', 'lon', 'units',
        fn.slice(fn.indexOf('{') + 1) + '; return params;'
    )(29.4241, -98.4936, { temp: 'fahrenheit', wind: 'mph', precip: 'inch', pressure: 'hPa' });

    assert(isForecastQuery(siteQuery), 'proxy rejects the query the site sends');
    const bad = (k, v) => { const p = new URLSearchParams(siteQuery); p.set(k, v); return p; };
    assert(!isForecastQuery(bad('latitude', '1,2,3')), 'location lists must be rejected');
    assert(!isForecastQuery(bad('past_days', '92')), 'unknown parameters must be rejected');
    assert(!isForecastQuery(bad('hourly', 'x'.repeat(2000))), 'oversized queries must be rejected');
}

// 4. Alert text: hard-wrapped lines join, paragraphs and bullets stay
function testAlertText() {
    const unwrap = new Function(slice(app, 'function unwrapAlertText', 'function renderAlerts') + '; return unwrapAlertText;')();
    assert.strictEqual(
        unwrap('* WHERE...A portion of south central Texas, including parts of the\nI-35 corridor.\n\n* WHEN...From 3 AM\nto 8 AM.\n* IMPACTS...Frost.\n  Fld Stg 12\n'),
        '* WHERE...A portion of south central Texas, including parts of the I-35 corridor.\n\n* WHEN...From 3 AM to 8 AM.\n* IMPACTS...Frost.\n  Fld Stg 12');
    assert.strictEqual(unwrap(undefined), '');
}

// 5. Alert source: NWS for the US, OpenWeather elsewhere, also with no country
async function testAlertSource() {
    // nws: what NWS answers. Returns which services were asked and the alerts.
    const run = async (country, nws) => {
        const asked = [];
        const fetch = async url => {
            const isNws = String(url).includes('weather.gov');
            asked.push(isNws ? 'nws' : 'proxy');
            if (isNws) return { ok: nws !== 400, json: async () => ({ features: nws }) };
            return { ok: true, json: async () => ({ features: [{ properties: { event: 'Fog' } }] }) };
        };
        const fetchAlerts = new Function('fetch', 'ALERTS_PROXY_URL',
            slice(app, 'async function fetchNWSAlerts', '// --- Render Functions') + '; return fetchAlerts;')(fetch, 'proxy');
        const alerts = await fetchAlerts(1, 2, country, '');
        return `${asked.join('+')}:${alerts.length}${alerts.some(a => a.openWeather) ? ':credit' : ''}`;
    };
    assert.strictEqual(await run('United States', []), 'nws:0');
    assert.strictEqual(await run('United States', 400), 'nws:0');    // NWS down: no alerts, no crash
    assert.strictEqual(await run('', [{}]), 'nws:1');                // My location in the US
    assert.strictEqual(await run('', []), 'nws:0');                  // quiet US day: OpenWeather not asked
    assert.strictEqual(await run('', 400), 'nws+proxy:1:credit');    // My location abroad
    assert.strictEqual(await run('Spain', []), 'proxy:1:credit');
}

// 6. Reload guard: a reload within a minute reuses the saved forecast
async function testReloadGuard() {
    const store = {};
    const localStorage = { getItem: k => store[k] ?? null, setItem: (k, v) => { store[k] = v; } };
    let calls = 0;
    // Each pageLoad() is a fresh page sharing the same browser storage.
    const pageLoad = () => new Function('units', 'POLLEN_PROXY_URL', 'fetchForecastJson', 'localStorage',
        slice(app, 'let _firstForecast', 'async function fetchForecastJson') + '; return fetchOpenMeteo;'
    )({}, 'proxy', async () => ({ n: ++calls }), localStorage);
    const page = pageLoad();
    assert.deepStrictEqual(await page(1, 2), { n: 1 });
    assert.deepStrictEqual(await page(1, 2), { n: 2 });       // Refresh on the same page: fetches
    assert.deepStrictEqual(await pageLoad()(1, 2), { n: 2 }); // quick reload: reused
    assert.deepStrictEqual(await pageLoad()(3, 4), { n: 3 }); // other place: fetches
    store.lastForecast = store.lastForecast.replace(/"at":\d+/, '"at":1');
    assert.deepStrictEqual(await pageLoad()(3, 4), { n: 4 }); // old copy: fetches
}

(async () => {
    await testSearch();
    testForecastQuery();
    testAlertText();
    await testAlertSource();
    await testReloadGuard();
    console.log('All tests passed.');
})().catch(err => { console.error(err); process.exit(1); });

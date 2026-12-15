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
const place = (name, admin1, country = 'United States') => ({ name, admin1, country, latitude: 1, longitude: 2 });
const GEOCODER = {
    'Green': [place('Greensboro', 'North Carolina'), place('Green', 'Ohio'), place('Green Bay', 'Wisconsin')],
    'Green Bay': [place('Green Bay', 'Wisconsin')],
    'Austin': [place('Austin', 'Texas'), place('Austin', 'Minnesota')],
    'Paris': [place('Paris', 'Île-de-France', 'France'), place('Paris', 'Texas')],
};
const fetchStub = async (url) => {
    const name = new URL(url).searchParams.get('name');
    if (name === null) return { ok: false }; // postal-code service: no match
    return { ok: true, json: async () => ({ results: GEOCODER[name] }) };
};
const geocode = new Function('fetch', 't', 'showLocationPicker',
    slice(app, 'function fetchTimeout', 'function showLocationPicker') + '; return geocode;'
)(fetchStub, key => key, async results => ({ picker: results.length }));

async function testSearch() {
    const found = async q => { const r = await geocode(q); return r.picker ? `picker:${r.picker}` : `${r.name}, ${r.region}`; };
    assert.strictEqual(await found('Green Bay'), 'Green Bay, Wisconsin'); // last word is not a state
    assert.strictEqual(await found('Austin TX'), 'Austin, Texas');
    assert.strictEqual(await found('Austin, MN'), 'Austin, Minnesota');
    assert.strictEqual(await found('Paris, France'), 'Paris, Île-de-France');
    assert.strictEqual(await found('Paris'), 'picker:2');
    await assert.rejects(() => geocode('Nowhereville'), /locationNotFound/);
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

(async () => {
    await testSearch();
    testForecastQuery();
    testAlertText();
    console.log('All tests passed.');
})().catch(err => { console.error(err); process.exit(1); });

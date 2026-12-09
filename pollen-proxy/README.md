# pollen-proxy

Cloud Run function that proxies Google Pollen API requests for noadsweather.com.

## Why this exists

- **Hides the Google Pollen API key** from the browser (where it would be exposed to scraping and abuse).
- **Enforces an Origin/Referer check** so only requests from noadsweather.com can drain the metered API quota.
- **Caches responses for 1 hour** to reduce API quota usage (pollen data is daily, so even longer would be fine; client-side localStorage already does per-day caching).
- **Does not log IPs or coordinates** in application code — and the project's GCP logging exclusions strip platform-level request logs as well.

## Contract

```
GET pollen-proxy-<HASH>.run.app/?lat=<float>&lon=<float>
```

Returns the Google Pollen API response shape (`{ dailyInfo: [...] }`), passed through.

| Status | Meaning |
|---|---|
| `200` | Success — pollen forecast in body |
| `400` | Invalid or missing `lat` / `lon` |
| `403` | Origin/Referer not noadsweather.com |
| `405` | Method other than GET (after OPTIONS preflight) |
| `500` | API key not configured, or upstream failure with no cached response |
| `502` | Upstream Google Pollen API returned a non-OK status |

### Forecast

```
GET pollen-proxy-<HASH>.run.app/?type=forecast&<Open-Meteo forecast query>
```

The browser's main weather request. The proxy adds `OPEN_METEO_API_KEY` and forwards the query to the paid endpoint, `customer-api.open-meteo.com/v1/forecast`. Without the key, it forwards to the free `api.open-meteo.com`. Status and body pass through unchanged, or `502` if Open-Meteo can't be reached within 8 s.

Successful answers are cached in memory for 10 minutes per identical query (same place and units), which cuts Open-Meteo calls from refreshes, TV displays and popular city pages. They are sent gzip-compressed, about 4 KB instead of 18 KB, when the browser accepts it. Errors are passed through and not cached.

If this route fails, the browser falls back to the free API directly. The same Origin/Referer gate applies.

Each forecast request writes one log line with no location or IP: `forecast-cache miss`, or `forecast-cache hit 37s`. The number on a hit is how old the cached answer was. Repeats within seconds suggest something reloading in a loop; ages spread over minutes suggest different visitors looking up the same place. Two log-based metrics count the lines, and you can chart them in Metrics Explorer under `logging/user/forecast_cache_hit` and `logging/user/forecast_cache_miss`. Misses are the requests Open-Meteo bills. To recreate the metrics:

```bash
gcloud logging metrics create forecast_cache_hit --description="pollen-proxy forecast served from cache" \
  --log-filter='resource.type="cloud_run_revision" AND resource.labels.service_name="pollen-proxy" AND textPayload=~"^forecast-cache hit"'
gcloud logging metrics create forecast_cache_miss --description="pollen-proxy forecast fetched from Open-Meteo" \
  --log-filter='resource.type="cloud_run_revision" AND resource.labels.service_name="pollen-proxy" AND textPayload="forecast-cache miss"'
```

## Environment variables

| Name | Required | Purpose |
|---|---|---|
| `POLLEN_API_KEY` | Yes | Google Pollen API key (Cloud Run env var or Secret Manager) |
| `OPEN_METEO_API_KEY` | No | Open-Meteo paid API key. Set it with `gcloud run services update pollen-proxy --region us-central1 --update-env-vars OPEN_METEO_API_KEY=...`. Use `--update-env-vars` (not `--set-env-vars`), which keeps the other variables. |

## Deploy

```bash
gcloud run deploy pollen-proxy \
  --source . \
  --region us-central1 \
  --allow-unauthenticated \
  --function pollenProxy
```

The `--function pollenProxy` flag matches the `functions.http('pollenProxy', ...)` registration in `index.js`. Required by recent Cloud Native Buildpacks for Functions Framework deployments.

`POLLEN_API_KEY` is preserved across redeploys as long as you don't pass `--set-env-vars` or `--clear-env-vars`.

## Privacy

Application code does not log IPs or coordinates. The project also configures Cloud Logging exclusions for this service to prevent platform-level access-log retention. See `privacy.html` in the parent repo for the full disclosure.

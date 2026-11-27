# ДИМ (DYM): software part

Live: **https://dym-kyiv.vercel.app** · API: `https://dym-kyiv.vercel.app/api/*`

## Structure
- `api/main.ts`: the only Vercel function. All `/api/*` routes are rewritten to it (Hobby plan limit), and the logic lives in `server/router.ts`.
- `server/`: storage (Upstash Redis, or an in-memory fallback), keyless external services with caching (Overpass 24 h + a 30-day fallback copy, Nominatim 24 h at ≤ 1 req/s, Open-Meteo 15 min), and model training.
- `ml/`: models M1–M6 + the advice engine (pure TypeScript, shared by the server and the web app) + `ml.test.ts` (vitest).
- `web/`: Vite + React PWA (tabs Зараз / Карта / Поради + settings). `android/`: Capacitor wrapper.
- `scripts/simulate_esp.mjs`: smoke test with "sim-*" devices, which never appear in the dashboard, exports or ML. `scripts/prewarm_osm.mjs`: fills the OSM cache for central Kyiv. `scripts/make_icons.mjs`: generates the icons.

## Data policy: real data, demo clearly separated
- Models M1–M3 train **only on real stored sensor data** (time split 80/20, metrics shown in "Поради → Як це працює"). The only synthetic data is the ДЕМО generator set and its profiles: always labelled, never stored, can be switched off.
- With too little data, a model is not trained. The app shows "Недостатньо реальних зразків: N" (not enough real samples) and uses a simple fallback (ppm_est from the firmware, linear extrapolation, rules).
- Calibration (M1): without a reference instrument the target is the firmware's `ppm_est`, and the app says so. Upload a CSV `time,co_ref_ppm` in settings to get real calibration.
- Replay mode replays the **last 30 minutes of real recordings**. The "ПОВТОР" badge turns on automatically when the nodes have been offline for more than 2 minutes.
- The map shows real sources (sensors, people's reports, owners' generators, OSM) plus ДЕМО generators when demo is on.

## Features beyond sensors (added)
- **Demo generators (ДЕМО)**: synthetic, computed on the fly at real OSM cafés/shops, orange dashed markers + ДЕМО badge, never stored. Toggle: Settings → «Демо-генератори».
- **M7 district eco-rating**: Kyiv districts (Nominatim boundaries), 0–100 + grade A–E + data coverage/confidence, city & local tips (Поради tab, map layer).
- **Generator detail**: tap any generator → live readings, 2 h charts, zone/sensitive places/wind/planner analytics.
- **Accounts** (username + scrypt-hashed password, no e-mail), **community ratings** (point + radius + 1–5 + tags + comment), **M8 classifier** good/bad, **owner inbox** with rule-based advice.
- **Long-horizon forecast** (`api/forecast.py`, scikit-learn HistGradientBoosting + quantiles): week/month/year for any generator; real sensor data when available, otherwise ДЕМО/scenario profile (labelled); rule-based analyst text (no LLM, no paid APIs).
- OSM data: Overpass with fallback to the main OSM API; central Kyiv cached (30 d copy).

## AI explanations (real LLM, no API keys) — `llm-service/` (separate Vercel project `dym-llm`)
- Pipeline: the app builds a verified **English draft** from the numbers → **Qwen2.5-0.5B-Instruct** (GGUF Q4_0, llama.cpp, downloaded once per instance from Hugging Face into /tmp) polishes it in English → **OPUS-MT en→uk** (Helsinki-NLP, CTranslate2 int8, bundled in the function) translates to Ukrainian.
- Guards: faithfulness check (the rewrite must keep the draft's words/numbers, else the neural translation of the draft is used), exact-number check, Ukrainian-only check, unit/number restore, glossary (чадний газ). Answers cached in Redis 7 days.
- UI: the rule-based text appears instantly; the AI version fades in when ready (cold start ≈ 4 s, answer ≈ 4–12 s, cached ≈ 0.4 s). The verified rule-based text stays visible under the AI text.
- Why a separate project: scikit-learn + llama.cpp together exceed Vercel's 225 MB function bundle limit.
- Deploy: `cd llm-service; npx vercel deploy --prod --yes`. Warm-up: `GET https://dym-llm.vercel.app/api/llm?warm=1`.

## Commands
```powershell
$env:Path = "$PWD\.toolchain\node;$env:Path"
npm run dev        # local: web + API (http://localhost:5173)
npm test           # vitest
npm run build
npx vercel deploy --prod --yes
node scripts/simulate_esp.mjs https://dym-kyiv.vercel.app <DEVICE_KEY> 3
node scripts/prewarm_osm.mjs https://dym-kyiv.vercel.app
```

## APK (no Android Studio, all tools in `.toolchain/`)
```powershell
$env:Path = "$PWD\.toolchain\node;$env:Path"
"VITE_API_BASE=https://dym-kyiv.vercel.app" | Out-File -Encoding ascii .env.production.local
npx vite build; node scripts/make_icons.mjs --android; npx cap sync android
$env:JAVA_HOME = "$PWD\.toolchain\jdk"; $env:ANDROID_HOME = "$PWD\.toolchain\android-sdk"; $env:ANDROID_SDK_ROOT = $env:ANDROID_HOME; $env:GRADLE_USER_HOME = "$PWD\.toolchain\gradle-home"
cd android; .\gradlew.bat assembleDebug; cd ..
Copy-Item android\app\build\outputs\apk\debug\app-debug.apk release\dym.apk
```
Fallback: https://www.pwabuilder.com → enter https://dym-kyiv.vercel.app → Android package.

## ESP32 `secrets.h`
```c
#define SERVER_URL "https://dym-kyiv.vercel.app/api/ingest"
#define DEVICE_KEY "<from .env.example>"
```

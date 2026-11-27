"""ДИМ — long-horizon forecast of pollution and noise for one generator (scikit-learn).

GET /api/forecast?lat=&lon=&kind=sensor|demo|report|owned|osm&id=&horizon=week|month|year&hours=<generator h/day>

Training data
  * kind=sensor  → REAL measurements of our nodes (/api/history, hourly means). Needs ≥ 48 h.
  * kind=demo    → the ДЕМО profile of that generator (synthetic, labelled).
  * other kinds  → no measurements exist → a generic generator profile ("сценарій"), labelled.
Model: HistGradientBoostingRegressor (point = squared error, interval = quantile 0.1 / 0.9) per target,
features: hour, weekday, month (cyclic), temperature, wind, generator-on probability. Validation: last 20 % in time
(TimeSeriesSplit style), compared with a naive "same hour average" baseline.
Future weather: Open-Meteo 16-day forecast, then the same dates of the previous year (archive) as climatology.
"""
from http.server import BaseHTTPRequestHandler
from urllib.parse import urlparse, parse_qs, urlencode
from urllib.request import Request, urlopen
import json, math, os, time, datetime as dt

import numpy as np
from sklearn.ensemble import HistGradientBoostingRegressor
from sklearn.metrics import mean_absolute_error

UA = {"User-Agent": "DYM-CityOfTheFuture/1.0 (Kyiv school project)"}
FUEL_L_PER_H = 0.6      # typical 2–3 kW petrol generator at ~50 % load
CO2_KG_PER_L = 2.31     # petrol combustion
TH_CO, TH_PM = 9.0, 25.0


def get_json(url, timeout=25):
    with urlopen(Request(url, headers=UA), timeout=timeout) as r:
        return json.loads(r.read().decode())


# ---------- tiny Upstash REST cache (same Redis as the TS API) ----------
def _redis(cmd):
    url = os.environ.get("UPSTASH_REDIS_REST_URL") or os.environ.get("KV_REST_API_URL")
    tok = os.environ.get("UPSTASH_REDIS_REST_TOKEN") or os.environ.get("KV_REST_API_TOKEN")
    if not url or not tok:
        return None
    req = Request(url, data=json.dumps(cmd).encode(), headers={"Authorization": f"Bearer {tok}", "Content-Type": "application/json"})
    try:
        with urlopen(req, timeout=5) as r:
            return json.loads(r.read().decode()).get("result")
    except Exception:
        return None


# ---------- data ----------
def hourly(ts, vals):
    """mean per hour bucket → dict hour_ts -> value"""
    acc = {}
    for t, v in zip(ts, vals):
        if v is None:
            continue
        h = int(t // 3600) * 3600
        s, n = acc.get(h, (0.0, 0))
        acc[h] = (s + v, n + 1)
    return {h: s / n for h, (s, n) in acc.items()}


def training_series(base, q):
    kind = q.get("kind", "demo")
    if kind == "sensor":
        now = time.time()
        j = get_json(f"{base}/api/history?" + urlencode({"since": int(now - 30 * 86400), "until": int(now), "limit": 5000}))
        recs = [r for rs in j.get("devices", {}).values() for r in rs]
        A = [r for r in recs if r.get("node") == "A"]
        B = [r for r in recs if r.get("node") == "B"]
        co_b = hourly([r["ts"] for r in B], [r.get("co") for r in B])
        pm = hourly([r["ts"] for r in B], [r.get("pm25") for r in B])
        noise = hourly([r["ts"] for r in A], [r.get("noise") for r in A])
        co_a = hourly([r["ts"] for r in A], [r.get("co") for r in A])
        hours = sorted(set(co_b) & set(noise))
        rows = [{"ts": h, "co_b": co_b[h], "pm25": pm.get(h, np.nan), "noise": noise[h], "running": 1.0 if co_a.get(h, 0) >= 10 else 0.0} for h in hours]
        return "real", rows
    j = get_json(f"{base}/api/gen?" + urlencode({"lat": q["lat"], "lon": q["lon"], "kind": kind, "id": q.get("id", ""), "series": 1, "hours": 720, "step": 600}))
    s = j["series"]
    ts = [r["ts"] for r in s]
    co_b, pm, noise, run = (hourly(ts, [r[k] for r in s]) for k in ("co_b", "pm25", "noise_a", "running"))
    rows = [{"ts": h, "co_b": co_b[h], "pm25": pm[h], "noise": noise[h], "running": run[h]} for h in sorted(co_b)]
    return j["source"], rows


def weather(lat, lon, start, end):
    """hourly temperature & wind for [start, end] (unix s): forecast API for recent/near future, archive for the past year."""
    out = {}
    now = time.time()
    try:  # last 31 days + next 16 days
        j = get_json("https://api.open-meteo.com/v1/forecast?" + urlencode({"latitude": round(lat, 2), "longitude": round(lon, 2), "hourly": "temperature_2m,wind_speed_10m", "past_days": 31, "forecast_days": 16, "wind_speed_unit": "ms", "timezone": "UTC", "timeformat": "unixtime"}))
        for t, a, w in zip(j["hourly"]["time"], j["hourly"]["temperature_2m"], j["hourly"]["wind_speed_10m"]):
            if a is not None:
                out[int(t)] = (a, w or 0.0)
    except Exception:
        pass
    if end > now + 15 * 86400:  # climatology: same dates last year
        s = dt.datetime.utcfromtimestamp(max(start, now) - 365 * 86400).date()
        e = min(dt.datetime.utcfromtimestamp(end - 365 * 86400).date(), dt.date.today() - dt.timedelta(days=6))
        try:
            j = get_json("https://archive-api.open-meteo.com/v1/archive?" + urlencode({"latitude": round(lat, 2), "longitude": round(lon, 2), "start_date": s.isoformat(), "end_date": e.isoformat(), "hourly": "temperature_2m,wind_speed_10m", "wind_speed_unit": "ms", "timezone": "UTC", "timeformat": "unixtime"}), timeout=40)
            for t, a, w in zip(j["hourly"]["time"], j["hourly"]["temperature_2m"], j["hourly"]["wind_speed_10m"]):
                if a is not None and int(t) + 365 * 86400 not in out:
                    out[int(t) + 365 * 86400] = (a, w or 0.0)
        except Exception:
            pass
    return out


def feats(ts, wx, run_prob):
    d = dt.datetime.utcfromtimestamp(ts) + dt.timedelta(hours=2)  # Kyiv local (EET) for daily rhythm
    h, wd, m = d.hour, d.weekday(), d.month
    a, w = wx.get(ts, (np.nan, np.nan))
    return [math.sin(2 * math.pi * h / 24), math.cos(2 * math.pi * h / 24), math.sin(2 * math.pi * wd / 7), math.cos(2 * math.pi * wd / 7),
            math.sin(2 * math.pi * (m - 1) / 12), math.cos(2 * math.pi * (m - 1) / 12), a, w, run_prob]


def forecast(q, base):
    lat, lon = float(q["lat"]), float(q["lon"])
    horizon = q.get("horizon", "week")
    H = {"week": 7, "month": 30, "year": 365}.get(horizon, 7)
    source, rows = training_series(base, q)
    if len(rows) < 48:
        return {"ok": False, "source": source, "reason": f"Недостатньо даних для навчання: {len(rows)} год (потрібно ≥ 48 год)."}
    now = time.time()
    t0 = int(now // 3600) * 3600 + 3600
    future = list(range(t0, t0 + H * 86400, 3600))
    wx = weather(lat, lon, rows[0]["ts"], future[-1])
    # generator-on probability by local hour (learned), scaled to the requested hours/day scenario
    by_h = np.zeros(24); cnt = np.zeros(24)
    for r in rows:
        hh = (dt.datetime.utcfromtimestamp(r["ts"]).hour + 2) % 24
        by_h[hh] += r["running"]; cnt[hh] += 1
    prof = np.where(cnt > 0, by_h / np.maximum(cnt, 1), 0.0)
    observed_hpd = float(prof.sum())
    want = float(q["hours"]) if q.get("hours") else observed_hpd
    scale = want / observed_hpd if observed_hpd > 0 else 0.0
    prof_s = np.clip(prof * scale, 0, 1)

    X = np.array([feats(r["ts"], wx, r["running"]) for r in rows], dtype=float)
    pf = np.array([prof_s[(dt.datetime.utcfromtimestamp(t).hour + 2) % 24] for t in future])
    Xf = np.array([feats(t, wx, 1.0) for t in future], dtype=float)  # generator ON
    Xo = Xf.copy(); Xo[:, 8] = 0.0  # generator OFF
    n_tr = int(len(rows) * 0.8)
    out, metrics = {}, {}
    for key in ("co_b", "pm25", "noise"):
        y = np.array([r[key] for r in rows], dtype=float)
        ok = ~np.isnan(y)
        if ok.sum() < 48:
            continue
        Xk, yk = X[ok], y[ok]
        k = int(len(yk) * 0.8)
        m = HistGradientBoostingRegressor(max_iter=200, learning_rate=0.08, max_leaf_nodes=15, random_state=0).fit(Xk[:k], yk[:k])
        pred = m.predict(Xk[k:])
        # baseline: mean by hour-of-day from the train part
        hod = np.array([(dt.datetime.utcfromtimestamp(r["ts"]).hour + 2) % 24 for r, o in zip(rows, ok) if o])
        base_tab = {h: yk[:k][hod[:k] == h].mean() for h in set(hod[:k])}
        basep = np.array([base_tab.get(h, yk[:k].mean()) for h in hod[k:]])
        metrics[key] = {"mae": round(float(mean_absolute_error(yk[k:], pred)), 2), "mae_baseline": round(float(mean_absolute_error(yk[k:], basep)), 2), "n_train": int(k), "n_test": int(len(yk) - k)}
        full = HistGradientBoostingRegressor(max_iter=200, learning_rate=0.08, max_leaf_nodes=15, random_state=0).fit(Xk, yk)
        lo = HistGradientBoostingRegressor(loss="quantile", quantile=0.1, max_iter=150, random_state=0).fit(Xk, yk)
        hi = HistGradientBoostingRegressor(loss="quantile", quantile=0.9, max_iter=150, random_state=0).fit(Xk, yk)
        on, off = np.maximum(full.predict(Xf), 0), np.maximum(full.predict(Xo), 0)
        lo_m = pf * np.maximum(lo.predict(Xf), 0) + (1 - pf) * np.maximum(lo.predict(Xo), 0)
        hi_m = np.where(pf > 0.05, np.maximum(hi.predict(Xf), 0), np.maximum(hi.predict(Xo), 0))
        out[key] = (pf * on + (1 - pf) * off, lo_m, hi_m, on, off)  # expected value = ON/OFF mixed by probability
    if "co_b" not in out:
        return {"ok": False, "source": source, "reason": "Немає достатньо значень CO для навчання."}

    # aggregate: week → per day, month → per day, year → per month
    def bucket(t):
        d = dt.datetime.utcfromtimestamp(t) + dt.timedelta(hours=2)
        return d.strftime("%Y-%m") if horizon == "year" else d.strftime("%Y-%m-%d")
    groups = {}
    for i, t in enumerate(future):
        groups.setdefault(bucket(t), []).append(i)
    periods = []
    for label, idx in groups.items():
        run_h = float(sum(prof_s[(dt.datetime.utcfromtimestamp(future[i]).hour + 2) % 24] for i in idx))
        p = {"label": label, "hours": len(idx), "gen_hours": round(run_h, 1)}
        for key, (mu, lo, hi, on_, off_) in out.items():
            p[key] = {"mean": round(float(mu[idx].mean()), 2), "lo": round(float(lo[idx].mean()), 2), "hi": round(float(hi[idx].max()), 2), "max": round(float(mu[idx].max()), 2)}
        p["co_hours_over"] = round(float(sum(pf[i] * (out["co_b"][3][i] >= TH_CO) + (1 - pf[i]) * (out["co_b"][4][i] >= TH_CO) for i in idx)), 1)
        if "pm25" in out:
            p["pm_hours_over"] = round(float(sum(pf[i] * (out["pm25"][3][i] >= TH_PM) + (1 - pf[i]) * (out["pm25"][4][i] >= TH_PM) for i in idx)), 1)
        p["fuel_l"] = round(run_h * FUEL_L_PER_H, 1)
        p["co2_kg"] = round(run_h * FUEL_L_PER_H * CO2_KG_PER_L, 1)
        p["weather_known"] = round(float(np.mean([not math.isnan(Xf[i][6]) for i in idx])), 2)
        periods.append(p)
    tot_h = sum(p["gen_hours"] for p in periods)
    return {
        "ok": True, "source": source, "horizon": horizon, "model": "scikit-learn HistGradientBoostingRegressor (+ квантилі 0.1/0.9)",
        "trained_on_hours": len(rows), "metrics": metrics,
        "note": (f"Модель бачила лише {len(rows) // 24} днів даних; прогноз на {H} днів — сценарій: сезонність враховано тільки через погоду, а графік відключень невідомий (задається годинами роботи на добу)." if H > len(rows) / 24 else None), "hours_per_day": round(want, 1), "observed_hours_per_day": round(observed_hpd, 1),
        "periods": periods,
        "totals": {"gen_hours": round(tot_h, 0), "fuel_l": round(tot_h * FUEL_L_PER_H, 0), "co2_kg": round(tot_h * FUEL_L_PER_H * CO2_KG_PER_L, 0),
                   "co_hours_over": round(sum(p["co_hours_over"] for p in periods)), "pm_hours_over": round(sum(p.get("pm_hours_over", 0) for p in periods)),
                   "co_mean": round(float(out["co_b"][0].mean()), 2), "noise_mean": round(float(out["noise"][0].mean()), 1) if "noise" in out else None},
        "assumptions": {"fuel_l_per_h": FUEL_L_PER_H, "co2_kg_per_l": CO2_KG_PER_L, "weather": "Open-Meteo: прогноз 16 днів, далі — ті самі дати минулого року (кліматологія)",
                        "usage": "профіль роботи за годинами доби з навчальних даних, масштабований до заданих годин на добу"},
    }


class handler(BaseHTTPRequestHandler):
    def do_OPTIONS(self):
        self.send_response(204); self._cors(); self.end_headers()

    def _cors(self):
        self.send_header("Access-Control-Allow-Origin", "*")
        self.send_header("Access-Control-Allow-Headers", "Content-Type,Authorization")

    def do_GET(self):
        q = {k: v[0] for k, v in parse_qs(urlparse(self.path).query).items()}
        try:
            lat, lon = float(q.get("lat", "x")), float(q.get("lon", "x"))
            if not (44 < lat < 53 and 22 < lon < 41):
                raise ValueError("bad lat/lon")
            base = "https://" + (self.headers.get("x-forwarded-host") or self.headers.get("host") or os.environ.get("VERCEL_PROJECT_PRODUCTION_URL", ""))
            if q.get("_base"):
                base = q["_base"]
            key = "fc:v2:" + ":".join(str(q.get(k, "")) for k in ("kind", "id", "lat", "lon", "horizon", "hours"))
            cached = _redis(["GET", key]) if q.get("kind") != "sensor" else None
            if cached:
                body = cached
            else:
                res = forecast(q, base)
                body = json.dumps(res, ensure_ascii=False)
                if res.get("ok"):
                    _redis(["SET", key, body, "EX", 3600 if q.get("kind") == "sensor" else 6 * 3600])
            status = 200
        except Exception as e:  # noqa: BLE001
            body, status = json.dumps({"ok": False, "reason": str(e)}, ensure_ascii=False), 400
        self.send_response(status)
        self._cors()
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(body.encode())

"""ДИМ — AI explanations with a real local LLM (Qwen2.5-0.5B-Instruct, GGUF Q4) via llama.cpp. No API keys.

The model is downloaded once per server instance from Hugging Face (keyless, free; backup repo if the first fails) into /tmp
and kept in memory while the instance is warm. Every answer is cached in Redis. A guard rejects answers that contain numbers
which are not in the facts, or that drift out of Ukrainian; then the rule-based text is returned instead.

POST /api/llm {task: forecast|generator|district|city|owner, facts: {...}, fallback: "rule-based text"}
GET  /api/llm?warm=1   → loads the model (warm-up / pre-generation)
"""
from http.server import BaseHTTPRequestHandler
from urllib.parse import urlparse, parse_qs
from urllib.request import Request, urlopen
import hashlib, json, os, re, shutil, threading, time

MODEL_PATH = "/tmp/qwen2.5-0.5b-instruct-q4_0.gguf"
SOURCES = [  # Hugging Face, keyless. Q4_0 (353 MB) fits the ~380 MB free in Vercel /tmp
    "https://huggingface.co/bartowski/Qwen2.5-0.5B-Instruct-GGUF/resolve/main/Qwen2.5-0.5B-Instruct-Q4_0.gguf",
]
MODEL_NAME = "Qwen2.5-0.5B-Instruct (llama.cpp) → OPUS-MT en→uk"
_llm, _lock, _cold = None, threading.Lock(), True

TASKS = {
    "forecast": "Поясни власнику генератора прогноз: що чекає повітря біля входу і що найкраще зробити.",
    "generator": "Поясни перехожому і власнику, наскільки цей генератор шкодить людям поруч і що варто змінити.",
    "district": "Поясни мешканцям, чому в районі такий еко-рейтинг і що найкраще зробити.",
    "city": "Поясни міській владі стан повітря біля генераторів у Києві і 2 найважливіші кроки.",
    "owner": "Поясни власнику генератора скаргу людей поруч і що зробити сьогодні.",
}
SYSTEM = ("Ти — аналітик якості повітря проєкту «ДИМ» у Києві. Пиши лише українською мовою, 3–4 короткі речення, "
          "дружньо, просто і конкретно. Використовуй ТІЛЬКИ числа з фактів і не вигадуй нових чисел чи фактів. "
          "Без списків, заголовків і вступів на кшталт «звичайно».")


def _redis(cmd):
    url = os.environ.get("UPSTASH_REDIS_REST_URL") or os.environ.get("KV_REST_API_URL")
    tok = os.environ.get("UPSTASH_REDIS_REST_TOKEN") or os.environ.get("KV_REST_API_TOKEN")
    if not url or not tok:
        return None
    try:
        req = Request(url, data=json.dumps(cmd).encode(), headers={"Authorization": f"Bearer {tok}", "Content-Type": "application/json"})
        with urlopen(req, timeout=5) as r:
            return json.loads(r.read().decode()).get("result")
    except Exception:
        return None


def _download():
    if os.path.exists(MODEL_PATH) and os.path.getsize(MODEL_PATH) > 300_000_000:
        return
    # reused instances can keep files from failed attempts (.part, old translator copy) → free /tmp first
    for name in os.listdir("/tmp"):
        p = os.path.join("/tmp", name)
        if p == MODEL_PATH:
            continue
        if name.endswith(".part") or name.endswith(".gguf") or name.startswith("opus-mt"):
            shutil.rmtree(p, ignore_errors=True) if os.path.isdir(p) else os.remove(p)
    free = shutil.disk_usage("/tmp").free
    if free < 360_000_000:
        raise RuntimeError(f"not enough /tmp space: {free // 1_000_000} MB free")
    last = None
    for url in SOURCES:
        tmp = MODEL_PATH + ".part"
        try:
            with urlopen(Request(url, headers={"User-Agent": "DYM-CityOfTheFuture/1.0"}), timeout=60) as r, open(tmp, "wb") as f:
                shutil.copyfileobj(r, f, 4 << 20)
            os.replace(tmp, MODEL_PATH)
            return
        except Exception as e:  # try the backup repo
            last = e
    raise RuntimeError(f"model download failed: {last}")


def model():
    global _llm, _cold
    with _lock:
        if _llm is None:
            from llama_cpp import Llama
            _download()
            _llm = Llama(model_path=MODEL_PATH, n_ctx=1536, n_threads=max(1, os.cpu_count() or 1), n_batch=256, verbose=False)
            _cold = True
        return _llm


MT_DIR = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "models", "opus-mt-en-uk")  # bundled with the function (78 MB)
if not os.path.exists(os.path.join(MT_DIR, "model.bin")):
    MT_DIR = "/tmp/opus-mt-en-uk"  # fallback: download from Hugging Face
MT_REPO = "https://huggingface.co/manancode/opus-mt-en-uk-ctranslate2-android/resolve/main/"  # Helsinki-NLP OPUS-MT, CTranslate2 int8
_mt = None


def translator():
    global _mt
    with _lock:
        if _mt is None:
            import ctranslate2, sentencepiece as spm
            os.makedirs(MT_DIR, exist_ok=True)
            for f in ("model.bin", "config.json", "shared_vocabulary.json", "source.spm", "target.spm"):
                p = os.path.join(MT_DIR, f)
                if not os.path.exists(p):
                    with urlopen(Request(MT_REPO + f, headers={"User-Agent": "DYM-CityOfTheFuture/1.0"}), timeout=60) as r, open(p + ".part", "wb") as o:
                        shutil.copyfileobj(r, o, 4 << 20)
                    os.replace(p + ".part", p)
            _mt = (ctranslate2.Translator(MT_DIR, device="cpu", compute_type="int8", inter_threads=1, intra_threads=max(1, os.cpu_count() or 1)),
                   spm.SentencePieceProcessor(model_file=os.path.join(MT_DIR, "source.spm")),
                   spm.SentencePieceProcessor(model_file=os.path.join(MT_DIR, "target.spm")))
        return _mt


UNITS = r"(ppm|мкг/м³|µg/m³|дБ|dB|kg|кг|l|л|m|м|%|km|км)"


def translate_en_uk(en):
    tr, sp, tp = translator()
    sents = [s for s in re.split(r"(?<=[.!?])\s+", en.strip()) if s]
    res = tr.translate_batch([sp.encode(s, out_type=str) + ["</s>"] for s in sents], beam_size=4, repetition_penalty=1.2, max_decoding_length=200)
    uk = " ".join(tp.decode(r.hypotheses[0]) for r in res)
    # MT sometimes "translates" units (9 ppm → 9 см): restore the unit that followed the same number in the English text
    for num, unit in re.findall(r"(\d+(?:[.,]\d+)?)\s*(ppm|µg/m³)", en):
        pat = re.escape(num).replace(r"\.", "[.,]").replace(",", "[.,]")  # 6.4 may come back as 6,4
        uk = re.sub(rf"\b({pat})\s*(?!{re.escape(unit)})[^\s\d.,;:!?)]+", rf"\1 {unit}", uk, count=1)
    # MT may alter numbers (71 → 70): when the count matches, copy the English numbers back in order
    # match by nearest VALUE (word order can change in translation), only for small drifts like 71 → 70
    en_vals = [(float(x.replace(",", ".")), x) for x in NUM.findall(en)]

    def fix(m):
        v = float(m.group(0).replace(",", "."))
        if not en_vals or any(abs(v - e) < 1e-9 for e, _ in en_vals):
            return m.group(0)
        e, s = min(en_vals, key=lambda t: abs(t[0] - v))
        return s if abs(e - v) <= max(2, 0.03 * abs(e)) else m.group(0)
    uk = NUM.sub(fix, uk)
    # glossary: carbon monoxide is «чадний газ» (MT sometimes says «вуглекислий газ», which is CO2)
    if "monoxide" in en.lower():
        uk = re.sub(r"[Вв]углекисл\w*\s+газ\w*", "чадний газ", uk)
        uk = re.sub(r"[Мм]оноксид\w*\s+(?:вуглецю|карбону)|[Оо]кис\w*\s+вуглецю", "чадний газ", uk)
    uk = re.sub(r"[Ее]ко-?з\w*", "еко-рейтинг", uk)
    return uk


NUM = re.compile(r"\d+(?:[.,]\d+)?")


def _nums(s):
    return [float(x.replace(",", ".")) for x in NUM.findall(s)]


def guard(text, facts_text):
    """reject invented numbers, non-Ukrainian drift (Qwen can switch to Chinese/English), or empty output"""
    if len(text) < 40:
        return "short"
    if re.search(r"[一-鿿぀-ヿ]", text):
        return "cjk"
    letters = re.findall(r"[A-Za-zА-Яа-яІіЇїЄєҐґ]", text)
    cyr = sum(1 for c in letters if not c.isascii())
    if cyr < 25 or cyr / max(len(letters), 1) < 0.8:
        return "language"
    grp = re.compile(r"(\d)[\s  ,](\d{3})\b")  # 3 960 / 3,960 → 3960
    facts_text, text = grp.sub(r"\1\2", facts_text), grp.sub(r"\1\2", text)
    allowed = _nums(facts_text)
    for n in _nums(text):
        if n <= 12 and float(n).is_integer():
            continue  # small counts like "2 кроки"
        if not any(abs(n - a) <= 0.051 for a in allowed):  # exact (allows 6.4 vs 6,4 rounding only)
            return f"number {n}"
    return None


def facts_lines(facts):
    out = []
    for k, v in facts.items():
        if isinstance(v, (list, tuple)):
            v = "; ".join(str(x) for x in v)
        out.append(f"- {k}: {v}")
    return "\n".join(out)


def generate(task, facts, fallback, draft_en=""):
    ft = facts_lines(facts)
    key = "llm:v8:" + hashlib.sha256((task + "\n" + ft + "\n" + (fallback or "") + (draft_en or "")).encode()).hexdigest()[:32]
    c = _redis(["GET", key])
    if c:
        r = json.loads(c); r["cached"] = True
        return r
    t0 = time.time()
    cold = _llm is None
    llm = model()
    # The app sends an ENGLISH draft built from the same verified numbers (a 0.5B model reads English far better than
    # Ukrainian). Qwen polishes it in English, then OPUS-MT (en→uk) translates it. Numbers are checked against the facts.
    draft = (draft_en or fallback or "").strip() or "; ".join(f"{k}: {v}" for k, v in facts.items())
    msgs = [
        {"role": "system", "content": "You are an air-quality analyst for the DYM project in Kyiv. The user gives a short draft. "
         "Rewrite it in ENGLISH as 2-3 short, friendly, concrete sentences addressed to the reader. Keep every number and unit exactly. "
         "Never reverse advice (away from schools stays away from schools). No lists, no headings, no intro."},
        {"role": "user", "content": "Draft: The generator runs 6 hours a day. Carbon monoxide at the entrance is 12 ppm, the safe limit is 9 ppm. Moving the generator 8 m away cuts exhaust at the entrance by 70%."},
        {"role": "assistant", "content": "Your generator runs about 6 hours a day, and carbon monoxide at the entrance has reached 12 ppm, above the safe limit of 9 ppm. The simplest step is to move the generator 8 m away from the door, which cuts the exhaust at the entrance by 70%."},
        {"role": "user", "content": f"Draft: {draft}"},
    ]
    text, why, en = "", None, ""
    for temp in (0.2, 0.05):
        out = llm.create_chat_completion(messages=msgs, max_tokens=110, temperature=temp, top_p=0.9, repeat_penalty=1.08)
        en = out["choices"][0]["message"]["content"].strip()
        why = faithful(en, draft) if draft_en else None
        if why is None:
            text = translate_en_uk(en)
            why = guard(text, ft + "\n" + draft)
        if why is None and re.search(r"(^|\n)\s*[-•*]\s", text):
            why = "list"
        if why is None:
            break
    res = {"ok": True, "model": MODEL_NAME, "ms": int((time.time() - t0) * 1000), "cold": cold, "cached": False}
    if why is None:
        res.update(text=text, en=en, source="llm")
    elif draft_en:
        # the small model drifted → neural translation of the verified English draft (always faithful)
        text = translate_en_uk(draft_en)
        g = guard(text, ft + "\n" + draft)
        res.update(text=text if g is None else (fallback or ""), en=draft_en, source="nmt" if g is None else "rules", guard=why)
    else:
        res.update(text=fallback or "", source="rules", guard=why)
    if res["source"] != "rules":
        _redis(["SET", key, json.dumps(res, ensure_ascii=False), "EX", 7 * 86400])
    return res


STOP = set("the and for with that this from into your there their have will about than they them what when which more most each also only away".split())


def faithful(out, draft):
    """the rewrite must stay close to the verified draft: keep its numbers and mostly reuse its content words"""
    w = lambda s: {x for x in re.findall(r"[a-z]{4,}", s.lower()) if x not in STOP}
    dw, ow = w(draft), w(out)
    if not ow:
        return "empty"
    if len(ow & dw) / len(ow) < 0.6:
        return "drift"
    big = [n for n in _nums(draft) if n > 12]
    if big and sum(any(abs(n - m) < 0.11 for m in _nums(out)) for n in big) / len(big) < 0.7:
        return "numbers dropped"
    return None


class handler(BaseHTTPRequestHandler):
    def _send(self, status, obj):
        body = json.dumps(obj, ensure_ascii=False).encode()
        self.send_response(status)
        self.send_header("Access-Control-Allow-Origin", "*")
        self.send_header("Access-Control-Allow-Headers", "Content-Type,Authorization")
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(body)

    def do_OPTIONS(self):
        self._send(204, {})

    def do_GET(self):
        q = parse_qs(urlparse(self.path).query)
        t0 = time.time()
        if q.get("warm"):
            try:
                cold = _llm is None
                model(); translator()
                return self._send(200, {"ok": True, "model": MODEL_NAME, "cold": cold, "ms": int((time.time() - t0) * 1000)})
            except Exception as e:  # noqa: BLE001
                return self._send(503, {"ok": False, "reason": str(e)})
        self._send(200, {"ok": True, "model": MODEL_NAME, "loaded": _llm is not None})

    def do_POST(self):
        try:
            n = int(self.headers.get("content-length") or 0)
            if n > 20000:
                raise ValueError("too large")
            b = json.loads(self.rfile.read(n).decode() or "{}")
            task, facts, fallback = str(b.get("task", "generator")), b.get("facts") or {}, str(b.get("fallback", ""))[:2000]
            if not isinstance(facts, dict) or not facts or len(facts) > 30:
                raise ValueError("facts must be a non-empty object")
            facts = {str(k)[:60]: (v if isinstance(v, (int, float)) else str(v)[:300]) for k, v in facts.items()}
            self._send(200, generate(task, facts, fallback, str(b.get("draft_en", ""))[:1500]))
        except Exception as e:  # noqa: BLE001  — never break the app: return the rule-based text
            self._send(200, {"ok": True, "source": "rules", "text": "", "error": str(e)})

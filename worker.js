// Servidor da professora (Cloudflare Workers) usando a API gratuita do Google Gemini.
// Variáveis no painel do Cloudflare:
//   GEMINI_API_KEY  (Secret)  -> chave criada em aistudio.google.com/apikey
//   ALLOWED_ORIGIN  (texto)   -> ex.: https://seuusuario.github.io
//   GEMINI_MODEL    (opcional)-> troque o modelo sem editar o código
const DEFAULT_MODEL = "gemini-3.5-flash-lite";
const LIMIT_PER_MIN = 5;     // perguntas por pessoa por minuto
const LIMIT_PER_DAY = 40;    // perguntas por pessoa por dia (aproximado)
const hits = new Map();

export default {
  async fetch(req, env) {
    const origin = req.headers.get("Origin") || "";
    const allowed = env.ALLOWED_ORIGIN || "*";
    const cors = {
      "Access-Control-Allow-Origin": allowed,
      "Access-Control-Allow-Methods": "POST, OPTIONS",
      "Access-Control-Allow-Headers": "Content-Type",
      "Vary": "Origin",
    };
    const json = (o, s = 200) =>
      new Response(JSON.stringify(o), { status: s, headers: { ...cors, "Content-Type": "application/json" } });

    if (req.method === "OPTIONS") return new Response(null, { headers: cors });
    if (req.method !== "POST") return json({ ok: true });
    if (allowed !== "*" && origin !== allowed) return json({ error: "origem" }, 403);

    // limite por pessoa (aproximado: a memória do servidor pode reiniciar)
    const ip = req.headers.get("CF-Connecting-IP") || "x";
    const now = Date.now();
    const arr = (hits.get(ip) || []).filter(t => now - t < 86400000);
    if (arr.length >= LIMIT_PER_DAY || arr.filter(t => now - t < 60000).length >= LIMIT_PER_MIN)
      return json({ error: "limite" }, 429);
    arr.push(now); hits.set(ip, arr);

    let body;
    try { body = await req.json(); } catch { return json({ error: "json" }, 400); }
    const system = String(body.system || "").slice(0, 12000);
    const msgs = (Array.isArray(body.messages) ? body.messages : []).slice(-20);
    if (!msgs.length || msgs[msgs.length - 1].role !== "user") return json({ error: "mensagens" }, 400);
    const contents = msgs.map(m => ({
      role: m.role === "assistant" ? "model" : "user",
      parts: [{ text: String(m.content || "").slice(0, 8000) }],
    }));

    const model = env.GEMINI_MODEL || DEFAULT_MODEL;
    const r = await fetch(
      `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`,
      {
        method: "POST",
        headers: { "content-type": "application/json", "x-goog-api-key": env.GEMINI_API_KEY },
        body: JSON.stringify({
          systemInstruction: { parts: [{ text: system }] },
          contents,
          generationConfig: { maxOutputTokens: 2000, temperature: 0.4 },
        }),
      }
    );
    if (r.status === 429) return json({ error: "cota" }, 429);
    if (!r.ok) return json({ error: "api", status: r.status }, 502);
    const d = await r.json();
    const text = ((d.candidates && d.candidates[0] && d.candidates[0].content && d.candidates[0].content.parts) || [])
      .map(p => p.text || "").join("\n").trim();
    if (!text) return json({ error: "vazio" }, 502);
    return json({ text });
  },
};

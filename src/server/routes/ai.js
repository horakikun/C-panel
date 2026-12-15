import crypto from 'node:crypto';

const PROVIDER_DEFAULTS = {
  nvidia: { baseUrl: 'https://integrate.api.nvidia.com/v1', model: 'qwen/qwen2.5-coder-32b-instruct' },
  openai: { baseUrl: 'https://api.openai.com/v1', model: 'gpt-4o-mini' },
  anthropic: { baseUrl: 'https://api.anthropic.com/v1', model: 'claude-3-5-sonnet-20241022' },
  gemini: { baseUrl: 'https://generativelanguage.googleapis.com/v1beta', model: 'gemini-2.5-flash' },
  openrouter: { baseUrl: 'https://openrouter.ai/api/v1', model: 'qwen/qwen-2.5-coder-32b-instruct:free' },
  groq: { baseUrl: 'https://api.groq.com/openai/v1', model: 'llama-3.3-70b-versatile' },
  ollama: { baseUrl: 'http://127.0.0.1:11434/v1', model: 'qwen2.5-coder:7b' },
  custom: { baseUrl: 'https://api.openai.com/v1', model: 'gpt-4o-mini' },
};

function maskKey(k) {
  const s = String(k || '');
  if (!s) return '';
  if (s.length <= 10) return '••••••';
  return `${s.slice(0, 6)}••••${s.slice(-4)}`;
}

async function callProvider({ provider, model, apiKey, baseUrl, messages }) {
  const started = Date.now();
  const def = PROVIDER_DEFAULTS[provider] || PROVIDER_DEFAULTS.custom;
  const cleanBase = String(baseUrl || def.baseUrl).replace(/\/+$/, '');
  const cleanModel = String(model || def.model).trim();

  if (provider === 'anthropic') {
    const sys = messages.filter((m) => m.role === 'system').map((m) => m.content).join('\n\n');
    const chat = messages.filter((m) => m.role !== 'system').map((m) => ({ role: m.role, content: m.content }));
    const res = await fetch(`${cleanBase}/messages`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-api-key': apiKey || '',
        'anthropic-version': '2023-06-01',
      },
      body: JSON.stringify({
        model: cleanModel,
        max_tokens: 1536,
        ...(sys ? { system: sys } : {}),
        messages: chat.length ? chat : [{ role: 'user', content: 'Hello' }],
      }),
      signal: AbortSignal.timeout(45000),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data?.error?.message || data?.message || `Anthropic HTTP ${res.status}`);
    const text = (data.content || []).map((c) => c.text || '').join('\n').trim();
    return { reply: text || '(empty response)', latencyMs: Date.now() - started, usage: data.usage || null };
  }

  if (provider === 'gemini') {
    const sys = messages.filter((m) => m.role === 'system').map((m) => m.content).join('\n\n');
    const contents = messages
      .filter((m) => m.role !== 'system')
      .map((m) => ({ role: m.role === 'assistant' ? 'model' : 'user', parts: [{ text: String(m.content || '') }] }));
    const url = `${cleanBase}/models/${encodeURIComponent(cleanModel)}:generateContent?key=${encodeURIComponent(apiKey || '')}`;
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        ...(sys ? { systemInstruction: { parts: [{ text: sys }] } } : {}),
        contents: contents.length ? contents : [{ role: 'user', parts: [{ text: 'Hello' }] }],
      }),
      signal: AbortSignal.timeout(45000),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data?.error?.message || `Gemini HTTP ${res.status}`);
    const text = data?.candidates?.[0]?.content?.parts?.map((p) => p.text || '').join('\n').trim();
    return { reply: text || '(empty response)', latencyMs: Date.now() - started, usage: data.usageMetadata || null };
  }

  // OpenAI-compatible (NVIDIA NIM, OpenAI, OpenRouter, Groq, Ollama, Custom)
  const headers = { 'Content-Type': 'application/json' };
  if (apiKey) headers['Authorization'] = `Bearer ${apiKey}`;
  if (provider === 'openrouter') {
    headers['HTTP-Referer'] = 'https://horeki.panel';
    headers['X-Title'] = 'Horeki c-Panel';
  }
  const endpoint = cleanBase.endsWith('/chat/completions') ? cleanBase : `${cleanBase}/chat/completions`;
  const res = await fetch(endpoint, {
    method: 'POST',
    headers,
    body: JSON.stringify({
      model: cleanModel,
      messages,
      temperature: 0.3,
      max_tokens: 1536,
    }),
    signal: AbortSignal.timeout(45000),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(data?.error?.message || data?.detail || data?.message || `Provider HTTP ${res.status}`);
  }
  const text = data?.choices?.[0]?.message?.content || '';
  return { reply: String(text).trim() || '(empty response)', latencyMs: Date.now() - started, usage: data.usage || null };
}

export function registerAiRoutes(app, { requireAuth, loadState, saveState, collectMetrics }) {
  app.get('/api/ai/assistants', requireAuth, (_req, res) => {
    const state = loadState();
    const list = (state.assistants || []).map((a) => ({
      ...a,
      apiKey: maskKey(a.apiKey),
      hasKey: Boolean(a.apiKey),
    }));
    res.json({ assistants: list });
  });

  app.post('/api/ai/assistants', requireAuth, (req, res) => {
    const state = loadState();
    if (!Array.isArray(state.assistants)) state.assistants = [];
    const b = req.body || {};
    const id = String(b.id || `ai_${crypto.randomBytes(4).toString('hex')}`);
    const existingIdx = state.assistants.findIndex((x) => x.id === id);
    const prev = existingIdx >= 0 ? state.assistants[existingIdx] : null;
    const incomingKey = String(b.apiKey || '').trim();
    const finalKey = incomingKey && !incomingKey.includes('••••') && !incomingKey.includes('…') ? incomingKey : (prev?.apiKey || '');
    const provider = String(b.provider || prev?.provider || 'nvidia');
    const def = PROVIDER_DEFAULTS[provider] || PROVIDER_DEFAULTS.custom;

    const entry = {
      id,
      name: String(b.name || 'Horeki Copilot').trim(),
      provider,
      model: String(b.model || def.model).trim(),
      apiKey: finalKey,
      baseUrl: String(b.baseUrl || def.baseUrl).trim(),
      context: {
        metrics: Boolean(b.context?.metrics ?? true),
        domains: Boolean(b.context?.domains ?? true),
        databases: Boolean(b.context?.databases ?? true),
        actions: Boolean(b.context?.actions ?? true),
      },
      status: b.status === 'error' ? 'error' : 'connected',
      requests: prev?.requests || 0,
      lastUsed: prev?.lastUsed || new Date().toISOString(),
      latency: Number(b.latency ?? prev?.latency ?? 0),
    };

    if (existingIdx >= 0) state.assistants[existingIdx] = entry;
    else state.assistants.unshift(entry);
    saveState(state);

    res.json({
      ok: true,
      assistant: { ...entry, apiKey: maskKey(entry.apiKey), hasKey: Boolean(entry.apiKey) },
    });
  });

  app.delete('/api/ai/assistants/:id', requireAuth, (req, res) => {
    const state = loadState();
    state.assistants = (state.assistants || []).filter((a) => a.id !== req.params.id);
    saveState(state);
    res.json({ ok: true });
  });

  app.post('/api/ai/test', requireAuth, async (req, res) => {
    const state = loadState();
    const b = req.body || {};
    const assistant = b.id ? (state.assistants || []).find((a) => a.id === b.id) : null;
    const provider = String(b.provider || assistant?.provider || 'nvidia');
    const model = String(b.model || assistant?.model || '');
    const baseUrl = String(b.baseUrl || assistant?.baseUrl || '');
    const incomingKey = String(b.apiKey || '').trim();
    const apiKey = incomingKey && !incomingKey.includes('••••') && !incomingKey.includes('…') ? incomingKey : (assistant?.apiKey || '');

    try {
      const result = await callProvider({
        provider,
        model,
        apiKey,
        baseUrl,
        messages: [{ role: 'user', content: 'Reply with OK and your model name in 5 words max.' }],
      });
      if (assistant) {
        assistant.status = 'connected';
        assistant.latency = result.latencyMs;
        assistant.lastUsed = new Date().toISOString();
        saveState(state);
      }
      res.json({ ok: true, latencyMs: result.latencyMs, reply: result.reply });
    } catch (err) {
      if (assistant) {
        assistant.status = 'error';
        saveState(state);
      }
      res.status(400).json({ ok: false, error: err.message || 'Provider connection failed' });
    }
  });

  app.post('/api/ai/chat', requireAuth, async (req, res) => {
    const state = loadState();
    const { assistantId, messages = [] } = req.body || {};
    const assistant = (state.assistants || []).find((a) => a.id === assistantId) || (state.assistants || [])[0];
    if (!assistant) {
      return res.status(400).json({ error: 'No AI assistant configured. Attach an AI provider first.' });
    }

    const ctxParts = [
      'You are an expert Linux, DevOps, Nginx, Docker, and Web Hosting Systems Engineer integrated inside Horeki c-Panel.',
      'Be concise, actionable, and provide exact commands or config blocks when helpful.',
    ];
    try {
      if (assistant.context?.metrics && typeof collectMetrics === 'function') {
        const m = await collectMetrics();
        ctxParts.push(
          `LIVE SERVER METRICS: Host=${m.hostname || 'server'}, CPU=${m.cpu?.usagePercent ?? 'N/A'}% (${m.cpu?.logicalCores ?? '?'} cores), RAM=${m.memory?.usedPercent ?? 'N/A'}%, Load=${JSON.stringify(m.cpu?.loadAvg || [])}.`
        );
      }
      if (assistant.context?.domains) {
        const doms = (state.domains || []).map((d) => `${d.domain} (${d.status}, SSL:${d.ssl ? 'on' : 'off'}, PHP:${d.phpVersion || 'n/a'})`);
        ctxParts.push(`DOMAINS (${doms.length}): ${doms.join(', ') || 'none'}.`);
      }
      if (assistant.context?.databases) {
        const dbs = (state.databases || []).map((d) => `${d.name} (${d.kind}, ${d.size || 0}MB, ${d.status})`);
        ctxParts.push(`DATABASES (${dbs.length}): ${dbs.join(', ') || 'none'}.`);
      }
      const projects = (state.projects || []).map((pr) => `${pr.name} [${pr.type}] (${pr.status})`);
      if (projects.length) ctxParts.push(`HOSTED APPS & BOTS (${projects.length}): ${projects.join(', ')}.`);
    } catch {
      /* ignore context errors */
    }

    const fullMessages = [
      { role: 'system', content: ctxParts.join('\n') },
      ...messages.slice(-16).map((m) => ({
        role: m.role === 'assistant' ? 'assistant' : 'user',
        content: String(m.content || ''),
      })),
    ];

    try {
      const result = await callProvider({
        provider: assistant.provider,
        model: assistant.model,
        apiKey: assistant.apiKey,
        baseUrl: assistant.baseUrl,
        messages: fullMessages,
      });
      assistant.requests = (assistant.requests || 0) + 1;
      assistant.lastUsed = new Date().toISOString();
      assistant.latency = result.latencyMs;
      assistant.status = 'connected';
      saveState(state);
      res.json({
        ok: true,
        reply: result.reply,
        latencyMs: result.latencyMs,
        requests: assistant.requests,
        usage: result.usage,
      });
    } catch (err) {
      assistant.status = 'error';
      saveState(state);
      res.status(502).json({ error: err.message || 'AI provider request failed' });
    }
  });
}

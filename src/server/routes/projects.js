import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawn, execFileSync } from 'node:child_process';

const PROJECTS_ROOT = process.env.HOREKI_PROJECTS_DIR || '/opt/horeki/projects';
const runningProcs = new Map(); // id -> { child, pid, startedAt, logs: string[], listeners: Set<res>, restarting: boolean }

function safeSlug(name) {
  const s = String(name || '').trim().toLowerCase().replace(/[^a-z0-9-_]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40);
  if (!s) throw new Error('Valid project name required');
  return s;
}

function parseEnvText(envText) {
  const env = {};
  for (const line of String(envText || '').split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const eq = trimmed.indexOf('=');
    if (eq === -1) continue;
    const k = trimmed.slice(0, eq).trim();
    const v = trimmed.slice(eq + 1).trim().replace(/^['"]|['"]$/g, '');
    if (k) env[k] = v;
  }
  return env;
}

function readProcStats(pid) {
  if (!pid) return { cpuPct: 0, ramMb: 0 };
  try {
    const status = fs.readFileSync(`/proc/${pid}/status`, 'utf8');
    const rssMatch = /^VmRSS:\s+(\d+)\s+kB/m.exec(status);
    const ramMb = rssMatch ? Number((Number(rssMatch[1]) / 1024).toFixed(1)) : 0;
    return { cpuPct: 0, ramMb };
  } catch {
    return { cpuPct: 0, ramMb: 0 };
  }
}

function appendLog(rec, line) {
  const ts = new Date().toISOString().slice(11, 19);
  const entry = `[${ts}] ${String(line || '').replace(/\r?\n$/, '')}`;
  rec.logs.push(entry);
  if (rec.logs.length > 500) rec.logs.shift();
  for (const res of rec.listeners) {
    if (!res.writableEnded) {
      res.write(`data: ${JSON.stringify({ line: entry })}\n\n`);
    }
  }
}

export function registerProjectRoutes(app, { requireAuth, requireStreamAuth, loadState, saveState }) {
  try {
    fs.mkdirSync(PROJECTS_ROOT, { recursive: true });
  } catch {
    /* non-root / restricted environment — project routes will report the missing directory */
  }

  function getRuntimeRecord(id) {
    if (!runningProcs.has(id)) {
      runningProcs.set(id, { child: null, pid: null, startedAt: null, logs: [], listeners: new Set(), stopping: false });
    }
    return runningProcs.get(id);
  }

  function startProjectProcess(project) {
    const rec = getRuntimeRecord(project.id);
    if (rec.child && !rec.child.killed) {
      return { ok: true, pid: rec.pid };
    }
    fs.mkdirSync(project.dir, { recursive: true });
    if (project.envText) {
      fs.writeFileSync(path.join(project.dir, '.env'), project.envText, { mode: 0o600 });
    }
    const envVars = { ...process.env, ...parseEnvText(project.envText) };
    if (project.port) envVars.PORT = String(project.port);

    const startCmd = String(project.startCommand || '').trim() || (
      project.runtime === 'python' ? 'python3 main.py' : 'node index.js'
    );

    rec.stopping = false;
    appendLog(rec, `Starting ${project.name} (${project.type}) -> ${startCmd}`);
    const child = spawn('/bin/bash', ['-lc', startCmd], {
      cwd: project.dir,
      env: envVars,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    rec.child = child;
    rec.pid = child.pid;
    rec.startedAt = Date.now();

    child.stdout.on('data', (buf) => {
      for (const l of buf.toString('utf8').split(/\r?\n/)) {
        if (l) appendLog(rec, l);
      }
    });
    child.stderr.on('data', (buf) => {
      for (const l of buf.toString('utf8').split(/\r?\n/)) {
        if (l) appendLog(rec, `[stderr] ${l}`);
      }
    });
    child.on('exit', (code, sig) => {
      appendLog(rec, `Process exited (code=${code ?? 'null'}, signal=${sig ?? 'none'})`);
      rec.child = null;
      rec.pid = null;
      const state = loadState();
      const target = (state.projects || []).find((p) => p.id === project.id);
      if (target) {
        if (!rec.stopping && target.autoRestart && code !== 0) {
          target.restarts = (target.restarts || 0) + 1;
          target.status = 'restarting';
          saveState(state);
          appendLog(rec, `Auto-restart enabled — restarting in 3s (restart #${target.restarts})...`);
          setTimeout(() => {
            const fresh = (loadState().projects || []).find((p) => p.id === project.id);
            if (fresh && !rec.stopping) startProjectProcess(fresh);
          }, 3000);
        } else {
          target.status = 'stopped';
          saveState(state);
        }
      }
    });

    const state = loadState();
    const target = (state.projects || []).find((p) => p.id === project.id);
    if (target) {
      target.status = 'running';
      target.lastStartedAt = new Date().toISOString();
      saveState(state);
    }
    return { ok: true, pid: child.pid };
  }

  function stopProjectProcess(projectId) {
    const rec = getRuntimeRecord(projectId);
    rec.stopping = true;
    if (rec.child && !rec.child.killed) {
      try { rec.child.kill('SIGTERM'); } catch { /* ignore */ }
      setTimeout(() => {
        if (rec.child && !rec.child.killed) {
          try { rec.child.kill('SIGKILL'); } catch { /* ignore */ }
        }
      }, 3000);
    }
    rec.child = null;
    rec.pid = null;
    const state = loadState();
    const target = (state.projects || []).find((p) => p.id === projectId);
    if (target) {
      target.status = 'stopped';
      saveState(state);
    }
  }

  function enrichProject(p) {
    const rec = runningProcs.get(p.id);
    const alive = Boolean(rec?.child && !rec.child.killed);
    const stats = alive ? readProcStats(rec.pid) : { cpuPct: 0, ramMb: 0 };
    return {
      ...p,
      status: alive ? 'running' : (p.status === 'restarting' ? 'restarting' : 'stopped'),
      pid: alive ? rec.pid : null,
      uptimeSec: alive && rec.startedAt ? Math.floor((Date.now() - rec.startedAt) / 1000) : 0,
      ramMb: stats.ramMb,
      cpuPct: stats.cpuPct,
    };
  }

  app.get('/api/projects', requireAuth, (_req, res) => {
    const state = loadState();
    const list = (state.projects || []).map(enrichProject);
    res.json({ projects: list });
  });

  app.post('/api/projects', requireAuth, (req, res) => {
    const b = req.body || {};
    let slug;
    try {
      slug = safeSlug(b.name);
    } catch (e) {
      return res.status(400).json({ error: e.message });
    }
    const state = loadState();
    if (!Array.isArray(state.projects)) state.projects = [];
    if (state.projects.some((p) => p.slug === slug)) {
      return res.status(409).json({ error: `Project '${slug}' already exists` });
    }

    const dir = path.join(PROJECTS_ROOT, slug);
    fs.mkdirSync(dir, { recursive: true });
    const runtime = ['node', 'python', 'docker', 'custom'].includes(b.runtime) ? b.runtime : 'node';
    const type = ['telegram-bot', 'web-app', 'ai-service', 'worker'].includes(b.type) ? b.type : 'web-app';
    const repoUrl = String(b.repoUrl || '').trim();
    const branch = String(b.branch || 'main').trim();
    const buildCommand = String(b.buildCommand || '').trim();
    const startCommand = String(b.startCommand || '').trim() || (runtime === 'python' ? 'python3 bot.py' : 'node index.js');
    const envText = String(b.envText || '');

    try {
      if (repoUrl && /^https:\/\/[a-zA-Z0-9._:/-]+(?:\.git)?$/.test(repoUrl)) {
        execFileSync('git', ['clone', '--depth', '1', '--branch', branch, repoUrl, dir], {
          stdio: ['ignore', 'pipe', 'pipe'],
          timeout: 90000,
        });
      } else {
        // Seed a clean runnable starter file so the user can test immediately or edit in File Manager
        if (runtime === 'python' && !fs.existsSync(path.join(dir, 'bot.py'))) {
          fs.writeFileSync(
            path.join(dir, 'bot.py'),
            `import os, time\nprint("Horeki Python ${type} '${slug}' online. BOT_TOKEN set:", bool(os.getenv("BOT_TOKEN")))\nwhile True:\n    time.sleep(30)\n`
          );
        } else if (runtime === 'node' && !fs.existsSync(path.join(dir, 'index.js'))) {
          fs.writeFileSync(
            path.join(dir, 'index.js'),
            `console.log("Horeki Node.js ${type} '${slug}' online on PID", process.pid);\nsetInterval(() => {}, 30000);\n`
          );
        }
      }
      if (envText) {
        fs.writeFileSync(path.join(dir, '.env'), envText, { mode: 0o600 });
      }
      if (buildCommand) {
        execFileSync('/bin/bash', ['-lc', buildCommand], { cwd: dir, timeout: 120000, stdio: ['ignore', 'pipe', 'pipe'] });
      }
    } catch (err) {
      return res.status(400).json({ error: err.stderr?.toString?.() || err.message || 'Project initialization failed' });
    }

    const project = {
      id: crypto.randomUUID(),
      name: String(b.name).trim(),
      slug,
      type,
      runtime,
      dir,
      repoUrl,
      branch,
      buildCommand,
      startCommand,
      port: b.port ? Number(b.port) : null,
      envText,
      autoRestart: Boolean(b.autoRestart ?? true),
      webhookSecret: crypto.randomBytes(16).toString('hex'),
      status: 'stopped',
      restarts: 0,
      createdAt: new Date().toISOString(),
    };
    state.projects.unshift(project);
    saveState(state);

    if (b.autoStart !== false) {
      startProjectProcess(project);
    }
    res.status(201).json({ ok: true, project: enrichProject(project) });
  });

  app.patch('/api/projects/:id', requireAuth, (req, res) => {
    const state = loadState();
    const project = (state.projects || []).find((p) => p.id === req.params.id);
    if (!project) return res.status(404).json({ error: 'Project not found' });
    const b = req.body || {};
    if (typeof b.startCommand === 'string') project.startCommand = b.startCommand;
    if (typeof b.buildCommand === 'string') project.buildCommand = b.buildCommand;
    if (typeof b.branch === 'string') project.branch = b.branch;
    if (typeof b.envText === 'string') {
      project.envText = b.envText;
      fs.mkdirSync(project.dir, { recursive: true });
      fs.writeFileSync(path.join(project.dir, '.env'), b.envText, { mode: 0o600 });
    }
    if (typeof b.autoRestart === 'boolean') project.autoRestart = b.autoRestart;
    if (b.port !== undefined) project.port = b.port ? Number(b.port) : null;
    saveState(state);
    res.json({ ok: true, project: enrichProject(project) });
  });

  app.post('/api/projects/:id/action', requireAuth, (req, res) => {
    const state = loadState();
    const project = (state.projects || []).find((p) => p.id === req.params.id);
    if (!project) return res.status(404).json({ error: 'Project not found' });
    const action = String(req.body?.action || '').toLowerCase();

    if (action === 'start') {
      startProjectProcess(project);
      return res.json({ ok: true, project: enrichProject(project) });
    }
    if (action === 'stop') {
      stopProjectProcess(project.id);
      return res.json({ ok: true, project: enrichProject(project) });
    }
    if (action === 'restart') {
      stopProjectProcess(project.id);
      setTimeout(() => startProjectProcess(project), 400);
      return res.json({ ok: true, project: enrichProject(project) });
    }
    if (action === 'redeploy') {
      const rec = getRuntimeRecord(project.id);
      try {
        if (project.repoUrl && fs.existsSync(path.join(project.dir, '.git'))) {
          appendLog(rec, `Git pull origin ${project.branch}...`);
          execFileSync('git', ['pull', 'origin', project.branch], { cwd: project.dir, timeout: 60000 });
        }
        if (project.buildCommand) {
          appendLog(rec, `Running build: ${project.buildCommand}`);
          execFileSync('/bin/bash', ['-lc', project.buildCommand], { cwd: project.dir, timeout: 120000 });
        }
        stopProjectProcess(project.id);
        setTimeout(() => startProjectProcess(project), 400);
        return res.json({ ok: true, project: enrichProject(project) });
      } catch (err) {
        return res.status(500).json({ error: err.stderr?.toString?.() || err.message || 'Redeploy failed' });
      }
    }
    return res.status(400).json({ error: 'Action must be start, stop, restart, or redeploy' });
  });

  app.delete('/api/projects/:id', requireAuth, (req, res) => {
    const state = loadState();
    const idx = (state.projects || []).findIndex((p) => p.id === req.params.id);
    if (idx === -1) return res.status(404).json({ error: 'Project not found' });
    const [removed] = state.projects.splice(idx, 1);
    stopProjectProcess(removed.id);
    runningProcs.delete(removed.id);
    try {
      if (removed.dir && removed.dir.startsWith(PROJECTS_ROOT)) {
        fs.rmSync(removed.dir, { recursive: true, force: true });
      }
    } catch { /* ignore */ }
    saveState(state);
    res.json({ ok: true });
  });

  app.get('/api/projects/:id/logs', requireAuth, (req, res) => {
    const rec = getRuntimeRecord(req.params.id);
    res.json({ logs: rec.logs });
  });

  app.get('/api/projects/:id/logs/stream', (req, res) => {
    if (!requireStreamAuth(req, res)) return;
    const rec = getRuntimeRecord(req.params.id);
    res.setHeader('Content-Type', 'text/event-stream');
    res.setHeader('Cache-Control', 'no-cache, no-transform');
    res.setHeader('Connection', 'keep-alive');
    res.setHeader('X-Accel-Buffering', 'no');
    res.flushHeaders?.();
    for (const line of rec.logs.slice(-150)) {
      res.write(`data: ${JSON.stringify({ line })}\n\n`);
    }
    rec.listeners.add(res);
    req.on('close', () => rec.listeners.delete(res));
  });

  // Public Git webhook auto-redeploy endpoint
  app.post('/api/projects/:id/webhook/:secret', (req, res) => {
    const state = loadState();
    const project = (state.projects || []).find((p) => p.id === req.params.id && p.webhookSecret === req.params.secret);
    if (!project) return res.status(403).json({ error: 'Invalid webhook secret' });
    const rec = getRuntimeRecord(project.id);
    appendLog(rec, 'Webhook triggered — pulling latest changes & restarting...');
    try {
      if (project.repoUrl && fs.existsSync(path.join(project.dir, '.git'))) {
        execFileSync('git', ['pull', 'origin', project.branch], { cwd: project.dir, timeout: 60000 });
      }
      if (project.buildCommand) {
        execFileSync('/bin/bash', ['-lc', project.buildCommand], { cwd: project.dir, timeout: 120000 });
      }
      stopProjectProcess(project.id);
      setTimeout(() => startProjectProcess(project), 400);
      res.json({ ok: true, redeployed: project.name });
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });
}

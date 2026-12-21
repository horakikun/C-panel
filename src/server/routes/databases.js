import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFileSync, spawnSync } from 'node:child_process';

function hasBin(bin) {
  try {
    execFileSync('which', [bin], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
}

function isServiceActive(units) {
  for (const u of units) {
    try {
      const out = execFileSync('systemctl', ['is-active', u], { stdio: ['ignore', 'pipe', 'ignore'], encoding: 'utf8', timeout: 2000 }).trim();
      if (out === 'active') return true;
    } catch { /* ignore */ }
  }
  return false;
}

function probeEngines() {
  const mysql = hasBin('mysql') && isServiceActive(['mysql', 'mariadb']);
  const mariadb = hasBin('mariadb') && isServiceActive(['mariadb', 'mysql']);
  const postgres = hasBin('psql') && isServiceActive(['postgresql']);
  const sqlite = hasBin('sqlite3');
  return { mysql, mariadb, postgres, sqlite };
}

function sqlIdent(name) {
  const clean = String(name || '').trim().toLowerCase().replace(/[^a-z0-9_]/g, '');
  if (!/^[a-z][a-z0-9_]{0,47}$/.test(clean)) {
    throw new Error('Identifier must start with a letter and use only lowercase letters, numbers, and underscores');
  }
  return clean;
}

function runMysql(sql, dbName = '') {
  const args = ['-u', 'root', '--batch', '--raw'];
  if (dbName) args.push(dbName);
  const res = spawnSync('mysql', args, { input: sql, encoding: 'utf8', timeout: 15000 });
  if (res.error) throw res.error;
  if (res.status !== 0) throw new Error(res.stderr?.trim() || 'MySQL query failed');
  return res.stdout || '';
}

function runPsql(sql, dbName = 'postgres') {
  const res = spawnSync('su', ['-', 'postgres', '-c', `psql -d ${dbName} -F $'\\t' -A`], {
    input: sql,
    encoding: 'utf8',
    timeout: 15000,
  });
  if (res.error) throw res.error;
  if (res.status !== 0) throw new Error(res.stderr?.trim() || 'PostgreSQL query failed');
  return res.stdout || '';
}

function runSqlite(dbPath, sql) {
  const res = spawnSync('sqlite3', ['-header', '-separator', '\t', dbPath], {
    input: sql,
    encoding: 'utf8',
    timeout: 15000,
  });
  if (res.error) throw res.error;
  if (res.status !== 0) throw new Error(res.stderr?.trim() || 'SQLite query failed');
  return res.stdout || '';
}

function parseTsv(out) {
  const lines = String(out || '').split(/\r?\n/).filter((l) => l.length > 0);
  if (!lines.length) return { cols: [], rows: [] };
  const cols = lines[0].split('\t');
  const rows = lines.slice(1).map((l) => l.split('\t'));
  return { cols, rows };
}

export function registerDatabaseRoutes(app, { requireAuth, loadState, saveState, DATA_DIR }) {
  const DB_DIR = path.join(DATA_DIR, 'databases');
  fs.mkdirSync(DB_DIR, { recursive: true, mode: 0o700 });

  function getSqlitePath(name) {
    return path.join(DB_DIR, `${name}.sqlite`);
  }

  function refreshDbMeta(db, engines) {
    try {
      if (db.backend === 'sqlite') {
        const fp = getSqlitePath(db.name);
        if (fs.existsSync(fp)) {
          db.size = Number((fs.statSync(fp).size / (1024 * 1024)).toFixed(2));
          if (engines.sqlite) {
            const out = runSqlite(fp, "SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%';");
            const parsed = parseTsv(out);
            db.tables = parsed.rows.map((r) => ({
              name: r[0],
              rows: 0,
              size: 0.1,
              collation: 'UTF8',
            }));
          }
        }
      } else if ((db.kind.startsWith('MySQL') || db.kind.startsWith('MariaDB')) && (engines.mysql || engines.mariadb)) {
        const out = runMysql(
          `SELECT TABLE_NAME, IFNULL(TABLE_ROWS,0), ROUND(IFNULL((DATA_LENGTH+INDEX_LENGTH)/1048576,0),2), IFNULL(TABLE_COLLATION,'utf8mb4_unicode_ci') FROM information_schema.TABLES WHERE TABLE_SCHEMA='${db.name}';`
        );
        const parsed = parseTsv(out);
        db.tables = parsed.rows.map((r) => ({
          name: r[0],
          rows: Number(r[1]) || 0,
          size: Number(r[2]) || 0,
          collation: r[3] || db.charset,
        }));
        db.size = Number(db.tables.reduce((a, t) => a + t.size, 0).toFixed(2));
      } else if (db.kind.startsWith('PostgreSQL') && engines.postgres) {
        const out = runPsql(
          `SELECT tablename, 0, ROUND(pg_total_relation_size(quote_ident(tablename))::numeric/1048576, 2), 'UTF8' FROM pg_tables WHERE schemaname='public';`,
          db.name
        );
        const parsed = parseTsv(out);
        db.tables = parsed.rows.map((r) => ({
          name: r[0],
          rows: Number(r[1]) || 0,
          size: Number(r[2]) || 0,
          collation: 'UTF8',
        }));
        db.size = Number(db.tables.reduce((a, t) => a + t.size, 0).toFixed(2));
      }
    } catch {
      /* keep existing cached metadata */
    }
    return db;
  }

  app.get('/api/databases', requireAuth, (req, res) => {
    const state = loadState();
    const engines = probeEngines();
    let list = (state.databases || []).map((db) => refreshDbMeta(db, engines));
    saveState(state);
    if (req.user?.role === 'subuser') {
      const allowed = new Set(req.user.scopedDatabases || []);
      list = list.filter((db) => allowed.has(db.name) || db.owner === req.user.username);
    }
    res.json({ databases: list, engines });
  });

  app.post('/api/databases', requireAuth, (req, res) => {
    const b = req.body || {};
    let name;
    try {
      name = sqlIdent(b.name);
    } catch (e) {
      return res.status(400).json({ error: e.message });
    }
    const kind = ['MySQL 8.0', 'MariaDB 10.11', 'PostgreSQL 16'].includes(b.kind) ? b.kind : 'MySQL 8.0';
    const charset = String(b.charset || (kind.startsWith('PostgreSQL') ? 'UTF8' : 'utf8mb4_unicode_ci')).replace(/[^a-zA-Z0-9_.-]/g, '');
    const state = loadState();
    if ((state.databases || []).some((d) => d.name === name)) {
      return res.status(409).json({ error: `Database '${name}' already exists` });
    }

    const engines = probeEngines();
    const users = Array.isArray(b.users) ? b.users : [];
    const hosts = Array.isArray(b.hosts) && b.hosts.length ? b.hosts : ['localhost'];
    let backend = 'sqlite';
    let note = '';

    try {
      if ((kind.startsWith('MySQL') || kind.startsWith('MariaDB')) && (engines.mysql || engines.mariadb)) {
        backend = 'mysql';
        runMysql(`CREATE DATABASE IF NOT EXISTS \`${name}\` CHARACTER SET utf8mb4 COLLATE ${charset};`);
        for (const u of users) {
          const uname = sqlIdent(u.name);
          const upw = String(u.password || crypto.randomBytes(12).toString('hex')).replace(/'/g, '');
          const privList = Array.isArray(u.privileges) && u.privileges.length ? u.privileges.join(', ') : 'ALL PRIVILEGES';
          for (const h of hosts) {
            const safeHost = String(h).replace(/[^a-zA-Z0-9.%_-]/g, '') || 'localhost';
            runMysql(`CREATE USER IF NOT EXISTS '${uname}'@'${safeHost}' IDENTIFIED BY '${upw}'; GRANT ${privList} ON \`${name}\`.* TO '${uname}'@'${safeHost}'; FLUSH PRIVILEGES;`);
          }
        }
      } else if (kind.startsWith('PostgreSQL') && engines.postgres) {
        backend = 'postgres';
        runPsql(`CREATE DATABASE "${name}" ENCODING 'UTF8';`);
        for (const u of users) {
          const uname = sqlIdent(u.name);
          const upw = String(u.password || crypto.randomBytes(12).toString('hex')).replace(/'/g, '');
          runPsql(`DO $$ BEGIN IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname='${uname}') THEN CREATE ROLE "${uname}" LOGIN PASSWORD '${upw}'; END IF; END $$; GRANT ALL PRIVILEGES ON DATABASE "${name}" TO "${uname}";`);
        }
      } else {
        // Native SQLite storage fallback so database management + SQL console work immediately even without MySQL/PG installed
        backend = 'sqlite';
        const fp = getSqlitePath(name);
        if (engines.sqlite) {
          runSqlite(fp, 'CREATE TABLE IF NOT EXISTS _horeki_meta (id INTEGER PRIMARY KEY, created_at TEXT); INSERT INTO _horeki_meta(created_at) VALUES (datetime("now"));');
        } else {
          fs.writeFileSync(fp, '');
        }
        note = `${kind} daemon not active on host — provisioned with local SQLite engine (${fp})`;
      }

      const record = {
        id: crypto.randomUUID(),
        name,
        kind,
        backend,
        charset,
        size: 0.05,
        status: 'running',
        users: users.map((u) => ({ name: String(u.name), privileges: Array.isArray(u.privileges) ? u.privileges : ['ALL PRIVILEGES'] })),
        tables: [],
        hosts,
        createdAt: new Date().toISOString(),
      };
      refreshDbMeta(record, engines);
      state.databases.unshift(record);
      saveState(state);
      res.status(201).json({ ok: true, database: record, note });
    } catch (err) {
      res.status(500).json({ error: err.message || 'Database creation failed' });
    }
  });

  app.patch('/api/databases/:id', requireAuth, (req, res) => {
    const state = loadState();
    const db = (state.databases || []).find((d) => d.id === req.params.id);
    if (!db) return res.status(404).json({ error: 'Database not found' });
    const b = req.body || {};
    if (b.status === 'running' || b.status === 'stopped') db.status = b.status;
    if (Array.isArray(b.hosts)) db.hosts = b.hosts;
    if (Array.isArray(b.users)) db.users = b.users;
    saveState(state);
    res.json({ ok: true, database: db });
  });

  app.delete('/api/databases/:id', requireAuth, (req, res) => {
    const state = loadState();
    const idx = (state.databases || []).findIndex((d) => d.id === req.params.id);
    if (idx === -1) return res.status(404).json({ error: 'Database not found' });
    const db = state.databases[idx];
    const engines = probeEngines();
    try {
      if (db.backend === 'mysql' && (engines.mysql || engines.mariadb)) {
        runMysql(`DROP DATABASE IF EXISTS \`${db.name}\`;`);
      } else if (db.backend === 'postgres' && engines.postgres) {
        runPsql(`DROP DATABASE IF EXISTS "${db.name}";`);
      } else {
        const fp = getSqlitePath(db.name);
        if (fs.existsSync(fp)) fs.unlinkSync(fp);
      }
    } catch { /* proceed with state cleanup */ }
    state.databases.splice(idx, 1);
    saveState(state);
    res.json({ ok: true });
  });

  app.post('/api/databases/:id/query', requireAuth, (req, res) => {
    const state = loadState();
    const db = (state.databases || []).find((d) => d.id === req.params.id);
    if (!db) return res.status(404).json({ error: 'Database not found' });
    const sql = String(req.body?.sql || '').trim();
    if (!sql) return res.status(400).json({ error: 'SQL query is required' });

    const started = Date.now();
    const engines = probeEngines();
    try {
      let rawOut = '';
      if (db.backend === 'mysql' && (engines.mysql || engines.mariadb)) {
        rawOut = runMysql(sql, db.name);
      } else if (db.backend === 'postgres' && engines.postgres) {
        rawOut = runPsql(sql, db.name);
      } else if (engines.sqlite) {
        rawOut = runSqlite(getSqlitePath(db.name), sql);
      } else {
        return res.status(400).json({ error: 'No SQL CLI binary (mysql/psql/sqlite3) installed on this host yet. Install one from the App Store.' });
      }
      const parsed = parseTsv(rawOut);
      refreshDbMeta(db, engines);
      saveState(state);
      res.json({
        ok: true,
        cols: parsed.cols,
        rows: parsed.rows.slice(0, 500),
        rowCount: parsed.rows.length,
        ms: Date.now() - started,
        msg: parsed.rows.length ? `${parsed.rows.length} row(s) returned` : 'Query executed successfully',
        database: db,
      });
    } catch (err) {
      res.status(400).json({ error: err.message || 'SQL execution failed' });
    }
  });

  app.get('/api/databases/:id/export', requireAuth, (req, res) => {
    const state = loadState();
    const db = (state.databases || []).find((d) => d.id === req.params.id);
    if (!db) return res.status(404).json({ error: 'Database not found' });
    const engines = probeEngines();
    try {
      let dump = '';
      if (db.backend === 'mysql' && hasBin('mysqldump')) {
        dump = execFileSync('mysqldump', ['-u', 'root', db.name], { encoding: 'utf8', timeout: 30000 });
      } else if (db.backend === 'postgres' && hasBin('pg_dump')) {
        dump = execFileSync('su', ['-', 'postgres', '-c', `pg_dump ${db.name}`], { encoding: 'utf8', timeout: 30000 });
      } else if (engines.sqlite && fs.existsSync(getSqlitePath(db.name))) {
        dump = execFileSync('sqlite3', [getSqlitePath(db.name), '.dump'], { encoding: 'utf8', timeout: 30000 });
      } else {
        dump = `-- Horeki SQL Export for ${db.name} (${db.kind})\n-- Generated ${new Date().toISOString()}\n`;
      }
      res.setHeader('Content-Type', 'application/sql; charset=utf-8');
      res.setHeader('Content-Disposition', `attachment; filename="${db.name}.sql"`);
      res.send(dump);
    } catch (err) {
      res.status(500).json({ error: err.message || 'SQL export failed' });
    }
  });

  app.post('/api/databases/:id/import', requireAuth, (req, res) => {
    const state = loadState();
    const db = (state.databases || []).find((d) => d.id === req.params.id);
    if (!db) return res.status(404).json({ error: 'Database not found' });
    const sql = String(req.body?.sql || '').trim();
    if (!sql) return res.status(400).json({ error: 'SQL dump content is required' });
    const engines = probeEngines();
    try {
      if (db.backend === 'mysql' && (engines.mysql || engines.mariadb)) {
        runMysql(sql, db.name);
      } else if (db.backend === 'postgres' && engines.postgres) {
        runPsql(sql, db.name);
      } else if (engines.sqlite) {
        runSqlite(getSqlitePath(db.name), sql);
      } else {
        return res.status(400).json({ error: 'No SQL CLI available on host for import' });
      }
      refreshDbMeta(db, engines);
      saveState(state);
      res.json({ ok: true, database: db });
    } catch (err) {
      res.status(400).json({ error: err.message || 'SQL import failed' });
    }
  });
}

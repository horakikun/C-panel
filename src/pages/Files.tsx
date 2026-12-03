import { useRef, useState } from "react";
import { ArrowUp, ChevronRight, Download, File, FileCode2, FileJson, FileText, Folder, FolderPlus, Home, Pencil, Save, Search, Shield, Trash2, Upload } from "lucide-react";
import { usePanel } from "../store";
import { fmtDateTime, daysAgo, hoursAgo, minutesAgo } from "../data/mock";
import { Badge, Button, Card, ConfirmModal, Field, IconBtn, Input, Modal, Td, Th } from "../components/ui";

type Node = { name: string; type: "dir" | "file"; size?: number; modified: string; perms: string; children?: Node[]; content?: string };

const f = (name: string, size: number, content: string | undefined, modified = daysAgo(3), perms = "-rw-r--r--"): Node => ({ name, type: "file", size, modified, perms, content });
const d = (name: string, children: Node[], modified = daysAgo(10), perms = "drwxr-xr-x"): Node => ({ name, type: "dir", modified, perms, children });

const seedTree = (): Node[] => [
  d("domains", [
    d("noorbazaar.com", [
      d("public_html", [
        f("index.php", 0.4, "<?php\ndefine( 'WP_USE_THEMES', true );\nrequire __DIR__ . '/wp-blog-header.php';"),
        f("wp-config.php", 3.2, "<?php\ndefine( 'DB_NAME', 'horeki_wp' );\ndefine( 'DB_USER', 'horeki_wp' );\ndefine( 'DB_PASSWORD', '••••••••••••' );\ndefine( 'DB_HOST', 'localhost' );\ndefine( 'DB_CHARSET', 'utf8mb4' );\ndefine( 'AUTH_KEY', 'x7Kd9…' );\n$table_prefix = 'wp_';"),
        f(".htaccess", 1.1, "<IfModule mod_rewrite.c>\nRewriteEngine On\nRewriteRule .* - [E=HTTP_AUTHORIZATION:%{HTTP:Authorization}]\nRewriteBase /\nRewriteRule ^index\\.php$ - [L]\nRewriteCond %{REQUEST_FILENAME} !-f\nRewriteCond %{REQUEST_FILENAME} !-d\nRewriteRule . /index.php [L]\n</IfModule>"),
        d("wp-content", [d("themes", [d("noor-shop", [f("functions.php", 18.4, "<?php\nadd_action( 'after_setup_theme', function () {\n\tadd_theme_support( 'woocommerce' );\n\tadd_theme_support( 'html5' );\n} );", hoursAgo(30))])]), d("plugins", [d("woocommerce", []), d("redis-cache", [])]), f("index.php", 0, "<?php // Silence is golden.")], hoursAgo(2)),
        d("wp-admin", [f("index.php", 0.1, undefined, daysAgo(150))], daysAgo(150)),
        d("wp-includes", [], daysAgo(150)),
      ], hoursAgo(2)),
      d("logs", [f("access.log", 48200, undefined, minutesAgo(1)), f("error.log", 1840, "[Sun Mar 01 03:14:11 2026] PHP Fatal error:  Allowed memory size of 134217728 bytes exhausted in class-wp-post.php:248", hoursAgo(2))], minutesAgo(1), "drwxr-x---"),
      f(".env", 0.6, "WP_ENV=production\nWP_HOME=https://noorbazaar.com\nWP_SITEURL=https://noorbazaar.com\nREDIS_HOST=127.0.0.1", daysAgo(40), "-rw-------"),
    ]),
    d("api.noorbazaar.com", [
      d("app", [
        f("index.js", 2.4, "import express from 'express';\nimport { router } from './routes/index.js';\n\nconst app = express();\napp.use(express.json());\napp.use('/api/v2', router);\napp.listen(3000, '127.0.0.1', () => console.log('api ready'));\n", minutesAgo(40)),
        f("package.json", 1.1, "{\n  \"name\": \"noorbazaar-api\",\n  \"type\": \"module\",\n  \"scripts\": { \"start\": \"node index.js\" },\n  \"dependencies\": { \"express\": \"^4.21\", \"pg\": \"^8.13\" }\n}", daysAgo(12)),
        f(".env", 0.5, "DATABASE_URL=postgres://api_user:••••@127.0.0.1:5432/noorbazaar_api\nPORT=3000\nNODE_ENV=production", daysAgo(12), "-rw-------"),
        d("routes", [f("index.js", 6.2, "export const router = (await import('./products.js')).router;", daysAgo(5)), f("products.js", 9.8, "import { Router } from 'express';\nexport const router = Router();\nrouter.get('/products', async (req, res) => {\n  const { rows } = await pool.query('SELECT id, name, price FROM products LIMIT 50');\n  res.json(rows);\n});", daysAgo(5))], daysAgo(5)),
      ], minutesAgo(40)),
      f("ecosystem.config.js", 0.7, "module.exports = {\n  apps: [{ name: 'api', script: './app/index.js', instances: 2, exec_mode: 'cluster', max_memory_restart: '512M' }]\n};", daysAgo(20)),
    ], minutesAgo(40)),
    d("horeki.dev", [d("public_html", [f("index.html", 14.2, "<!doctype html>\n<html lang=\"en\">\n  <head>\n    <meta charset=\"utf-8\" />\n    <meta name=\"viewport\" content=\"width=device-width, initial-scale=1\" />\n    <title>Horeki — hosting that speaks to your AI</title>\n    <link rel=\"stylesheet\" href=\"/assets/style.css\" />\n  </head>\n  <body>\n    <main id=\"app\"></main>\n  </body>\n</html>", daysAgo(9)), d("assets", [f("style.css", 42.6, ":root { color-scheme: dark; }\nbody { margin: 0; font-family: Inter, system-ui, sans-serif; }", daysAgo(9)), f("app.js", 88.1, undefined, daysAgo(9))], daysAgo(9))], daysAgo(9))], daysAgo(9)),
    d("umrani.pk", [d("public_html", [f("index.php", 0.4, "<?php require __DIR__ . '/wp-blog-header.php';"), f("wp-config.php", 3.1, undefined)]), d("logs", [])], daysAgo(1)),
    d("staging.noorbazaar.com", [d("public_html", [f("index.html", 1.2, "<h1>Staging — suspended</h1>")]), f(".htaccess", 0.3, "Require all denied")], daysAgo(6)),
  ]),
  d("backups", [f("db-horeki_wp-2026-03-01.sql.gz", 1126000, undefined, hoursAgo(9), "-rw-------"), f("full-2026-02-28.tar.zst", 4180000, undefined, daysAgo(2), "-rw-------")], hoursAgo(9), "drwx------"),
  d("logs", [f("nginx-access.log", 18400, undefined, minutesAgo(1)), f("nginx-error.log", 1420, undefined, minutesAgo(31)), f("horeki-panel.log", 620, undefined, minutesAgo(4)), f("php8.3-fpm.log", 210, undefined, hoursAgo(1))], minutesAgo(1)),
  d(".ssh", [f("authorized_keys", 0.8, "ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIBxQ9… ayaan@mac", daysAgo(200), "-rw-------"), f("known_hosts", 2.2, undefined, daysAgo(2), "-rw-------")], daysAgo(200), "drwx------"),
  d(".config", [d("horeki", [f("config.toml", 1.4, "[panel]\ntheme = \"dark\"\nrefresh_interval = 2\n\n[ai]\nstore_keys_encrypted = true", daysAgo(14))], daysAgo(14))], daysAgo(14), "drwx------"),
  f("README.txt", 0.3, "Welcome to /home/admin.\nPlace site files under domains/<domain>/public_html.", daysAgo(300)),
];

function getAt(nodes: Node[], path: string[]): Node[] {
  let cur = nodes;
  for (const seg of path) {
    const next = cur.find((n) => n.name === seg && n.type === "dir");
    if (!next) return [];
    cur = next.children ?? [];
  }
  return cur;
}
function updateAt(nodes: Node[], path: string[], fn: (children: Node[]) => Node[]): Node[] {
  if (path.length === 0) return fn(nodes);
  const [head, ...rest] = path;
  return nodes.map((n) => (n.name === head && n.type === "dir" ? { ...n, children: updateAt(n.children ?? [], rest, fn), modified: new Date().toISOString() } : n));
}
const fmtSize = (b?: number) => (b === undefined ? "—" : b >= 1048576 ? `${(b / 1048576).toFixed(2)} GB` : b >= 1024 ? `${(b / 1024).toFixed(1)} MB` : b < 1 ? `${Math.max(1, Math.round((b ?? 0) * 1024))} B` : `${Math.round(b)} KB`);
const iconFor = (n: Node) => {
  if (n.type === "dir") return n.name === ".ssh" || n.name === ".config" || n.name === "backups" ? Shield : n.name === "logs" ? FileText : Folder;
  if (/\.(php|js|ts|css|html|json|toml|env|htaccess)$/.test(n.name) || n.name.startsWith(".")) return n.name.endsWith(".json") ? FileJson : FileCode2;
  return File;
};

export function Files() {
  const p = usePanel();
  const [tree, setTree] = useState<Node[]>(seedTree);
  const [path, setPath] = useState<string[]>([]);
  const [q, setQ] = useState("");
  const [creating, setCreating] = useState<"dir" | "file" | null>(null);
  const [newName, setNewName] = useState("");
  const [renaming, setRenaming] = useState<string | null>(null);
  const [renameTo, setRenameTo] = useState("");
  const [editing, setEditing] = useState<{ path: string[]; node: Node } | null>(null);
  const [draft, setDraft] = useState("");
  const [del, setDel] = useState<Node | null>(null);
  const uploadRef = useRef<HTMLInputElement>(null);

  const here = getAt(tree, path);
  const s = q.trim().toLowerCase();
  const items = [...here]
    .filter((n) => !s || n.name.toLowerCase().includes(s))
    .sort((a, b) => (a.type === b.type ? a.name.localeCompare(b.name) : a.type === "dir" ? -1 : 1));
  const du = (n: Node): number => (n.type === "dir" ? (n.children ?? []).reduce((a, c) => a + du(c), 0) : n.size ?? 0);

  const add = (type: "dir" | "file") => {
    const name = newName.trim();
    if (!name || here.some((n) => n.name === name)) return;
    const node: Node = type === "dir" ? d(name, []) : f(name, 0, "");
    setTree((t) => updateAt(t, path, (c) => [...c, node]));
    setCreating(null);
    setNewName("");
    p.toast(`${type === "dir" ? "Folder" : "File"} created`, `/${[...path, name].join("/")}`, "ok");
  };
  const upload = (files: FileList | null) => {
    if (!files || !files.length) return;
    const nodes: Node[] = Array.from(files).map((file) => f(file.name, file.size / 1024, undefined));
    setTree((t) => updateAt(t, path, (c) => [...c.filter((x) => !nodes.some((n) => n.name === x.name)), ...nodes]));
    p.toast(`${nodes.length} file${nodes.length > 1 ? "s" : ""} uploaded`, `to /home/${[...path].join("/")}`, "ok");
  };
  const open = (n: Node) => {
    if (n.type === "dir") setPath((pt) => [...pt, n.name]);
    else if (n.content !== undefined) {
      setEditing({ path, node: n });
      setDraft(n.content ?? "");
    } else p.toast("No preview", `${n.name} is binary — download it to view`, "info");
  };
  const save = () => {
    if (!editing) return;
    const fp = [...editing.path, editing.node.name];
    setTree((t) => updateAt(t, editing.path, (c) => c.map((x) => (x.name === editing.node.name ? { ...x, content: draft, size: draft.length / 1024, modified: new Date().toISOString() } : x))));
    p.toast("File saved", `/${fp.join("/")}`, "ok");
    setEditing(null);
  };
  const remove = (n: Node) => {
    setTree((t) => updateAt(t, path, (c) => c.filter((x) => x.name !== n.name)));
    p.toast(n.type === "dir" ? "Folder deleted" : "File deleted", n.name, "info");
  };

  return (
    <div className="space-y-5">
      <div className="flex flex-col gap-4 md:flex-row md:items-end md:justify-between anim-fade-up">
        <div>
          <p className="text-[11px] font-semibold text-accent uppercase tracking-[0.14em] mb-1.5">Workspace</p>
          <h1 className="text-2xl font-semibold tracking-tight text-fg">File Manager</h1>
          <p className="text-sm text-fg-3 mt-1">Browse, edit and upload files under /home/{p.user.username}. Permissions are preserved.</p>
        </div>
        <div className="flex items-center gap-2 flex-wrap">
          <input ref={uploadRef} type="file" multiple className="hidden" onChange={(e) => { upload(e.target.files); e.target.value = ""; }} />
          <Button variant="outline" icon={Upload} onClick={() => uploadRef.current?.click()}>
            Upload
          </Button>
          <Button variant="outline" icon={File} onClick={() => { setCreating("file"); setNewName(""); }}>
            New file
          </Button>
          <Button icon={FolderPlus} onClick={() => { setCreating("dir"); setNewName(""); }}>
            New folder
          </Button>
        </div>
      </div>

      <Card className="anim-fade-up">
        <div className="flex flex-col gap-3 md:flex-row md:items-center px-4 pt-4 pb-3 border-b border-line">
          <div className="flex items-center gap-1 text-sm min-w-0 overflow-x-auto">
            <button onClick={() => setPath([])} className="grid h-8 w-8 place-items-center rounded-lg text-fg-2 hover:text-fg hover:bg-hover">
              <Home className="h-4 w-4" />
            </button>
            <span className="text-fg-3 font-mono text-xs">/home/{p.user.username}</span>
            {path.map((seg, i) => (
              <span key={seg} className="flex items-center gap-1 shrink-0">
                <ChevronRight className="h-3.5 w-3.5 text-fg-3" />
                <button onClick={() => setPath(path.slice(0, i + 1))} className="font-mono text-xs text-fg hover:text-accent">
                  {seg}
                </button>
              </span>
            ))}
          </div>
          <div className="flex items-center gap-2 md:ml-auto">
            {path.length > 0 && (
              <Button size="sm" variant="ghost" icon={ArrowUp} onClick={() => setPath((pt) => pt.slice(0, -1))}>
                Up
              </Button>
            )}
            <Input icon={Search} placeholder="Filter this folder…" value={q} onChange={(e) => setQ(e.target.value)} className="md:w-56 h-9" />
          </div>
        </div>
        {creating && (
          <div className="flex items-center gap-2 px-4 py-3 border-b border-line bg-accent/5 anim-fade-in">
            <span className="text-xs text-fg-2">{creating === "dir" ? "Folder name" : "File name"}</span>
            <Input autoFocus value={newName} onChange={(e) => setNewName(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter") add(creating); if (e.key === "Escape") setCreating(null); }} className="h-8 w-64 font-mono text-xs" placeholder={creating === "dir" ? "new-folder" : "notes.txt"} />
            <Button size="sm" onClick={() => add(creating)} disabled={!newName.trim()}>
              Create
            </Button>
            <Button size="sm" variant="ghost" onClick={() => setCreating(null)}>
              Cancel
            </Button>
          </div>
        )}
        <div className="overflow-x-auto">
          <table className="w-full min-w-[760px]">
            <thead>
              <tr>
                <Th>Name</Th>
                <Th>Size</Th>
                <Th>Modified</Th>
                <Th>Permissions</Th>
                <Th className="text-right">Actions</Th>
              </tr>
            </thead>
            <tbody>
              {items.map((n) => (
                <tr key={n.name} className="hover:bg-hover/60 transition group">
                  <Td>
                    <button onClick={() => open(n)} className="flex items-center gap-3 text-left">
                      <span className={cnIcon(n)}>{(() => { const I = iconFor(n); return <I className="h-4 w-4" />; })()}</span>
                      {renaming === n.name ? (
                        <Input autoFocus value={renameTo} onChange={(e) => setRenameTo(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter" && renameTo.trim()) { const to = renameTo.trim(); setTree((t) => updateAt(t, path, (c) => c.map((x) => (x.name === n.name ? { ...x, name: to } : x)))); setRenaming(null); } if (e.key === "Escape") setRenaming(null); }} className="h-7 w-56 font-mono text-xs" />
                      ) : (
                        <span className="text-sm text-fg font-mono">{n.name}</span>
                      )}
                      {n.perms.includes("---") && <Badge tone="warn">private</Badge>}
                    </button>
                  </Td>
                  <Td className="tabular">{n.type === "dir" ? fmtSize(du(n)) : fmtSize(n.size)}</Td>
                  <Td className="text-xs">{fmtDateTime(n.modified)}</Td>
                  <Td className="font-mono text-xs">{n.perms}</Td>
                  <Td>
                    <div className="flex items-center justify-end gap-0.5 opacity-70 group-hover:opacity-100 transition">
                      {renaming === n.name ? (
                        <Button size="sm" variant="ghost" onClick={() => { const to = renameTo.trim(); if (to) setTree((t) => updateAt(t, path, (c) => c.map((x) => (x.name === n.name ? { ...x, name: to } : x)))); setRenaming(null); }}>
                          Save
                        </Button>
                      ) : (
                        <IconBtn icon={Pencil} label="Rename" className="h-8 w-8" onClick={() => { setRenaming(n.name); setRenameTo(n.name); }} />
                      )}
                      <IconBtn icon={Download} label="Download" className="h-8 w-8" onClick={() => p.toast(`Downloading ${n.name}`, n.type === "dir" ? "Compressed as .tar.gz in the background" : undefined, "info")} />
                      <IconBtn icon={Trash2} label="Delete" className="h-8 w-8 hover:text-bad" onClick={() => setDel(n)} />
                    </div>
                  </Td>
                </tr>
              ))}
            </tbody>
          </table>
          {items.length === 0 && (
            <div className="px-4 py-10 text-center text-sm text-fg-3">
              {s ? <>Nothing matches “{q}”.</> : <>This folder is empty. Use <span className="text-fg-2">New file</span>, <span className="text-fg-2">New folder</span> or <span className="text-fg-2">Upload</span>.</>}
            </div>
          )}
        </div>
        <div className="flex items-center justify-between px-4 py-2.5 border-t border-line text-[11px] text-fg-3">
          <span className="tabular">
            {items.length} item{items.length === 1 ? "" : "s"} · {fmtSize(here.reduce((a, n) => a + du(n), 0))} in this folder
          </span>
          <span className="font-mono">SFTP: sftp://{p.user.username}@45.13.209.18:22</span>
        </div>
      </Card>

      <Modal
        open={!!editing}
        onClose={() => setEditing(null)}
        title={editing?.node.name ?? ""}
        description={editing ? `/${[...editing.path, editing.node.name].join("/")}` : ""}
        icon={FileCode2}
        size="xl"
        footer={
          <>
            <span className="text-[11px] text-fg-3">{draft.split("\n").length} lines · {(draft.length / 1024).toFixed(1)} KB</span>
            <div className="flex-1" />
            <Button variant="ghost" onClick={() => setEditing(null)}>Close</Button>
            <Button icon={Save} onClick={save} disabled={draft === editing?.node.content}>
              Save changes
            </Button>
          </>
        }
      >
        <textarea
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          spellCheck={false}
          rows={18}
          className="w-full rounded-xl border border-line bg-[#0b0f17] p-4 text-[12.5px] leading-relaxed text-[#d7deeb] font-mono outline-none focus:border-accent/60 resize-y"
        />
      </Modal>

      <ConfirmModal
        open={!!del}
        onClose={() => setDel(null)}
        onConfirm={() => {
          if (del) remove(del);
          setDel(null);
        }}
        title={`Delete ${del?.name ?? ""}?`}
        description={del?.type === "dir" ? "The folder and everything inside it will be removed permanently." : "The file will be removed permanently. Daily backups still hold yesterday's copy."}
      />
    </div>
  );
}
function cnIcon(n: Node) {
  const base = "grid h-9 w-9 shrink-0 place-items-center rounded-lg";
  if (n.type === "dir") return `${base} ${n.perms === "drwx------" ? "bg-warn/12 text-warn" : "bg-info/12 text-info"}`;
  if (n.perms === "-rw-------") return `${base} bg-warn/12 text-warn`;
  return `${base} bg-accent/12 text-accent`;
}

export { Field };

import { useEffect, useRef, useState } from "react";
import {
  ArrowUp,
  ChevronRight,
  Download,
  File,
  FileCode2,
  FileJson,
  FileText,
  Folder,
  FolderPlus,
  Home,
  KeyRound,
  Pencil,
  RefreshCw,
  Save,
  Search,
  Server,
  Archive,
  Shield,
  Trash2,
  Upload,
} from "lucide-react";
import { usePanel } from "../store";
import { apiFetch, getToken } from "../utils/api";
import { fmtDateTime } from "../data/mock";
import { Badge, Button, Card, ConfirmModal, CopyButton, Field, IconBtn, Input, Modal, Td, Th } from "../components/ui";

type FsItem = {
  name: string;
  type: "dir" | "file";
  size: number;
  modified: string;
  perms: string;
};

type FtpUser = {
  username: string;
  directory: string;
  protocol: string;
  port: number;
  createdAt: string;
};

const fmtSize = (b?: number) => {
  if (b === undefined || b === null) return "—";
  if (b >= 1073741824) return `${(b / 1073741824).toFixed(2)} GB`;
  if (b >= 1048576) return `${(b / 1048576).toFixed(1)} MB`;
  if (b >= 1024) return `${(b / 1024).toFixed(1)} KB`;
  return `${b} B`;
};

const iconFor = (n: FsItem) => {
  if (n.type === "dir") return n.name === "logs" ? FileText : Folder;
  if (/\.(php|js|jsx|ts|tsx|css|html|json|toml|env|sh|conf)$/.test(n.name) || n.name.startsWith(".")) {
    return n.name.endsWith(".json") ? FileJson : FileCode2;
  }
  return File;
};

function arrayBufferToBase64(buf: ArrayBuffer): string {
  const bytes = new Uint8Array(buf);
  const chunkSize = 0x8000;
  let binary = "";
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
  }
  return btoa(binary);
}

const APPROVED_ROOTS = ["/var/www", "/opt/horeki/apps"] as const;

function clampApprovedPath(raw?: unknown, tenantRoot?: string | null): string {
  const roots: readonly string[] = tenantRoot ? [tenantRoot] : APPROVED_ROOTS;
  const fallback = tenantRoot || "/var/www";
  if (typeof raw !== "string" || !raw.trim()) return fallback;
  const parts: string[] = [];
  for (const seg of raw.trim().split("/")) {
    if (!seg || seg === ".") continue;
    if (seg === "..") parts.pop();
    else parts.push(seg);
  }
  const norm = "/" + parts.join("/");
  for (const root of roots) {
    if (norm === root || norm.startsWith(root + "/")) return norm;
  }
  return fallback;
}

export function Files() {
  const p = usePanel();
  const tenantRoot = p.user.role === "subuser" ? (p.user.workspaceDir || `/var/www/tenants/${p.user.username}`) : null;
  const [currentDir, setCurrentDir] = useState(() => clampApprovedPath(p.params.path, tenantRoot));
  const [items, setItems] = useState<FsItem[]>([]);
  const [loading, setLoading] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [q, setQ] = useState("");
  const [creating, setCreating] = useState<"dir" | "file" | null>(null);
  const [newName, setNewName] = useState("");
  const [renaming, setRenaming] = useState<string | null>(null);
  const [renameTo, setRenameTo] = useState("");
  const [editing, setEditing] = useState<{ fullPath: string; name: string; content: string; original: string } | null>(null);
  const [saving, setSaving] = useState(false);
  const [del, setDel] = useState<FsItem | null>(null);
  const [chmodItem, setChmodItem] = useState<FsItem | null>(null);
  const [chmodMode, setChmodMode] = useState("755");
  const [ftpOpen, setFtpOpen] = useState(false);
  const [ftpUsers, setFtpUsers] = useState<FtpUser[]>([]);
  const [ftpUserInput, setFtpUserInput] = useState("");
  const [ftpPassInput, setFtpPassInput] = useState("");
  const [ftpDirInput, setFtpDirInput] = useState("/var/www");
  const [ftpBusy, setFtpBusy] = useState(false);

  const uploadRef = useRef<HTMLInputElement>(null);
  const serverIp = p.liveStats?.ips?.publicIpv4 || p.liveStats?.ips?.localIpv4 || "localhost";

  const loadDir = async (dir = currentDir) => {
    setLoading(true);
    try {
      const res = await apiFetch<{ path: string; items: FsItem[] }>(`/api/files/list?path=${encodeURIComponent(dir)}`);
      setCurrentDir(res.path);
      setItems(res.items || []);
    } catch (err: any) {
      p.toast("Failed to load directory", err.message, "bad");
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    const target = clampApprovedPath(p.params.path, tenantRoot);
    loadDir(target);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [p.params.path, tenantRoot]);

  const loadFtp = async () => {
    try {
      const res = await apiFetch<{ users: FtpUser[] }>("/api/ftp/users");
      setFtpUsers(res.users || []);
    } catch {
      /* ignore */
    }
  };

  useEffect(() => {
    if (ftpOpen) loadFtp();
  }, [ftpOpen]);

  const rootsToShow: readonly string[] = tenantRoot ? [tenantRoot] : APPROVED_ROOTS;
  const activeRoot = rootsToShow.find((r) => currentDir === r || currentDir.startsWith(r + "/")) || (tenantRoot || "/var/www");
  const relSegments = currentDir === activeRoot ? [] : currentDir.slice(activeRoot.length + 1).split("/").filter(Boolean);
  const canGoUp = currentDir !== activeRoot;
  const s = q.trim().toLowerCase();
  const visibleItems = [...items]
    .filter((n) => !s || n.name.toLowerCase().includes(s))
    .sort((a, b) => (a.type === b.type ? a.name.localeCompare(b.name) : a.type === "dir" ? -1 : 1));

  const joinPath = (base: string, name: string) => (base === "/" ? `/${name}` : `${base}/${name}`);

  const createEntry = async (type: "dir" | "file") => {
    const clean = newName.trim();
    if (!clean) return;
    const full = joinPath(currentDir, clean);
    try {
      if (type === "dir") {
        await apiFetch("/api/files/mkdir", { method: "POST", body: JSON.stringify({ path: full }) });
      } else {
        await apiFetch("/api/files/save", { method: "POST", body: JSON.stringify({ path: full, content: "" }) });
      }
      setCreating(null);
      setNewName("");
      p.toast(type === "dir" ? "Folder created" : "File created", full, "ok");
      await loadDir(currentDir);
    } catch (err: any) {
      p.toast("Create failed", err.message, "bad");
    }
  };

  const uploadFiles = async (files: FileList | null) => {
    if (!files || !files.length || uploading) return;
    setUploading(true);
    let uploadedCount = 0;
    try {
      for (const file of Array.from(files)) {
        if (file.size > 35 * 1024 * 1024) {
          p.toast("File too large", `${file.name} exceeds 35 MB upload limit`, "warn");
          continue;
        }
        try {
          const buf = await file.arrayBuffer();
          const base64 = arrayBufferToBase64(buf);
          await apiFetch("/api/files/upload", {
            method: "POST",
            body: JSON.stringify({
              path: joinPath(currentDir, file.name),
              base64,
            }),
          });
          uploadedCount++;
        } catch (err: any) {
          p.toast(`Upload failed (${file.name})`, err?.message || "Payload limit or server error", "bad");
        }
      }
      if (uploadedCount > 0) {
        p.toast(`Uploaded ${uploadedCount} file${uploadedCount > 1 ? "s" : ""}`, currentDir, "ok");
        await loadDir(currentDir);
      }
    } finally {
      setUploading(false);
    }
  };

  const openItem = async (item: FsItem) => {
    const target = joinPath(currentDir, item.name);
    if (item.type === "dir") {
      loadDir(target);
      return;
    }
    try {
      const res = await apiFetch<{ content: string }>(`/api/files/read?path=${encodeURIComponent(target)}`);
      setEditing({ fullPath: target, name: item.name, content: res.content, original: res.content });
    } catch (err: any) {
      p.toast("Cannot open file", err.message, "warn");
    }
  };

  const saveFile = async () => {
    if (!editing || saving) return;
    setSaving(true);
    try {
      await apiFetch("/api/files/save", {
        method: "POST",
        body: JSON.stringify({ path: editing.fullPath, content: editing.content }),
      });
      p.toast("File saved", editing.fullPath, "ok");
      setEditing(null);
      await loadDir(currentDir);
    } catch (err: any) {
      p.toast("Save failed", err.message, "bad");
    } finally {
      setSaving(false);
    }
  };

  const renameItem = async (oldName: string) => {
    const clean = renameTo.trim();
    if (!clean || clean === oldName) {
      setRenaming(null);
      return;
    }
    try {
      await apiFetch("/api/files/rename", {
        method: "POST",
        body: JSON.stringify({ oldPath: joinPath(currentDir, oldName), newPath: joinPath(currentDir, clean) }),
      });
      setRenaming(null);
      p.toast("Renamed", `${oldName} → ${clean}`, "ok");
      await loadDir(currentDir);
    } catch (err: any) {
      p.toast("Rename failed", err.message, "bad");
    }
  };

  const deleteItem = async (item: FsItem) => {
    try {
      await apiFetch("/api/files/delete", {
        method: "POST",
        body: JSON.stringify({ path: joinPath(currentDir, item.name) }),
      });
      p.toast("Deleted", item.name, "info");
      await loadDir(currentDir);
    } catch (err: any) {
      p.toast("Delete failed", err.message, "bad");
    }
  };

  const downloadFile = async (item: FsItem) => {
    if (item.type === "dir") {
      p.toast("Folder download", "Use tar/zip in terminal or open directory", "info");
      return;
    }
    const target = joinPath(currentDir, item.name);
    const token = getToken();
    try {
      const res = await fetch(`/api/files/download?path=${encodeURIComponent(target)}`, {
        headers: token ? { Authorization: `Bearer ${token}` } : {},
      });
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        throw new Error(err.error || `Download failed (${res.status})`);
      }
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = item.name;
      a.click();
      URL.revokeObjectURL(url);
    } catch (err: any) {
      p.toast("Download error", err?.message || "Failed to download file", "bad");
    }
  };

  const addFtpUser = async () => {
    if (!ftpUserInput.trim() || !ftpPassInput.trim() || ftpBusy) return;
    setFtpBusy(true);
    try {
      await apiFetch("/api/ftp/users", {
        method: "POST",
        body: JSON.stringify({ username: ftpUserInput.trim(), password: ftpPassInput, directory: ftpDirInput.trim() || "/var/www" }),
      });
      setFtpUserInput("");
      setFtpPassInput("");
      p.toast("SFTP account ready", "Connect via port 22 with FileZilla / WinSCP", "ok");
      loadFtp();
    } catch (err: any) {
      p.toast("FTP/SFTP error", err.message, "bad");
    } finally {
      setFtpBusy(false);
    }
  };

  const removeFtpUser = async (username: string) => {
    try {
      await apiFetch(`/api/ftp/users/${encodeURIComponent(username)}`, { method: "DELETE" });
      p.toast("SFTP user removed", username, "info");
      loadFtp();
    } catch (err: any) {
      p.toast("Remove failed", err.message, "bad");
    }
  };

  const goUp = () => {
    if (!canGoUp) return;
    const parent = currentDir.split("/").slice(0, -1).join("/") || activeRoot;
    loadDir(clampApprovedPath(parent, tenantRoot));
  };

  return (
    <div className="space-y-5">
      <div className="flex flex-col gap-4 md:flex-row md:items-end md:justify-between anim-fade-up">
        <div>
          <p className="text-[11px] font-semibold text-accent uppercase tracking-[0.14em] mb-1.5">Workspace</p>
          <h1 className="text-2xl font-semibold tracking-tight text-fg">File Manager{p.user.role === "subuser" ? "" : " & SFTP"}</h1>
          <p className="text-sm text-fg-3 mt-1">
            {tenantRoot ? `Isolated workspace (${tenantRoot})` : `Live server filesystem access & SFTP user provisioning on ${p.liveStats?.hostname || "server"}.`}
          </p>
        </div>
        <div className="flex items-center gap-2 flex-wrap">
          {p.user.role !== "subuser" && (
            <Button variant="outline" icon={KeyRound} onClick={() => setFtpOpen(true)}>
              FTP / SFTP Users
            </Button>
          )}
          <input
            ref={uploadRef}
            type="file"
            multiple
            className="hidden"
            onChange={(e) => {
              uploadFiles(e.target.files);
              e.target.value = "";
            }}
          />
          <Button variant="outline" icon={Upload} loading={uploading} onClick={() => uploadRef.current?.click()}>
            {uploading ? "Uploading…" : "Upload"}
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
          <div className="flex items-center gap-1.5 text-sm min-w-0 overflow-x-auto">
            <div className="flex items-center gap-1 mr-1 shrink-0">
              {(tenantRoot ? [tenantRoot] : APPROVED_ROOTS).map((r) => (
                <button
                  key={r}
                  type="button"
                  onClick={() => loadDir(r)}
                  className={`inline-flex items-center gap-1 rounded-lg px-2 h-7 font-mono text-[11px] border transition ${
                    activeRoot === r
                      ? "bg-accent/15 text-accent border-accent/40"
                      : "bg-field text-fg-3 border-line hover:text-fg"
                  }`}
                >
                  <Home className="h-3 w-3" />
                  {r}
                </button>
              ))}
            </div>
            {relSegments.map((seg, idx) => {
              const full = `${activeRoot}/${relSegments.slice(0, idx + 1).join("/")}`;
              return (
                <span key={full} className="flex items-center gap-1 shrink-0">
                  <ChevronRight className="h-3.5 w-3.5 text-fg-3" />
                  <button onClick={() => loadDir(full)} className="font-mono text-xs text-fg hover:text-accent">
                    {seg}
                  </button>
                </span>
              );
            })}
          </div>
          <div className="flex items-center gap-2 md:ml-auto">
            <IconBtn icon={RefreshCw} label="Refresh" className="h-8 w-8" onClick={() => loadDir(currentDir)} />
            {canGoUp && (
              <Button size="sm" variant="ghost" icon={ArrowUp} onClick={goUp}>
                Up
              </Button>
            )}
            <Input icon={Search} placeholder="Filter folder…" value={q} onChange={(e) => setQ(e.target.value)} className="md:w-56 h-9" />
          </div>
        </div>

        {creating && (
          <div className="flex items-center gap-2 px-4 py-3 border-b border-line bg-accent/5 anim-fade-in">
            <span className="text-xs text-fg-2">{creating === "dir" ? "Folder name" : "File name"}</span>
            <Input
              autoFocus
              value={newName}
              onChange={(e) => setNewName(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") createEntry(creating);
                if (e.key === "Escape") setCreating(null);
              }}
              className="h-8 w-64 font-mono text-xs"
              placeholder={creating === "dir" ? "new-folder" : "index.html"}
            />
            <Button size="sm" onClick={() => createEntry(creating)} disabled={!newName.trim()}>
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
              {visibleItems.map((n) => (
                <tr key={n.name} className="hover:bg-hover/60 transition group">
                  <Td>
                    <button onClick={() => openItem(n)} className="flex items-center gap-3 text-left">
                      <span className={n.type === "dir" ? "grid h-9 w-9 shrink-0 place-items-center rounded-lg bg-info/12 text-info" : "grid h-9 w-9 shrink-0 place-items-center rounded-lg bg-accent/12 text-accent"}>
                        {(() => {
                          const I = iconFor(n);
                          return <I className="h-4 w-4" />;
                        })()}
                      </span>
                      {renaming === n.name ? (
                        <Input
                          autoFocus
                          value={renameTo}
                          onClick={(e) => e.stopPropagation()}
                          onChange={(e) => setRenameTo(e.target.value)}
                          onKeyDown={(e) => {
                            if (e.key === "Enter") renameItem(n.name);
                            if (e.key === "Escape") setRenaming(null);
                          }}
                          className="h-7 w-56 font-mono text-xs"
                        />
                      ) : (
                        <span className="text-sm text-fg font-mono">{n.name}</span>
                      )}
                      {n.type === "dir" && <Badge tone="neutral">dir</Badge>}
                    </button>
                  </Td>
                  <Td className="tabular">{n.type === "dir" ? "—" : fmtSize(n.size)}</Td>
                  <Td className="text-xs">{fmtDateTime(n.modified)}</Td>
                  <Td className="font-mono text-xs">{n.perms}</Td>
                  <Td>
                    <div className="flex items-center justify-end gap-0.5 opacity-70 group-hover:opacity-100 transition">
                      {renaming === n.name ? (
                        <Button size="sm" variant="ghost" onClick={() => renameItem(n.name)}>
                          Save
                        </Button>
                      ) : (
                        <IconBtn icon={Pencil} label="Rename" className="h-8 w-8" onClick={() => { setRenaming(n.name); setRenameTo(n.name); }} />
                      )}
                      <IconBtn icon={Shield} label="Permissions (chmod)" className="h-8 w-8" onClick={() => { setChmodItem(n); setChmodMode(n.type === "dir" ? "755" : "644"); }} />
                      <IconBtn
                        icon={Archive}
                        label={/\.(zip|tar\.gz|tgz)$/i.test(n.name) ? "Extract archive" : "Compress (.tar.gz)"}
                        className="h-8 w-8"
                        onClick={async () => {
                          const target = joinPath(currentDir, n.name);
                          const isArch = /\.(zip|tar\.gz|tgz)$/i.test(n.name);
                          try {
                            await apiFetch(isArch ? "/api/files/extract" : "/api/files/compress", {
                              method: "POST",
                              body: JSON.stringify({ path: target }),
                            });
                            p.toast(isArch ? "Archive extracted" : "Compressed", n.name, "ok");
                            await loadDir(currentDir);
                          } catch (err: any) {
                            p.toast("Archive error", err.message, "bad");
                          }
                        }}
                      />
                      <IconBtn icon={Download} label="Download" className="h-8 w-8" onClick={() => downloadFile(n)} />
                      <IconBtn icon={Trash2} label="Delete" className="h-8 w-8 hover:text-bad" onClick={() => setDel(n)} />
                    </div>
                  </Td>
                </tr>
              ))}
            </tbody>
          </table>

          {!loading && visibleItems.length === 0 && (
            <div className="px-4 py-10 text-center text-sm text-fg-3">
              {s ? <>Nothing matches “{q}”.</> : <>Empty folder · <span className="font-mono text-fg-2">{currentDir}</span></>}
            </div>
          )}
        </div>

        <div className="flex items-center justify-between px-4 py-2.5 border-t border-line text-[11px] text-fg-3">
          <span className="tabular font-mono">
            {currentDir} · {visibleItems.length} item{visibleItems.length === 1 ? "" : "s"}
          </span>
          <span className="font-mono flex items-center gap-2">
            <Server className="h-3 w-3" /> SFTP: sftp://{serverIp}:22
          </span>
        </div>
      </Card>

      {/* File Editor Modal */}
      <Modal
        open={!!editing}
        onClose={() => setEditing(null)}
        title={editing?.name ?? ""}
        description={editing?.fullPath ?? ""}
        icon={FileCode2}
        size="xl"
        footer={
          <>
            <span className="text-[11px] text-fg-3">{(editing?.content || "").split("\n").length} lines</span>
            <div className="flex-1" />
            <Button variant="ghost" onClick={() => setEditing(null)}>Close</Button>
            <Button icon={Save} loading={saving} onClick={saveFile} disabled={editing?.content === editing?.original}>
              Save changes
            </Button>
          </>
        }
      >
        <textarea
          value={editing?.content ?? ""}
          onChange={(e) => editing && setEditing({ ...editing, content: e.target.value })}
          spellCheck={false}
          rows={18}
          className="w-full rounded-xl border border-line bg-[#0b0f17] p-4 text-[12.5px] leading-relaxed text-[#d7deeb] font-mono outline-none focus:border-accent/60 resize-y"
        />
      </Modal>

      {/* FTP / SFTP Accounts Modal */}
      <Modal
        open={ftpOpen}
        onClose={() => setFtpOpen(false)}
        title="SFTP Access Accounts"
        description={`Create SFTP-only Linux accounts (Port 22 · internal-sftp with /usr/sbin/nologin, SSH shell disabled) for ${serverIp}`}
        icon={KeyRound}
        size="lg"
        footer={<Button onClick={() => setFtpOpen(false)}>Done</Button>}
      >
        <div className="space-y-4">
          <div className="rounded-xl border border-line bg-field p-4 space-y-3">
            <p className="text-xs font-semibold text-fg">Create / Update SFTP User</p>
            <div className="grid gap-3 sm:grid-cols-3">
              <Field label="Username">
                <Input value={ftpUserInput} onChange={(e) => setFtpUserInput(e.target.value)} placeholder="siteuser" className="font-mono text-xs" />
              </Field>
              <Field label="Password">
                <Input type="password" value={ftpPassInput} onChange={(e) => setFtpPassInput(e.target.value)} placeholder="min 6 chars" className="font-mono text-xs" />
              </Field>
              <Field label="Home / Web Root">
                <Input value={ftpDirInput} onChange={(e) => setFtpDirInput(e.target.value)} placeholder="/var/www" className="font-mono text-xs" />
              </Field>
            </div>
            <Button size="sm" icon={KeyRound} loading={ftpBusy} onClick={addFtpUser}>
              Save SFTP Account
            </Button>
          </div>

          <div className="rounded-xl border border-line overflow-hidden">
            <table className="w-full">
              <thead>
                <tr>
                  <Th>User</Th>
                  <Th>Directory</Th>
                  <Th>Host / Port</Th>
                  <Th className="text-right">Remove</Th>
                </tr>
              </thead>
              <tbody>
                {ftpUsers.map((u) => (
                  <tr key={u.username}>
                    <Td className="font-mono text-xs">{u.username}</Td>
                    <Td className="font-mono text-xs">{u.directory}</Td>
                    <Td className="font-mono text-xs">
                      sftp://{serverIp}:22 <CopyButton text={`sftp://${u.username}@${serverIp}`} size="sm" />
                    </Td>
                    <Td className="text-right">
                      <IconBtn icon={Trash2} label="Delete user" className="h-8 w-8 hover:text-bad" onClick={() => removeFtpUser(u.username)} />
                    </Td>
                  </tr>
                ))}
                {ftpUsers.length === 0 && (
                  <tr>
                    <Td colSpan={4} className="text-center text-xs text-fg-3 py-6">
                      No custom SFTP accounts yet. Create one above to connect via FileZilla, Cyberduck, or CLI.
                    </Td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </div>
      </Modal>

      <Modal
        open={!!chmodItem}
        onClose={() => setChmodItem(null)}
        title={`Change permissions · ${chmodItem?.name ?? ""}`}
        size="sm"
        icon={Shield}
        footer={
          <>
            <Button variant="ghost" onClick={() => setChmodItem(null)}>Cancel</Button>
            <Button
              onClick={async () => {
                if (!chmodItem) return;
                try {
                  await apiFetch("/api/files/chmod", { method: "POST", body: JSON.stringify({ path: joinPath(currentDir, chmodItem.name), mode: chmodMode }) });
                  p.toast("Permissions updated", `${chmodItem.name} -> ${chmodMode}`, "ok");
                  setChmodItem(null);
                  await loadDir(currentDir);
                } catch (err: any) {
                  p.toast("chmod failed", err.message, "bad");
                }
              }}
            >
              Apply chmod
            </Button>
          </>
        }
      >
        <Field label="Octal Mode (e.g. 755 for folders, 644 for files)">
          <Input value={chmodMode} onChange={(e) => setChmodMode(e.target.value.replace(/[^0-7]/g, "").slice(0, 4))} className="font-mono" />
        </Field>
      </Modal>

      <ConfirmModal
        open={!!del}
        onClose={() => setDel(null)}
        onConfirm={() => {
          if (del) deleteItem(del);
          setDel(null);
        }}
        title={`Delete ${del?.name ?? ""}?`}
        description={del?.type === "dir" ? "This folder and all its contents will be permanently deleted from the server." : "This file will be permanently deleted from the server."}
      />
    </div>
  );
}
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
  Lock,
  Pencil,
  RefreshCw,
  Save,
  Search,
  Server,
  ShieldAlert,
  ShieldCheck,
  Trash2,
  Upload,
} from "lucide-react";
import { usePanel } from "../store";
import { apiFetch } from "../utils/api";
import { fmtDateTime } from "../data/mock";
import { Badge, Button, Card, ConfirmModal, CopyButton, Field, IconBtn, Input, KV, Modal, RadioCard, Td, Th } from "../components/ui";

type FsItem = {
  name: string;
  type: "dir" | "file";
  size: number;
  modified: string;
  perms: string;
};

type PermissionMode = "read-only" | "read-write";

type SftpConnection = {
  protocol: string;
  host: string;
  port: number;
  username: string;
  directory: string;
  permission: PermissionMode;
  permissionLabel: string;
  reachable: boolean;
  privateHost: boolean;
  sshdActive: boolean | null;
  sftpSubsystem: boolean | null;
  ftpAvailable: boolean;
  shell: string;
  command: string;
  url: string;
  notes: string[];
  clientFields: { key: string; value: string }[];
};

type FtpUser = {
  username: string;
  directory: string;
  permission: PermissionMode;
  permissionLabel: string;
  protocol: string;
  host: string;
  port: number;
  shell: string;
  createdAt: string;
  updatedAt?: string;
  disk?: { owner: string | null; group: string | null; mode: string | null; userCanWrite: boolean; exists: boolean };
  connection?: SftpConnection;
};

type SftpEnvironment = {
  host: string;
  port: number;
  sshdActive: boolean;
  sftpSubsystem: boolean;
  ftpAvailable: boolean;
  allowedRoots: string[];
  webGroup: string;
  shell: string;
  modes: { value: PermissionMode; label: string; short: string; hint: string }[];
  preview: SftpConnection;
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

export function Files() {
  const p = usePanel();
  const [currentDir, setCurrentDir] = useState("/var/www");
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
  const [ftpOpen, setFtpOpen] = useState(false);
  const [ftpUsers, setFtpUsers] = useState<FtpUser[]>([]);
  const [ftpUserInput, setFtpUserInput] = useState("");
  const [ftpPassInput, setFtpPassInput] = useState("");
  const [ftpDirInput, setFtpDirInput] = useState("/var/www");
  const [ftpMode, setFtpMode] = useState<PermissionMode>("read-write");
  const [ftpEditing, setFtpEditing] = useState<string | null>(null);
  const [ftpBusy, setFtpBusy] = useState(false);
  const [sftpEnv, setSftpEnv] = useState<SftpEnvironment | null>(null);
  const [dirCheck, setDirCheck] = useState<{
    state: "idle" | "checking" | "ok" | "error";
    message?: string;
    path?: string;
    willCreate?: boolean;
    root?: string;
  }>({ state: "idle" });
  const [created, setCreated] = useState<FtpUser | null>(null);
  const [removing, setRemoving] = useState<FtpUser | null>(null);

  const uploadRef = useRef<HTMLInputElement>(null);
  const serverIp = p.liveStats?.ips?.publicIpv4 || p.liveStats?.ips?.localIpv4 || "unknown";
  const allowedRoots = sftpEnv?.allowedRoots ?? ["/var/www", "/srv", "/home"];
  const defaultModeHint = sftpEnv?.modes ?? [
    { value: "read-only" as PermissionMode, label: "Read-only", short: "RO", hint: "Browse and download only — no uploads, edits or deletes." },
    { value: "read-write" as PermissionMode, label: "Read & write", short: "RW", hint: "Upload, edit, rename and delete inside the folder." },
  ];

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
    loadDir("/var/www");
  }, []);

  const loadFtp = async () => {
    try {
      const res = await apiFetch<{ users: FtpUser[] } & Partial<SftpEnvironment>>("/api/ftp/users");
      setFtpUsers(res.users || []);
      setSftpEnv((prev) => ({
        host: res.host ?? prev?.host ?? "unknown",
        port: res.port ?? prev?.port ?? 22,
        sshdActive: res.sshdActive ?? prev?.sshdActive ?? false,
        sftpSubsystem: res.sftpSubsystem ?? prev?.sftpSubsystem ?? false,
        ftpAvailable: res.ftpAvailable ?? prev?.ftpAvailable ?? false,
        allowedRoots: res.allowedRoots ?? prev?.allowedRoots ?? ["/var/www", "/srv", "/home"],
        webGroup: prev?.webGroup ?? "www-data",
        shell: prev?.shell ?? "/usr/sbin/nologin",
        modes: res.modes ?? prev?.modes ?? defaultModeHint,
        preview: prev?.preview ?? ({} as SftpConnection),
      }));
    } catch {
      /* ignore */
    }
  };

  useEffect(() => {
    if (!ftpOpen) return;
    loadFtp();
    apiFetch<SftpEnvironment>("/api/sftp/environment")
      .then(setSftpEnv)
      .catch(() => {
        /* the users endpoint already carries most of the same facts */
      });
  }, [ftpOpen]);

  /* Validate the target directory (debounced) so people see errors before saving. */
  useEffect(() => {
    if (!ftpOpen) return;
    const dir = ftpDirInput.trim();
    if (!dir) {
      setDirCheck({ state: "idle" });
      return;
    }
    setDirCheck({ state: "checking" });
    const t = setTimeout(() => {
      apiFetch<{ path: string; root: string; exists: boolean; willCreate: boolean }>("/api/sftp/validate", {
        method: "POST",
        body: JSON.stringify({ directory: dir, permission: ftpMode }),
      })
        .then((res) =>
          setDirCheck({
            state: "ok",
            path: res.path,
            root: res.root,
            willCreate: res.willCreate,
            message: res.willCreate ? `${res.path} will be created` : `${res.path} exists`,
          })
        )
        .catch((err: any) => setDirCheck({ state: "error", message: err.message }));
    }, 400);
    return () => clearTimeout(t);
  }, [ftpDirInput, ftpMode, ftpOpen]);

  const resetFtpForm = () => {
    setFtpEditing(null);
    setFtpUserInput("");
    setFtpPassInput("");
    setFtpMode("read-write");
  };

  const startEditFtp = (u: FtpUser) => {
    setFtpEditing(u.username);
    setFtpUserInput(u.username);
    setFtpPassInput("");
    setFtpDirInput(u.directory);
    setFtpMode(u.permission);
  };

  const segments = currentDir === "/" ? [] : currentDir.split("/").filter(Boolean);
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
          p.toast("File too large", `${file.name} exceeds 35MB upload limit`, "warn");
          continue;
        }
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
      }
      if (uploadedCount > 0) {
        p.toast(`Uploaded ${uploadedCount} file${uploadedCount > 1 ? "s" : ""}`, currentDir, "ok");
        await loadDir(currentDir);
      }
    } catch (err: any) {
      p.toast("Upload failed", err.message || "Check connection or file size", "bad");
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

  const downloadFile = (item: FsItem) => {
    if (item.type === "dir") {
      p.toast("Folder download", "Use tar/zip in terminal or open directory", "info");
      return;
    }
    const target = joinPath(currentDir, item.name);
    apiFetch<{ content: string }>(`/api/files/read?path=${encodeURIComponent(target)}`)
      .then((res) => {
        const blob = new Blob([res.content], { type: "application/octet-stream" });
        const url = URL.createObjectURL(blob);
        const a = document.createElement("a");
        a.href = url;
        a.download = item.name;
        a.click();
        URL.revokeObjectURL(url);
      })
      .catch((err) => p.toast("Download error", err.message, "bad"));
  };

  const saveFtpUser = async () => {
    const username = ftpUserInput.trim().toLowerCase();
    const directory = ftpDirInput.trim();
    if (!username || !directory || ftpBusy) return;
    if (!ftpEditing && !ftpPassInput.trim()) {
      p.toast("Password required", "New SFTP accounts need a password (min 8 characters)", "warn");
      return;
    }
    setFtpBusy(true);
    try {
      const res = await apiFetch<{ user: FtpUser; existed?: boolean }>(
        ftpEditing ? `/api/ftp/users/${encodeURIComponent(ftpEditing)}` : "/api/ftp/users",
        {
          method: ftpEditing ? "PATCH" : "POST",
          body: JSON.stringify({
            username,
            password: ftpPassInput || undefined,
            directory,
            permission: ftpMode,
          }),
        }
      );
      setCreated(res.user);
      p.toast(
        ftpEditing ? `${username} updated` : `${username} created`,
        `${res.user.directory} · ${res.user.permissionLabel}`,
        "ok"
      );
      resetFtpForm();
      setDirCheck({ state: "idle" });
      loadFtp();
    } catch (err: any) {
      p.toast("SFTP account error", err.message, "bad");
    } finally {
      setFtpBusy(false);
    }
  };

  const removeFtpUser = async (user: FtpUser) => {
    try {
      const res = await apiFetch<{ keptFiles?: string | null }>(`/api/ftp/users/${encodeURIComponent(user.username)}`, {
        method: "DELETE",
      });
      p.toast(`${user.username} removed`, res.keptFiles ? `Files in ${res.keptFiles} were kept` : undefined, "info");
      if (created?.username === user.username) setCreated(null);
      loadFtp();
    } catch (err: any) {
      p.toast("Remove failed", err.message, "bad");
    }
  };

  const goUp = () => {
    if (currentDir === "/") return;
    const parent = currentDir.split("/").slice(0, -1).join("/") || "/";
    loadDir(parent);
  };

  return (
    <div className="space-y-5">
      <div className="flex flex-col gap-4 md:flex-row md:items-end md:justify-between anim-fade-up">
        <div>
          <p className="text-[11px] font-semibold text-accent uppercase tracking-[0.14em] mb-1.5">Workspace</p>
          <h1 className="text-2xl font-semibold tracking-tight text-fg">File Manager & SFTP</h1>
          <p className="text-sm text-fg-3 mt-1">Live server filesystem access & SFTP user provisioning on {p.liveStats?.hostname || "server"}.</p>
        </div>
        <div className="flex items-center gap-2 flex-wrap">
          <Button variant="outline" icon={KeyRound} onClick={() => setFtpOpen(true)}>
            FTP / SFTP Users
          </Button>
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
          <div className="flex items-center gap-1 text-sm min-w-0 overflow-x-auto">
            <button onClick={() => loadDir("/var/www")} className="grid h-8 w-8 place-items-center rounded-lg text-fg-2 hover:text-fg hover:bg-hover" title="Go to /var/www">
              <Home className="h-4 w-4" />
            </button>
            <button onClick={() => loadDir("/")} className="font-mono text-xs text-fg-3 hover:text-fg px-1">
              /
            </button>
            {segments.map((seg, idx) => {
              const full = "/" + segments.slice(0, idx + 1).join("/");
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
            {currentDir !== "/" && (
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
            <Server className="h-3 w-3" />
            {sftpEnv
              ? `SFTP ${sftpEnv.host}:${sftpEnv.port}${sftpEnv.preview?.reachable === false ? " (private — tunnel needed)" : ""}`
              : `SFTP ${serverIp}`}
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
        onClose={() => { setFtpOpen(false); setCreated(null); resetFtpForm(); }}
        title="SFTP / FTP Access Accounts"
        description="Real Linux accounts limited to one folder. SFTP over SSH (internal-sftp) — no shell login."
        icon={KeyRound}
        size="lg"
        footer={<Button onClick={() => setFtpOpen(false)}>Done</Button>}
      >
        <div className="space-y-4">
          {/* Server facts — protocol, host, port are measured, never assumed */}
          <div className="rounded-xl border border-line bg-field p-4">
            <div className="flex flex-wrap items-center gap-2">
              <Badge tone="accent">SFTP</Badge>
              <Badge tone={sftpEnv?.sshdActive ? "ok" : "bad"} dot>{sftpEnv?.sshdActive ? "sshd running" : "sshd stopped"}</Badge>
              <Badge tone={sftpEnv?.sftpSubsystem ? "ok" : "warn"}>{sftpEnv?.sftpSubsystem ? "internal-sftp enabled" : "sftp subsystem missing"}</Badge>
              <Badge tone={sftpEnv?.ftpAvailable ? "info" : "neutral"}>{sftpEnv?.ftpAvailable ? "FTP (vsftpd) available" : "plain FTP not installed"}</Badge>
            </div>
            <div className="mt-3 grid gap-x-6 gap-y-1 sm:grid-cols-2">
              <KV k="Host" v={sftpEnv?.host ?? serverIp} mono />
              <KV k="Port" v={String(sftpEnv?.port ?? 22)} mono />
              <KV k="Allowed roots" v={allowedRoots.join(", ")} mono />
              <KV k="Login shell" v={sftpEnv?.shell ?? "/usr/sbin/nologin"} mono />
            </div>
            {sftpEnv && !sftpEnv.preview?.reachable && (
              <p className="mt-3 flex items-start gap-2 text-[11px] text-fg-3 leading-snug">
                <ShieldAlert className="h-3.5 w-3.5 mt-0.5 shrink-0 text-warn" />
                <span>
                  <span className="font-mono text-fg-2">{sftpEnv.host}</span> is a private/bridge address — reachable from your LAN and
                  from the virtualisation host, not from the public internet. From outside, tunnel first:{" "}
                  <span className="font-mono text-fg-2">ssh -L 2222:{sftpEnv.host}:{sftpEnv.port} you@your-host</span>{" "}
                  then connect the client to <span className="font-mono text-fg-2">localhost:2222</span>.
                </span>
              </p>
            )}
          </div>

          {/* Create / update */}
          <div className="rounded-xl border border-line bg-field p-4 space-y-3">
            <div className="flex items-center justify-between gap-2">
              <p className="text-xs font-semibold text-fg">
                {ftpEditing ? `Update ${ftpEditing}` : "Create SFTP user"}
              </p>
              {ftpEditing && (
                <Button size="sm" variant="ghost" onClick={resetFtpForm}>
                  Cancel edit
                </Button>
              )}
            </div>
            <div className="grid gap-3 sm:grid-cols-2">
              <Field label="Username" hint="lowercase letters, digits, _ and -">
                <Input
                  value={ftpUserInput}
                  onChange={(e) => setFtpUserInput(e.target.value.toLowerCase())}
                  placeholder="siteuser"
                  className="font-mono text-xs"
                  disabled={!!ftpEditing}
                />
              </Field>
              <Field
                label={ftpEditing ? "New password (optional)" : "Password"}
                hint={ftpEditing ? "Leave empty to keep the current password" : "min 8 characters"}
              >
                <Input
                  type="password"
                  value={ftpPassInput}
                  onChange={(e) => setFtpPassInput(e.target.value)}
                  placeholder={ftpEditing ? "unchanged" : "at least 8 characters"}
                  className="font-mono text-xs"
                  autoComplete="new-password"
                />
              </Field>
            </div>

            <Field
              label="Folder the user is locked to"
              hint="Must be an absolute path inside an allowed root. Missing folders are created."
              error={dirCheck.state === "error" ? dirCheck.message : undefined}
            >
              <Input
                value={ftpDirInput}
                onChange={(e) => setFtpDirInput(e.target.value)}
                placeholder="/var/www/site"
                className="font-mono text-xs"
              />
            </Field>
            <div className="flex flex-wrap items-center gap-2">
              {allowedRoots.map((root) => (
                <button
                  key={root}
                  type="button"
                  onClick={() => setFtpDirInput(root)}
                  className="rounded-lg border border-line bg-hover/40 px-2 py-1 text-[10px] font-mono text-fg-3 hover:text-fg hover:border-line-2"
                >
                  {root}
                </button>
              ))}
              <button
                type="button"
                onClick={() => setFtpDirInput(currentDir)}
                className="rounded-lg border border-line bg-hover/40 px-2 py-1 text-[10px] font-mono text-accent hover:border-accent/40"
              >
                use current: {currentDir}
              </button>
              {dirCheck.state === "checking" && <span className="text-[10px] text-fg-3">checking…</span>}
              {dirCheck.state === "ok" && (
                <span className="flex items-center gap-1 text-[10px] text-ok">
                  <ShieldCheck className="h-3 w-3" /> {dirCheck.message}
                </span>
              )}
            </div>

            <div>
              <p className="mb-1.5 text-xs font-medium text-fg-2">Permission level</p>
              <div className="grid gap-2 sm:grid-cols-2">
                {defaultModeHint.map((m) => (
                  <RadioCard
                    key={m.value}
                    selected={ftpMode === m.value}
                    onClick={() => setFtpMode(m.value)}
                    title={m.label}
                    description={m.hint}
                    icon={m.value === "read-only" ? Lock : Pencil}
                    badge={<Badge tone={m.value === "read-only" ? "info" : "accent"}>{m.short}</Badge>}
                  />
                ))}
              </div>
              <p className="mt-2 text-[11px] text-fg-3 leading-snug">
                {ftpMode === "read-write"
                  ? `The account owns the folder (dirs 2775, files 0664, group ${sftpEnv?.webGroup ?? "www-data"}) and can change its contents.`
                  : "root keeps ownership (dirs 0755, files 0644). The account can download but cannot write or chmod its way out."}
              </p>
            </div>

            <Button
              size="sm"
              icon={ftpEditing ? Save : KeyRound}
              loading={ftpBusy}
              disabled={!ftpUserInput.trim() || !ftpDirInput.trim() || dirCheck.state === "error"}
              onClick={saveFtpUser}
            >
              {ftpEditing ? "Save changes" : "Create SFTP account"}
            </Button>
          </div>

          {/* Just-created connection details */}
          {created && (
            <div className="rounded-xl border border-ok/40 bg-ok/5 p-4 space-y-3 anim-fade-in">
              <div className="flex items-center gap-2">
                <ShieldCheck className="h-4 w-4 text-ok" />
                <p className="text-sm font-semibold text-fg">{created.username} is ready</p>
                <Badge tone="ok">{created.permissionLabel}</Badge>
              </div>
              <div className="grid gap-x-6 gap-y-1 sm:grid-cols-2">
                <KV k="Protocol" v="SFTP (SSH File Transfer Protocol)" />
                <KV k="Host" v={created.connection?.host ?? created.host} mono />
                <KV k="Port" v={String(created.connection?.port ?? created.port)} mono />
                <KV k="Username" v={created.username} mono />
                <KV k="Remote path" v={created.directory} mono />
                <KV k="Permissions" v={created.connection?.permissionLabel ?? created.permissionLabel} />
              </div>
              {created.connection?.notes.map((n) => (
                <p key={n} className="text-[11px] text-fg-3 leading-snug">• {n}</p>
              ))}
              <div className="flex flex-wrap gap-2">
                <CopyButton text={created.connection?.command ?? `sftp ${created.username}@${created.host}`} label="Copy sftp command" size="sm" />
                <CopyButton text={created.connection?.url ?? `sftp://${created.username}@${created.host}`} label="Copy URL" size="sm" />
              </div>
              <p className="text-[11px] text-fg-3">
                FileZilla / WinSCP: use the Protocol/Host/Port/Username fields above, logon type “Normal”, and the password you just set.
              </p>
            </div>
          )}

          {/* Existing accounts */}
          <div className="rounded-xl border border-line overflow-hidden">
            <table className="w-full">
              <thead>
                <tr>
                  <Th>User</Th>
                  <Th>Folder &amp; permissions</Th>
                  <Th>Connect to</Th>
                  <Th className="text-right">Manage</Th>
                </tr>
              </thead>
              <tbody>
                {ftpUsers.map((u) => (
                  <tr key={u.username}>
                    <Td className="font-mono text-xs align-top">
                      {u.username}
                      <span className="block text-[10px] text-fg-3">shell {u.shell || "/usr/sbin/nologin"}</span>
                    </Td>
                    <Td className="align-top">
                      <span className="font-mono text-xs block text-fg-2 break-all">{u.directory}</span>
                      <span className="mt-1 flex flex-wrap items-center gap-1">
                        <Badge tone={u.permission === "read-only" ? "info" : "accent"}>{u.permissionLabel}</Badge>
                        {u.disk && (
                          <span className="text-[10px] font-mono text-fg-3">
                            {u.disk.owner}:{u.disk.group} {u.disk.mode}
                          </span>
                        )}
                      </span>
                    </Td>
                    <Td className="align-top font-mono text-[11px]">
                      <span className="block">sftp://{u.connection?.host ?? u.host ?? serverIp}</span>
                      <span className="block text-fg-3">port {u.connection?.port ?? u.port ?? 22}</span>
                      <CopyButton text={`sftp -P ${u.connection?.port ?? u.port ?? 22} ${u.username}@${u.connection?.host ?? u.host ?? serverIp}`} label="Copy" size="sm" className="mt-1" />
                    </Td>
                    <Td className="text-right align-top">
                      <div className="flex items-center justify-end gap-1">
                        <Button size="sm" variant="ghost" icon={Pencil} onClick={() => startEditFtp(u)}>
                          Edit
                        </Button>
                        <IconBtn icon={Trash2} label="Delete user" className="h-8 w-8 hover:text-bad" onClick={() => setRemoving(u)} />
                      </div>
                    </Td>
                  </tr>
                ))}
                {ftpUsers.length === 0 && (
                  <tr>
                    <td colSpan={4} className="px-4 py-6 text-center text-xs text-fg-3">
                      No SFTP accounts yet. Create one above, then connect with FileZilla, WinSCP or <span className="font-mono">sftp</span>.
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </div>
      </Modal>

      {/* Remove SFTP user — files are always kept */}
      <ConfirmModal
        open={!!removing}
        onClose={() => setRemoving(null)}
        onConfirm={() => {
          if (removing) removeFtpUser(removing);
          setRemoving(null);
        }}
        title={`Remove ${removing?.username ?? ""}?`}
        description={
          <>
            The login is deleted. Files in <span className="font-mono">{removing?.directory}</span> are <b>kept</b> — nothing is deleted
            from disk.
          </>
        }
        confirmLabel="Remove login"
      />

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
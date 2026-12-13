import { useEffect, useMemo, useState } from "react";
import { Package, Search, Grid3X3, List, RefreshCw, Play, Square, RotateCw, Trash2, Settings2, FolderOpen, Terminal as TerminalIcon, Pin, Github, Download, ShieldCheck, Zap, Database, Server, Wrench, Bot, Layers, FileCode, ChevronDown, X, Check, AlertTriangle } from "lucide-react";
import { usePanel } from "../store";
import { apiFetch } from "../utils/api";
import { Badge, Button, Card, CardHeader, IconBtn } from "../components/ui";
import { cn } from "../utils/cn";

export function AppsPage() {
  const [tab, setTab] = useState<'store'|'installed'|'github'|'settings'>('installed');
  return (
    <div className="space-y-5">
      <div className="flex flex-col gap-4 md:flex-row md:items-end md:justify-between">
        <div>
          <p className="text-[11px] font-semibold text-accent uppercase tracking-[0.14em] mb-1.5">App & Module Control</p>
          <h1 className="text-2xl font-semibold tracking-tight text-fg">App & Module Store</h1>
          <p className="text-sm text-fg-3 mt-1">Install runtimes, databases, DevOps tools and custom apps from GitHub with real service control.</p>
        </div>
        <div className="flex items-center gap-2">
          <Badge tone="ok" dot pulse>Live detection</Badge>
          <Button size="sm" variant="ghost" icon={RefreshCw} onClick={() => window.location.reload()}>Refresh</Button>
        </div>
      </div>

      <div className="glass rounded-2xl border border-line">
        <div className="flex items-center gap-1 p-2 border-b border-line overflow-x-auto">
          {[
            {k:'store', label:'Store (Catalog)', icon:Package},
            {k:'installed', label:'Installed / Manager', icon:Grid3X3},
            {k:'github', label:'GitHub Deploy', icon:Github},
            {k:'settings', label:'Updates & Settings', icon:Settings2},
          ].map((t) => (
            <button key={t.k} onClick={() => setTab(t.k as any)} className={cn("flex items-center gap-2 px-3 h-9 rounded-xl text-sm font-medium transition", tab===t.k ? "bg-accent text-white" : "text-fg-2 hover:text-fg hover:bg-hover")}>
              <t.icon className="h-4 w-4" />{t.label}
            </button>
          ))}
        </div>
        <div className="p-4">
          {tab==='store' && <StoreTab />}
          {tab==='installed' && <InstalledTab />}
          {tab==='github' && <GitHubTab />}
          {tab==='settings' && <SettingsTab />}
        </div>
      </div>
    </div>
  );
}

function StoreTab() {
  const [q, setQ] = useState('');
  const [view, setView] = useState<'grid'|'list'>('grid');
  const [cats, setCats] = useState<string>('All');
  const [items, setItems] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);

  useEffect(()=>{
    setLoading(true);
    apiFetch('/api/apps/store/catalog').then((d:any)=>setItems(d.items||[])).catch(()=>setItems([])).finally(()=>setLoading(false));
  },[]);

  const categories = ['All','Web Server','Runtime','Database','DevOps','AI & Automation','App Projects','Security','Tools'];
  const filtered = useMemo(()=>{
    return items.filter(i => (cats==='All' || i.category===cats) && (i.name.toLowerCase().includes(q.toLowerCase()) || i.desc.toLowerCase().includes(q.toLowerCase())));
  },[items,q,cats]);

  return (
    <div className="space-y-4">
      <div className="flex flex-col md:flex-row gap-3 md:items-center">
        <div className="flex-1 relative">
          <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-fg-3" />
          <input value={q} onChange={e=>setQ(e.target.value)} placeholder="Search apps & modules..." className="w-full h-10 pl-9 pr-3 rounded-xl border border-line bg-field text-sm outline-none focus:border-accent" />
        </div>
        <div className="flex items-center gap-2">
          <select value={cats} onChange={e=>setCats(e.target.value)} className="h-10 rounded-xl border border-line bg-field px-3 text-sm">
            {categories.map(c=><option key={c}>{c}</option>)}
          </select>
          <div className="flex rounded-xl border border-line overflow-hidden">
            <button onClick={()=>setView('grid')} className={cn('p-2', view==='grid'?'bg-hover':'')}><Grid3X3 className="h-4 w-4"/></button>
            <button onClick={()=>setView('list')} className={cn('p-2', view==='list'?'bg-hover':'')}><List className="h-4 w-4"/></button>
          </div>
        </div>
      </div>

      {loading ? <div className="py-12 text-center text-fg-3">Loading catalog...</div> : (
        <div className={cn(view==='grid'?'grid sm:grid-cols-2 xl:grid-cols-3 gap-4':'space-y-3') }>
          {filtered.map((it)=>(
            <Card key={it.id} className="p-4">
              <div className="flex items-start gap-3">
                <div className="h-10 w-10 rounded-xl bg-accent/12 grid place-items-center text-accent"><Package className="h-5 w-5"/></div>
                <div className="min-w-0 flex-1">
                  <p className="font-medium text-fg truncate">{it.name}</p>
                  <p className="text-xs text-fg-3 truncate">{it.desc}</p>
                  <div className="flex items-center gap-2 mt-2">
                    <Badge tone="neutral" className="text-[10px]">{it.category}</Badge>
                    <Badge tone={it.installed?'ok':'neutral'} className="text-[10px]">{it.installed?'Installed':'Available'}</Badge>
                  </div>
                </div>
              </div>
              <div className="mt-3 flex items-center gap-2">
                <Button size="sm" icon={Download} onClick={()=>alert('Install flow placeholder')}>Install</Button>
                <Button size="sm" variant="ghost" icon={Settings2}>Details</Button>
              </div>
            </Card>
          ))}
          {filtered.length===0 && <div className="py-12 text-center text-fg-3">No apps match your filter.</div>}
        </div>
      )}
    </div>
  );
}

function InstalledTab() {
  const [services, setServices] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);
  const [modal, setModal] = useState<any>(null);

  const refresh = async () => {
    setLoading(true);
    try {
      const d = await apiFetch('/api/apps/services');
      setServices(d.services||[]);
    } catch {
      setServices([]);
    } finally { setLoading(false); }
  };

  useEffect(()=>{ refresh(); },[]);

  const control = async (name:string, action:string) => {
    await apiFetch('/api/apps/service/control',{method:'POST', body:JSON.stringify({name, action})});
    refresh();
  };

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between">
        <p className="text-sm text-fg-2">Real Linux detection · systemd services, ports, versions</p>
        <Button size="sm" icon={RefreshCw} onClick={refresh}>Rescan</Button>
      </div>
      {loading ? <div className="py-12 text-center text-fg-3">Scanning system...</div> : (
        <div className="grid sm:grid-cols-2 xl:grid-cols-3 gap-4">
          {services.map(s=>(
            <Card key={s.name} className="p-4">
              <div className="flex items-start gap-3">
                <div className="h-10 w-10 rounded-xl bg-field grid place-items-center"><Server className="h-5 w-5 text-fg-2"/></div>
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-2">
                    <p className="font-medium text-fg truncate">{s.name}</p>
                    <Badge tone={s.status==='active'?'ok':s.status==='inactive'?'warn':'bad'} className="text-[10px]">{s.status}</Badge>
                  </div>
                  <p className="text-xs text-fg-3">v{s.version||'unknown'} · {s.ports?.join(', ')||'—'}</p>
                  <p className="text-[11px] text-fg-3 mt-0.5">Uptime {s.uptime||'—'} · PID {s.pid||'—'}</p>
                </div>
              </div>
              <div className="mt-3 flex flex-wrap items-center gap-1.5">
                <IconBtn icon={Play} label="Start" onClick={()=>control(s.name,'start')} />
                <IconBtn icon={Square} label="Stop" onClick={()=>control(s.name,'stop')} />
                <IconBtn icon={RotateCw} label="Restart" onClick={()=>control(s.name,'restart')} />
                <IconBtn icon={FolderOpen} label="Open dir" onClick={()=>alert('Open dir')} />
                <IconBtn icon={TerminalIcon} label="Terminal" onClick={()=>alert('Terminal')} />
                <IconBtn icon={Pin} label="Pin" onClick={()=>alert('Pin')} />
                <IconBtn icon={Settings2} label="Manage" onClick={()=>setModal(s)} />
              </div>
            </Card>
          ))}
          {services.length===0 && <div className="col-span-full py-12 text-center text-fg-3">No services detected. Run Rescan.</div>}
        </div>
      )}
      {modal && <ManageModal service={modal} onClose={()=>setModal(null)} onChanged={refresh} />}
    </div>
  );
}

function ManageModal({service, onClose, onChanged}:{service:any; onClose:()=>void; onChanged:()=>void}) {
  const [tab, setTab] = useState('service');
  const [log, setLog] = useState('');
  const [cfg, setCfg] = useState('');
  const [loadingCfg, setLoadingCfg] = useState(false);
  const [busy, setBusy] = useState(false);

  const loadCfg = async () => {
    setLoadingCfg(true);
    try {
      const d = await apiFetch(`/api/apps/service/config?name=${encodeURIComponent(service.name)}`);
      setCfg(d.content||'');
    } catch { setCfg('// config not available'); }
    finally { setLoadingCfg(false); }
  };

  const saveCfg = async () => {
    setBusy(true);
    await apiFetch('/api/apps/service/config/save',{method:'POST', body:JSON.stringify({name:service.name, content:cfg})});
    setBusy(false);
    alert('Config saved (backup created)');
  };

  const tailLog = async () => {
    const d = await apiFetch(`/api/apps/service/logs?name=${encodeURIComponent(service.name)}&lines=200`);
    setLog(d.logs||'');
  };

  useEffect(()=>{ if(tab==='config') loadCfg(); if(tab==='logs') tailLog(); },[tab]);

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
      <div className="absolute inset-0 bg-black/60 backdrop-blur-sm" onClick={onClose} />
      <div className="relative w-full max-w-5xl glass rounded-2xl border border-line overflow-hidden">
        <div className="flex items-center justify-between p-4 border-b border-line">
          <div className="flex items-center gap-3">
            <Server className="h-5 w-5 text-accent"/>
            <div>
              <p className="font-semibold text-fg">{service.name}</p>
              <p className="text-xs text-fg-3">v{service.version||'—'} · {service.status}</p>
            </div>
          </div>
          <button onClick={onClose} className="p-2 hover:bg-hover rounded-lg"><X className="h-4 w-4"/></button>
        </div>
        <div className="flex border-b border-line">
          {['service','config','env','version','logs'].map(t=>(
            <button key={t} onClick={()=>setTab(t)} className={cn('px-4 h-10 text-sm capitalize', tab===t?'text-accent border-b-2 border-accent':'text-fg-3 hover:text-fg')}>{t}</button>
          ))}
        </div>
        <div className="p-4 h-[60vh] overflow-auto">
          {tab==='service' && (
            <div className="space-y-4">
              <div className="grid sm:grid-cols-3 gap-3 text-sm">
                <KV k="Status" v={service.status} />
                <KV k="PID" v={service.pid||'—'} />
                <KV k="Uptime" v={service.uptime||'—'} />
                <KV k="Ports" v={service.ports?.join(', ')||'—'} />
                <KV k="Version" v={service.version||'—'} />
                <KV k="Enabled on boot" v={service.enabled?'Yes':'No'} />
              </div>
              <div className="flex gap-2">
                <Button size="sm" icon={Play} onClick={async()=>{await apiFetch('/api/apps/service/control',{method:'POST',body:JSON.stringify({name:service.name,action:'start'})}); onChanged();}}>Start</Button>
                <Button size="sm" icon={Square} onClick={async()=>{await apiFetch('/api/apps/service/control',{method:'POST',body:JSON.stringify({name:service.name,action:'stop'})}); onChanged();}}>Stop</Button>
                <Button size="sm" icon={RotateCw} onClick={async()=>{await apiFetch('/api/apps/service/control',{method:'POST',body:JSON.stringify({name:service.name,action:'restart'})}); onChanged();}}>Restart</Button>
                <Button size="sm" variant="ghost" onClick={async()=>{await apiFetch('/api/apps/service/control',{method:'POST',body:JSON.stringify({name:service.name,action:'enable'})}); onChanged();}}>Enable boot</Button>
              </div>
              <div className="rounded-xl border border-line p-3 text-xs text-fg-3">Health check: Service {service.status==='active'?'is responding':'is not active'}. Real check via systemctl and port listening.</div>
            </div>
          )}
          {tab==='config' && (
            <div className="space-y-2">
              <div className="flex items-center justify-between">
                <p className="text-sm font-medium">Config file editor</p>
                <div className="flex gap-2">
                  <Button size="sm" variant="ghost" onClick={loadCfg} disabled={loadingCfg}>Reload</Button>
                  <Button size="sm" onClick={saveCfg} disabled={busy}>Save & Backup</Button>
                </div>
              </div>
              <textarea value={cfg} onChange={e=>setCfg(e.target.value)} className="w-full h-[48vh] bg-field border border-line rounded-xl p-3 font-mono text-xs" />
            </div>
          )}
          {tab==='env' && <div className="text-sm text-fg-3">Environment variables editor placeholder. Edit .env key-values here.</div>}
          {tab==='version' && <div className="text-sm text-fg-3">Version & optimization settings placeholder.</div>}
          {tab==='logs' && (
            <div className="space-y-2">
              <div className="flex items-center justify-between">
                <p className="text-sm font-medium">Live logs</p>
                <Button size="sm" variant="ghost" onClick={tailLog}>Refresh</Button>
              </div>
              <pre className="w-full h-[48vh] bg-field border border-line rounded-xl p-3 font-mono text-xs overflow-auto whitespace-pre-wrap">{log}</pre>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

function KV({k,v}:{k:string;v:any}){
  return <div className="rounded-xl border border-line p-3 bg-field/50"><p className="text-[10px] uppercase tracking-wide text-fg-3">{k}</p><p className="text-sm font-mono text-fg">{String(v)}</p></div>;
}

function GitHubTab() {
  const [url, setUrl] = useState('');
  const [name, setName] = useState('');
  const [branch, setBranch] = useState('main');
  const [runtime, setRuntime] = useState('Auto-detect');
  const [port, setPort] = useState('3000');
  const [running, setRunning] = useState(false);
  const [log, setLog] = useState('');

  const startInstall = async () => {
    if(!url) return alert('Paste GitHub repo URL');
    setRunning(true); setLog('');
    const token = localStorage.getItem('horeki_auth_token')||'';
    const es = new EventSource(`/api/apps/github/install?token=${encodeURIComponent(token)}&repo=${encodeURIComponent(url)}&name=${encodeURIComponent(name||'app')}&branch=${encodeURIComponent(branch)}&runtime=${encodeURIComponent(runtime)}&port=${encodeURIComponent(port)}`);
    es.onmessage = (e)=>{ const data = JSON.parse(e.data); setLog(prev=>prev+data.message+'\n'); };
    es.onerror = ()=>{ es.close(); setRunning(false); };
    es.addEventListener('done',()=>{ es.close(); setRunning(false); alert('Install complete'); });
  };

  return (
    <div className="space-y-4 max-w-3xl">
      <div className="grid sm:grid-cols-2 gap-3">
        <label className="block text-sm"><span className="text-fg-2">GitHub Repo URL</span><input value={url} onChange={e=>setUrl(e.target.value)} placeholder="https://github.com/owner/repo" className="mt-1 w-full h-10 rounded-xl border border-line bg-field px-3 text-sm"/></label>
        <label className="block text-sm"><span className="text-fg-2">App Name</span><input value={name} onChange={e=>setName(e.target.value)} placeholder="my-app" className="mt-1 w-full h-10 rounded-xl border border-line bg-field px-3 text-sm"/></label>
        <label className="block text-sm"><span className="text-fg-2">Branch</span><input value={branch} onChange={e=>setBranch(e.target.value)} className="mt-1 w-full h-10 rounded-xl border border-line bg-field px-3 text-sm"/></label>
        <label className="block text-sm"><span className="text-fg-2">Runtime / Preset</span>
          <select value={runtime} onChange={e=>setRuntime(e.target.value)} className="mt-1 w-full h-10 rounded-xl border border-line bg-field px-3 text-sm">
            {['Auto-detect','Node.js','Python','PHP','Static','Custom'].map(r=><option key={r}>{r}</option>)}
          </select>
        </label>
        <label className="block text-sm sm:col-span-2"><span className="text-fg-2">Port</span><input value={port} onChange={e=>setPort(e.target.value)} className="mt-1 w-full h-10 rounded-xl border border-line bg-field px-3 text-sm"/></label>
      </div>
      <Button onClick={startInstall} disabled={running} icon={Github}>Install from Repo</Button>
      <div className="rounded-xl border border-line bg-field p-3 font-mono text-xs h-64 overflow-auto whitespace-pre-wrap">{log||'Ready...'}</div>
      <p className="text-xs text-fg-3">Steps: Cloning → Installing deps → Building → Creating systemd service → Verifying port & health. Live streaming via SSE.</p>
    </div>
  );
}

function SettingsTab() {
  return (
    <div className="space-y-4 max-w-2xl">
      <Card className="p-4">
        <h3 className="font-medium mb-2">Install Directory</h3>
        <input defaultValue="/opt/horeki/apps" className="w-full h-10 rounded-xl border border-line bg-field px-3 text-sm" />
      </Card>
      <Card className="p-4">
        <h3 className="font-medium mb-2">Store & GitHub Settings</h3>
        <p className="text-sm text-fg-3">GitHub Personal Access Token can be saved securely for private repos.</p>
        <input type="password" placeholder="ghp_..." className="mt-2 w-full h-10 rounded-xl border border-line bg-field px-3 text-sm" />
      </Card>
      <Card className="p-4">
        <h3 className="font-medium mb-2">Updates</h3>
        <p className="text-sm text-fg-3">Check for version updates for installed modules.</p>
        <Button size="sm" className="mt-2" icon={RefreshCw}>Check Updates</Button>
      </Card>
    </div>
  );
}

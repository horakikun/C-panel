import { useEffect, useMemo, useState } from "react";
import { Package, Search, Grid3X3, List, RefreshCw, Play, Square, RotateCw, Settings2, FolderOpen, Terminal as TerminalIcon, Pin, GitBranch, Download, Server, Wrench, Bot, Layers, FileCode, X, Check } from "lucide-react";
import { usePanel } from "../store";
import { apiFetch } from "../utils/api";
import { Badge, Button, Card, IconBtn } from "../components/ui";
import { cn } from "../utils/cn";

const categoryMeta: Record<string,{icon:any,color:string}> = {
  'Web Server':{icon:Server,color:'#8b5cf6'},
  'Runtime':{icon:Layers,color:'#06b6d4'},
  'Database':{icon:Server,color:'#f59e0b'},
  'DevOps':{icon:Wrench,color:'#10b981'},
  'AI & Automation':{icon:Bot,color:'#ec4899'},
  'App Projects':{icon:Package,color:'#6366f1'},
  'Security':{icon:Package,color:'#ef4444'},
  'Tools':{icon:Package,color:'#94a3b8'},
};

export function AppsPage() {
  const p = usePanel();
  const [tab, setTab] = useState<'store'|'installed'|'github'|'settings'>('installed');
  const [services, setServices] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);

  const refreshServices = async () => {
    setLoading(true);
    try {
      const d = await apiFetch('/api/apps/services');
      setServices(d.services||[]);
    } finally { setLoading(false); }
  };
  useEffect(()=>{ refreshServices(); },[]);

  const installedCount = services.length;
  const running = services.filter(s=>s.status==='active').length;
  const stopped = services.filter(s=>s.status==='inactive').length;
  const githubApps = 0;

  return (
    <div className="space-y-5">
      <div>
        <p className="text-[11px] font-semibold text-accent uppercase tracking-[0.14em] mb-1.5">App & Module Control</p>
        <h1 className="text-2xl font-semibold tracking-tight text-fg">App & Module Store</h1>
        <p className="text-sm text-fg-3 mt-1">Install runtimes, databases, DevOps tools and custom apps from GitHub with real service control.</p>
      </div>

      <div className="grid sm:grid-cols-2 xl:grid-cols-4 gap-4">
        <StatCard label="Installed Modules" value={installedCount} />
        <StatCard label="Running Services" value={running} tone="ok" />
        <StatCard label="Stopped / Inactive" value={stopped} tone="warn" />
        <StatCard label="GitHub Apps" value={githubApps} tone="accent" />
      </div>

      <div className="glass rounded-2xl border border-line">
        <div className="flex items-center gap-1 p-2 border-b border-line overflow-x-auto">
          {[
            {k:'store', label:'Store (Catalog)', icon:Package, count:0},
            {k:'installed', label:'Installed / Manager', icon:Grid3X3, count:installedCount},
            {k:'github', label:'GitHub Deploy', icon:GitBranch, count:githubApps},
            {k:'settings', label:'Updates & Settings', icon:Settings2, count:0},
          ].map((t)=>(
            <button key={t.k} onClick={()=>setTab(t.k as any)} className={cn("flex items-center gap-2 px-3 h-9 rounded-xl text-sm font-medium transition border", tab===t.k ? "bg-accent text-white border-accent" : "text-fg-2 hover:text-fg hover:bg-hover border-transparent")}>
              <t.icon className="h-4 w-4" />{t.label}{t.count>0 && <span className="text-[10px] opacity-70">({t.count})</span>}
            </button>
          ))}
        </div>
        <div className="p-4">
          {tab==='store' && <StoreTab onInstalled={()=>refreshServices()} />}
          {tab==='installed' && <InstalledTab services={services} loading={loading} onRefresh={refreshServices} />}
          {tab==='github' && <GitHubTab />}
          {tab==='settings' && <SettingsTab />}
        </div>
      </div>
    </div>
  );
}

function StatCard({label,value,tone='neutral'}:{label:string;value:number;tone?:string}) {
  return (
    <Card className="p-4">
      <p className="text-xs text-fg-3">{label}</p>
      <p className="text-2xl font-semibold text-fg mt-1">{value}</p>
    </Card>
  );
}

function StoreTab({onInstalled}:{onInstalled:()=>void}) {
  const [q,setQ]=useState('');
  const [cats,setCats]=useState('All');
  const [items,setItems]=useState<any[]>([]);
  const [loading,setLoading]=useState(true);
  const [installing,setInstalling]=useState<string|null>(null);
  const [log,setLog]=useState<string>('');

  useEffect(()=>{ setLoading(true); apiFetch('/api/apps/store/catalog').then(d=>setItems(d.items||[])).finally(()=>setLoading(false)); },[]);

  const categories = ['All','Web Server','Runtime','Database','DevOps','AI & Automation','App Projects','Security','Tools'];
  const filtered = useMemo(()=> items.filter(i=> (cats==='All'||i.category===cats) && (i.name.toLowerCase().includes(q.toLowerCase())||i.desc.toLowerCase().includes(q.toLowerCase()))),[items,q,cats]);

  const startInstall = (id:string) => {
    setInstalling(id);
    setLog('');
    const token = localStorage.getItem('horeki_auth_token')||'';
    const es = new EventSource(`/api/apps/install/stream?token=${encodeURIComponent(token)}&id=${encodeURIComponent(id)}`);
    es.onmessage = (e)=>{ const d=JSON.parse(e.data); setLog(p=>p+d.message+'\n'); };
    es.addEventListener('done',()=>{ es.close(); setInstalling(null); onInstalled(); });
    es.onerror = ()=>{ es.close(); setInstalling(null); };
  };

  return (
    <div className="space-y-4">
      <div className="flex flex-col md:flex-row gap-3">
        <div className="flex-1 relative">
          <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-fg-3" />
          <input value={q} onChange={e=>setQ(e.target.value)} placeholder="Search apps & modules..." className="w-full h-10 pl-9 pr-3 rounded-xl border border-line bg-field text-sm" />
        </div>
        <select value={cats} onChange={e=>setCats(e.target.value)} className="h-10 rounded-xl border border-line bg-field px-3 text-sm">
          {categories.map(c=><option key={c}>{c}</option>)}
        </select>
      </div>

      {loading ? <div className="py-12 text-center text-fg-3">Loading catalog...</div> : (
        <div className="grid sm:grid-cols-2 xl:grid-cols-3 gap-4">
          {filtered.map(it=>{
            const meta = categoryMeta[it.category]||categoryMeta.Tools;
            const Icon = meta.icon;
            return (
              <Card key={it.id} className="p-4">
                <div className="flex items-start gap-3">
                  <div className="h-10 w-10 rounded-xl grid place-items-center" style={{background: meta.color+'22', color: meta.color}}><Icon className="h-5 w-5"/></div>
                  <div className="min-w-0 flex-1">
                    <p className="font-medium text-fg">{it.name}</p>
                    <p className="text-xs text-fg-3 line-clamp-2">{it.desc}</p>
                    <Badge tone="neutral" className="text-[10px] mt-2">{it.category}</Badge>
                  </div>
                </div>
                <div className="mt-3 flex items-center gap-2">
                  <Button size="sm" icon={Download} onClick={()=>startInstall(it.id)} disabled={!!installing}>{installing===it.id?'Installing...':'Install'}</Button>
                </div>
                {installing===it.id && <pre className="mt-3 text-xs font-mono bg-field border border-line rounded-xl p-2 h-32 overflow-auto whitespace-pre-wrap">{log}</pre>}
              </Card>
            );
          })}
        </div>
      )}
    </div>
  );
}

function InstalledTab({services,loading,onRefresh}:{services:any[];loading:boolean;onRefresh:()=>void}) {
  const p = usePanel();
  const [modal,setModal]=useState<any>(null);
  const [busy,setBusy]=useState<Record<string,boolean>>({});

  const control = async (name:string,action:string) => {
    setBusy(b=>({...b,[name]:true}));
    try {
      await apiFetch('/api/apps/service/control',{method:'POST',body:JSON.stringify({name,action})});
      onRefresh();
    } finally { setBusy(b=>({...b,[name]:false})); }
  };

  if(loading) return <div className="py-12 text-center text-fg-3">Scanning system...</div>;

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between">
        <p className="text-sm text-fg-2">Real Linux detection · systemd services</p>
        <Button size="sm" icon={RefreshCw} onClick={onRefresh}>Rescan</Button>
      </div>
      <div className="grid sm:grid-cols-2 xl:grid-cols-3 gap-4">
        {services.map(s=>{
          const statusTone = s.status==='active'?'ok':s.status==='inactive'?'warn':'bad';
          return (
            <Card key={s.name} className="p-4">
              <div className="flex items-start gap-3">
                <div className="h-10 w-10 rounded-xl bg-field grid place-items-center"><Server className="h-5 w-5"/></div>
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-2">
                    <p className="font-medium text-fg truncate">{s.name}</p>
                    <Badge tone={statusTone} className="text-[10px]"><span className="inline-block w-1.5 h-1.5 rounded-full bg-current mr-1"/>{s.status}</Badge>
                  </div>
                  <p className="text-xs text-fg-3 font-mono">v{ s.version||'—' }</p>
                  <p className="text-[11px] text-fg-3 mt-0.5">Ports {s.ports?.join(', ')||'—'} · PID {s.pid||'—'} · Uptime {s.uptime||'—'}</p>
                </div>
              </div>
              <div className="mt-3 flex flex-wrap gap-1.5">
                <IconBtn icon={Play} label="Start" onClick={()=>control(s.name,'start')} />
                <IconBtn icon={Square} label="Stop" onClick={()=>control(s.name,'stop')} />
                <IconBtn icon={RotateCw} label="Restart" onClick={()=>control(s.name,'restart')} />
                <IconBtn icon={FolderOpen} label="Open Directory" onClick={()=>p.navigate('files')} />
                <IconBtn icon={TerminalIcon} label="Open Terminal" onClick={()=>p.navigate('terminal')} />
                <IconBtn icon={Settings2} label="Manage" onClick={()=>setModal(s)} />
              </div>
            </Card>
          );
        })}
      </div>
      {modal && <ManageModal service={modal} onClose={()=>setModal(null)} onChanged={onRefresh} />}
    </div>
  );
}

function ManageModal({service,onClose,onChanged}:{service:any;onClose:()=>void;onChanged:()=>void}) {
  const [tab,setTab]=useState('service');
  const [cfg,setCfg]=useState('');
  const [log,setLog]=useState('');
  const [loadingCfg,setLoadingCfg]=useState(false);

  const loadCfg = async ()=>{ setLoadingCfg(true); try{ const d=await apiFetch(`/api/apps/service/config?name=${encodeURIComponent(service.name)}`); setCfg(d.content||''); } finally{ setLoadingCfg(false);} };
  const saveCfg = async ()=>{ await apiFetch('/api/apps/service/config/save',{method:'POST',body:JSON.stringify({name:service.name,content:cfg})}); };
  const tailLog = async ()=>{ const d=await apiFetch(`/api/apps/service/logs?name=${encodeURIComponent(service.name)}&lines=200`); setLog(d.logs||''); };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
      <div className="absolute inset-0 bg-black/60 backdrop-blur-sm" onClick={onClose}/>
      <div className="relative w-full max-w-5xl glass rounded-2xl border border-line overflow-hidden">
        <div className="flex items-center justify-between p-4 border-b border-line">
          <div><p className="font-semibold">{service.name}</p><p className="text-xs text-fg-3">v{service.version||'—'} · {service.status}</p></div>
          <button onClick={onClose} className="p-2 hover:bg-hover rounded-lg"><X className="h-4 w-4"/></button>
        </div>
        <div className="flex border-b border-line">
          {['service','config','logs'].map(t=>(
            <button key={t} onClick={()=>setTab(t)} className={cn('px-4 h-10 text-sm capitalize', tab===t?'text-accent border-b-2 border-accent':'text-fg-3')}>{t}</button>
          ))}
        </div>
        <div className="p-4 h-[60vh] overflow-auto">
          {tab==='service' && (
            <div className="space-y-3">
              <p className="text-sm">Status: {service.status} · PID {service.pid||'—'} · Uptime {service.uptime||'—'}</p>
              <div className="flex gap-2">
                <Button size="sm" icon={Play} onClick={async()=>{await apiFetch('/api/apps/service/control',{method:'POST',body:JSON.stringify({name:service.name,action:'start'})}); onChanged();}}>Start</Button>
                <Button size="sm" icon={Square} onClick={async()=>{await apiFetch('/api/apps/service/control',{method:'POST',body:JSON.stringify({name:service.name,action:'stop'})}); onChanged();}}>Stop</Button>
                <Button size="sm" icon={RotateCw} onClick={async()=>{await apiFetch('/api/apps/service/control',{method:'POST',body:JSON.stringify({name:service.name,action:'restart'})}); onChanged();}}>Restart</Button>
              </div>
            </div>
          )}
          {tab==='config' && (
            <div className="space-y-2">
              <div className="flex justify-between"><Button size="sm" variant="ghost" onClick={loadCfg} disabled={loadingCfg}>Reload</Button><Button size="sm" onClick={saveCfg}>Save & Backup</Button></div>
              <textarea value={cfg} onChange={e=>setCfg(e.target.value)} className="w-full h-[48vh] bg-field border border-line rounded-xl p-3 font-mono text-xs"/>
            </div>
          )}
          {tab==='logs' && (
            <div className="space-y-2">
              <Button size="sm" variant="ghost" onClick={tailLog}>Refresh</Button>
              <pre className="w-full h-[48vh] bg-field border border-line rounded-xl p-3 font-mono text-xs overflow-auto whitespace-pre-wrap">{log}</pre>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

function GitHubTab() {
  const [url,setUrl]=useState('');
  const [name,setName]=useState('');
  const [branch,setBranch]=useState('main');
  const [port,setPort]=useState('3000');
  const [running,setRunning]=useState(false);
  const [log,setLog]=useState('');
  const start = ()=>{
    if(!url) return;
    setRunning(true); setLog('');
    const token = localStorage.getItem('horeki_auth_token')||'';
    const es = new EventSource(`/api/apps/github/install?token=${encodeURIComponent(token)}&repo=${encodeURIComponent(url)}&name=${encodeURIComponent(name||'app')}&branch=${encodeURIComponent(branch)}&port=${encodeURIComponent(port)}`);
    es.onmessage = (e)=>{ const d=JSON.parse(e.data); setLog(p=>p+d.message+'\n'); };
    es.addEventListener('done',()=>{ es.close(); setRunning(false); });
    es.onerror = ()=>{ es.close(); setRunning(false); };
  };
  return (
    <div className="space-y-4 max-w-3xl">
      <div className="grid sm:grid-cols-2 gap-3">
        <label className="block text-sm">Repo URL<input value={url} onChange={e=>setUrl(e.target.value)} className="mt-1 w-full h-10 rounded-xl border border-line bg-field px-3 text-sm"/></label>
        <label className="block text-sm">App Name<input value={name} onChange={e=>setName(e.target.value)} className="mt-1 w-full h-10 rounded-xl border border-line bg-field px-3 text-sm"/></label>
        <label className="block text-sm">Branch<input value={branch} onChange={e=>setBranch(e.target.value)} className="mt-1 w-full h-10 rounded-xl border border-line bg-field px-3 text-sm"/></label>
        <label className="block text-sm">Port<input value={port} onChange={e=>setPort(e.target.value)} className="mt-1 w-full h-10 rounded-xl border border-line bg-field px-3 text-sm"/></label>
      </div>
      <Button onClick={start} disabled={running}>Deploy from GitHub</Button>
      <pre className="rounded-xl border border-line bg-field p-3 font-mono text-xs h-64 overflow-auto whitespace-pre-wrap">{log||'Ready...'}</pre>
    </div>
  );
}

function SettingsTab(){
  return <div className="max-w-2xl space-y-4"><Card className="p-4"><h3 className="font-medium">Install Directory</h3><input defaultValue="/opt/horeki/apps" className="mt-2 w-full h-10 rounded-xl border border-line bg-field px-3 text-sm"/></Card></div>;
}

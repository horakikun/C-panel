import { useEffect, useRef, useState } from "react";
import { Activity, Check, Database, Eye, Globe, KeyRound, Pencil, Plug, Radar, Server, ShieldCheck, Trash2, X, Zap } from "lucide-react";
import { usePanel } from "../store";
import { apiFetch } from "../utils/api";
import { PROVIDERS, relTime, uid } from "../data/mock";
import type { Assistant, AssistantContext, ProviderId } from "../types";
import { Badge, Button, Card, CardHeader, ConfirmModal, Field, Input, KV, Modal, PageHeader, PasswordInput, RadioCard, Select, Stepper, Toggle } from "../components/ui";
import { ChatPanel, describeAccess } from "../components/ai";
import { ProviderMark, providerOf } from "../components/provider";

const CTX: { key: keyof AssistantContext; label: string; desc: string; icon: typeof Activity }[] = [
  { key: "metrics", label: "Read live server metrics", desc: "CPU, memory, network and uptime", icon: Activity },
  { key: "domains", label: "Read domains & SSL state", desc: "Names, status, certificates and DNS records", icon: Globe },
  { key: "databases", label: "Read database metadata", desc: "Names, engines and sizes — never table data", icon: Database },
  { key: "actions", label: "Open panel tools", desc: "Assistant replies can link to and trigger panel actions — always confirmed by you", icon: Zap },
];

export function AIPage() {
  const p = usePanel();
  const [attach, setAttach] = useState<{ open: boolean; provider?: ProviderId; edit?: Assistant }>({ open: false });
  const [detach, setDetach] = useState<Assistant | null>(null);
  const [testing, setTesting] = useState<string | null>(null);
  const attachInitRef = useRef(false);

  useEffect(() => {
    if (!attachInitRef.current && p.params.attach) {
      attachInitRef.current = true;
      setAttach({ open: true });
    }
  }, [p.params]);

  const test = async (a: Assistant) => {
    setTesting(a.id);
    try {
      const res = await apiFetch<{ ok: boolean; latencyMs: number; reply: string }>("/api/ai/test", {
        method: "POST",
        body: JSON.stringify({ id: a.id }),
      });
      p.updateAssistant(a.id, { status: "connected", latency: res.latencyMs });
      p.toast(`${a.name} connected`, `Responded in ${res.latencyMs} ms`, "ok");
    } catch (err: unknown) {
      p.updateAssistant(a.id, { status: "error" });
      p.toast("Connection failed", err instanceof Error ? err.message : "Check API key and model", "bad");
    } finally {
      setTesting(null);
    }
  };

  return (
    <div className="space-y-5">
      <PageHeader
        eyebrow="Workspace"
        title="AI Assistants"
        subtitle="Connect NVIDIA NIM, OpenAI, Anthropic, Gemini, OpenRouter, Groq, or local Ollama via the live server-side proxy."
        actions={
          <div className="flex items-center gap-2">
            <Badge tone="ok" dot>Live Proxy Active</Badge>
            <Button icon={Plug} onClick={() => setAttach({ open: true })}>
              Attach AI
            </Button>
          </div>
        }
      />

      {p.assistants.length === 0 ? (
        <Card className="anim-fade-up">
          <div className="p-6 grid gap-8 lg:grid-cols-[1fr_380px]">
            <div>
              <span className="grid h-12 w-12 place-items-center rounded-2xl bg-accent/12 text-accent">
                <Zap className="h-5 w-5" />
              </span>
              <h2 className="mt-4 text-xl font-semibold tracking-tight text-fg">Bring your own AI</h2>
              <p className="text-sm text-fg-3 mt-2 leading-relaxed max-w-md">
                Horeki doesn't sell AI — it connects to yours. Add an API key from your provider (or a local Ollama), choose what the assistant may read, and it becomes available from the top bar, the overview and this page.
              </p>
              <ol className="mt-6 space-y-4">
                {[
                  { n: 1, t: "Attach a provider", d: "OpenAI, Anthropic, Gemini, OpenRouter, Groq, local Ollama or any OpenAI-compatible endpoint.", i: Plug },
                  { n: 2, t: "Grant context permissions", d: "Decide whether it can read metrics, domains, SSL and database metadata. Keys are stored encrypted.", i: KeyRound },
                  { n: 3, t: "Use it anywhere in the panel", d: "Ask why SSL is pending, generate nginx configs, audit the error log — then act on the answer in one click.", i: Zap },
                ].map((s) => (
                  <li key={s.n} className="flex gap-4">
                    <span className="grid h-9 w-9 shrink-0 place-items-center rounded-xl bg-accent/12 text-accent">
                      <s.i className="h-4 w-4" />
                    </span>
                    <div>
                      <p className="text-sm font-medium text-fg">
                        {s.n}. {s.t}
                      </p>
                      <p className="text-xs text-fg-3 mt-0.5">{s.d}</p>
                    </div>
                  </li>
                ))}
              </ol>
            </div>
            <div>
              <p className="text-[10px] font-semibold uppercase tracking-[0.14em] text-fg-3 mb-3">Choose a provider</p>
              <div className="grid grid-cols-2 gap-2">
                {PROVIDERS.map((pr) => (
                  <button
                    key={pr.id}
                    onClick={() => setAttach({ open: true, provider: pr.id })}
                    className="glass glass-hover rounded-xl p-3 flex items-center gap-3 text-left hover:border-accent/60"
                  >
                    <ProviderMark provider={pr.id} size={34} />
                    <span className="min-w-0">
                      <span className="block text-sm font-medium text-fg truncate">{pr.name}</span>
                      <span className="block text-[11px] text-fg-3 truncate">{pr.models[0]}</span>
                    </span>
                  </button>
                ))}
              </div>
              <div className="mt-4 rounded-xl border border-line bg-field px-4 py-1">
                <KV k="Storage mode" v="Server-side vault (0600)" />
                <KV k="Server vault" v="Active (/api/ai/*)" />
                <KV k="Data sent" v="Direct server-to-provider" />
              </div>
            </div>
          </div>
        </Card>
      ) : (
        <div className="grid gap-4 xl:grid-cols-3 items-start">
          <div className="xl:col-span-2 space-y-4">
            <div className="grid gap-3 md:grid-cols-2">
              {p.assistants.map((a, i) => {
                const prov = providerOf(a.provider);
                const granted = CTX.filter((c) => a.context[c.key]).length;
                return (
                  <Card key={a.id} hover className="p-5 anim-fade-up" style={{ animationDelay: `${i * 60}ms` }}>
                    <div className="flex items-start gap-3">
                      <ProviderMark provider={a.provider} size={44} />
                      <div className="min-w-0 flex-1">
                        <p className="text-sm font-semibold text-fg truncate">{a.name}</p>
                        <p className="text-xs text-fg-3 truncate">
                          {prov.name} · <span className="font-mono">{a.model}</span>
                        </p>
                      </div>
                      <Badge tone={a.status === "connected" ? "ok" : "bad"} dot pulse={testing === a.id}>
                        {testing === a.id ? "testing" : a.status}
                      </Badge>
                    </div>
                    <div className="mt-4 grid grid-cols-2 gap-x-4">
                      <KV k="Requests" v={a.requests} />
                      <KV k="Latency" v={`${a.latency} ms`} />
                      <KV k="Last used" v={relTime(a.lastUsed)} />
                      <KV k="Context" v={`${granted}/4 permissions`} />
                    </div>
                    <div className="mt-3 flex flex-wrap gap-1.5">
                      {CTX.map((c) => (
                        <Badge key={c.key} tone={a.context[c.key] ? "accent" : "neutral"} className={a.context[c.key] ? "" : "opacity-50"}>
                          {a.context[c.key] ? <Check className="h-3 w-3" /> : <X className="h-3 w-3" />} {c.key}
                        </Badge>
                      ))}
                    </div>
                    <div className="mt-4 flex items-center gap-2">
                      <Button size="sm" variant="outline" icon={Radar} loading={testing === a.id} onClick={() => test(a)}>
                        Test
                      </Button>
                      <Button size="sm" variant="outline" icon={Pencil} onClick={() => setAttach({ open: true, edit: a })}>
                        Edit
                      </Button>
                      <Button size="sm" variant="ghost" icon={Eye} onClick={() => p.setAiOpen(true)}>
                        Chat
                      </Button>
                      <div className="flex-1" />
                      <Button size="sm" variant="ghost" icon={Trash2} className="text-bad hover:text-bad" onClick={() => setDetach(a)}>
                        Detach
                      </Button>
                    </div>
                  </Card>
                );
              })}
              <button onClick={() => setAttach({ open: true })} className="rounded-2xl border border-dashed border-line-2 p-5 flex items-center justify-center gap-2 text-sm text-fg-3 hover:text-fg hover:border-accent/60 transition min-h-[160px]">
                <Plug className="h-4 w-4" /> Attach another assistant
              </button>
            </div>

            <Card>
              <CardHeader title="Configuration model" subtitle="Current status of assistant integration" icon={ShieldCheck} />
              <div className="px-5 pb-5 grid gap-3 sm:grid-cols-3">
                {[
                  { i: Server, t: "Server-side vault", d: "Assistant profiles and provider keys are stored in server state via /api/ai/assistants and always returned masked — the full key never reaches the browser again." },
                  { i: Eye, t: "Context scopes", d: "Choose which panel sections (metrics, domains, databases, actions) an assistant may inspect in its system context." },
                  { i: Activity, t: "Proxied requests", d: "Chat completions run through /api/ai/chat on the server, which injects live telemetry context before calling your configured provider." },
                ].map((x) => (
                  <div key={x.t} className="rounded-xl border border-line bg-field p-3">
                    <x.i className="h-4 w-4 text-accent" />
                    <p className="text-sm font-medium text-fg mt-2">{x.t}</p>
                    <p className="text-xs text-fg-3 mt-1 leading-relaxed">{x.d}</p>
                  </div>
                ))}
              </div>
            </Card>
          </div>

          <Card className="h-[720px] overflow-hidden sticky top-20 anim-fade-up" style={{ animationDelay: "100ms" }}>
            <ChatPanel />
          </Card>
        </div>
      )}

      <AttachWizard open={attach.open} provider={attach.provider} edit={attach.edit} onClose={() => setAttach({ open: false })} />
      <ConfirmModal
        open={!!detach}
        onClose={() => setDetach(null)}
        onConfirm={() => {
          if (detach) p.detachAssistant(detach.id);
          setDetach(null);
        }}
        title={`Detach ${detach?.name ?? "assistant"}?`}
        description="The API key and this assistant's settings are removed from the panel. Chat history for the session is discarded."
        confirmLabel="Detach"
      />
    </div>
  );
}

/* ───────── Attach wizard ───────── */
function AttachWizard({ open, provider: preset, edit, onClose }: { open: boolean; provider?: ProviderId; edit?: Assistant; onClose: () => void }) {
  const p = usePanel();
  const [provider, setProvider] = useState<ProviderId>(() => preset ?? edit?.provider ?? "openai");
  const initialProv = providerOf(preset ?? edit?.provider ?? "openai");
  const [name, setName] = useState(() => edit?.name ?? "Horeki Copilot");
  const [apiKey, setApiKey] = useState(() => edit?.apiKey ?? "");
  const [baseUrl, setBaseUrl] = useState(() => edit?.baseUrl ?? initialProv.baseUrl);
  const [model, setModel] = useState(() => edit?.model ?? initialProv.models[0]);
  const [ctx, setCtx] = useState<AssistantContext>(() => edit?.context ?? { metrics: true, domains: true, databases: true, actions: true });
  const [test, setTest] = useState<"idle" | "running" | "ok" | "fail">("idle");
  const [latency, setLatency] = useState(0);
  const [step, setStep] = useState(() => (edit ? 1 : 0));
  const initRef = useRef(false);

  useEffect(() => {
    if (!open || initRef.current) return;
    initRef.current = true;
    setTest("idle");
    setLatency(0);
  }, [open, edit]);

  useEffect(() => {
    if (edit || !open) return;
    const prov = providerOf(provider);
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setBaseUrl(prov.baseUrl);
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setModel(prov.models[0]);
  }, [provider, open, edit]);

  const prov = providerOf(provider);
  const keyOk = !prov.needsKey || apiKey.trim().length >= 8;
  const nameOk = name.trim().length >= 2;
  const mask = (k: string) => (k ? `${k.slice(0, 5)}…${k.slice(-4)}` : "not required");

  const runTest = async () => {
    if (!keyOk) { setTest("fail"); return; }
    setTest("running");
    try {
      const res = await apiFetch<{ ok: boolean; latencyMs: number }>("/api/ai/test", {
        method: "POST",
        body: JSON.stringify({ id: edit?.id, provider, model, apiKey: apiKey.trim(), baseUrl }),
      });
      setLatency(res.latencyMs || 0);
      setTest("ok");
    } catch (err: unknown) {
      setTest("fail");
      p.toast("Provider test failed", err instanceof Error ? err.message : "Invalid key or model", "bad");
    }
  };
  const finish = async () => {
    try {
      const res = await apiFetch<{ assistant: Assistant }>("/api/ai/assistants", {
        method: "POST",
        body: JSON.stringify({
          id: edit?.id || uid(),
          name: name.trim(),
          provider,
          model,
          apiKey: apiKey.trim(),
          baseUrl,
          context: ctx,
          status: "connected",
          latency: latency || edit?.latency || 0,
        }),
      });
      await p.refreshAssistants();
      p.toast(edit ? `${res.assistant.name} updated` : `${res.assistant.name} attached`, `${prov.name} · ${model}`, "ok");
      onClose();
    } catch (err: unknown) {
      p.toast("Save failed", err instanceof Error ? err.message : "Could not save assistant", "bad");
    }
  };

  return (
    <Modal
      open={open}
      onClose={onClose}
      title={edit ? `Edit ${edit.name}` : "Attach an AI assistant"}
      description={edit ? "Update preview profile and scopes." : "Keys are stored server-side and proxied securely via /api/ai/chat."}
      icon={Plug}
      size="lg"
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>Cancel</Button>
          <div className="flex-1" />
          {step > 0 && !edit && (
            <Button variant="outline" onClick={() => setStep(0)}>
              Back
            </Button>
          )}
          {step < 2 ? (
            <Button onClick={() => setStep(2)} disabled={!nameOk || !keyOk}>
              Continue
            </Button>
          ) : (
            <Button icon={Check} onClick={finish} disabled={!nameOk || !keyOk || (!edit && test !== "ok")}>
              {edit ? "Save changes" : "Attach assistant"}
            </Button>
          )}
        </>
      }
    >
      <div className="space-y-6">
        <Stepper steps={["Provider", "Credentials", "Test & attach"]} current={step} />

        {step === 0 && (
          <div className="grid gap-2 sm:grid-cols-2 anim-fade-in">
            {PROVIDERS.map((pr) => (
              <RadioCard
                key={pr.id}
                selected={provider === pr.id}
                onClick={() => setProvider(pr.id)}
                title={pr.name}
                description={pr.blurb}
                right={<ProviderMark provider={pr.id} size={32} />}
                badge={pr.id === "ollama" ? <Badge tone="ok">Private</Badge> : undefined}
              />
            ))}
          </div>
        )}

        {step === 1 && (
          <div className="space-y-4 anim-fade-in">
            <div className="flex items-center gap-3 rounded-xl border border-line bg-field p-3">
              <ProviderMark provider={provider} size={36} />
              <div className="flex-1 min-w-0">
                <p className="text-sm font-medium text-fg">{prov.name}</p>
                <p className="text-[11px] text-fg-3">{prov.blurb}</p>
              </div>
              {!edit && (
                <button onClick={() => setStep(0)} className="text-xs text-accent hover:underline">
                  Change
                </button>
              )}
            </div>
            <div className="grid gap-4 sm:grid-cols-2">
              <Field label="Display name">
                <Input value={name} onChange={(e) => setName(e.target.value)} placeholder="Horeki Copilot" />
              </Field>
              <Field label="Model">
                {provider === "custom" ? (
                  <Input value={model} onChange={(e) => setModel(e.target.value)} className="font-mono text-xs" placeholder="model-id" />
                ) : (
                  <Select value={model} onChange={setModel} options={prov.models.map((m) => ({ value: m, label: m }))} />
                )}
              </Field>
            </div>
            {prov.needsKey ? (
              <Field label="API key" hint="Stored server-side with the assistant profile (file mode 0600) and masked on read — only a short suffix is ever displayed." error={apiKey && !keyOk ? "Key looks too short" : undefined}>
                <PasswordInput value={apiKey} onChange={setApiKey} placeholder={prov.keyPlaceholder} autoComplete="off" />
              </Field>
            ) : (
              <div className="rounded-xl border border-line bg-field px-4 py-3 text-xs text-fg-2 flex items-center gap-2">
                <ShieldCheck className="h-4 w-4 text-ok" /> No API key required — {prov.name} runs on this machine.
              </div>
            )}
            <Field label="Base URL" hint="OpenAI-compatible endpoint. Useful for proxies, Azure or self-hosted gateways.">
              <Input value={baseUrl} onChange={(e) => setBaseUrl(e.target.value)} className="font-mono text-xs" />
            </Field>
            <div>
              <p className="mb-1.5 text-xs font-medium text-fg-2">Context permissions</p>
              <div className="rounded-xl border border-line bg-field divide-y divide-line">
                {CTX.map((c) => (
                  <Toggle key={c.key} size="sm" checked={ctx[c.key]} onChange={(v) => setCtx({ ...ctx, [c.key]: v })} label={c.label} description={c.desc} className="px-4" />
                ))}
              </div>
            </div>
          </div>
        )}

        {step === 2 && (
          <div className="space-y-4 anim-fade-in">
            <div className="rounded-xl border border-line bg-field px-4 py-1">
              <KV k="Provider" v={prov.name} />
              <KV k="Model" v={model} mono />
              <KV k="Endpoint" v={baseUrl} mono />
              <KV k="Key" v={mask(apiKey.trim())} mono />
              <KV k="Can read" v={describeAccess(ctx)} />
            </div>
            <div className="rounded-xl border border-line bg-field p-4">
              <div className="flex items-center justify-between">
                <div>
                  <p className="text-sm font-medium text-fg">Live connectivity test</p>
                  <p className="text-xs text-fg-3">Sends a real test completion to {prov.name} via /api/ai/test.</p>
                </div>
                <Button icon={Radar} loading={test === "running"} onClick={runTest} variant={test === "ok" ? "outline" : "primary"}>
                  {test === "ok" ? "Validated" : "Test live connection"}
                </Button>
              </div>
              {test === "ok" && (
                <ul className="mt-3 space-y-1.5 text-xs anim-fade-in">
                  <li className="flex items-center gap-2 text-fg">
                    <Check className="h-3.5 w-3.5 text-ok" /> Preview profile ready for {prov.name} ({model})
                  </li>
                  <li className="flex items-center gap-2 text-fg-3">
                    <Check className="h-3.5 w-3.5 text-fg-3" /> Scope selection recorded: {Object.values(ctx).filter(Boolean).length} of 4 scopes
                  </li>
                </ul>
              )}
              {test === "fail" && (
                <p className="mt-3 text-xs text-bad flex items-center gap-2 anim-fade-in">
                  <X className="h-3.5 w-3.5" /> Key format looks too short for {prov.name}.
                </p>
              )}
            </div>
          </div>
        )}
      </div>
    </Modal>
  );
}

import { useEffect, useState } from "react";
import { Boxes, Download, Play, RefreshCw, RotateCw, Square, Trash2 } from "lucide-react";
import { usePanel } from "../store";
import { apiFetch } from "../utils/api";
import { Badge, Button, Card, CardHeader, Empty, Input, PageHeader } from "../components/ui";

interface DockerContainer {
  ID: string;
  Names: string;
  Image: string;
  State: string;
  Status: string;
  Ports: string;
}

interface DockerImage {
  ID: string;
  Repository: string;
  Tag: string;
  Size: string;
}

export function DockerPage() {
  const p = usePanel();
  const [loading, setLoading] = useState(true);
  const [installed, setInstalled] = useState(false);
  const [version, setVersion] = useState("");
  const [containers, setContainers] = useState<DockerContainer[]>([]);
  const [images, setImages] = useState<DockerImage[]>([]);
  const [pullName, setPullName] = useState("");
  const [pulling, setPulling] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);

  const load = async () => {
    setLoading(true);
    try {
      const res = await apiFetch<{
        installed: boolean;
        version: string;
        containers: DockerContainer[];
        images: DockerImage[];
      }>("/api/docker/overview");
      setInstalled(Boolean(res.installed));
      setVersion(res.version || "");
      setContainers(res.containers || []);
      setImages(res.images || []);
    } catch (err: unknown) {
      p.toast("Docker error", err instanceof Error ? err.message : "Failed to query Docker", "bad");
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void load();
  }, []);

  const act = async (id: string, action: "start" | "stop" | "restart" | "rm") => {
    setBusyId(id);
    try {
      await apiFetch(`/api/docker/containers/${id}/${action}`, { method: "POST" });
      p.toast("Docker updated", `Container ${action} completed`, "ok");
      await load();
    } catch (err: unknown) {
      p.toast("Action failed", err instanceof Error ? err.message : "Docker error", "bad");
    } finally {
      setBusyId(null);
    }
  };

  const pullImage = async () => {
    if (!pullName.trim()) return;
    setPulling(true);
    try {
      await apiFetch("/api/docker/pull", {
        method: "POST",
        body: JSON.stringify({ image: pullName.trim() }),
      });
      p.toast("Image pulled", pullName.trim(), "ok");
      setPullName("");
      await load();
    } catch (err: unknown) {
      p.toast("Pull failed", err instanceof Error ? err.message : "Docker pull error", "bad");
    } finally {
      setPulling(false);
    }
  };

  return (
    <div className="space-y-5">
      <PageHeader
        eyebrow="Server"
        title="Docker Containers & Images"
        subtitle={installed ? version : "Run isolated apps, databases, and microservices in lightweight containers."}
        actions={
          <Button variant="outline" size="sm" icon={RefreshCw} loading={loading} onClick={() => void load()}>
            Refresh
          </Button>
        }
      />

      {!loading && !installed ? (
        <Card className="p-6">
          <Empty
            icon={Boxes}
            title="Docker Engine not detected"
            description="Install Docker on this Linux node (`curl -fsSL https://get.docker.com | sh`) and click Refresh to manage containers and images here."
          />
        </Card>
      ) : (
        <>
          <Card className="p-5 space-y-4">
            <CardHeader title={`Containers (${containers.length})`} icon={Boxes} />
            {containers.length === 0 ? (
              <p className="text-xs text-fg-3 py-4">No Docker containers found on this node.</p>
            ) : (
              <div className="space-y-2">
                {containers.map((c) => {
                  const running = String(c.State || "").toLowerCase() === "running";
                  return (
                    <div
                      key={c.ID}
                      className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-line bg-field px-4 py-3 text-xs"
                    >
                      <div className="min-w-0">
                        <div className="flex items-center gap-2">
                          <span className="font-semibold text-fg">{c.Names}</span>
                          <Badge tone={running ? "ok" : "neutral"}>{c.State || "stopped"}</Badge>
                        </div>
                        <p className="font-mono text-[11px] text-fg-3 mt-0.5 truncate">
                          {c.Image} • {c.Status} {c.Ports ? `• ${c.Ports}` : ""}
                        </p>
                      </div>
                      <div className="flex items-center gap-1.5">
                        {!running ? (
                          <Button size="sm" variant="outline" icon={Play} loading={busyId === c.ID} onClick={() => void act(c.ID, "start")}>
                            Start
                          </Button>
                        ) : (
                          <Button size="sm" variant="outline" icon={Square} loading={busyId === c.ID} onClick={() => void act(c.ID, "stop")}>
                            Stop
                          </Button>
                        )}
                        <Button size="sm" variant="outline" icon={RotateCw} loading={busyId === c.ID} onClick={() => void act(c.ID, "restart")}>
                          Restart
                        </Button>
                        <Button size="sm" variant="outline" icon={Trash2} loading={busyId === c.ID} onClick={() => void act(c.ID, "rm")}>
                          Remove
                        </Button>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </Card>

          <Card className="p-5 space-y-4">
            <CardHeader title={`Local Images (${images.length})`} icon={Download} />
            <div className="flex gap-2">
              <Input
                value={pullName}
                onChange={(e) => setPullName(e.target.value)}
                placeholder="nginx:alpine, redis:7, postgres:16..."
                className="font-mono text-xs"
              />
              <Button size="sm" icon={Download} loading={pulling} disabled={!pullName.trim()} onClick={() => void pullImage()}>
                Pull Image
              </Button>
            </div>
            <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
              {images.map((img, i) => (
                <div key={`${img.ID}-${i}`} className="rounded-xl border border-line bg-field px-3 py-2 text-xs">
                  <p className="font-mono font-medium text-fg truncate">
                    {img.Repository}:{img.Tag}
                  </p>
                  <p className="text-[11px] text-fg-3 mt-0.5">{img.Size}</p>
                </div>
              ))}
            </div>
          </Card>
        </>
      )}
    </div>
  );
}

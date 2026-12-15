import type { Provider, ProviderId } from "../types";
import { PROVIDERS } from "../data/mock";
import { cn } from "../utils/cn";

export function providerOf(id: ProviderId): Provider {
  return PROVIDERS.find((x) => x.id === id) ?? PROVIDERS[0];
}

export function ProviderMark({ provider, size = 36, className }: { provider: ProviderId; size?: number; className?: string }) {
  const p = providerOf(provider);
  return (
    <span
      className={cn("grid shrink-0 place-items-center rounded-lg font-bold text-white tracking-tight", className)}
      style={{ width: size, height: size, fontSize: Math.max(10, size * 0.3), background: p.color }}
      title={p.name}
    >
      {p.short}
    </span>
  );
}
import type { Provider, ProviderId } from "../types";
import { PROVIDERS } from "../data/mock";

export function providerOf(id: ProviderId): Provider {
  return PROVIDERS.find((x) => x.id === id) ?? PROVIDERS[0];
}
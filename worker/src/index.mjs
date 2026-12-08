import { DurableObject } from "cloudflare:workers";
import { checkWorkerPreflight } from "../../src/hub/enroll-core.ts";
import { HubCore } from "./hub-do.mjs";

export class HubDurableObject extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.core = new HubCore(ctx, env);
  }

  fetch(request) {
    return this.core.fetch(request);
  }

  webSocketMessage(ws, message) {
    return this.core.webSocketMessage(ws, message);
  }

  webSocketClose(ws, code, reason, wasClean) {
    return this.core.webSocketClose(ws, code, reason, wasClean);
  }

  webSocketError(ws, error) {
    return this.core.webSocketError(ws, error);
  }
}

export default {
  async fetch(request, env) {
    const early = checkWorkerPreflight(request, env);
    if (early) return early;

    const id = env.HUB_DO.idFromName("main");
    const stub = env.HUB_DO.get(id);
    return stub.fetch(request);
  },
};

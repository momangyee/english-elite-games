import handler from "vinext/server/fetch-handler";
import { runWithConnectorBinding } from "../lib/connector-context";
import type { ConnectorBinding } from "../lib/connector-contract.mjs";
import { createBuzzApi } from "../lib/buzz-api.mjs";
import { initialState, transition } from "../lib/buzz-model.mjs";
import questions from "../lib/questions.json";
import gameHtml from "../ui/index.html?raw";
import gameScript from "../ui/app.js?raw";
import gameStyles from "../ui/style.css?raw";

const worker = {
  fetch(request: Request, env: Cloudflare.Env, ctx: ExecutionContext<{ CONNECTORS?: ConnectorBinding }>) {
    const path = new URL(request.url).pathname;
    if (path.startsWith('/api/')) {
      if (!env.DB) return Response.json({ error: 'Game storage is unavailable.' }, { status: 503 });
      return createBuzzApi(env.DB, { questions, initialState, transition })(request);
    }
    const surface = path === '/' ? [gameHtml, 'text/html'] : path === '/app.js' ? [gameScript, 'text/javascript'] : path === '/style.css' ? [gameStyles, 'text/css'] : null;
    if (surface && request.method === 'GET') return new Response(surface[0], { headers: {
      'Content-Type': surface[1] + '; charset=utf-8',
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
      'Referrer-Policy': 'same-origin',
      'Content-Security-Policy': "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; connect-src 'self'; img-src 'self' data:; object-src 'none'; base-uri 'none'; frame-ancestors 'self' https://chatgpt.com https://chatgpt.site",
    } });
    let binding = ctx.props?.CONNECTORS;
    // Local preview emulates the same request-scoped capability. This branch and
    // the auxiliary service binding are absent from production builds.
    if (import.meta.env.DEV && !binding && env.CONNECTORS) {
      const preview = env.CONNECTORS;
      const expiresAt = Date.now() + 60_000;
      binding = {
        async getContext() {
          if (Date.now() >= expiresAt) return { status: "request_context_expired" };
          return preview.getContext?.() ?? { status: "binding_unavailable" };
        },
        async invoke(connectorId, actionName, args) {
          if (Date.now() >= expiresAt) {
            return { status: "request_context_expired", message: "This request has expired. Please try again." };
          }
          return preview.invoke(connectorId, actionName, args);
        },
      };
    }
    return runWithConnectorBinding(binding, () => handler.fetch(request, env, ctx));
  },
};

export default worker;

import { trace } from "@opentelemetry/api";
import { OTLPTraceExporter } from "@opentelemetry/exporter-trace-otlp-http";
import { NodeSDK } from "@opentelemetry/sdk-node";
import { createMiddleware } from "hono/factory";

const enabled = [
  process.env.OTEL_EXPORTER_OTLP_ENDPOINT,
  process.env.OTEL_EXPORTER_OTLP_TRACES_ENDPOINT,
].some((value) => value !== undefined && value !== "");
if (enabled) {
  new NodeSDK({
    traceExporter: new OTLPTraceExporter(),
    instrumentations: [],
  }).start();
}

// Record only method, status and latency: no URLs, link names, headers or bodies.
export const traceRequests = createMiddleware(async (c, next) => {
  if (!enabled) {
    await next();
    return;
  }
  const span = trace.getTracer("warp").startSpan("HTTP request", {
    attributes: { "http.request.method": c.req.method },
  });
  try {
    await next();
    span.setAttribute("http.response.status_code", c.res.status);
  } finally {
    span.end();
  }
});

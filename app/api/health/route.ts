export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const MODEL = "gemini-3.5-transcribe";
const MODEL_URL = `https://generativelanguage.googleapis.com/v1beta/models/${MODEL}`;

let cached: { payload: { ok: true; status: string; latencyMs: number }; expires: number } | undefined;
let pending: Promise<Response> | undefined;

export async function GET() {
  if (cached && Date.now() < cached.expires) return Response.json(cached.payload, { headers: { "Cache-Control": "private, max-age=30" } });
  if (!pending) {
    pending = checkHealth().finally(() => { pending = undefined; });
  }
  const response = await pending;
  return response.clone();
}

async function checkHealth() {
  const started = Date.now();
  const apiKey = process.env.GEMINI_API_KEY;

  if (!apiKey) {
    return Response.json(
      { ok: false, status: "configuration_error", latencyMs: Date.now() - started },
      { status: 500, headers: { "Cache-Control": "no-store" } },
    );
  }

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 5000);

  try {
    const response = await fetch(MODEL_URL, {
      method: "GET",
      headers: { "x-goog-api-key": apiKey },
      cache: "no-store",
      signal: controller.signal,
    });

    const latencyMs = Date.now() - started;

    if (!response.ok) {
      return Response.json(
        {
          ok: false,
          status: "upstream_unavailable",
          latencyMs,
        },
        { status: 503, headers: { "Cache-Control": "no-store" } },
      );
    }

    const payload = { ok: true as const, status: "connected", latencyMs };
    cached = { payload, expires: Date.now() + 30_000 };
    return Response.json(payload, { headers: { "Cache-Control": "private, max-age=30" } });
  } catch (error) {
    return Response.json(
      {
        ok: false,
        status: error instanceof Error && error.name === "AbortError" ? "timeout" : "network_error",
        latencyMs: Date.now() - started,
      },
      { status: 503, headers: { "Cache-Control": "no-store" } },
    );
  } finally {
    clearTimeout(timeout);
  }
}

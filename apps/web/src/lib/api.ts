import { z } from "zod";

const tailnet = import.meta.env.VITE_TAILNET_APP_URL === location.origin;
export const API_URL =
  (tailnet
    ? import.meta.env.VITE_TAILNET_API_URL
    : import.meta.env.VITE_API_URL) ?? "http://localhost:3001";

export class ApiError extends Error {
  constructor(
    public status: number,
    message: string,
  ) {
    super(message);
  }
}

const errorBodySchema = z.object({ error: z.string().optional() });

async function request(path: string, init?: RequestInit): Promise<Response> {
  const headers = new Headers(init?.headers);
  if (init?.body && !headers.has("Content-Type"))
    headers.set("Content-Type", "application/json");
  const res = await fetch(`${API_URL}${path}`, {
    credentials: "include",
    ...init,
    headers,
  });
  if (!res.ok) {
    let message = res.statusText;
    try {
      const body = errorBodySchema.safeParse(await res.json());
      if (body.success && body.data.error) message = body.data.error;
    } catch {
      // non-JSON error body; keep statusText
    }
    throw new ApiError(res.status, message);
  }
  return res;
}

/** Calls the API and parses the JSON response with `schema`. */
export async function api<S extends z.ZodType>(
  path: string,
  schema: S,
  init?: RequestInit,
): Promise<z.infer<S>> {
  const res = await request(path, init);
  return schema.parse(await res.json());
}

/** Calls the API when the response body is not needed. */
export async function send(path: string, init?: RequestInit): Promise<void> {
  await request(path, init);
}

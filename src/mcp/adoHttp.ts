// A small fetch wrapper for Azure DevOps REST calls from Node.
//
// The hub's own client (`src/wiki/AzureDevOpsWikiRepositoryClient.ts`) gets
// its REST clients from the extension SDK, which only exists inside the
// Azure DevOps iframe, so the server talks to the same endpoints directly.

import { AuthError } from "./secrets";

export type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;

export class AdoHttpError extends Error {
  public constructor(
    public readonly status: number,
    message: string
  ) {
    super(message);
  }
}

export interface AdoHttpOptions {
  readonly alias: string;
  readonly authorization: () => Promise<string>;
  readonly fetch?: FetchLike;
}

export interface AdoRequest {
  readonly method?: string;
  readonly body?: unknown;
  /** Send `body` as-is instead of JSON. */
  readonly rawBody?: string;
  readonly contentType?: string;
  readonly headers?: Record<string, string>;
}

export class AdoHttp {
  private readonly fetchImpl: FetchLike;

  public constructor(private readonly options: AdoHttpOptions) {
    this.fetchImpl = options.fetch ?? ((input, init) => fetch(input, init));
  }

  public get alias(): string {
    return this.options.alias;
  }

  public async request(url: string, request: AdoRequest = {}): Promise<Response> {
    const headers: Record<string, string> = {
      Accept: "application/json",
      Authorization: await this.options.authorization(),
      // Ask for a 401 instead of a redirect to the sign-in page.
      "X-TFS-FedAuthRedirect": "Suppress",
      ...request.headers
    };
    let body: string | undefined;
    if (request.rawBody !== undefined) {
      body = request.rawBody;
      headers["Content-Type"] = request.contentType ?? "application/octet-stream";
    } else if (request.body !== undefined) {
      body = JSON.stringify(request.body);
      headers["Content-Type"] = request.contentType ?? "application/json";
    }

    const response = await this.fetchImpl(url, { method: request.method ?? "GET", headers, body });

    // A rejected PAT can come back as 203 with an HTML sign-in page rather than 401.
    if (response.status === 401 || response.status === 203) {
      throw new AuthError(
        this.options.alias,
        `Azure DevOps rejected the credentials for "${this.options.alias}" (HTTP ${response.status}). ` +
          "The PAT may have expired or been revoked: run `powerwiki-mcp auth add` again."
      );
    }
    if (!response.ok) {
      throw new AdoHttpError(response.status, await errorMessage(response));
    }
    return response;
  }

  public async json<T>(url: string, request: AdoRequest = {}): Promise<T> {
    const response = await this.request(url, request);
    return (await response.json()) as T;
  }
}

async function errorMessage(response: Response): Promise<string> {
  const text = await response.text().catch(() => "");
  try {
    const parsed = JSON.parse(text) as { message?: string };
    if (parsed.message) {
      return `HTTP ${response.status}: ${parsed.message}`;
    }
  } catch {
    // Not JSON; fall through.
  }
  return `HTTP ${response.status}${text ? `: ${text.slice(0, 200)}` : ""}`;
}

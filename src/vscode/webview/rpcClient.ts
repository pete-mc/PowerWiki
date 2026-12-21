// The webview half of the extension bridge.
//
// One pending-promise table, one message listener. The `WikiRepositoryClient`
// proxy it builds is not a partial reimplementation: every method forwards by
// name, so a method added to the interface works here without being listed
// anywhere — which is the point, since the whole reason the VS Code host is
// cheap is that it implements one interface rather than reimplementing an app.

import { BINARY_WIKI_METHODS, type ExtensionMessage, type HostMethod, type StateMessage } from "../protocol";
import type { WikiRepositoryClient } from "../../wiki/WikiRepositoryClient";

interface VsCodeApi {
  postMessage(message: unknown): void;
  getState(): unknown;
  setState(state: unknown): void;
}

declare function acquireVsCodeApi(): VsCodeApi;

type PendingCall = {
  readonly resolve: (value: unknown) => void;
  readonly reject: (error: Error) => void;
  readonly method: HostMethod;
  readonly wikiMethod?: string;
};

/**
 * Whether a message came from the extension host rather than from something
 * the page embeds.
 *
 * Without this, the draw.io editor iframe - or any other embedded frame - could
 * post a forged `{ type: "response" }` and settle a pending call with its own
 * data. `drawioEmbed.ts` already guards its own listener the same way.
 *
 * The check is on the origin being *ours*, not on which frame delivered the
 * message: VS Code's host messages arrive from the webview shell, and pinning
 * that relationship would break the bridge silently if it ever changed, which
 * is the worst failure this file can have. Everything PowerWiki embeds is on a
 * remote http(s) origin, so rejecting those is what actually matters. An opaque
 * origin is accepted only from the shell itself.
 */
function isFromExtensionHost(event: MessageEvent): boolean {
  const origin = event.origin;
  if (origin === window.origin || origin.startsWith("vscode-webview:") || origin.startsWith("vscode-file:")) {
    return true;
  }
  return (origin === "" || origin === "null") && event.source === window.parent;
}

export class ExtensionBridge {
  private readonly api = acquireVsCodeApi();
  private readonly pending = new Map<number, PendingCall>();
  private nextId = 1;
  private readonly listeners = new Set<(message: ExtensionMessage) => void>();

  public constructor() {
    window.addEventListener("message", (event: MessageEvent<ExtensionMessage>) => {
      if (!isFromExtensionHost(event)) {
        return;
      }

      const message = event.data;
      if (message?.type === "response") {
        this.settle(message.id, message.value, message.error, message.errorName);
        return;
      }

      for (const listener of this.listeners) {
        listener(message);
      }
    });
  }

  public onMessage(listener: (message: ExtensionMessage) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  public call<T>(method: HostMethod, ...args: unknown[]): Promise<T> {
    return this.request<T>(method, args);
  }

  /** Tells the extension the listener is attached and init can be sent. */
  public signalReady(): void {
    this.api.postMessage({ type: "ready" });
  }

  /** Reports what is on screen: an edit-in-progress guard, and the test hook. */
  public postState(state: Omit<StateMessage, "type">): void {
    this.api.postMessage({ type: "state", ...state });
  }

  /**
   * A `WikiRepositoryClient` that forwards every call to the extension host.
   *
   * The Proxy is what keeps this honest — a hand-written class of 20 forwarding
   * methods would be one `git log` away from missing one.
   */
  public createWikiClient(): WikiRepositoryClient {
    return new Proxy({} as WikiRepositoryClient, {
      get: (_target, property: string) => {
        return (...args: unknown[]) => this.request("wiki", [property, ...args], property);
      }
    });
  }

  private request<T>(method: HostMethod, args: readonly unknown[], wikiMethod?: string): Promise<T> {
    const id = this.nextId++;
    return new Promise<T>((resolve, reject) => {
      this.pending.set(id, {
        method,
        wikiMethod,
        resolve: resolve as (value: unknown) => void,
        reject
      });
      this.api.postMessage({ type: "request", id, method, args });
    });
  }

  private settle(id: number, value: unknown, error: string | undefined, errorName?: string): void {
    const call = this.pending.get(id);
    if (!call) {
      return;
    }
    this.pending.delete(id);

    if (error !== undefined) {
      // Keep the name: the UI tells a version conflict from other failures by it.
      const rejection = new Error(error);
      if (errorName && errorName !== "Error") {
        rejection.name = errorName;
      }
      call.reject(rejection);
      return;
    }

    // Bytes crossed as base64 because postMessage to a webview is JSON; decode
    // them back into the ArrayBuffer the interface promises.
    if (call.method === "wiki" && call.wikiMethod && BINARY_WIKI_METHODS.has(call.wikiMethod)) {
      call.resolve(base64ToArrayBuffer(String(value ?? "")));
      return;
    }

    call.resolve(value);
  }
}

function base64ToArrayBuffer(base64: string): ArrayBuffer {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) {
    bytes[index] = binary.charCodeAt(index);
  }
  return bytes.buffer;
}

// Per-person documents in the hub: the Azure DevOps extension data service.
//
// User-scoped documents belong to the signed-in person and are readable by no
// one else, and the service needs no scope beyond the extension's own token, so
// keeping Recent and Favourites here asks no organisation to re-approve the
// extension. Works the same on Azure DevOps Server, which has the service too.

import * as SDK from "azure-devops-extension-sdk";

import type { UserDataStore } from "./WikiHost";

const EXTENSION_DATA_SERVICE_ID = "ms.vss-features.extension-data-service";
const COLLECTION = "powerwiki-user-data";
const USER_SCOPE = { scopeType: "User" } as const;

interface ExtensionDataManager {
  getDocument(collectionName: string, id: string, options?: { scopeType?: string }): Promise<unknown>;
  setDocument(collectionName: string, doc: unknown, options?: { scopeType?: string }): Promise<unknown>;
}

interface ExtensionDataService {
  getExtensionDataManager(extensionId: string, accessToken: string): Promise<ExtensionDataManager>;
}

interface StoredDocument {
  readonly id: string;
  readonly value?: unknown;
}

export const azureDevOpsUserData: UserDataStore = {
  async read(key) {
    const manager = await dataManager();
    try {
      const document = (await manager.getDocument(COLLECTION, key, USER_SCOPE)) as StoredDocument | undefined;
      return document?.value;
    } catch (error: unknown) {
      // A document never written is a 404, which is "nothing yet", not a fault.
      if (isNotFound(error)) {
        return undefined;
      }
      throw error;
    }
  },
  async write(key, value) {
    const manager = await dataManager();
    // An etag of -1 writes unconditionally: the document is one person's, so the
    // only writer racing this one is the same person in another tab, and the
    // last view they used winning is the right answer.
    await manager.setDocument(COLLECTION, { __etag: -1, id: key, value }, USER_SCOPE);
  }
};

async function dataManager(): Promise<ExtensionDataManager> {
  const [service, accessToken] = await Promise.all([
    SDK.getService<ExtensionDataService>(EXTENSION_DATA_SERVICE_ID),
    SDK.getAccessToken()
  ]);
  return service.getExtensionDataManager(SDK.getExtensionContext().id, accessToken);
}

function isNotFound(error: unknown): boolean {
  if (!error || typeof error !== "object") {
    return false;
  }
  const record = error as { readonly status?: unknown; readonly statusCode?: unknown; readonly message?: unknown };
  return (
    record.status === 404 ||
    record.statusCode === 404 ||
    (typeof record.message === "string" && /not ?found|does not exist/i.test(record.message))
  );
}

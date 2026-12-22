import { beforeEach, describe, expect, it, vi } from "vitest";

const getDocument = vi.fn();
const setDocument = vi.fn();
const getExtensionDataManager = vi.fn();

vi.mock("azure-devops-extension-sdk", () => ({
  getAccessToken: () => Promise.resolve("token"),
  getExtensionContext: () => ({ id: "publisher.powerwiki" }),
  getService: () => Promise.resolve({ getExtensionDataManager })
}));

const { azureDevOpsUserData } = await import("./azureDevOpsUserData");

beforeEach(() => {
  getDocument.mockReset();
  setDocument.mockReset();
  getExtensionDataManager.mockReset();
  getExtensionDataManager.mockResolvedValue({ getDocument, setDocument });
});

describe("per-person documents in the extension data service", () => {
  it("reads a user-scoped document's value", async () => {
    getDocument.mockResolvedValue({ __etag: 2, id: "bookmarks-w", value: { recent: ["/A"] } });
    await expect(azureDevOpsUserData.read("bookmarks-w")).resolves.toEqual({ recent: ["/A"] });
    expect(getExtensionDataManager).toHaveBeenCalledWith("publisher.powerwiki", "token");
    expect(getDocument).toHaveBeenCalledWith("powerwiki-user-data", "bookmarks-w", { scopeType: "User" });
  });

  it("reads a document never written as undefined", async () => {
    getDocument.mockRejectedValue(Object.assign(new Error("Document does not exist"), { status: 404 }));
    await expect(azureDevOpsUserData.read("bookmarks-w")).resolves.toBeUndefined();
  });

  it("passes any other failure on", async () => {
    getDocument.mockRejectedValue(Object.assign(new Error("Server error"), { status: 500 }));
    await expect(azureDevOpsUserData.read("bookmarks-w")).rejects.toThrow("Server error");
  });

  it("writes unconditionally, user-scoped", async () => {
    setDocument.mockResolvedValue({});
    await azureDevOpsUserData.write("bookmarks-w", { favourites: ["/B"] });
    expect(setDocument).toHaveBeenCalledWith(
      "powerwiki-user-data",
      { __etag: -1, id: "bookmarks-w", value: { favourites: ["/B"] } },
      { scopeType: "User" }
    );
  });
});

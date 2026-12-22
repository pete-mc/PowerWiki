// The sandbox keeps per-person documents (Recent, Favourites) in localStorage:
// there is one person, one browser, and nothing to sign in to. A reload keeps
// them, which is what the end-to-end suite checks a favourite against.

import type { UserDataStore } from "../host/WikiHost";

const PREFIX = "powerwiki-sandbox:user-data:";

export const sandboxUserData: UserDataStore = {
  read(key) {
    const stored = window.localStorage.getItem(PREFIX + key);
    if (stored === null) {
      return Promise.resolve(undefined);
    }
    try {
      return Promise.resolve(JSON.parse(stored) as unknown);
    } catch {
      return Promise.resolve(undefined);
    }
  },
  write(key, value) {
    window.localStorage.setItem(PREFIX + key, JSON.stringify(value));
    return Promise.resolve();
  }
};

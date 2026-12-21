// Where a connection's token comes from. Nothing here ever writes a token to a
// file or prints one: PATs go to the OS keychain (Windows Credential Manager,
// macOS Keychain, libsecret), headless machines use an environment variable,
// and `azcli` asks the Azure CLI for a short-lived Entra token each time.

import { execFile } from "node:child_process";
import { promisify } from "node:util";

import type { Connection } from "./connections";

const execFileAsync = promisify(execFile);

export const KEYCHAIN_SERVICE = "powerwiki-mcp";

/** Azure DevOps' Entra resource id, the audience `az` must mint the token for. */
export const AZURE_DEVOPS_RESOURCE = "499b84ac-1321-427f-aa17-267ca6975798";

export interface SecretStore {
  get(account: string): Promise<string | undefined>;
  set(account: string, secret: string): Promise<void>;
  delete(account: string): Promise<boolean>;
}

export class KeychainUnavailableError extends Error {}

/** The OS keychain, loaded lazily so a machine without it still runs `env` connections. */
export function keychainStore(): SecretStore {
  async function entry(account: string) {
    let keyring: typeof import("@napi-rs/keyring");
    try {
      keyring = await import("@napi-rs/keyring");
    } catch (error) {
      throw new KeychainUnavailableError(
        `The OS keychain is not available here (${(error as Error).message}). ` +
          "Use an environment variable instead: see `powerwiki-mcp auth add --help`."
      );
    }
    return new keyring.AsyncEntry(KEYCHAIN_SERVICE, account);
  }
  return {
    async get(account) {
      return (await (await entry(account)).getPassword()) ?? undefined;
    },
    async set(account, secret) {
      await (await entry(account)).setPassword(secret);
    },
    async delete(account) {
      return (await entry(account)).deleteCredential();
    }
  };
}

/** `POWERWIKI_PAT_<ALIAS>`, with anything but letters and digits turned into `_`. */
export function patEnvironmentVariable(alias: string): string {
  return `POWERWIKI_PAT_${alias.toUpperCase().replace(/[^A-Z0-9]+/g, "_")}`;
}

export class AuthError extends Error {
  public constructor(
    public readonly alias: string,
    message: string
  ) {
    super(message);
  }
}

export type AzCliRunner = () => Promise<string>;

export const runAzCli: AzCliRunner = async () => {
  const { stdout } = await execFileAsync(
    "az",
    ["account", "get-access-token", "--resource", AZURE_DEVOPS_RESOURCE, "--query", "accessToken", "-o", "tsv"],
    // `az` is a .cmd on Windows, which execFile only runs through a shell.
    { shell: process.platform === "win32", timeout: 60_000, windowsHide: true }
  );
  return stdout.trim();
};

export interface AuthDependencies {
  readonly store: SecretStore;
  readonly env: NodeJS.ProcessEnv;
  readonly azCli: AzCliRunner;
}

/** The Authorization header for a connection, or an AuthError that says how to fix it. */
export async function authorizationHeader(connection: Connection, deps: AuthDependencies): Promise<string> {
  const fix = `Run \`powerwiki-mcp auth add ${connection.url} --alias ${connection.alias}\`.`;
  switch (connection.auth) {
    case "none":
      throw new AuthError(connection.alias, `Connection "${connection.alias}" has no credentials.`);
    case "azcli": {
      let token: string;
      try {
        token = await deps.azCli();
      } catch (error) {
        throw new AuthError(
          connection.alias,
          `The Azure CLI could not get a token for "${connection.alias}" (${(error as Error).message.split("\n")[0]}). ` +
            "Run `az login` and try again."
        );
      }
      if (!token) {
        throw new AuthError(connection.alias, `The Azure CLI returned no token for "${connection.alias}". Run \`az login\`.`);
      }
      return `Bearer ${token}`;
    }
    case "env":
    case "pat": {
      const variable = patEnvironmentVariable(connection.alias);
      let pat = deps.env[variable]?.trim();
      if (!pat && connection.auth === "pat") {
        pat = (await deps.store.get(connection.alias))?.trim();
      }
      if (!pat) {
        throw new AuthError(
          connection.alias,
          connection.auth === "env"
            ? `No PAT for "${connection.alias}": set the ${variable} environment variable.`
            : `No PAT is stored for "${connection.alias}". ${fix}`
        );
      }
      return `Basic ${Buffer.from(`:${pat}`).toString("base64")}`;
    }
  }
}

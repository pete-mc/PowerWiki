// How a wiki page path is written into, and read back out of, a route hash.
//
// Both hosts route by hash: the hub through Azure DevOps' navigation service,
// VS Code through its own stand-in. They share these two functions so a page
// name survives the round trip the same way in each.

/**
 * The route hash for a wiki page path: each segment escaped, `/` kept.
 *
 * `encodeURI` used to do this, and it leaves `+`, `&`, `#` and `?` alone. A raw
 * `+` is the one that hurt: Azure DevOps stores a hash it is given with `+`
 * read as a space, so "C++ tips" came back as "C   tips" and the page was not
 * found. `&` would also be mistaken for the `&anchor=` marker, and `#` would
 * end the route early. Escaping each segment as a URI component covers them
 * all; slashes stay readable.
 */
export function encodeRoutePath(pagePath: string): string {
  const path = pagePath.startsWith("/") ? pagePath : `/${pagePath}`;
  return path.split("/").map(encodeURIComponent).join("/");
}

/**
 * A page path read from a route hash, decoded once - except for `%2D`.
 *
 * Azure DevOps stores a page whose title contains a hyphen with that hyphen
 * escaped as `%2D` in its file name ("List - Firewall rules" is
 * `List-%2D-Firewall-rules`), so a hash written by hand from the file name can
 * carry it. Decoded here, it would be indistinguishable from the hyphens that
 * stand for spaces by the time `pagePathCandidates` reads the path as a file
 * name. Left as `%2D`, that function decodes it correctly. Encoding never
 * produces `%2D` (a hyphen is not escaped), so no route PowerWiki writes is
 * affected.
 */
export function decodeRoutePath(value: string): string {
  return value
    .split(/(%2D)/i)
    .map((part) => (/^%2D$/i.test(part) ? part : safeDecode(part)))
    .join("");
}

function safeDecode(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

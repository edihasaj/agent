// Auth readiness is checked without printing the credential or inheriting GUI shell state.
import { lstatSync, readFileSync } from "node:fs";
import { join } from "node:path";

export function tokenFileIssue(path, home) {
  const file = join(home, path.slice(2));
  try {
    const stat = lstatSync(file);
    if (!stat.isFile()) return "not a regular file";
    if (process.platform !== "win32" && ((stat.mode & 0o077) !== 0 || stat.uid !== process.getuid())) {
      return "must be owned by the current user with no group/world permissions";
    }
    // RFC 6750 b64token grammar; also makes the shell JSON header helper safe.
    if (!/^[A-Za-z0-9._~+/-]+=*$/.test(readFileSync(file, "utf8").trim())) return "empty or invalid bearer token";
    return null;
  } catch (error) {
    return error.code === "ENOENT" ? "not provisioned" : "cannot read token file";
  }
}

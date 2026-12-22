import { BlockList, isIP } from "node:net";

/**
 * What an outgoing HTTP node may reach. The point is to stop a workflow from being used to call the server's own network (the database, the
 * cloud metadata address, other services on a private address), so only public internet addresses are allowed. The check runs twice: on the
 * address written in the URL, and again on every address the name resolves to at the moment of connecting (so a name that later points at a
 * private address, or changes between the check and the connection, is still refused).
 */
// Two lists, not one: Node matches an IPv4 address against IPv4-mapped IPv6 ranges, so blocking ::ffff:0:0/96 in the same list would block every IPv4 address.
const blocked4 = new BlockList(), blocked6 = new BlockList();
for (const [net, bits] of [
  ["0.0.0.0", 8], ["10.0.0.0", 8], ["100.64.0.0", 10], ["127.0.0.0", 8], ["169.254.0.0", 16], ["172.16.0.0", 12], ["192.0.0.0", 24], ["192.0.2.0", 24],
  ["192.88.99.0", 24], ["192.168.0.0", 16], ["198.18.0.0", 15], ["198.51.100.0", 24], ["203.0.113.0", 24], ["224.0.0.0", 4], ["240.0.0.0", 4],
] as const) blocked4.addSubnet(net, bits, "ipv4");
for (const [net, bits] of [
  ["::", 128], ["::1", 128], ["::ffff:0:0", 96], ["64:ff9b::", 96], ["64:ff9b:1::", 48], ["100::", 64], ["2001::", 23], ["2001:db8::", 32], ["2002::", 16],
  ["fc00::", 7], ["fe80::", 10], ["ff00::", 8],
] as const) blocked6.addSubnet(net, bits, "ipv6");

/** True when the address is on the public internet. Anything that is not an IP address at all is not public. */
export function isPublicAddress(address: string): boolean {
  const bare = address.replace(/^\[|\]$/g, "").split("%")[0]!;
  const family = isIP(bare);
  if (!family) return false;
  return family === 4 ? !blocked4.check(bare, "ipv4") : !blocked6.check(bare, "ipv6");
}

export interface UrlRules {
  /** Hostnames that may be called: exact (`api.example.com`) or a whole domain (`*.example.com`). null: any public host. [] : none. */
  allowHosts: readonly string[] | null;
  /** Tests only: allow http and private addresses, so a local server can stand in for the internet. */
  allowPrivate?: boolean;
}

export class UrlRefused extends Error { constructor(message: string) { super(message); this.name = "UrlRefused"; } }

const hostAllowed = (host: string, list: readonly string[]) => list.some((p) => { const x = p.toLowerCase(); return x.startsWith("*.") ? host.endsWith(x.slice(1)) && host.length > x.length - 1 : host === x; });

/** Parses and checks a URL a workflow wants to call. Throws UrlRefused with a plain reason. */
export function checkUrl(raw: string, rules: UrlRules): URL {
  let u: URL;
  try { u = new URL(raw); } catch { throw new UrlRefused("That is not a web address"); }
  if (u.protocol !== "https:" && !(rules.allowPrivate && u.protocol === "http:")) throw new UrlRefused("Only https addresses can be called");
  if (u.username || u.password) throw new UrlRefused("An address with a user name or password in it is not allowed");
  const host = u.hostname.replace(/^\[|\]$/g, "").replace(/\.$/, "").toLowerCase();    // "localhost." is localhost
  if (!host) throw new UrlRefused("The address has no host");
  if (rules.allowHosts !== null && !hostAllowed(host, rules.allowHosts)) {
    throw new UrlRefused(rules.allowHosts.length ? `${host} is not on the list of hosts workflows may call` : "Calling outside web addresses is switched off until the hosts are listed (FLOW_HTTP_ALLOW_HOSTS)");
  }
  if (!rules.allowPrivate) {
    if (host === "localhost" || host.endsWith(".localhost") || host.endsWith(".local") || host.endsWith(".internal")) throw new UrlRefused("That address is on a private network");
    if (isIP(host) && !isPublicAddress(host)) throw new UrlRefused("That address is on a private network");
  }
  return u;
}

/** Reads FLOW_HTTP_ALLOW_HOSTS. Unset: development may call any public host, production calls none until hosts are listed. */
export function allowHostsFromEnv(env: Record<string, string | undefined>): readonly string[] | null {
  const raw = env.FLOW_HTTP_ALLOW_HOSTS;
  if (raw !== undefined && raw.trim() !== "") return raw.split(",").map((s) => s.trim().toLowerCase()).filter(Boolean);
  return env.NODE_ENV === "production" ? [] : null;
}

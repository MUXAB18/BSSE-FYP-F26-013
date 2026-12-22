import { describe, expect, it } from "vitest";
import { allowHostsFromEnv, checkUrl, isPublicAddress, UrlRefused, type UrlRules } from "./net-guard";

describe("which addresses count as public", () => {
  it("accepts ordinary internet addresses", () => {
    for (const a of ["8.8.8.8", "1.1.1.1", "93.184.216.34", "2606:4700:4700::1111", "2a00:1450:4001:81b::200e"]) expect(isPublicAddress(a), a).toBe(true);
  });
  it("refuses loopback, private, link-local, metadata and reserved ranges", () => {
    for (const a of ["127.0.0.1", "127.255.255.254", "10.0.0.5", "172.16.0.1", "172.31.255.255", "192.168.1.1", "169.254.169.254", "100.64.0.1", "0.0.0.0", "224.0.0.1", "255.255.255.255", "198.18.0.1", "192.0.2.10"]) expect(isPublicAddress(a), a).toBe(false);
    for (const a of ["::1", "::", "fe80::1", "fc00::1", "fd12:3456::1", "ff02::1", "2001:db8::1"]) expect(isPublicAddress(a), a).toBe(false);
  });
  it("refuses an IPv4 address hidden inside an IPv6 one", () => {
    for (const a of ["::ffff:127.0.0.1", "::ffff:7f00:1", "::ffff:10.0.0.1", "64:ff9b::7f00:1", "2002:7f00:1::1"]) expect(isPublicAddress(a), a).toBe(false);
  });
  it("refuses anything that is not an address, and ignores brackets and zones", () => {
    expect(isPublicAddress("example.com")).toBe(false);
    expect(isPublicAddress("999.1.1.1")).toBe(false);
    expect(isPublicAddress("[2606:4700:4700::1111]")).toBe(true);
    expect(isPublicAddress("[::1]")).toBe(false);
  });
  it("does not mistake the edges of a private range for public ones", () => {
    expect(isPublicAddress("172.15.255.255")).toBe(true);
    expect(isPublicAddress("172.32.0.1")).toBe(true);
    expect(isPublicAddress("100.63.255.255")).toBe(true);
    expect(isPublicAddress("100.128.0.1")).toBe(true);
  });
});

describe("which web addresses a workflow may call", () => {
  const any: UrlRules = { allowHosts: null };
  const why = (u: string, rules: UrlRules = any) => { try { checkUrl(u, rules); return null; } catch (e) { if (e instanceof UrlRefused) return e.message; throw e; } };
  it("allows a public https address", () => { expect(why("https://api.example.com/v1/orders?x=1")).toBeNull(); });
  it("refuses http, other schemes, junk, and a name or password in the address", () => {
    expect(why("http://api.example.com")).toMatch(/https/);
    expect(why("ftp://example.com")).toMatch(/https/);
    expect(why("file:///etc/passwd")).toMatch(/https/);
    expect(why("not a url")).toMatch(/not a web address/);
    expect(why("https://user:pw@example.com")).toMatch(/user name or password/);
  });
  it("refuses private hosts written as names or numbers", () => {
    for (const u of ["https://localhost/x", "https://app.localhost/x", "https://printer.local/x", "https://db.internal/x", "https://127.0.0.1/x", "https://[::1]/x", "https://169.254.169.254/latest/meta-data", "https://10.1.2.3:8443/x", "https://[::ffff:127.0.0.1]/x", "https://localhost./x", "https://2130706433/x", "https://0x7f.1/x"]) expect(why(u), u).toMatch(/private network/);
  });
  it("lets tests allow a local server, and nothing else", () => {
    expect(why("http://127.0.0.1:8080/x", { allowHosts: null, allowPrivate: true })).toBeNull();
    expect(why("ftp://127.0.0.1/x", { allowHosts: null, allowPrivate: true })).toMatch(/https/);
  });
  it("keeps to the list of hosts when there is one, exact or by domain", () => {
    const rules = { allowHosts: ["api.example.com", "*.partner.test"] };
    expect(why("https://api.example.com/x", rules)).toBeNull();
    expect(why("https://eu.partner.test/x", rules)).toBeNull();
    expect(why("https://partner.test/x", rules)).toMatch(/not on the list/);
    expect(why("https://evilpartner.test/x", rules)).toMatch(/not on the list/);
    expect(why("https://api.example.com.evil.test/x", rules)).toMatch(/not on the list/);
    expect(why("https://other.example.com/x", rules)).toMatch(/not on the list/);
  });
  it("calls nobody when the list is empty", () => { expect(why("https://api.example.com/x", { allowHosts: [] })).toMatch(/switched off/); });
});

describe("the host list from the environment", () => {
  it("is open in development, closed in production, and follows FLOW_HTTP_ALLOW_HOSTS when set", () => {
    expect(allowHostsFromEnv({})).toBeNull();
    expect(allowHostsFromEnv({ NODE_ENV: "production" })).toEqual([]);
    expect(allowHostsFromEnv({ NODE_ENV: "production", FLOW_HTTP_ALLOW_HOSTS: " API.example.com , *.b.test " })).toEqual(["api.example.com", "*.b.test"]);
    expect(allowHostsFromEnv({ FLOW_HTTP_ALLOW_HOSTS: "a.test" })).toEqual(["a.test"]);
    expect(allowHostsFromEnv({ FLOW_HTTP_ALLOW_HOSTS: "  " })).toBeNull();
  });
});

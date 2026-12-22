/** Reads a finished RFC 822 message the way a mail client would, so tests can say what a customer would actually see. */
export interface Part { type: string; headers: Record<string, string>; body: string; filename?: string }

export function decodeWord(v: string): string {
  return v.replace(/=\?UTF-8\?([BQ])\?([^?]*)\?=\s*/gi, (_m, enc: string, data: string) =>
    enc.toUpperCase() === "B" ? Buffer.from(data, "base64").toString("utf8") : Buffer.from(data.replace(/_/g, " ").replace(/=([0-9A-F]{2})/gi, (_x, h: string) => String.fromCharCode(parseInt(h, 16))), "latin1").toString("utf8"));
}
const decodeBody = (cte: string, body: string) => {
  const e = cte.toLowerCase();
  if (e === "base64") return Buffer.from(body.replace(/\s+/g, ""), "base64").toString("utf8");
  if (e === "quoted-printable") return Buffer.from(body.replace(/=\r?\n/g, "").replace(/=([0-9A-F]{2})/gi, (_m, h: string) => String.fromCharCode(parseInt(h, 16))), "latin1").toString("utf8");
  return body;
};
function headersOf(block: string) {
  const out: Record<string, string> = {};
  for (const line of block.replace(/\r\n[ \t]+/g, " ").split("\r\n")) { const i = line.indexOf(":"); if (i > 0) out[line.slice(0, i).toLowerCase()] = line.slice(i + 1).trim(); }
  return out;
}
export function parse(raw: string): { headers: Record<string, string>; parts: Part[] } {
  const [head, ...rest] = raw.split("\r\n\r\n");
  const headers = headersOf(head!);
  const collect = (h: Record<string, string>, body: string): Part[] => {
    const ct = h["content-type"] ?? "text/plain";
    const b = /boundary="?([^";]+)"?/i.exec(ct);
    if (/^multipart\//i.test(ct) && b) {
      return body.split(`--${b[1]}`).slice(1).filter((x) => !x.startsWith("--")).flatMap((seg) => {
        const t = seg.replace(/^\r\n/, ""); const i = t.indexOf("\r\n\r\n");
        return collect(headersOf(t.slice(0, i)), t.slice(i + 4).replace(/\r\n$/, ""));
      });
    }
    const fn = /filename="?([^";]+)"?/i.exec(h["content-disposition"] ?? "");
    return [{ type: ct.split(";")[0]!.trim().toLowerCase(), headers: h, body: decodeBody(h["content-transfer-encoding"] ?? "7bit", body), ...(fn ? { filename: fn[1] } : {}) }];
  };
  return { headers, parts: collect(headers, rest.join("\r\n\r\n")) };
}

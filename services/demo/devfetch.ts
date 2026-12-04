// SPDX-License-Identifier: MIT
/**
 * Local rehearsal only: lets `https://api.weather.xyz/...` reach a seller on 127.0.0.1 without touching
 * DNS or /etc/hosts. `DEMO_HOSTS="api.weather.xyz=4101,cheap-weather.xyz=4102"` maps each host to a local
 * port; anything not in the map goes to the real network.
 *
 * The buyer still sees the URL it asked for, and `response.url` is the logical URL that answered, after
 * any redirects, exactly as a real fetch would report it. So the Payee check runs on real host names,
 * including the redirect check.
 */
export function parseHosts(spec = process.env.DEMO_HOSTS ?? ""): Map<string, number> {
  const map = new Map<string, number>();
  for (const pair of spec.split(",").map((s) => s.trim()).filter(Boolean)) {
    const [host, port] = pair.split("=");
    if (!host || !/^\d+$/.test(port ?? "")) throw new Error(`DEMO_HOSTS: bad entry ${pair}`);
    map.set(host.toLowerCase(), Number(port));
  }
  return map;
}

export function devFetch(hosts = parseHosts()): typeof fetch {
  if (hosts.size === 0) return fetch;

  const target = (url: string) => {
    const u = new URL(url);
    const port = hosts.get(u.hostname.toLowerCase());
    return port ? `http://127.0.0.1:${port}${u.pathname}${u.search}` : url;
  };

  return async (input, init) => {
    const request = new Request(input, init);
    const body = request.body ? await request.arrayBuffer() : undefined;
    const follow = request.redirect === "follow";
    let url = request.url;
    let method = request.method;
    for (let hop = 0; ; hop++) {
      const headers = new Headers(request.headers);
      headers.set("x-forwarded-host", new URL(url).host);
      const res = await fetch(target(url), {
        method,
        headers,
        body: method === "GET" || method === "HEAD" ? undefined : body,
        redirect: "manual",
        signal: request.signal,
      });
      const location = res.status >= 300 && res.status < 400 ? res.headers.get("location") : null;
      if (!follow || !location) return withUrl(res, url, hop > 0);
      if (hop >= 20) throw new TypeError("fetch failed: too many redirects");
      if (res.status === 303 || ((res.status === 301 || res.status === 302) && method === "POST")) method = "GET";
      url = new URL(location, url).toString();
    }
  };
}

function withUrl(res: Response, url: string, redirected: boolean): Response {
  Object.defineProperty(res, "url", { value: url });
  Object.defineProperty(res, "redirected", { value: redirected });
  return res;
}

// SPDX-License-Identifier: MIT
import express from "express";
import { timingSafeEqual } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { appendFile, mkdir, writeFile } from "node:fs/promises";
import { join, normalize, sep } from "node:path";
import { keccak256, toBytes } from "viem";
import { VERDICT_DIR } from "./verdicts.ts";

/**
 * EVT-1 (off-chain half). Serves what the demo buyers recorded, for the live page:
 *   GET /events                 the verdict events, newest first (typed JSON, never formatted strings)
 *   GET /verdicts/<id>.json     a verdict; anyone can recompute its id
 *   GET /evidence/<file>        what the check saw
 *   POST /ingest                buyers elsewhere upload evidence and verdicts (Bearer INGEST_TOKEN; off when unset)
 * On-chain events (claims, defences, withdrawals) the live page reads from the chain itself.
 *
 *   PORT (4030) · INGEST_TOKEN · HOST (127.0.0.1; 0.0.0.0 when hosted) · VERDICT_DIR · ALLOW_ORIGIN (default *)
 */
const app = express();
app.use((_req, res, next) => {
  res.setHeader("Access-Control-Allow-Origin", process.env.ALLOW_ORIGIN ?? "*");
  next();
});

app.get("/events", (_req, res) => {
  const file = join(VERDICT_DIR, "events.jsonl");
  const lines = existsSync(file) ? readFileSync(file, "utf8").split("\n").filter(Boolean) : [];
  const events = lines.flatMap((l) => {
    try {
      return [JSON.parse(l)];
    } catch {
      return [];
    }
  });
  res.json(events.reverse().slice(0, 500));
});

const serve = (folder: "verdicts" | "evidence") => (req: express.Request, res: express.Response) => {
  const name = String(req.params.file ?? "");
  if (!/^[\w.-]+\.json$/.test(name)) return res.status(400).end();
  const base = join(VERDICT_DIR, folder) + sep;
  const full = normalize(join(base, name));
  if (!full.startsWith(base) || !existsSync(full)) return res.status(404).end();
  res.type("application/json").send(readFileSync(full));
};
app.get("/verdicts/:file", serve("verdicts"));
app.get("/evidence/:file", serve("evidence"));

const INGEST_TOKEN = process.env.INGEST_TOKEN;
const authorized = (header: string | undefined) => {
  if (!INGEST_TOKEN || !header?.startsWith("Bearer ")) return false;
  const got = Buffer.from(header.slice(7));
  const want = Buffer.from(INGEST_TOKEN);
  return got.length === want.length && timingSafeEqual(got, want);
};
const isObject = (x: unknown): x is Record<string, unknown> => !!x && typeof x === "object" && !Array.isArray(x);

app.post("/ingest", express.json({ limit: "1mb" }), async (req, res) => {
  if (!INGEST_TOKEN) return res.status(404).end();
  if (!authorized(req.get("authorization"))) return res.status(401).json({ error: "unauthorized" });
  const body: unknown = req.body;
  if (!isObject(body)) return res.status(400).json({ error: "expected a JSON object" });

  if (body.kind === "evidence") {
    const { path, content } = body;
    if (typeof path !== "string" || typeof content !== "string") return res.status(400).json({ error: "path and content" });
    // Content-addressed: evidence/<first 4 bytes of keccak256(content)>-<name>.json
    const m = /^evidence\/([0-9a-f]{8})-[\w.-]+\.json$/.exec(path);
    if (!m || keccak256(toBytes(content)).slice(2, 10) !== m[1]) return res.status(400).json({ error: "path does not match content" });
    await mkdir(join(VERDICT_DIR, "evidence"), { recursive: true });
    await writeFile(join(VERDICT_DIR, path), content);
    return res.status(204).end();
  }

  if (body.kind === "verdict") {
    const { verdict, event } = body;
    if (!isObject(verdict) || !isObject(event)) return res.status(400).json({ error: "verdict and event" });
    const id = verdict.id;
    if (typeof id !== "string" || !/^0x[0-9a-f]{64}$/i.test(id) || event.id !== id || event.type !== "verdict")
      return res.status(400).json({ error: "verdict id and event id must match" });
    await mkdir(join(VERDICT_DIR, "verdicts"), { recursive: true });
    await writeFile(join(VERDICT_DIR, "verdicts", `${id}.json`), JSON.stringify(verdict, null, 2) + "\n");
    await appendFile(join(VERDICT_DIR, "events.jsonl"), JSON.stringify(event) + "\n");
    return res.status(204).end();
  }

  res.status(400).json({ error: "kind must be evidence or verdict" });
});

const port = Number(process.env.PORT ?? 4030);
const host = process.env.HOST ?? "127.0.0.1";
app.listen(port, host, () => console.log(`[events] http://${host}:${port} · ${VERDICT_DIR}`));

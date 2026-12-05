// SPDX-License-Identifier: MIT
import express from "express";
import { existsSync, readFileSync } from "node:fs";
import { join, normalize, sep } from "node:path";
import { VERDICT_DIR } from "./verdicts.ts";

/**
 * EVT-1 (off-chain half). Serves what the demo buyers recorded, for the live page:
 *   GET /events                 the verdict events, newest first (typed JSON, never formatted strings)
 *   GET /verdicts/<id>.json     a verdict; anyone can recompute its id
 *   GET /evidence/<file>        what the check saw
 * On-chain events (claims, defences, withdrawals) the live page reads from the chain itself.
 *
 *   PORT (4030) · HOST (127.0.0.1; 0.0.0.0 when hosted) · VERDICT_DIR · ALLOW_ORIGIN (default *)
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

const port = Number(process.env.PORT ?? 4030);
const host = process.env.HOST ?? "127.0.0.1";
app.listen(port, host, () => console.log(`[events] http://${host}:${port} · ${VERDICT_DIR}`));

#!/usr/bin/env node
// Stands in for a diff tool: records its arguments and what the two sides hold (a file's text, or a folder's files)
// as one JSON line in $FAKE_DIFF_LOG.
import fs from "node:fs";
import path from "node:path";
const [left, right, leftLabel, rightLabel] = process.argv.slice(2);
const describe = (p) => {
  if (!fs.existsSync(p)) return null;
  if (fs.statSync(p).isFile()) return fs.readFileSync(p, "utf8");
  const out = {};
  const walk = (dir, rel) => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      if (e.name === ".git") continue;
      const r = rel ? `${rel}/${e.name}` : e.name;
      if (e.isDirectory()) walk(path.join(dir, e.name), r);
      else out[r] = fs.readFileSync(path.join(dir, e.name), "utf8");
    }
  };
  walk(p, "");
  return out;
};
fs.appendFileSync(process.env.FAKE_DIFF_LOG, `${JSON.stringify({ left, right, leftLabel, rightLabel, leftHas: describe(left), rightHas: describe(right) })}\n`);

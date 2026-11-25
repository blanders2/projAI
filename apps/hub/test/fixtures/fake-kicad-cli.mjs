#!/usr/bin/env node
// Stands in for KiCad's kicad-cli: `sch export svg --output DIR FILE` writes one SVG per sheet,
// `sch export netlist --format kicadxml --output FILE SCH` writes a small netlist.
import fs from "node:fs";
import path from "node:path";
const args = process.argv.slice(2);
const out = args[args.indexOf("--output") + 1];
const input = args.at(-1);
if (!fs.existsSync(input)) {
  console.error(`Failed to load schematic ${input}`);
  process.exit(1);
}
if (args[0] === "sch" && args[2] === "svg") {
  fs.mkdirSync(out, { recursive: true });
  const stem = path.basename(input, ".kicad_sch");
  for (const sheet of [stem, `${stem}-regulator`]) {
    fs.writeFileSync(path.join(out, `${sheet}.svg`), `<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"><text>${sheet}</text></svg>`);
  }
} else if (args[0] === "sch" && args[2] === "netlist") {
  fs.writeFileSync(out, `<export><design><source>${input}</source></design><components><comp ref="U1"><value>LM1117</value></comp></components></export>`);
} else {
  console.error("unsupported");
  process.exit(2);
}

// Builds prototypes/fight-replay.html from the template + real claims exported from the matchup disk.
import { readFileSync, writeFileSync } from "node:fs";
const tpl = readFileSync("prototypes/fight-replay.template.html", "utf8");
const data = JSON.stringify(JSON.parse(readFileSync("prototypes/fight-data.json", "utf8"))).replace(/</g, "\\u003c");
writeFileSync("prototypes/fight-replay.html", tpl.replace("__DATA__", () => data));
console.log("wrote prototypes/fight-replay.html");

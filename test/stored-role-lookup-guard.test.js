import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

// #1222: i prod lagres bare deltakerrollen i databasen. Fagansvarlig, administrator og de andre rollene står bare i innloggingstokenet
// (doc/AZURE_ENVIRONMENTS.md, «Role model»). Et oppslag på lagrede roller finner derfor ingen av dem i prod, mens testdata og stage har dem.
// To varsler til administratorene gikk trolig til ingen av den grunn, og et filter i #1216 ville stoppet flere e-poster.
//
// Vakta finner hver fil som slår opp lagrede roller. En ny fil må enten la være, eller stå her med grunnen til at den virker i prod.
const TILLATT = {
  "src/modules/platformConfig/operationsRecipients.ts": "bare når ingen adresser er satt; siden sier fra når ingen finnes",
  "src/modules/course/learnerVisibility.ts": "bare deltakerrollen, som lagres",
  "src/repositories/userRepository.ts": "bare deltakerrollen, og gruppesynken som lagrer den",
  "src/routes/me.ts": "utskrift av egne data",
};
const OPPSLAG = /roleAssignment\s*\.\s*(find|count|groupBy|aggregate)|roleAssignments\s*:\s*\{|"RoleAssignment"/;

function filer(mappe) {
  return fs.readdirSync(mappe, { withFileTypes: true }).flatMap((e) => {
    const sti = path.posix.join(mappe, e.name);
    return e.isDirectory() ? filer(sti) : sti.endsWith(".ts") ? [sti] : [];
  });
}

describe("#1222 — oppslag på lagrede roller", () => {
  it("skjer bare der det er begrunnet at det virker i prod", () => {
    const funnet = filer("src").filter((fil) => OPPSLAG.test(fs.readFileSync(fil, "utf8")));
    expect(funnet.sort()).toEqual(Object.keys(TILLATT).sort());
  });
});

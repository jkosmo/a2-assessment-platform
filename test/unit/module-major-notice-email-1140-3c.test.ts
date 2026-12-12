import { afterEach, describe, expect, it, vi } from "vitest";

// ACS-klienten byttes ut: `acsFailure` er feilen neste sending kaster.
let acsFailure: Error | null = null;
vi.mock("@azure/communication-email", () => ({
  EmailClient: class {
    beginSend() {
      if (acsFailure) return Promise.reject(acsFailure);
      return Promise.resolve({ pollUntilDone: () => Promise.resolve({ status: "Succeeded" }) });
    }
  },
}));

import { buildModuleMajorNoticeEmail, sendViaAcs } from "../../src/modules/certification/participantNotificationService.js";
import { EMAIL_ILLUSTRATIONS } from "../../src/modules/certification/illustratedEmail.js";
import { env } from "../../src/config/env.js";

// #1140 etappe 3c (2.210.0): e-posten til kursets eiere om en ny hovedversjon av en modul. Den sier hva mottakeren skal gjøre
// (åpne kurset, «Ta i bruk»), på mottakerens språk, og lenken går til kurset i kursbyggeren når lenker er slått på
// (PUBLIC_APP_BASE_URL, som de andre e-postene).

const LOCALES = ["nb", "nn", "en-GB"] as const;
const original = env.PUBLIC_APP_BASE_URL;
afterEach(() => {
  (env as { PUBLIC_APP_BASE_URL?: string }).PUBLIC_APP_BASE_URL = original;
});

const SLOKKEUTSTYR = { moduleId: "m1", title: "Slokkeutstyr", versionMajor: 3, shownMajor: 2 };
const ROMNING = { moduleId: "m2", title: "Rømning", versionMajor: 2, shownMajor: 1 };

function email(locale: (typeof LOCALES)[number], modules = [SLOKKEUTSTYR]) {
  return buildModuleMajorNoticeEmail({
    noticeId: "n1",
    courseId: "kurs-42",
    recipientEmail: "eier@example.test",
    recipientName: "Eier",
    courseTitle: "Brannvern",
    modules,
    locale,
  });
}

describe("#1140 3c: e-posten om ny hovedversjon av en modul", () => {
  it("bokmål: emnet nevner modulen og kurset; teksten sier hvilken versjon kurset bruker, og hva eieren skal gjøre", () => {
    const e = email("nb");
    expect(e.subject).toBe("Ny hovedversjon av «Slokkeutstyr» i kurset «Brannvern»");
    expect(e.plainText).toContain("Modulen «Slokkeutstyr» har fått hovedversjon 3. Kurset ditt «Brannvern» bruker fortsatt versjon 2");
    expect(e.plainText).toContain("åpne kurset, trykk «Ta i bruk» på modulens rad, og publiser kurset");
    expect(e.plainText).toContain("Vil du beholde den gamle versjonen, trenger du ikke gjøre noe.");
    expect(e.plainText).toContain("Du får denne e-posten fordi du eier kurset.");
  });

  it("nynorsk og engelsk er egne tekster, ikke bokmål", () => {
    const nn = email("nn");
    expect(nn.subject).toBe("Ny hovudversjon av «Slokkeutstyr» i kurset «Brannvern»");
    expect(nn.plainText).toContain("brukar framleis versjon 2");
    expect(nn.plainText).not.toContain("bruker fortsatt");
    const en = email("en-GB");
    expect(en.subject).toBe("New major version of «Slokkeutstyr» in the course «Brannvern»");
    expect(en.plainText).toContain("press «Use it» on the module's row");
    expect(en.html).toContain('<html lang="en-GB">');
  });

  it.each(LOCALES)("%s: ingen rå plassholdere", (locale) => {
    const e = email(locale);
    expect(`${e.subject}\n${e.plainText}`).not.toMatch(/\{(course|module|major|shown)\}/);
  });

  it("lenken går til kurset i kursbyggeren når lenker er slått på. KONTROLL: uten innstillingen ingen lenke", () => {
    (env as { PUBLIC_APP_BASE_URL?: string }).PUBLIC_APP_BASE_URL = "https://laering.example.test";
    const withLink = email("nb");
    expect(withLink.html).toContain('href="https://laering.example.test/admin-content/courses/kurs-42"');
    expect(withLink.plainText).toContain("https://laering.example.test/admin-content/courses/kurs-42");

    (env as { PUBLIC_APP_BASE_URL?: string }).PUBLIC_APP_BASE_URL = undefined;
    const without = email("nb");
    expect(without.html).not.toMatch(/href=|https?:/);
    expect(without.plainText).not.toMatch(/https?:/);
  });

  it("bildet er kurs-ny-versjon, med alt-tekst på mottakerens språk", () => {
    const e = email("nn");
    const { contentId, alt } = EMAIL_ILLUSTRATIONS.courseNewVersion;
    expect(e.html).toContain(`src="cid:${contentId}"`);
    expect(e.html).toContain(`alt="${alt.nn}"`);
  });

  it("nynorsk: «versjon» er hankjønn, «han», i hele teksten", () => {
    const nn = email("nn");
    expect(nn.plainText).toContain("deltakarane får han til du tek den nye i bruk");
    expect(nn.plainText).toContain("Slik tek du han i bruk");
    expect(nn.plainText).not.toMatch(/får den til|tek du den i bruk/);
  });
});

// QA-porten 2.210.0: én e-post per kurs og eier. Flere moduler i samme kurs gir én e-post med lista, i flertall.
describe("#1140 3c: én e-post for flere moduler i samme kurs", () => {
  it("bokmål: emnet teller modulene, og hver modul står på sin linje med versjonene. KONTROLL: én modul gir entall", () => {
    const many = email("nb", [SLOKKEUTSTYR, ROMNING]);
    expect(many.subject).toBe("Nye hovedversjoner av 2 moduler i kurset «Brannvern»");
    expect(many.plainText).toContain("«Slokkeutstyr»: versjon 3 (kurset bruker 2)\n«Rømning»: versjon 2 (kurset bruker 1)");
    expect(many.plainText).toContain("Slik tar du dem i bruk");
    expect(many.plainText).not.toContain("Slik tar du den i bruk");
    expect(many.html).toContain("«Slokkeutstyr»: versjon 3 (kurset bruker 2)<br>«Rømning»: versjon 2 (kurset bruker 1)");

    const one = email("nb");
    expect(one.subject).toBe("Ny hovedversjon av «Slokkeutstyr» i kurset «Brannvern»");
    expect(one.plainText).not.toContain("Rømning");
  });

  it("nynorsk og engelsk har egne flertallstekster", () => {
    const nn = email("nn", [SLOKKEUTSTYR, ROMNING]);
    expect(nn.subject).toBe("Nye hovudversjonar av 2 modular i kurset «Brannvern»");
    expect(nn.plainText).toContain("«Rømning»: versjon 2 (kurset brukar 1)");
    expect(nn.plainText).toContain("Slik tek du dei i bruk");
    const en = email("en-GB", [SLOKKEUTSTYR, ROMNING]);
    expect(en.subject).toBe("New major versions of 2 modules in the course «Brannvern»");
    expect(en.plainText).toContain("«Slokkeutstyr»: version 3 (the course uses 2)");
    expect(en.plainText).toContain("To take them into use");
  });

  it.each(LOCALES)("%s, flere moduler: ingen rå plassholdere", (locale) => {
    const e = email(locale, [SLOKKEUTSTYR, ROMNING]);
    expect(`${e.subject}\n${e.plainText}`).not.toMatch(/\{(course|module|major|shown|n)\}/);
  });
});

// QA-porten 2.210.0: struping (429) også etter de tre forsøkene skal sendes videre som struping, så raden kan vente i stedet for å feile.
describe("#1140 3c: sendingen sier fra når ACS struper", () => {
  afterEach(() => {
    acsFailure = null;
  });

  it("429 etter alle forsøkene gir `throttled`. KONTROLL: en avvisning (400) gir det ikke", async () => {
    acsFailure = Object.assign(new Error("Please try again after 0 seconds."), { statusCode: 429, code: "TooManyRequests" });
    const throttled = await sendViaAcs({ recipientEmail: "eier@example.test", subject: "S", body: "B", logPayload: {} });
    expect(throttled).toMatchObject({ delivered: false, throttled: true });

    acsFailure = Object.assign(new Error("Invalid recipient"), { statusCode: 400, code: "InvalidRecipient" });
    const rejected = await sendViaAcs({ recipientEmail: "eier@example.test", subject: "S", body: "B", logPayload: {} });
    expect(rejected).toMatchObject({ delivered: false, throttled: false });
  }, 15_000);
});

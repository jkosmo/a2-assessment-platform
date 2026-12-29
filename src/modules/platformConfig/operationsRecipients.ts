import { prisma } from "../../db/prisma.js";
import { AppRole } from "../../db/prismaRuntime.js";
import { platformConfigRepository } from "./platformConfigRepository.js";

/**
 * #1222: hvem som får e-post når plattformen trenger et menneske: mange vurderinger har stoppet (#953), eller noen spør i et kurs uten
 * eier som kan nås (2.119.0).
 *
 * ⚠️ Rollen ADMINISTRATOR kan ikke slås opp i databasen i prod. Der står den bare i innloggingstokenet (doc/AZURE_ENVIRONMENTS.md, «Role
 * model»), så et oppslag i `roleAssignment` finner ingen. Adressene settes derfor i plattforminnstillingene. Er feltet tomt, gjelder de
 * lagrede administratorene, som lokalt og på stage.
 *
 * Alt som skal varsle administratorene, bruker denne funksjonen, ikke et eget oppslag på rollen.
 */
export const OPERATIONS_EMAILS_KEY = "operations.alertEmails";

export type OperationsRecipient = { id: string | null; email: string; name: string | null; preferredLocale: string | null };

const userSelect = { id: true, email: true, name: true, preferredLocale: true } as const;

/** Adressene fra plattforminnstillingene, slik de er lagret: én per linje. */
export async function getOperationsEmails(): Promise<string[]> {
  return ((await platformConfigRepository.get(OPERATIONS_EMAILS_KEY)) ?? "").split("\n").filter(Boolean);
}

export async function setOperationsEmails(emails: string[], updatedBy: string): Promise<void> {
  const unique = [...new Set(emails.map((email) => email.toLowerCase()))];
  await platformConfigRepository.set(OPERATIONS_EMAILS_KEY, unique.join("\n"), updatedBy);
}

export async function findOperationsRecipients(now: Date = new Date()): Promise<OperationsRecipient[]> {
  const emails = await getOperationsEmails();
  if (emails.length > 0) {
    // En adresse uten bruker (en felles postboks) får e-posten på standardspråket.
    const users = await prisma.user.findMany({ where: { email: { in: emails, mode: "insensitive" } }, select: userSelect });
    return emails.map(
      (email) => users.find((user) => user.email.toLowerCase() === email) ?? { id: null, email, name: null, preferredLocale: null },
    );
  }
  return prisma.user.findMany({
    where: {
      activeStatus: true,
      isAnonymized: false,
      roleAssignments: {
        some: {
          appRole: AppRole.ADMINISTRATOR,
          validFrom: { lte: now },
          OR: [{ validTo: null }, { validTo: { gt: now } }],
        },
      },
    },
    select: userSelect,
  });
}

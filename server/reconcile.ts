/**
 * Reconciliador de vínculos (lead ↔ contato ↔ pessoa canônica).
 *
 * MODO DRY-RUN: só LÊ e relata o estado atual — NÃO altera nada. Serve pra ver
 * o "estrago" antes de qualquer consolidação: telefones a normalizar, duplicados,
 * registros sem customerId e leads/contatos sem par.
 */
import { getDb } from "./db";
import { leads as leadsT, contacts as contactsT } from "../drizzle/schema";
import { normalizePhone } from "@shared/phone";

export type ReconcileReport = {
  leads: { total: number; semCustomerId: number; telefonesQueMudam: number; duplicadosPorTelefone: number; semContato: number };
  contatos: { total: number; semCustomerId: number; telefonesQueMudam: number; duplicadosPorTelefone: number; semLead: number };
  exemplos: { duplicadosLead: string[]; duplicadosContato: string[]; telefoneQueMuda: string[] };
};

function countDupGroups(norms: string[]): { groups: number; extra: number } {
  const m = new Map<string, number>();
  for (const n of norms) { if (!n) continue; m.set(n, (m.get(n) || 0) + 1); }
  let groups = 0, extra = 0;
  for (const c of Array.from(m.values())) if (c > 1) { groups++; extra += c - 1; }
  return { groups, extra };
}

export async function dryRunReconcile(): Promise<ReconcileReport> {
  const db = await getDb();
  const empty: ReconcileReport = {
    leads: { total: 0, semCustomerId: 0, telefonesQueMudam: 0, duplicadosPorTelefone: 0, semContato: 0 },
    contatos: { total: 0, semCustomerId: 0, telefonesQueMudam: 0, duplicadosPorTelefone: 0, semLead: 0 },
    exemplos: { duplicadosLead: [], duplicadosContato: [], telefoneQueMuda: [] },
  };
  if (!db) return empty;

  const leadRows = await db.select({ id: leadsT.id, phone: leadsT.phone, customerId: leadsT.customerId, name: leadsT.name }).from(leadsT);
  const contactRows = await db.select({ id: contactsT.id, phone: contactsT.phone, customerId: contactsT.customerId, leadId: contactsT.leadId, name: contactsT.name }).from(contactsT);

  // Índice de telefones normalizados → contato (pra achar lead sem contato e vice-versa).
  const contactNorms = new Set<string>();
  const contactNormList: string[] = [];
  let contatoMuda = 0, contatoSemCustomer = 0;
  const exContatoMuda: string[] = [];
  for (const c of contactRows) {
    const n = normalizePhone(c.phone || "");
    contactNormList.push(n);
    if (n) contactNorms.add(n);
    if (!c.customerId) contatoSemCustomer++;
    if (n && n !== (c.phone || "").replace(/\D/g, "") && n !== c.phone) {
      contatoMuda++;
      if (exContatoMuda.length < 5) exContatoMuda.push(`${c.name || c.id}: ${c.phone} → ${n}`);
    }
  }

  const leadNorms = new Set<string>();
  const leadNormList: string[] = [];
  let leadMuda = 0, leadSemCustomer = 0, leadSemContato = 0;
  const exLeadMuda: string[] = [];
  for (const l of leadRows) {
    const n = normalizePhone(l.phone || "");
    leadNormList.push(n);
    if (n) leadNorms.add(n);
    if (!l.customerId) leadSemCustomer++;
    if (n && !contactNorms.has(n)) leadSemContato++;
    if (n && n !== (l.phone || "").replace(/\D/g, "") && n !== l.phone) {
      leadMuda++;
      if (exLeadMuda.length < 5) exLeadMuda.push(`${l.name || l.id}: ${l.phone} → ${n}`);
    }
  }
  let contatoSemLead = 0;
  for (const n of contactNormList) if (n && !leadNorms.has(n)) contatoSemLead++;

  const dupLead = countDupGroups(leadNormList);
  const dupContato = countDupGroups(contactNormList);

  return {
    leads: { total: leadRows.length, semCustomerId: leadSemCustomer, telefonesQueMudam: leadMuda, duplicadosPorTelefone: dupLead.extra, semContato: leadSemContato },
    contatos: { total: contactRows.length, semCustomerId: contatoSemCustomer, telefonesQueMudam: contatoMuda, duplicadosPorTelefone: dupContato.extra, semLead: contatoSemLead },
    exemplos: { duplicadosLead: [`${dupLead.groups} pessoas com +1 lead`], duplicadosContato: [`${dupContato.groups} pessoas com +1 contato`], telefoneQueMuda: [...exLeadMuda, ...exContatoMuda].slice(0, 8) },
  };
}

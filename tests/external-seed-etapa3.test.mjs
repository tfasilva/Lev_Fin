import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const Core = require('../core/finance-core.js');
const statusKind = (p) => p?.status === 'paid' ? 'paid' : p?.status === 'authorized' ? 'authorized' : 'open';

function seedBase() {
  return {
    generatedAtISO: '2026-12-13T12:00:00.000Z',
    company: {
      balanceCents: 100000,
      balanceUpdatedAtISO: '2026-12-13T12:00:00.000Z',
      forecastCents: 90000,
      balanceSourceLabel: 'Contas do gestão',
      forecastLabel: 'Previsto do gestão'
    },
    payments: [
      { origemLancamentoId: 'p1', dueDate: '2026-12-13', amountCents: 30000, supplier: 'Fornecedor', history: 'Boleto', status: 'pending' },
      { origemLancamentoId: 'p2', dueDate: '2026-12-13', amountCents: 20000, supplier: 'Cartão', history: 'Fatura - Cartão · parcela 5/8', origemParcelaInfo: '5/8', origemFaturaId: 'f1', status: 'pending' }
    ],
    receipts: [
      { origemLancamentoId: 'r1', date: '2026-12-13', amountCents: 50000, supplier: 'Cliente', history: 'Mensalidade', confirmed: false }
    ],
    warnings: []
  };
}

test('etapa 3: dia nasce das parcelas e atualizar não duplica (vínculo de origem)', () => {
  const company = { name: 'Empresa', balanceCents: 0, payments: [{ dueDate: '2026-12-13', amountCents: 1000, description: 'Manual', status: 'pending' }], receipts: [] };
  const once = Core.mergeExternalSeed(company, seedBase(), { statusKind, applyBalance: true });
  assert.equal(once.company.payments.length, 3);
  assert.equal(once.company.receipts.length, 1);
  assert.equal(once.company.balanceCents, 100000);
  assert.equal(once.stats.paymentsAdded, 2);

  const seed2 = seedBase();
  seed2.payments[0].amountCents = 31000;
  const twice = Core.mergeExternalSeed(once.company, seed2, { statusKind, applyBalance: true });
  assert.equal(twice.company.payments.length, 3);
  assert.equal(twice.company.payments.find(p => p.origemLancamentoId === 'p1').amountCents, 31000);
  assert.equal(twice.stats.paymentsAdded, 0);
  assert.equal(twice.stats.paymentsUpdated, 2);
});

test('etapa 3: autorização local preservada; baixa e reabertura do gestão vencem', () => {
  const first = Core.mergeExternalSeed({ balanceCents: 100000, payments: [], receipts: [] }, seedBase(), { statusKind, applyBalance: true }).company;
  first.payments.find(p => p.origemLancamentoId === 'p1').status = 'authorized';
  const stillOpen = Core.mergeExternalSeed(first, seedBase(), { statusKind, applyBalance: false }).company;
  assert.equal(stillOpen.payments.find(p => p.origemLancamentoId === 'p1').status, 'authorized');

  const paidSeed = seedBase();
  paidSeed.payments[0] = { ...paidSeed.payments[0], status: 'paid', paid: true, paidAt: '2026-12-13T13:00:00.000Z' };
  const paid = Core.mergeExternalSeed(stillOpen, paidSeed, { statusKind, applyBalance: false });
  const p1 = paid.company.payments.find(p => p.origemLancamentoId === 'p1');
  assert.equal(p1.status, 'paid');
  assert.equal(p1.paidAt, '2026-12-13T13:00:00.000Z');
  assert.equal(paid.stats.settled, 1);

  const reopened = Core.mergeExternalSeed(paid.company, seedBase(), { statusKind, applyBalance: false });
  const rp1 = reopened.company.payments.find(p => p.origemLancamentoId === 'p1');
  assert.equal(rp1.status, 'pending');
  assert.equal(rp1.paidAt, undefined);
  assert.equal(reopened.stats.reopened, 1);
});

test('etapa 3: regra do saldo sem dupla contagem e dois saldos nomeados', () => {
  const company = Core.mergeExternalSeed({ balanceCents: 0, payments: [], receipts: [] }, seedBase(), { statusKind, applyBalance: true }).company;
  const summary = Core.companySummary(company, statusKind, { startDate: '2026-12-13', endDate: '2026-12-13' });
  assert.equal(summary.balanceCents, 100000);
  assert.equal(summary.openForBalanceCents, 50000);
  assert.equal(summary.afterOpenCents, 50000); // sem recebimentos
  assert.equal(summary.projectedCents, 100000); // com recebimentos previstos

  const paidBeforeSeed = seedBase();
  paidBeforeSeed.payments[0] = { ...paidBeforeSeed.payments[0], status: 'paid', paid: true, paidAt: '2026-12-13T11:00:00.000Z' };
  const paidBefore = Core.mergeExternalSeed(company, paidBeforeSeed, { statusKind, applyBalance: true }).company;
  const s2 = Core.companySummary(paidBefore, statusKind, { startDate: '2026-12-13', endDate: '2026-12-13' });
  assert.equal(s2.paidAlreadyDebitedCents, 30000);
  assert.equal(s2.afterOpenCents, 80000);
});

test('etapa 3: recebimento confirmado já no saldo não soma de novo na projeção', () => {
  const seed = seedBase();
  seed.receipts[0] = { ...seed.receipts[0], confirmed: true, confirmedAt: '2026-12-13T11:00:00.000Z', jaNoSaldo: true };
  const company = Core.mergeExternalSeed({ balanceCents: 0, payments: [], receipts: [] }, seed, { statusKind, applyBalance: true }).company;
  assert.equal(company.receipts[0].jaNoSaldo, true);
  const summary = Core.companySummary(company, statusKind, { startDate: '2026-12-13', endDate: '2026-12-13' });
  assert.equal(summary.receiptsCents, 0);
  assert.equal(summary.receiptsAlreadyInBalanceCents, 50000);
  assert.equal(summary.projectedCents, summary.afterOpenCents);
});

test('etapa 3: saldo divergente não é aplicado sem confirmação; vinculada ausente não some', () => {
  const company = {
    balanceCents: 80000,
    balanceUpdatedAtISO: '2026-12-13T10:00:00.000Z',
    payments: [{ origemLancamentoId: 'sumiu', origemTipo: 'pagar', dueDate: '2026-12-13', amountCents: 1000, description: 'Antiga', status: 'pending' }],
    receipts: []
  };
  const merged = Core.mergeExternalSeed(company, seedBase(), { statusKind, applyBalance: false });
  assert.equal(merged.company.balanceCents, 80000);
  assert.equal(merged.company.externalBalanceCents, 100000);
  assert.equal(merged.stats.balanceDivergenceCents, 20000);
  const missing = merged.company.payments.find(p => p.origemLancamentoId === 'sumiu');
  assert.ok(missing);
  assert.equal(missing.origemAusente, true);
  assert.equal(merged.stats.missingLinked, 1);
});

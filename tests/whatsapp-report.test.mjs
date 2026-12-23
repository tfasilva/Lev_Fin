import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const Core = require("../core/finance-core.js");
const app = readFileSync(new URL("../core/levantamento-app.js", import.meta.url), "utf8");
const html = readFileSync(new URL("../core/levantamento.html", import.meta.url), "utf8");
const css = readFileSync(new URL("../core/levantamento.css", import.meta.url), "utf8");

/* Modelo do Thiago (13/12/2026): relatório por empresa que o analista
   manda para o Master aprovar, com método/remessa visível. */
function reportData(overrides = {}) {
  return {
    index: 0,
    name: "ATHENAS",
    bank: "Bradesco | Ag: 02202 | CC: 0393725-9",
    balanceCents: 500000,
    finalCents: 120000,
    projectedCents: 170000,
    receiptsCents: 50000,
    hasReceipts: true,
    paidAfterBalanceUpdateCents: 0,
    outOfPeriodCount: 0,
    totalGeneralCents: 430000,
    totalAuthorizedCents: 80000,
    totalPendingCents: 300000,
    totalPaidCents: 50000,
    days: [
      {
        date: "2026-12-14",
        hasMovement: true,
        receipts: [{ cents: 50000, description: "Cliente X | mensalidade", confirmed: false }],
        groups: [
          {
            kind: "open",
            label: "✴️ A Autorizar · ✉️ Remessa 14/12/2026",
            cents: 300000,
            items: [{ cents: 300000, description: "Fornecedor A | boleto" }]
          },
          {
            kind: "authorized",
            label: "✳️ Autorizado",
            cents: 80000,
            items: [{ cents: 80000, description: "Fornecedor B | serviço" }]
          }
        ],
        totalCents: 380000,
        paidCents: 0,
        authorizedCents: 80000,
        pendingCents: 300000,
        balanceAfterCents: 170000
      },
      {
        date: "2026-12-15",
        hasMovement: false,
        receipts: [],
        groups: [],
        totalCents: 0,
        paidCents: 0,
        authorizedCents: 0,
        pendingCents: 0,
        balanceAfterCents: 170000
      }
    ],
    ...overrides
  };
}

test("cabeçalho por empresa: nome, banco/agência/conta, Saldo Atual e Saldo Final positivo", () => {
  const text = Core.whatsappCompanyReportLines(reportData()).join("\n");
  assert.match(text, /^1️⃣ \*ATHENAS\*$/m);
  assert.match(text, /^_· Bradesco \| Ag: 02202 \| CC: 0393725-9_$/m);
  assert.match(text, /💵 Saldo Atual: \*R\$ 5\.000,00\*/);
  assert.match(text, /🟢 Saldo Final: \*R\$ 1\.200,00\*/);
  assert.match(text, /📈 Saldo projetado com recebimentos: \*R\$ 1\.700,00\*/);
  assert.doesNotMatch(text, /Saldo Insuficiente em/);
});

test("Saldo Final negativo ganha ícone de negativo e alerta com data e valor que falta", () => {
  const data = reportData({ finalCents: -100000, receiptsCents: 0, hasReceipts: false, projectedCents: -100000 });
  data.days[0].balanceAfterCents = -100000;
  const text = Core.whatsappCompanyReportLines(data).join("\n");
  assert.match(text, /🔴 Saldo Final: \*R\$ -1\.000,00\*/);
  assert.match(text, /^> 🔴 \*Saldo Insuficiente em 14\/12\/2026:\* Faltam R\$ 1\.000,00$/m);
  assert.doesNotMatch(text, /Saldo projetado com recebimentos/);
});

test("Lançamentos Geral com total geral, autorizado, a autorizar e pago", () => {
  const text = Core.whatsappCompanyReportLines(reportData()).join("\n");
  assert.match(text, /🏢 \*Lançamentos Geral:\*/);
  assert.match(text, /🧾 Total Geral: \*R\$ 4\.300,00\*/);
  assert.match(text, /✳️ Total Autorizado: \*R\$ 800,00\*/);
  assert.match(text, /✴️ Total a Autorizar: \*R\$ 3\.000,00\*/);
  assert.match(text, /✅ Total Pago: \*R\$ 500,00\*/);
});

test("Descrição por Data: só a autorizar, método/remessa no grupo e total com suficiência", () => {
  const text = Core.whatsappCompanyReportLines(reportData()).join("\n");
  assert.match(text, /📅 \*Descrição por Data:\*/);
  assert.match(text, /➡️ \*Vencimentos de 14\/12\/2026\*/);
  assert.match(text, /\*✴️ A Autorizar · ✉️ Remessa 14\/12\/2026\* \| \*R\$ 3\.000,00\*/);
  assert.match(text, /• R\$ 3\.000,00 \| Fornecedor A \| boleto/);
  assert.match(text, /🧾 Total: \*R\$ 3\.800,00\* — 🟢 Saldo Suficiente$/m);
  assert.match(text, /^✴️ A Autorizar: \*R\$ 3\.000,00\*$/m);
  /* pago/autorizado já foram analisados: fora do detalhe, dentro
     dos totais gerais; recebimento também fora do detalhe */
  const detail = text.split("*Descrição por Data:*")[1];
  assert.doesNotMatch(detail, /Fornecedor B/);
  /* subtotal do dia aparece quando a situação existe na data;
     Pago não existe neste dia, então não aparece */
  assert.match(detail, /^✳️ Autorizado: \*R\$ 800,00\*$/m);
  assert.doesNotMatch(detail, /^✅ Pago:/m);
  assert.doesNotMatch(detail, /Cliente X/);
  assert.match(text, /✳️ Total Autorizado: \*R\$ 800,00\*/);
});

test("projetado só aparece com lançamento de recebimentos; dia sem a autorizar é informado", () => {
  const semRecebimentos = Core.whatsappCompanyReportLines(
    reportData({ hasReceipts: false, receiptsCents: 0, projectedCents: 120000 })
  ).join("\n");
  assert.doesNotMatch(semRecebimentos, /Saldo projetado com recebimentos/);

  const data = reportData();
  data.days[0].groups = data.days[0].groups.filter((g) => g.kind !== "open");
  data.days[0].pendingCents = 0;
  const text = Core.whatsappCompanyReportLines(data).join("\n");
  assert.match(text, /📈 Saldo projetado com recebimentos/);
  assert.match(text, /^_Sem lançamento a autorizar para o dia\._$/m);
  assert.doesNotMatch(text, /^✴️ A Autorizar:/m);
});

test("dia sem lançamento é informado e a observação resume cada data", () => {
  const text = Core.whatsappCompanyReportLines(reportData()).join("\n");
  assert.match(text, /\n─{27}\n➡️ \*Vencimentos de 15\/12\/2026\*\n🆗 _Sem lançamento para o dia\._\n─{27}\n💰 \*Observação do saldo:\*/);
  assert.match(text, /💰 \*Observação do saldo:\*/);
  assert.match(text, /^📅 \*14\/12\/2026:\* 🟢 Saldo Suficiente - Sobram \*R\$ 1\.700,00\*/m);
  assert.match(text, /^📅 \*15\/12\/2026:\* _Sem lançamento para o dia — saldo permanece_ \*R\$ 1\.700,00\*\.$/m);
});

test("observação avisa a data em que vai faltar dinheiro e quanto falta", () => {
  const lines = Core.whatsappBalanceObservationLines([
    { date: "2026-12-14", hasMovement: true, balanceAfterCents: 50000 },
    { date: "2026-12-16", hasMovement: true, balanceAfterCents: -25000 }
  ]);
  assert.match(lines[0], /14\/12\/2026.*Saldo Suficiente - Sobram/);
  assert.match(lines[1], /16\/12\/2026.*🔴 Saldo Insuficiente - Faltam \*R\$ 250,00\* para cobrir os vencimentos do dia\./);
});

test("app prepara os dados com método/remessa e usa o formatador do núcleo", () => {
  assert.match(app, /function whatsappReportData\(company, index\)/);
  assert.match(app, /Core\.whatsappCompanyReportLines\(whatsappReportData\(company, index\)\)/);
  assert.match(app, /paymentRemittanceType\(payment\)/);
  assert.match(app, /Core\.whatsappBalanceObservationLines\(days\)/);
  assert.match(app, /hasReceipts: byDate\.some\(\(day\) => day\.receipts\.length\)/);
  assert.match(app, /kind: statusCountAs\(payment\.status\)/);
});

test("cartão em imagem compartilhável, com Saldo Atual/Final e método no item", () => {
  assert.match(app, /buildCompanyCardBlob/);
  assert.match(app, /navigator\.canShare/);
  assert.match(app, /navigator\.share\(\{ files:/);
  assert.match(app, /image\/png/);
  assert.match(app, /balanceBox\("Saldo Final"/);
  assert.match(app, /if \(hasReceipts\) \{\s*balanceBox\("Saldo projetado com recebimentos"/);
  assert.match(app, /Saldo Atual: \$\{formatCentsBR\(summary\.balanceCents\)\}/);
  assert.match(html, /id="shareCompanyCardButton"/);
  assert.match(html, /id="companyCardPreview"/);
});

test("prévia da leitura: caixas ao conteúdo, mesma linha no desktop e legível no celular", () => {
  assert.match(app, /import-field import-field-date/);
  assert.match(app, /import-field import-field-amount/);
  assert.match(app, /import-field import-field-supplier/);
  assert.match(app, /import-field import-field-history/);
  assert.match(app, /import-field import-field-status/);
  assert.match(css, /\.import-fields \{[\s\S]*?grid-template-columns:\s*150px\s*132px\s*minmax\(170px, 1\.2fr\)\s*minmax\(190px, 1\.5fr\)\s*168px;[\s\S]*?align-items: start;/);
  /* nota de assumido com letra menor, sem desalinhar as caixas */
  assert.match(css, /\.import-assumed-hint \{[\s\S]*?font-size: 10px;/);
  assert.match(css, /@media \(max-width: 600px\)[\s\S]*?\.import-fields \{ grid-template-columns: minmax\(0, 1fr\) minmax\(0, 1fr\); \}/);
  assert.match(css, /\.import-field-supplier, \.import-field-history, \.import-field-status \{ grid-column: 1 \/ -1; \}/);
});

test("subtotais por data: Pago, Autorizado e A Autorizar só quando existem na data", () => {
  const data = reportData();
  data.days[0].paidCents = 50000;
  const text = Core.whatsappCompanyReportLines(data).join("\n");
  const detail = text.split("*Descrição por Data:*")[1];
  assert.match(detail, /^✅ Pago: \*R\$ 500,00\*$/m);
  assert.match(detail, /^✳️ Autorizado: \*R\$ 800,00\*$/m);
  assert.match(detail, /^✴️ A Autorizar: \*R\$ 3\.000,00\*$/m);
  /* detalhe dos lançamentos continua só com a autorizar */
  assert.doesNotMatch(detail, /Fornecedor B/);
  /* dia sem movimento não ganha subtotal */
  const day2 = detail.split("Vencimentos de 15/12/2026")[1];
  assert.doesNotMatch(day2, /^(✅ Pago|✳️ Autorizado|✴️ A Autorizar):/m);
});

test("aviso de fora do período com concordância singular e plural", () => {
  const um = Core.whatsappCompanyReportLines(reportData({ outOfPeriodCount: 1 })).join("\n");
  assert.match(um, /^> ⚠️ 1 lançamento fora do período não entra nestes totais\.$/m);
  const tres = Core.whatsappCompanyReportLines(reportData({ outOfPeriodCount: 3 })).join("\n");
  assert.match(tres, /^> ⚠️ 3 lançamentos fora do período não entram nestes totais\.$/m);
});

test("ícones intuitivos nos totais, blocos e datas, sem enfeite repetido", () => {
  const text = Core.whatsappCompanyReportLines(reportData({ outOfPeriodCount: 1 })).join("\n");
  /* ficam: empresa, saldos, alerta, títulos, totais com ícone da
     situação, datas, método e suficiência */
  assert.match(text, /1️⃣ \*ATHENAS\*/);
  assert.match(text, /💵 Saldo Atual/);
  assert.match(text, /🟢 Saldo Final/);
  assert.match(text, /📈 Saldo projetado/);
  assert.match(text, /> ⚠️ 1 lançamento fora do período/);
  assert.match(text, /🏢 \*Lançamentos Geral:\*/);
  assert.match(text, /🧾 Total Geral:/);
  assert.match(text, /✳️ Total Autorizado:/);
  assert.match(text, /✴️ Total a Autorizar:/);
  assert.match(text, /✅ Total Pago:/);
  assert.match(text, /📅 \*Descrição por Data:\*/);
  assert.match(text, /➡️ \*Vencimentos de/);
  assert.match(text, /\*✴️ A Autorizar · ✉️ Remessa/);
  assert.match(text, /🧾 Total:/);
  assert.match(text, /^✳️ Autorizado:/m);
  assert.match(text, /^✴️ A Autorizar:/m);
  assert.match(text, /💰 \*Observação do saldo:\*/);
  /* saem: check em cada item e ℹ️; 🆗 só no dia sem lançamento;
     observação usa 📅 na data */
  assert.doesNotMatch(text, /✔️|ℹ️/);
  assert.match(text, /^🆗 _Sem lançamento para o dia\._$/m);
  const observation = text.split("*Observação do saldo:*")[1];
  assert.match(observation, /^📅 \*14\/12\/2026:\*/m);
  assert.doesNotMatch(observation, /➡️/);
});

test("formatação nativa do WhatsApp: negrito, itálico, citação e lista", () => {
  const data = reportData({ outOfPeriodCount: 1 });
  data.days[0].balanceAfterCents = -100000;
  const text = Core.whatsappCompanyReportLines(data).join("\n");
  assert.match(text, /^1️⃣ \*ATHENAS\*$/m);
  assert.match(text, /^_· Bradesco/m);
  assert.match(text, /^> 🔴 \*Saldo Insuficiente/m);
  assert.match(text, /^> ⚠️ 1 lançamento fora do período/m);
  assert.match(text, /^• R\$ 3\.000,00 \| Fornecedor A/m);
  assert.match(text, /^🆗 _Sem lançamento para o dia\._$/m);
});

test("clareza (13/12/2026): espaço entre dias, 🆗 sem lançamento, sem subtotal duplicado e capitalização", () => {
  const empty = (date) => ({
    date, hasMovement: false, receipts: [], groups: [],
    totalCents: 0, paidCents: 0, authorizedCents: 0, pendingCents: 0,
    balanceAfterCents: -200000
  });
  const data = reportData({
    balanceCents: 0, finalCents: -200000, projectedCents: -200000,
    receiptsCents: 0, hasReceipts: false,
    totalGeneralCents: 200000, totalAuthorizedCents: 0,
    totalPendingCents: 200000, totalPaidCents: 0,
    days: [
      {
        date: "2026-12-13", hasMovement: true, receipts: [],
        groups: [{
          kind: "open", label: "✴️ A Autorizar · ✉️ Remessa 13/12/2026",
          cents: 100000, items: [{ cents: 100000, description: "Teste | teste" }]
        }],
        totalCents: 100000, paidCents: 0, authorizedCents: 0,
        pendingCents: 100000, balanceAfterCents: -100000
      },
      {
        date: "2026-12-14", hasMovement: true, receipts: [],
        groups: [{
          kind: "open", label: "✴️ A Autorizar · 📝 Lançamento Manual - Por Pix",
          cents: 100000, items: [{ cents: 100000, description: "Teste | teste" }]
        }],
        totalCents: 100000, paidCents: 0, authorizedCents: 0,
        pendingCents: 100000, balanceAfterCents: -200000
      },
      empty("2026-12-15"), empty("2026-12-16"),
      empty("2026-12-17"), empty("2026-12-18")
    ]
  });
  const text = Core.whatsappCompanyReportLines(data).join("\n");
  /* divisória padrão do modelo do Thiago: a mesma linha cheia de
     27 caracteres antes de cada data, colada, sem linha em branco
     ao redor e sem pontilhada — não quebra no celular */
  assert.equal(Core.WHATSAPP_SEPARATOR, "─".repeat(27));
  assert.doesNotMatch(text, /┄/);
  assert.match(text, /📅 \*Descrição por Data:\*\n─{27}\n➡️ \*Vencimentos de 13\/12\/2026\*/);
  assert.match(text, /• R\$ 1\.000,00 \| Teste \| teste\n─{27}\n➡️ \*Vencimentos de 14\/12\/2026\*/);
  assert.match(text, /─{27}\n➡️ \*Vencimentos de 15\/12\/2026\*\n🆗 _Sem lançamento para o dia\._\n─{27}\n➡️ \*Vencimentos de 16\/12\/2026\*\n🆗 _Sem lançamento para o dia\._\n─{27}\n➡️ \*Vencimentos de 17\/12\/2026\*/);
  /* nenhuma divisória com linha em branco colada nela */
  assert.doesNotMatch(text, /\n\n─{27}\n|\n─{27}\n\n/);
  /* todas as divisórias do relatório são a mesma linha padrão */
  const dividers = text.split("\n").filter((line) => /^[─┄]+$/.test(line));
  assert.ok(dividers.length > 0);
  assert.ok(dividers.every((line) => line === Core.WHATSAPP_SEPARATOR));
  /* o app usa a divisória do núcleo, sem uma segunda medida */
  assert.match(app, /const WHATSAPP_SEPARATOR = Core\.WHATSAPP_SEPARATOR;/);
  assert.doesNotMatch(app, /"─+"/);
  /* um único método/grupo por dia: sem linha de total do dia, o
     valor já está no grupo; suficiência fica no alerta/observação */
  assert.doesNotMatch(text, /^🧾 Total:/m);
  assert.doesNotMatch(text, /saldo insuficiente para a data|Vai faltar dinheiro/);
  /* dia só com um grupo a autorizar não repete o subtotal no fim */
  const detail = text.split("*Descrição por Data:*")[1].split("*Observação do saldo:*")[0];
  assert.doesNotMatch(detail, /^✴️ A Autorizar: \*R\$/m);
  /* observação sem "vai faltar dinheiro", maiúscula após o traço */
  assert.match(text, /^📅 \*13\/12\/2026:\* 🔴 Saldo Insuficiente - Faltam \*R\$ 1\.000,00\* para cobrir os vencimentos do dia\.$/m);
  assert.match(text, /^📅 \*14\/12\/2026:\* 🔴 Saldo Insuficiente - Faltam \*R\$ 2\.000,00\* para cobrir os vencimentos do dia\.$/m);
  assert.match(text, /^> 🔴 \*Saldo Insuficiente em 13\/12\/2026:\* Faltam R\$ 1\.000,00$/m);
});

test("mais de um grupo a autorizar: total do dia soma os métodos, sem subtotal duplicado", () => {
  const data = reportData();
  data.days[0].authorizedCents = 0;
  data.days[0].totalCents = 300000;
  data.days[0].groups = [
    {
      kind: "open", label: "✴️ A Autorizar · ✉️ Remessa 14/12/2026",
      cents: 200000, items: [{ cents: 200000, description: "Fornecedor A | boleto" }]
    },
    {
      kind: "open", label: "✴️ A Autorizar · 📝 Lançamento Manual - Por Pix",
      cents: 100000, items: [{ cents: 100000, description: "Fornecedor D | taxa" }]
    }
  ];
  const text = Core.whatsappCompanyReportLines(data).join("\n");
  const detail = text.split("*Descrição por Data:*")[1];
  /* linha em branco antes do total geral da data, separando-o dos
     grupos de método acima (pedido do Thiago) */
  assert.match(detail, /• R\$ 1\.000,00 \| Fornecedor D \| taxa\n\n🧾 Total: \*R\$ 3\.000,00\*/);
  assert.doesNotMatch(detail, /^✴️ A Autorizar: \*R\$/m);
});

test("total do dia só com mais de um método, somando todos os métodos do dia", () => {
  const data = reportData({
    balanceCents: 0, finalCents: -300000, projectedCents: -300000,
    receiptsCents: 0, hasReceipts: false,
    totalGeneralCents: 300000, totalAuthorizedCents: 0,
    totalPendingCents: 300000, totalPaidCents: 0,
    days: [{
      date: "2026-12-14", hasMovement: true, receipts: [],
      groups: [
        {
          kind: "open", label: "✴️ A Autorizar · ✉️ Remessa 14/12/2026",
          cents: 200000, items: [{ cents: 200000, description: "Fornecedor A | boleto" }]
        },
        {
          kind: "open", label: "✴️ A Autorizar · 📝 Lançamento Manual - Por Pix",
          cents: 100000, items: [{ cents: 100000, description: "Fornecedor D | taxa" }]
        }
      ],
      totalCents: 300000, paidCents: 0, authorizedCents: 0,
      pendingCents: 300000, balanceAfterCents: -300000
    }]
  });
  const text = Core.whatsappCompanyReportLines(data).join("\n");
  /* dois métodos: total soma remessa + manual, capitalização dele,
     com linha em branco antes separando-o dos grupos acima */
  assert.match(text, /• R\$ 1\.000,00 \| Fornecedor D \| taxa\n\n🧾 Total: \*R\$ 3\.000,00\* — 🔴 Saldo Insuficiente \(Faltam R\$ 3\.000,00\)$/m);
  assert.match(text, /^📅 \*14\/12\/2026:\* 🔴 Saldo Insuficiente - Faltam \*R\$ 3\.000,00\* para cobrir os vencimentos do dia\.$/m);
  /* PDF segue a mesma regra do total do dia, com respiro acima dele */
  assert.match(app, /methodGroupCount > 1/);
  assert.match(app, /\.pdf-total-row td \{[^}]*padding-top: 12px;/);
});

test("observação do saldo abre com número, empresa em negrito e divisória", () => {
  assert.deepEqual(Core.companyObservationHeaderLines("EMPRESA TESTE", 1), [
    "2️⃣ *EMPRESA TESTE*",
    "─".repeat(27)
  ]);
  const data = reportData(); data.name = "EMPRESA TESTE";
  const text = Core.whatsappCompanyReportLines(data).join("\n");
  assert.match(text, /💰 \*Observação do saldo:\*\n1️⃣ \*EMPRESA TESTE\*\n─{27}\n📅/);
  // Tela/cópia, PDF e Excel usam o mesmo cabeçalho por empresa.
  assert.match(app, /Core\.companyObservationHeaderLines\(company\.name, companyIndex\)/);
  assert.match(app, /observationForCompany\(company, selectedIndexes\[index\] \?\? index\)/);
  assert.match(app, /rows\.push\(\["OBSERVAÇÃO DO SALDO"\]\)/);
});

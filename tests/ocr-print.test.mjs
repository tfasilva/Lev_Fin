import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const OcrPrint = require("../core/ocr-print.js");
const FinanceCore = require("../core/finance-core.js");

/* Grade de palavras posicionadas: cada célula vira palavras com bbox,
   como o Tesseract entregaria. Largura de caractere 7, espaço 8,
   altura da palavra 14, linha a cada 34px. */
const CHAR_W = 7;
const SPACE_W = 8;
const WORD_H = 14;
const ROW_H = 34;

function cellWords(text, x, y) {
  const words = [];
  let cursor = x;
  String(text).split(/\s+/).filter(Boolean).forEach((token) => {
    const width = Math.max(CHAR_W, token.length * CHAR_W);
    words.push({
      text: token,
      confidence: 92,
      bbox: { x0: cursor, y0: y, x1: cursor + width, y1: y + WORD_H }
    });
    cursor += width + SPACE_W;
  });
  return words;
}

/* Monta palavras a partir de linhas de células.
   rows: [{y, cells: [{x, text}]}] ou tabela simples abaixo. */
function wordsFromLines(lines) {
  return lines.flatMap((line) =>
    line.cells.flatMap((cell) => cellWords(cell.text, cell.x, line.y)));
}

function tableWords(headers, dataRows, options = {}) {
  const colX = options.colX || headers.map((_, index) => 20 + index * 220);
  const startY = options.startY ?? 40;
  const lines = [
    ...(options.before || []),
    {
      y: startY,
      cells: headers.map((text, index) => ({ x: colX[index], text }))
    },
    ...dataRows.map((row, rowIndex) => ({
      y: startY + ROW_H * (rowIndex + 1),
      cells: row
        .map((text, index) => ({ x: colX[index], text }))
        .filter((cell) => cell.text !== "" && cell.text != null)
    })),
    ...(options.after || [])
  ];
  return {
    words: wordsFromLines(lines),
    imageWidth: options.imageWidth || Math.max(...colX) + 420,
    imageHeight: options.imageHeight || startY + ROW_H * (dataRows.length + 4)
  };
}

function parse(fixture, options = {}) {
  return OcrPrint.parsePrintWords(fixture.words, {
    mode: "payments",
    imageWidth: fixture.imageWidth,
    imageHeight: fixture.imageHeight,
    parseMoneyToCents: FinanceCore.parseMoneyToCents,
    ...options
  });
}

function rowCore(row) {
  return {
    dueDate: row.dueDate,
    amountCents: row.amountCents,
    description: row.description,
    status: row.status
  };
}

test("T1 — colunas extras no meio e nas pontas são ignoradas sem contaminar", () => {
  const fixture = tableWords(
    ["Código", "Vencimento", "Banco", "Valor", "Fornecedor", "Observação"],
    [["991", "12/12/2026", "033", "1.234,56", "Papelaria Central", "pagar pela manhã"]]
  );
  const { rows, diagnostics } = parse(fixture);
  assert.equal(diagnostics.found, true);
  assert.equal(rows.length, 1);
  assert.deepEqual(rowCore(rows[0]), {
    dueDate: "2026-12-12",
    amountCents: 123456,
    description: "Papelaria Central",
    /* sem coluna Situação: padrão do levantamento, A Autorizar */
    status: "pending"
  });
  assert.equal(rows[0].statusAssumed, true);
  assert.equal(rows[0].amount, 1234.56);
  const ignored = diagnostics.ignoredColumns.map((c) => c.label);
  assert.ok(ignored.includes("Código"));
  assert.ok(ignored.includes("Banco"));
  assert.ok(ignored.includes("Observação"));
  assert.ok(rows[0].ocrCrop);
  assert.equal(rows[0].ocrAmountText, "1.234,56");
  assert.equal(rows[0].ocrAmountMissing, false);
});

test("T2 — ordem das colunas trocada dá o mesmo lançamento, com situação mantida", () => {
  const fixture = tableWords(
    ["Fornecedor", "Valor", "Situação", "Vencimento"],
    [["Papelaria Central", "1.234,56", "Autorizado", "12/12/2026"]]
  );
  const { rows } = parse(fixture);
  assert.equal(rows.length, 1);
  assert.deepEqual(rowCore(rows[0]), {
    dueDate: "2026-12-12",
    amountCents: 123456,
    description: "Papelaria Central",
    status: "authorized"
  });
});

test("T3 — sinônimos, abreviações e ano de dois dígitos sinalizado", () => {
  const fixture = tableWords(
    ["Favorecido", "Dt. Vencto", "Vlr. Total", "Status"],
    [["Papelaria Central", "12/12/26", "R$ 1.234,56", "A autorizar"]]
  );
  const { rows } = parse(fixture);
  assert.equal(rows.length, 1);
  assert.deepEqual(rowCore(rows[0]), {
    dueDate: "2026-12-12",
    amountCents: 123456,
    description: "Papelaria Central",
    status: "pending"
  });
  assert.ok(rows[0].issues.some((issue) => /dois dígitos/.test(issue)));
});

test("T4 — tela inteira: título, filtros e cards acima; líquido vence bruto/desconto; total ignorado", () => {
  const colX = [20, 140, 300, 470, 720, 880, 1020];
  const fixture = tableWords(
    ["Código", "Emissão", "Vencimento", "Fornecedor", "Valor bruto", "Desconto", "Valor líquido"],
    [["991", "01/12/2026", "12/12/2026", "Papelaria Central", "1.300,00", "65,44", "1.234,56"]],
    {
      colX,
      startY: 320,
      imageWidth: 1400,
      imageHeight: 900,
      before: [
        { y: 40, cells: [{ x: 20, text: "LevvFinn — Contas a Pagar" }] },
        { y: 100, cells: [{ x: 20, text: "Período: 01/12/2026 a 31/12/2026" }, { x: 620, text: "Buscar:" }, { x: 820, text: "Filtrar" }] },
        { y: 180, cells: [{ x: 20, text: "Valor em aberto" }, { x: 320, text: "30.000,00" }] },
        { y: 240, cells: [{ x: 20, text: "Vencimento de" }, { x: 300, text: "01/12/2026" }, { x: 520, text: "até" }, { x: 620, text: "31/12/2026" }] }
      ],
      after: [
        { y: 320 + ROW_H * 2, cells: [{ x: 20, text: "Total do período" }, { x: 1020, text: "1.234,56" }] }
      ]
    }
  );
  const { rows, diagnostics } = parse(fixture);
  assert.equal(diagnostics.found, true);
  assert.equal(rows.length, 1);
  assert.deepEqual(rowCore(rows[0]), {
    dueDate: "2026-12-12",
    amountCents: 123456,
    description: "Papelaria Central",
    status: "pending" /* sem Situação no print: A Autorizar assumido */
  });
  const ignored = diagnostics.ignoredColumns.map((c) => c.label);
  assert.ok(ignored.includes("Emissão"));
  assert.ok(ignored.includes("Valor bruto"));
  assert.ok(ignored.includes("Desconto"));
  assert.ok(diagnostics.ignoredRows.some((r) => /Total/.test(r.reason)));
  assert.ok(diagnostics.usedColumns.some(
    (c) => c.field === "amount" && c.label === "Valor líquido"));
  assert.ok(diagnostics.mappingOptions.amount.includes("Valor bruto"));
  assert.ok(diagnostics.mappingOptions.dueDate.includes("Emissão"));

  /* trocar o mapeamento recalcula sem reler a imagem */
  const remapped = parse(fixture, {
    mapping: { amount: "Valor bruto", dueDate: "Emissão" }
  });
  assert.equal(remapped.rows[0].amountCents, 130000);
  assert.equal(remapped.rows[0].dueDate, "2026-12-01");
});

test("T5 — subtotal no meio e total geral no fim nunca viram lançamento", () => {
  const fixture = tableWords(
    ["Vencimento", "Fornecedor", "Valor"],
    [
      ["12/12/2026", "Papelaria Central", "1.234,56"],
      ["Subtotal do dia", "", "1.234,56"],
      ["13/12/2026", "Energia Elétrica", "500,00"],
      ["TOTAL GERAL", "", "1.734,56"]
    ]
  );
  const { rows, diagnostics } = parse(fixture);
  assert.equal(rows.length, 2);
  assert.equal(rows.reduce((sum, r) => sum + r.amountCents, 0), 173456);
  assert.equal(diagnostics.ignoredRows.length, 2);
  assert.ok(diagnostics.ignoredRows.some((r) => /Subtotal/.test(r.reason)));
  assert.ok(diagnostics.ignoredRows.some((r) => /Total/.test(r.reason)));
});

test("T6 — máscaras variadas de valor, inteiro nunca dividido por 100", () => {
  const fixture = tableWords(
    ["Vencimento", "Histórico", "Valor"],
    [
      ["12/12/2026", "Aluguel", "1234"],
      ["12/12/2026", "Internet", "R$ 199,9"],
      ["13/12/2026", "Material", "1.234"],
      ["13/12/2026", "Serviço", "1234.56"]
    ]
  );
  const { rows } = parse(fixture);
  assert.deepEqual(rows.map((r) => r.amountCents),
    [123400, 19990, 123400, 123456]);
});

test("T7 — variações de data, ano curto sinalizado", () => {
  const fixture = tableWords(
    ["Data", "Descrição", "Total"],
    [
      ["12/12/2026", "A", "100,00"],
      ["13-12-2026", "B", "200,00"],
      ["2026-12-14", "C", "300,00"],
      ["15 dez 2026", "D", "400,00"],
      ["16/12/26", "E", "500,00"]
    ]
  );
  const { rows } = parse(fixture);
  assert.deepEqual(rows.map((r) => r.dueDate), [
    "2026-12-12", "2026-12-13", "2026-12-14", "2026-12-15", "2026-12-16"
  ]);
  assert.ok(rows[4].issues.some((issue) => /dois dígitos/.test(issue)));
});

test("T8 — print parcial sem descrição: linha aparece e pede descrição", () => {
  const fixture = tableWords(
    ["Vencimento", "Valor", "Situação"],
    [["12/12/2026", "1.234,56", "Pago"]]
  );
  const { rows, diagnostics } = parse(fixture);
  assert.equal(diagnostics.found, true);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].dueDate, "2026-12-12");
  assert.equal(rows[0].amountCents, 123456);
  assert.equal(rows[0].status, "paid");
  assert.equal(rows[0].description, "");
  assert.ok(rows[0].issues.some((issue) => /Descrição/.test(issue)));
  assert.ok(diagnostics.issues.some((issue) => /descrição/.test(issue)));
});

test("T9 — Montante é valor; termo desconhecido vira linha parcial com opção de mapeamento", () => {
  const known = tableWords(
    ["Vencimento", "Fornecedor", "Montante"],
    [["12/12/2026", "Papelaria Central", "1.234,56"]]
  );
  assert.equal(parse(known).rows[0].amountCents, 123456);

  const unknown = tableWords(
    ["Vencimento", "Fornecedor", "Quantia"],
    [["12/12/2026", "Papelaria Central", "1.234,56"]]
  );
  const partial = parse(unknown);
  assert.equal(partial.diagnostics.found, true);
  assert.equal(partial.rows.length, 1);
  assert.equal(partial.rows[0].amountCents, null);
  assert.equal(partial.rows[0].amount, "");
  assert.equal(partial.rows[0].ocrAmountMissing, true);
  assert.ok(partial.diagnostics.mappingOptions.amount.includes("Quantia"));
  assert.ok(partial.diagnostics.issues.some((issue) => /valor/.test(issue)));

  const remapped = parse(unknown, { mapping: { amount: "Quantia" } });
  assert.equal(remapped.rows[0].amountCents, 123456);
});

test("T10 — recebimentos com cliente e previsão, não confirmado, banco ignorado", () => {
  const fixture = tableWords(
    ["Cliente", "Previsão", "Valor a receber", "Banco"],
    [["Mercado Bom Preço", "15/12/2026", "10.000,00", "033"]]
  );
  const { rows, diagnostics } = parse(fixture, { mode: "receipts" });
  assert.equal(rows.length, 1);
  assert.equal(rows[0].dueDate, "2026-12-15");
  assert.equal(rows[0].amountCents, 1000000);
  assert.equal(rows[0].description, "Mercado Bom Preço");
  assert.equal(rows[0].confirmed, false);
  assert.ok(diagnostics.ignoredColumns.some((c) => c.label === "Banco"));
});

test("T11 — descrição em duas linhas anexa; observação larga não entra", () => {
  const fixture = tableWords(
    ["Vencimento", "Fornecedor", "Valor", "Observações internas da equipe"],
    [
      ["12/12/2026", "Papelaria", "1.234,56", "conferir com o gerente"],
      ["", "Central", "", "antes de pagar"]
    ]
  );
  const { rows } = parse(fixture);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].description, "Papelaria Central");
  assert.equal(rows[0].amountCents, 123456);
});

test("T12 — motor é determinístico (reimportação/cancelamento são do hospedeiro)", () => {
  /* A deduplicação na reimportação e o cancelamento sem efeito são
     responsabilidade do hospedeiro (Fase 2). Aqui o motor garante a
     base disso: as mesmas palavras geram exatamente as mesmas
     linhas e o mesmo diagnóstico, sem estado entre chamadas. */
  const fixture = tableWords(
    ["Código", "Vencimento", "Banco", "Valor", "Fornecedor", "Observação"],
    [["991", "12/12/2026", "033", "1.234,56", "Papelaria Central", "pagar pela manhã"]]
  );
  const first = parse(fixture);
  const second = parse(fixture);
  const third = parse(fixture);
  assert.deepEqual(second, first);
  assert.deepEqual(third, first);
  assert.deepEqual(first.diagnostics.duplicates, []);
});

test("regra do espaço — trecho depois de vão grande não entra na descrição", () => {
  /* Sem coluna de observação no cabeçalho: o texto depois do vão
     cai dentro da zona larga do fornecedor, mas o vão maior que o
     padrão encerra o campo. */
  const lines = [
    {
      y: 40,
      cells: [
        { x: 20, text: "Vencimento" },
        { x: 300, text: "Fornecedor" },
        { x: 900, text: "Valor" }
      ]
    },
    {
      y: 40 + ROW_H,
      cells: [
        { x: 20, text: "12/12/2026" },
        { x: 300, text: "Papelaria Central" },
        { x: 560, text: "conferir gerente" },
        { x: 900, text: "1.234,56" }
      ]
    }
  ];
  const fixture = {
    words: wordsFromLines(lines),
    imageWidth: 1200,
    imageHeight: 300
  };
  const { rows } = parse(fixture);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].description, "Papelaria Central");
  assert.equal(rows[0].amountCents, 123456);
});

test("invariância — coluna desconhecida em qualquer posição não muda o resultado", () => {
  const baseHeaders = ["Vencimento", "Fornecedor", "Valor", "Situação"];
  const baseRow = ["12/12/2026", "Papelaria Central", "1.234,56", "Autorizado"];
  const base = parse(tableWords(baseHeaders, [baseRow]));
  assert.equal(base.rows.length, 1);
  const expected = rowCore(base.rows[0]);

  for (let position = 0; position <= baseHeaders.length; position++) {
    const headers = [...baseHeaders];
    const row = [...baseRow];
    headers.splice(position, 0, "Xyzabc");
    row.splice(position, 0, "qqq 987");
    const result = parse(tableWords(headers, [row]));
    assert.equal(result.rows.length, 1, `posição ${position}`);
    assert.deepEqual(rowCore(result.rows[0]), expected, `posição ${position}`);
    assert.ok(result.diagnostics.ignoredColumns
      .some((c) => c.label === "Xyzabc"), `posição ${position}`);
  }
});

test("cabeçalho quebrado em duas linhas é reunido", () => {
  const lines = [
    {
      y: 40,
      cells: [
        { x: 20, text: "Data de" },
        { x: 300, text: "Valor" },
        { x: 560, text: "Fornecedor" }
      ]
    },
    {
      y: 40 + 22,
      cells: [
        { x: 20, text: "Vencimento" },
        { x: 300, text: "a pagar" }
      ]
    },
    {
      y: 40 + 22 + ROW_H,
      cells: [
        { x: 20, text: "12/12/2026" },
        { x: 300, text: "1.234,56" },
        { x: 560, text: "Papelaria Central" }
      ]
    }
  ];
  const { rows, diagnostics } = parse({
    words: wordsFromLines(lines), imageWidth: 1000, imageHeight: 300
  });
  assert.equal(diagnostics.found, true);
  assert.equal(rows.length, 1);
  assert.deepEqual(rowCore(rows[0]), {
    dueDate: "2026-12-12",
    amountCents: 123456,
    description: "Papelaria Central",
    status: "pending" /* sem Situação no print: A Autorizar assumido */
  });
});

test("erro leve de OCR no cabeçalho é reconhecido e sinalizado", () => {
  const fixture = tableWords(
    ["Vencirnento", "Va1or", "Forneced0r", "Situaçao"],
    [["12/12/2026", "1.234,56", "Papelaria Central", "Autorizado"]]
  );
  const { rows, diagnostics } = parse(fixture);
  assert.equal(rows.length, 1);
  assert.deepEqual(rowCore(rows[0]), {
    dueDate: "2026-12-12",
    amountCents: 123456,
    description: "Papelaria Central",
    status: "authorized"
  });
  assert.ok(diagnostics.issues.some((issue) => /Vencirnento/.test(issue)));
});

test("situações claras são mantidas; recebimento só confirma se o print disser", () => {
  const payments = tableWords(
    ["Vencimento", "Fornecedor", "Valor", "Situação"],
    [
      ["12/12/2026", "A", "100,00", "A autorizar"],
      ["12/12/2026", "B", "100,00", "Autorizado"],
      ["12/12/2026", "C", "100,00", "Pago"],
      ["12/12/2026", "D", "100,00", "Confirmação"],
      ["12/12/2026", "E", "100,00", "Aguardando pagamento"],
      ["12/12/2026", "F", "100,00", "Pendente"]
    ]
  );
  assert.deepEqual(parse(payments).rows.map((r) => r.status),
    ["pending", "authorized", "paid", "confirmation", "confirmation", "pending"]);

  const receipts = tableWords(
    ["Cliente", "Data", "Valor", "Situação"],
    [
      ["Mercado A", "15/12/2026", "100,00", "Confirmado"],
      ["Mercado B", "15/12/2026", "100,00", "Recebido"],
      ["Mercado C", "15/12/2026", "100,00", "Previsto"]
    ]
  );
  const receiptRows = parse(receipts, { mode: "receipts" }).rows;
  assert.deepEqual(receiptRows.map((r) => r.confirmed), [true, true, false]);
});

test("datas: sem ano só com contexto, inválida continua inválida, duas datas é ambiguidade", () => {
  const fixture = tableWords(
    ["Vencimento", "Fornecedor", "Valor"],
    [
      ["12/12", "A", "100,00"],
      ["31/02/2026", "B", "100,00"],
      ["12/12/2026 13/12/2026", "C", "100,00"],
      ["12 . 12 . 2026", "D", "100,00"],
      ["14/dez/2026", "E", "100,00"]
    ]
  );
  const withoutYear = parse(fixture);
  assert.equal(withoutYear.rows[0].dueDate, "");
  assert.ok(withoutYear.rows[0].issues.some((i) => /sem ano/.test(i)));

  const withYear = parse(fixture, { referenceYear: 2026 });
  assert.equal(withYear.rows[0].dueDate, "2026-12-12");
  assert.ok(withYear.rows[0].issues.some((i) => /Ano completado: 2026/.test(i)));
  assert.equal(withYear.rows[1].dueDate, "");
  assert.ok(withYear.rows[1].issues.some((i) => /inválida/.test(i)));
  assert.equal(withYear.rows[2].dueDate, "");
  assert.ok(withYear.rows[2].issues.some((i) => /Duas datas/.test(i)));
  assert.equal(withYear.rows[3].dueDate, "2026-12-12");
  assert.equal(withYear.rows[4].dueDate, "2026-12-14");
});

test("valores: parênteses negativo, sufixo D/C, confusão de OCR e conflito sem concatenar", () => {
  const fixture = tableWords(
    ["Vencimento", "Fornecedor", "Valor"],
    [
      ["12/12/2026", "A", "(1.234,56)"],
      ["12/12/2026", "B", "1.234,56 D"],
      ["12/12/2026", "C", "1.23S,56"],
      ["12/12/2026", "D", "1.234,56 65,44"]
    ]
  );
  const { rows } = parse(fixture);
  assert.equal(rows[0].amountCents, -123456);
  assert.ok(rows[0].issues.some((i) => /negativo/.test(i)));
  assert.equal(rows[1].amountCents, 123456);
  assert.ok(rows[1].issues.some((i) => /Sufixo D/.test(i)));
  assert.equal(rows[2].amountCents, 123556);
  assert.ok(rows[2].issues.some((i) => /correção de OCR/.test(i)));
  assert.equal(rows[3].amountCents, null);
  assert.equal(rows[3].amountConflict, true);
  assert.ok(rows[3].issues.some((i) => /Dois valores/.test(i)));
});

test("ambiguidade de mapeamento vira issue com opções, sem escolha silenciosa", () => {
  const fixture = tableWords(
    ["Vencimento", "Fornecedor", "Valor", "Valor total"],
    [["12/12/2026", "Papelaria Central", "1.234,56", "1.300,00"]]
  );
  const { rows, diagnostics } = parse(fixture);
  assert.equal(rows.length, 1);
  assert.ok(diagnostics.issues.some(
    (issue) => /Duas colunas podem ser valor/.test(issue)));
  assert.ok(diagnostics.mappingOptions.amount.includes("Valor"));
  assert.ok(diagnostics.mappingOptions.amount.includes("Valor total"));
  const remapped = parse(fixture, { mapping: { amount: "Valor total" } });
  assert.equal(remapped.rows[0].amountCents, 130000);
});

test("nome genérico perde para fornecedor; data genérica perde para vencimento", () => {
  const fixture = tableWords(
    ["Data", "Vencimento", "Nome", "Fornecedor", "Valor"],
    [["01/12/2026", "12/12/2026", "apelido", "Papelaria Central", "1.234,56"]]
  );
  const { rows, diagnostics } = parse(fixture);
  assert.equal(rows[0].dueDate, "2026-12-12");
  assert.equal(rows[0].description, "Papelaria Central");
  const ignored = diagnostics.ignoredColumns.map((c) => c.label);
  assert.ok(ignored.includes("Data"));
  assert.ok(ignored.includes("Nome"));
});

test("cabeçalho repetido, saldo e paginação vão para ignoredRows com motivo", () => {
  const headers = ["Vencimento", "Fornecedor", "Valor"];
  const fixture = tableWords(headers, [
    ["12/12/2026", "Papelaria Central", "1.234,56"]
  ], {
    after: [
      {
        y: 40 + ROW_H * 2,
        cells: headers.map((text, index) => ({ x: 20 + index * 220, text }))
      },
      {
        y: 40 + ROW_H * 3,
        cells: [
          { x: 20, text: "13/12/2026" },
          { x: 240, text: "Energia Elétrica" },
          { x: 460, text: "500,00" }
        ]
      },
      {
        y: 40 + ROW_H * 4,
        cells: [{ x: 20, text: "Saldo final" }, { x: 460, text: "1.734,56" }]
      },
      {
        y: 40 + ROW_H * 5,
        cells: [{ x: 20, text: "Página 1 de 3 — 2 registros encontrados" }]
      }
    ]
  });
  const { rows, diagnostics } = parse(fixture);
  assert.equal(rows.length, 2);
  const reasons = diagnostics.ignoredRows.map((r) => r.reason);
  assert.ok(reasons.some((r) => /Cabeçalho repetido/.test(r)));
  assert.ok(reasons.some((r) => /Saldo/.test(r)));
  assert.ok(reasons.some((r) => /Paginação/.test(r)));
});

test("linha parcial só com valor entra a conferir, não é descartada", () => {
  const fixture = tableWords(
    ["Vencimento", "Fornecedor", "Valor"],
    [["", "", "1.234,56"]]
  );
  const { rows } = parse(fixture);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].amountCents, 123456);
  assert.ok(rows[0].issues.some((i) => /Vencimento não lido/.test(i)));
  assert.ok(rows[0].issues.some((i) => /Descrição não lida/.test(i)));
});

test("outra tabela abaixo é ignorada, sem misturar linhas", () => {
  const fixture = tableWords(
    ["Vencimento", "Fornecedor", "Valor"],
    [["12/12/2026", "Papelaria Central", "1.234,56"]],
    {
      after: [
        {
          y: 40 + ROW_H * 3,
          cells: [
            { x: 20, text: "Cliente" },
            { x: 240, text: "Previsão" },
            { x: 460, text: "Valor a receber" }
          ]
        },
        {
          y: 40 + ROW_H * 4,
          cells: [
            { x: 20, text: "Mercado Bom" },
            { x: 240, text: "15/12/2026" },
            { x: 460, text: "10.000,00" }
          ]
        }
      ]
    }
  );
  const { rows, diagnostics } = parse(fixture);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].description, "Papelaria Central");
  assert.ok(diagnostics.ignoredRows.some((r) => /Outra tabela/.test(r.reason)));
});

test("sem tabela reconhecível: rows vazias e explicação simples", () => {
  const fixture = {
    words: wordsFromLines([
      { y: 40, cells: [{ x: 20, text: "LevvFinn — Contas a Pagar" }] },
      { y: 100, cells: [{ x: 20, text: "Valor em aberto" }, { x: 320, text: "30.000,00" }] },
      { y: 160, cells: [{ x: 20, text: "Buscar:" }, { x: 220, text: "Filtrar" }] }
    ]),
    imageWidth: 900,
    imageHeight: 400
  };
  const { rows, diagnostics } = parse(fixture);
  assert.deepEqual(rows, []);
  assert.equal(diagnostics.found, false);
  assert.match(diagnostics.explanation, /Não achei uma tabela/);
  assert.deepEqual(diagnostics.duplicates, []);
});

test("cabeçalho Valor (R$), sinal separado e situação não reconhecida sinalizada", () => {
  const fixture = tableWords(
    ["Vencimento", "Fornecedor", "Valor (R$)", "Situação"],
    [
      ["12/12/2026", "A", "- 1.234,56", "Em análise"],
      ["13/12/2026", "B", "( 500,00 )", "Autorizado"]
    ]
  );
  const { rows, diagnostics } = parse(fixture);
  assert.equal(rows.length, 2);
  assert.equal(rows[0].amountCents, -123456);
  assert.equal(rows[0].status, "");
  assert.ok(rows[0].issues.some((i) => /não reconhecida/.test(i)));
  assert.equal(rows[1].amountCents, -50000);
  assert.ok(!diagnostics.ignoredColumns.some((c) => c.label === "(R$)"));
});

test("fallback de moeda sem parser do hospedeiro equivale ao parser único", () => {
  const fixture = tableWords(
    ["Vencimento", "Fornecedor", "Valor"],
    [["12/12/2026", "Papelaria Central", "1.234,56"]]
  );
  const { rows } = OcrPrint.parsePrintWords(fixture.words, {
    mode: "payments",
    imageWidth: fixture.imageWidth,
    imageHeight: fixture.imageHeight
  });
  assert.equal(rows[0].amountCents, 123456);
});

test("print separa fornecedor e histórico: colunas separadas e coluna única com |", () => {
  const twoColumns = tableWords(
    ["Vencimento", "Fornecedor", "Histórico", "Valor", "Situação"],
    [["12/12/2026", "Papelaria Central", "NF 123 material", "R$ 1.250,00", "Pago"]]
  );
  const parsedTwo = OcrPrint.parsePrintWords(twoColumns.words, {
    mode: "payments", imageWidth: twoColumns.imageWidth,
    imageHeight: twoColumns.imageHeight, referenceYear: 2026
  });
  assert.equal(parsedTwo.rows.length, 1);
  assert.equal(parsedTwo.rows[0].supplier, "Papelaria Central");
  assert.equal(parsedTwo.rows[0].history, "NF 123 material");
  assert.equal(parsedTwo.rows[0].description, "Papelaria Central | NF 123 material");

  const singleColumn = tableWords(
    ["Vencimento", "Descrição", "Valor", "Situação"],
    [["12/12/2026", "Papelaria Central | NF 123", "R$ 1.250,00", "Pago"]],
    { colX: [20, 240, 700, 920] }
  );
  const parsedSingle = OcrPrint.parsePrintWords(singleColumn.words, {
    mode: "payments", imageWidth: singleColumn.imageWidth,
    imageHeight: singleColumn.imageHeight, referenceYear: 2026
  });
  assert.equal(parsedSingle.rows.length, 1);
  assert.equal(parsedSingle.rows[0].supplier, "Papelaria Central");
  assert.equal(parsedSingle.rows[0].history, "NF 123");
});

test("print real compacto: Situação|Vencimento|Fornecedor|Histórico|Valor sem fundir colunas", () => {
  /* Caso real do Thiago (13/12/2026): tabela compacta com setas de
     ordenação no cabeçalho, situação em pílula "A pagar", fornecedor
     comprido encostando no histórico e palavra grudada pelo OCR. */
  const word = (text, x, y, w) => ({
    text, confidence: 88,
    bbox: { x0: x, y0: y, x1: x + (w || Math.max(18, text.length * 15)), y1: y + 27 }
  });
  const cell = (text, x, y) => {
    const out = [];
    let cursor = x;
    text.split(/\s+/).filter(Boolean).forEach((token) => {
      const w = Math.max(18, token.length * 15);
      out.push(word(token, cursor, y, w));
      cursor += w + 12;
    });
    return out;
  };
  const words = [
    ...cell("Situação ..", 15, 15), ...cell("Vencimento ..", 189, 15),
    ...cell("Fornecedor", 435, 15), ...cell("Histórico", 1158, 15),
    ...cell("Valor", 2130, 15)
  ];
  const data = [
    ["CASADAS CORES COMERCIO DE TINTAS LTDA", "6/6 NF 365865 MAT PINTURA - DEB. AUT.", "1.300,00"],
    ["ASSOCIAÇÃO DOS AMIGOS DAS CRIANÇAS COM", "12/12 DOAÇÃO AACC", "500,00"],
    ["CASADAS CORES COMERCIO DE TINTAS LTDA", "2/6 NF 373878 COMPRA DE TINTAS DIVERSOS", "2.483,00"],
    ["HIDROIMPER IMPERMEABILIZANTES", "NF 32936 BROXA/MC-PROOF 100", "250,00"],
    ["SAKUMA E CARAMELAC LTDA", "FL 60872 BETONEIRA - PERÍODO 12/11/2026 A 12/12/2026", "350,00"]
  ];
  data.forEach((row, index) => {
    const y = 75 + index * 60;
    words.push(...cell("A pagar", 15, y));
    words.push(...cell("14/12/2026", 189, y));
    words.push(...cell(row[0], 435, y));
    words.push(...cell(row[1], 1158, y));
    words.push(word(row[2], 2250 - row[2].length * 15, y));
  });
  /* fim truncado do fornecedor encostando na zona do histórico */
  words.push(word("CÂN...", 1090, 135, 90));

  const { rows, diagnostics } = OcrPrint.parsePrintWords(words, {
    mode: "payments", imageWidth: 2283, imageHeight: 420,
    parseMoneyToCents: FinanceCore.parseMoneyToCents
  });
  assert.equal(diagnostics.found, true);
  assert.deepEqual(diagnostics.usedColumns.map((c) => c.label),
    ["Vencimento ..", "Valor", "Fornecedor", "Situação ..", "Histórico"]);
  assert.equal(rows.length, 5);
  assert.deepEqual(rows.map((r) => r.dueDate),
    ["2026-12-14", "2026-12-14", "2026-12-14", "2026-12-14", "2026-12-14"]);
  /* 1ª linha tem DEB. AUT. no histórico: entra Autorizado */
  assert.deepEqual(rows.map((r) => r.status),
    ["authorized", "pending", "pending", "pending", "pending"]);
  assert.deepEqual(rows.map((r) => r.amountCents),
    [130000, 50000, 248300, 25000, 35000]);
  assert.equal(rows[0].supplier, "CASA DAS CORES COMERCIO DE TINTAS LTDA");
  assert.equal(rows[0].history, "6/6 NF 365865 MAT PINTURA - DEB. AUT.");
  assert.equal(rows[1].supplier, "ASSOCIAÇÃO DOS AMIGOS DAS CRIANÇAS COM CÂN...");
  assert.equal(rows[1].history, "12/12 DOAÇÃO AACC");
  assert.equal(rows[2].supplier, "CASA DAS CORES COMERCIO DE TINTAS LTDA");
  assert.equal(rows[2].history, "2/6 NF 373878 COMPRA DE TINTAS DIVERSOS");
  assert.ok(rows.every((r) => !r.issues.some((i) => /não lido|não lida/.test(i))));
});

test("fusão das passadas fica com o melhor de cada campo, sem perder espaço nem letra final", () => {
  const first = [{
    dueDate: "", amount: 2483, amountCents: 248300, status: "",
    supplier: "CASA DAS CORES COMERCIO DE TINTAS LTDA",
    history: "2/6 NF 373878 COMPRA DE TINTAS DIVERSOS",
    description: "CASA DAS CORES COMERCIO DE TINTAS LTDA | 2/6 NF 373878 COMPRA DE TINTAS DIVERSOS",
    confidence: 70, issues: ["Vencimento não lido — confira", "Situação não lida — confirme"]
  }];
  const second = [{
    dueDate: "2026-12-14", amount: 2483, amountCents: 248300, status: "pending",
    supplier: "CASADAS CORES COMERCIO DE TINTAS LTDA",
    history: "2/6 NF 373878 COMPRA DE TINTAS DIVERSO",
    description: "CASADAS CORES COMERCIO DE TINTAS LTDA | 2/6 NF 373878 COMPRA DE TINTAS DIVERSO",
    confidence: 88, issues: []
  }];
  const merged = OcrPrint.mergeOcrRows(first, second);
  assert.equal(merged.length, 1);
  assert.equal(merged[0].dueDate, "2026-12-14");
  assert.equal(merged[0].status, "pending");
  assert.equal(merged[0].supplier, "CASA DAS CORES COMERCIO DE TINTAS LTDA");
  assert.equal(merged[0].history, "2/6 NF 373878 COMPRA DE TINTAS DIVERSOS");
  assert.deepEqual(merged[0].issues, []);
});

test("print real largo: só situação/vencimento/fornecedor/histórico/valor, resto ignorado", () => {
  /* Caso real do Thiago (13/12/2026): tela Pagamentos com botões e
     filtro acima e colunas extras Correntista, Conta, Plano de Conta,
     Centro de Custo, Anexo(s) e Documento depois do Valor. */
  const word = (text, x, y, w) => ({
    text, confidence: 90,
    bbox: { x0: x, y0: y, x1: x + (w || Math.max(14, text.length * 5.5)), y1: y + 14 }
  });
  const cell = (text, x, y) => {
    const out = [];
    let cursor = x;
    String(text).split(/\s+/).filter(Boolean).forEach((token) => {
      const w = Math.max(14, token.length * 5.5);
      out.push(word(token, cursor, y, w));
      cursor += w + 6;
    });
    return out;
  };
  const cols = [15, 110, 190, 470, 790, 850, 950, 1020, 1130, 1210, 1250];
  const headers = ["Situação ..", "Vencimento ..", "Fornecedor", "Histórico", "Valor",
    "Correntista", "Conta", "Plano de Conta", "Centro de Custo ..", "Anexo(s) ..", "Documento"];
  const words = [
    ...cell("Pagamentos", 15, 10),
    ...cell("Adicionar Editar Deletar Gerar Recibo Etiquetas", 15, 45),
    ...cell("Limpar filtros", 15, 80),
    ...cell("Data de vencimento: 14/12/2026 - 14/12/2026", 130, 80),
    ...cell("Registros por página: 100", 470, 80)
  ];
  headers.forEach((header, index) => words.push(...cell(header, cols[index], 120)));
  const data = [
    ["A pagar", "14/12/2026", "CASA DAS CORES COMERCIO DE TINTAS LTDA", "6/6 NF 365865 MAT PINTURA - DEB. AUT.", "1.300,00", "KRISTIANE OBRA", "", "DESPESAS COM FA...", "REFORMA CASA 4...", "Sim", "365865"],
    ["A pagar", "14/12/2026", "ASSOCIAÇÃO DOS AMIGOS DAS CRIANÇAS COM CÂN...", "12/12 DOAÇÃO AACC", "500,00", "ELEANOR CRISTI...", "BANCO BRA...", "DOAÇÕES", "DESPESAS COM F...", "Sim", ""],
    ["A pagar", "14/12/2026", "CASA DAS CORES COMERCIO DE TINTAS LTDA", "2/6 NF 373878 COMPRA DE TINTAS DIVERSOS", "2.483,00", "KRISTIANE OBRA", "BANCO BRA...", "DESPESAS COM FA...", "REFORMA CASA 4...", "Sim", "373878"],
    ["A pagar", "14/12/2026", "HIDROIMPER IMPERMEABILIZANTES", "NF 32936 BROXA/MC-PROOF 100", "250,00", "KRISTIANE OBRA", "BANCO BRA...", "DESPESAS COM FA...", "REFORMA CASA 4...", "Sim", "32867"],
    ["A pagar", "14/12/2026", "SAKUMA E CARAMELAC LTDA", "FL 60872 BETONEIRA - PERÍODO 12/11/2026 A 12/12/2026", "350,00", "KRISTIANE OBRA", "BANCO BRA...", "DESPESAS COM FA...", "REFORMA CASA 4...", "Sim", "60672"]
  ];
  data.forEach((row, rowIndex) => {
    const y = 155 + rowIndex * 34;
    row.forEach((text, colIndex) => {
      if (text) words.push(...cell(text, cols[colIndex], y));
    });
  });

  const { rows, diagnostics } = OcrPrint.parsePrintWords(words, {
    mode: "payments", imageWidth: 1400, imageHeight: 420,
    parseMoneyToCents: FinanceCore.parseMoneyToCents
  });
  assert.equal(diagnostics.found, true);
  assert.deepEqual(diagnostics.usedColumns.map((c) => c.label).sort(),
    ["Fornecedor", "Histórico", "Situação ..", "Valor", "Vencimento .."]);
  const ignored = diagnostics.ignoredColumns.map((c) => c.label);
  ["Correntista", "Conta", "Plano de Conta", "Centro de Custo", "Anexo(s) ..", "Documento .."]
    .forEach((label) => assert.ok(ignored.includes(label), `ignorou ${label}`));
  assert.equal(rows.length, 5);
  assert.deepEqual(rows.map((r) => r.dueDate), Array(5).fill("2026-12-14"));
  /* DEB. AUT. no histórico da 1ª linha entra Autorizado */
  assert.deepEqual(rows.map((r) => r.status),
    ["authorized", "pending", "pending", "pending", "pending"]);
  assert.deepEqual(rows.map((r) => r.amountCents), [130000, 50000, 248300, 25000, 35000]);
  assert.equal(rows[0].supplier, "CASA DAS CORES COMERCIO DE TINTAS LTDA");
  assert.equal(rows[0].history, "6/6 NF 365865 MAT PINTURA - DEB. AUT.");
  assert.equal(rows[1].supplier, "ASSOCIAÇÃO DOS AMIGOS DAS CRIANÇAS COM CÂN...");
  assert.equal(rows[1].history, "12/12 DOAÇÃO AACC");
  assert.equal(rows[2].history, "2/6 NF 373878 COMPRA DE TINTAS DIVERSOS");
  assert.equal(rows[4].history, "FL 60872 BETONEIRA - PERÍODO 12/11/2026 A 12/12/2026");
  const extracted = rows.map((r) => r.description).join(" ");
  ["KRISTIANE", "ELEANOR", "BANCO BRA", "DESPESAS", "REFORMA", "DOAÇÕES"]
    .forEach((extra) => assert.ok(!extracted.includes(extra), `sem contaminar com ${extra}`));
  assert.ok(rows.every((r) => !r.issues.some((i) => /não lido|não lida/.test(i))));
});

test("print recortado real: setinhas x/v, selo azul ilegível e fornecedor grudado", () => {
  /* Caso real do Thiago (13/12/2026, segunda vez): recorte só da
     tabela Situação|Vencimento|Fornecedor|Histórico|Valor, setas de
     ordenação lidas como "x"/"v", selo azul "A pagar" lido como
     "CE"/"EF"/"ET" nas 3 primeiras linhas, vencimento da 1ª linha
     não lido e fornecedor grudado "SAKUMAECARAMELACLTDA". */
  const word = (text, x, y, w) => ({
    text, confidence: 85,
    bbox: { x0: x, y0: y, x1: x + (w || Math.max(16, text.length * 13)), y1: y + 24 }
  });
  const cell = (text, x, y) => {
    const out = [];
    let cursor = x;
    String(text).split(/\s+/).filter(Boolean).forEach((token) => {
      const w = Math.max(16, token.length * 13);
      out.push(word(token, cursor, y, w));
      cursor += w + 10;
    });
    return out;
  };
  const words = [
    ...cell("Situação x", 15, 15), ...cell("Vencimento x", 180, 15),
    ...cell("Fornecedor v", 420, 15), ...cell("Histórico v", 1140, 15),
    ...cell("Valor", 2100, 15)
  ];
  const data = [
    ["CE", "", "SAKUMAECARAMELACLTDA", "FL 60672 BETONEIRA - PERÍODO 12/11/2026 A 12/12/2026", "350,00"],
    ["EF", "14/12/2026", "HIDROIMPER IMPERMEABILIZANTES", "NF 32936 BROXA/MC-PROOF 100", "250,00"],
    ["ET", "14/12/2026", "CASA DAS CORES COMERCIO DE TINTAS LTDA", "2/6 NF 373878 COMPRA DE TINTAS DIVERSOS", "2.483,00"],
    ["A pagar", "14/12/2026", "ASSOCIAÇÃO DOS AMIGOS DAS CRIANÇAS COM CÂN...", "12/12 DOAÇÃO AACC", "500,00"],
    ["A pagar", "14/12/2026", "CASA DAS CORES COMERCIO DE TINTAS LTDA", "6/6 NF 365865 MAT PINTURA - DEB. AUT.", "1.300,00"]
  ];
  data.forEach((row, index) => {
    const y = 70 + index * 55;
    words.push(...cell(row[0], 15, y));
    if (row[1]) words.push(...cell(row[1], 180, y));
    words.push(...cell(row[2], 420, y));
    words.push(...cell(row[3], 1140, y));
    words.push(word(row[4], 2220 - row[4].length * 13, y));
  });

  const { rows, diagnostics } = OcrPrint.parsePrintWords(words, {
    mode: "payments", imageWidth: 2283, imageHeight: 400,
    parseMoneyToCents: FinanceCore.parseMoneyToCents
  });
  assert.equal(diagnostics.found, true);
  assert.equal(rows.length, 5);
  /* situação nas 5 (DEB. AUT. da última vira Autorizado), vencimento nas 5 */
  assert.deepEqual(rows.map((r) => r.status),
    ["pending", "pending", "pending", "pending", "authorized"]);
  assert.deepEqual(rows.map((r) => r.dueDate), Array(5).fill("2026-12-14"));
  assert.deepEqual(rows.map((r) => r.amountCents),
    [35000, 25000, 248300, 50000, 130000]);
  assert.equal(rows[0].supplier, "SAKUMA E CARAMELAC LTDA");
  assert.equal(rows[0].history, "FL 60672 BETONEIRA - PERÍODO 12/11/2026 A 12/12/2026");
  assert.ok(rows.every((r) => !r.issues.some((i) =>
    /não reconhecida|não lido|não lida|Confirme/.test(i))));
  /* sem colunas fantasma das setinhas */
  const ignored = diagnostics.ignoredColumns.map((c) => c.label);
  assert.ok(!ignored.some((label) => /^[xv]$/i.test(label.trim())));
  assert.doesNotMatch(diagnostics.explanation, /Ignorei x/);
  /* colunas usadas completas e opções de mapeamento de todos os campos */
  assert.deepEqual(diagnostics.usedColumns.map((c) => c.field).sort(),
    ["amount", "description", "dueDate", "history", "status"]);
  ["dueDate", "amount", "description", "status"].forEach((field) => {
    assert.ok(diagnostics.mappingOptions[field].length >= 1,
      `opções de ${field}`);
    assert.ok(!diagnostics.mappingOptions[field]
      .some((label) => /^[xv]$/i.test(label.trim())));
  });
});

test("print sem coluna Situação: assume A Autorizar, valor e fornecedor corrigidos", () => {
  /* Caso real do Thiago (13/12/2026, noite): print Vencimento |
     Fornecedor | Histórico | Valor, sem Situação. Antes: "Confirme
     a situação" em todas as linhas, 2.483,00 lido como 248.300,00
     (separadores perdidos) e "HIDROIMPER IMPERM E ABILIZANTES".
     Regra dele: a pagar / sem situação = A Autorizar automático. */
  const word = (text, x, y, w) => ({
    text, confidence: 86,
    bbox: { x0: x, y0: y, x1: x + (w || Math.max(16, text.length * 13)), y1: y + 24 }
  });
  const cell = (text, x, y) => {
    const out = [];
    let cursor = x;
    String(text).split(/\s+/).filter(Boolean).forEach((token) => {
      const w = Math.max(16, token.length * 13);
      out.push(word(token, cursor, y, w));
      cursor += w + 10;
    });
    return out;
  };
  const words = [
    ...cell("Vencimento x", 15, 15), ...cell("Fornecedor v", 300, 15),
    ...cell("Histórico v", 1140, 15), ...cell("Valor", 2100, 15)
  ];
  const data = [
    ["14/12/2026", "SAKUMA E CARAMELAC LTDA", "FL 60672 BETONEIRA - PERÍODO 12/11/2026 A 12/12/2026", "350,00"],
    ["14/12/2026", "HIDROIMPER IMPERM E ABILIZANTES", "NF 32936 BROXA/MC-PROOF 100", "250,00"],
    ["14/12/2026", "CASA DAS CORES COMERCIO DE TINTAS LTDA", "2/6 NF 373878 COMPRA DE TINTAS DIVERSOS", "248300"],
    ["14/12/2026", "ASSOCIAÇÃO DOS AMIGOS DAS CRIANÇAS COM CÂNCER - AACC", "12/12 DOAÇÃO AACC", "500,00"],
    ["14/12/2026", "CASA DAS CORES COMERCIO DE TINTAS LTDA", "6/6 NF 365865 MAT PINTURA - DEB. AUT.", "1.300,00"]
  ];
  data.forEach((row, index) => {
    const y = 70 + index * 55;
    words.push(...cell(row[0], 15, y));
    words.push(...cell(row[1], 300, y));
    words.push(...cell(row[2], 1140, y));
    words.push(word(row[3], 2220 - row[3].length * 13, y));
  });

  const { rows, diagnostics } = OcrPrint.parsePrintWords(words, {
    mode: "payments", imageWidth: 2283, imageHeight: 400,
    parseMoneyToCents: FinanceCore.parseMoneyToCents
  });
  assert.equal(diagnostics.found, true);
  assert.equal(rows.length, 5);
  /* sem coluna Situação: assume A Autorizar, menos a linha
     DEB. AUT., que entra Autorizado — sem bloquear a prévia */
  assert.deepEqual(rows.map((r) => r.status),
    ["pending", "pending", "pending", "pending", "authorized"]);
  assert.ok(rows.slice(0, 4).every((r) => r.statusAssumed === true));
  assert.equal(rows[4].statusFromDebAut, true);
  assert.ok(rows.every((r) => !r.issues.some((i) =>
    /Confirme a situação|Situação não lida|não reconhecida/.test(i))));
  assert.ok(diagnostics.issues.some((i) => /assumi A Autorizar/.test(i)));
  assert.doesNotMatch(diagnostics.explanation, /Faltou a coluna de Situação/);
  /* valor com separadores perdidos volta a 2.483,00 */
  assert.deepEqual(rows.map((r) => r.amountCents),
    [35000, 25000, 248300, 50000, 130000]);
  /* valor corrigido pelo padrão da coluna não leva aviso */
  assert.ok(!rows[2].issues.some((i) => /sem separador de centavos/.test(i)));
  /* fornecedor quebrado remontado */
  assert.equal(rows[1].supplier, "HIDROIMPER IMPERMEABILIZANTES");
  assert.deepEqual(rows.map((r) => r.dueDate), Array(5).fill("2026-12-14"));
});

test("selo A pagar ilegível em todas as linhas: assume A Autorizar sem confirmar", () => {
  const word = (text, x, y, w) => ({
    text, confidence: 85,
    bbox: { x0: x, y0: y, x1: x + (w || Math.max(16, text.length * 13)), y1: y + 24 }
  });
  const cell = (text, x, y) => {
    const out = [];
    let cursor = x;
    String(text).split(/\s+/).filter(Boolean).forEach((token) => {
      const w = Math.max(16, token.length * 13);
      out.push(word(token, cursor, y, w));
      cursor += w + 10;
    });
    return out;
  };
  const words = [
    ...cell("Situação x", 15, 15), ...cell("Vencimento x", 180, 15),
    ...cell("Fornecedor v", 420, 15), ...cell("Histórico v", 1140, 15),
    ...cell("Valor", 2100, 15)
  ];
  const data = [
    ["CE", "SAKUMA E CARAMELAC LTDA", "FL 60672 BETONEIRA", "350,00"],
    ["EF", "HIDROIMPER IMPERMEABILIZANTES", "NF 32936 BROXA", "250,00"],
    ["ET", "CASA DAS CORES COMERCIO DE TINTAS LTDA", "2/6 NF 373878 COMPRA", "2.483,00"]
  ];
  data.forEach((row, index) => {
    const y = 70 + index * 55;
    words.push(...cell(row[0], 15, y));
    words.push(...cell("14/12/2026", 180, y));
    words.push(...cell(row[1], 420, y));
    words.push(...cell(row[2], 1140, y));
    words.push(word(row[3], 2220 - row[3].length * 13, y));
  });
  const { rows } = OcrPrint.parsePrintWords(words, {
    mode: "payments", imageWidth: 2283, imageHeight: 300,
    parseMoneyToCents: FinanceCore.parseMoneyToCents
  });
  assert.equal(rows.length, 3);
  assert.deepEqual(rows.map((r) => r.status), Array(3).fill("pending"));
  assert.ok(rows.every((r) => r.statusAssumed === true));
  assert.ok(rows.every((r) => !r.issues.some((i) =>
    /Confirme|não reconhecida|não lida/.test(i))));
});

test("print largo novo: milhar certo, fornecedor inteiro e situação sem confirmar", () => {
  /* Novo teste real do Thiago (13/12/2026, noite): print largo da
     tela Pagamentos (Situação | Vencimento | Fornecedor | Histórico
     | Valor | Correntista | Conta | Plano de Conta | Centro de
     Custo). Retorno da versão anterior: 2.483,00 lido como
     248.300,00, 1.300,00 como 130.000,00, "HIDROIMPER IMPERM E
     ABSILIZANTES" e linha 3 com "Confirme a situação"
     ("| EXT O" não reconhecida). Aqui os valores bons vêm com a
     vírgula dos centavos lida como ponto ("350.00") e os de milhar
     sem o separador decimal ("248.300", "130.000"). */
  const word = (text, x, y, w) => ({
    text, confidence: 88,
    bbox: { x0: x, y0: y, x1: x + (w || Math.max(14, text.length * 5.5)), y1: y + 14 }
  });
  const cell = (text, x, y) => {
    const out = [];
    let cursor = x;
    String(text).split(/\s+/).filter(Boolean).forEach((token) => {
      const w = Math.max(14, token.length * 5.5);
      out.push(word(token, cursor, y, w));
      cursor += w + 6;
    });
    return out;
  };
  const cols = [15, 110, 190, 470, 790, 850, 950, 1020, 1130, 1210];
  const headers = ["Situação ..", "Vencimento ..", "Fornecedor", "Histórico", "Valor",
    "Correntista", "Conta", "Plano de Conta", "Centro de Custo ..", "Anexo(s) .."];
  const words = [
    ...cell("Pagamentos", 15, 10),
    ...cell("Adicionar Editar Deletar", 15, 45),
    ...cell("Limpar filtros", 15, 80),
    ...cell("Data de vencimento: 14/12/2026 - 14/12/2026", 130, 80),
    ...cell("Registros por página: 100", 470, 80)
  ];
  headers.forEach((header, index) => words.push(...cell(header, cols[index], 120)));
  const data = [
    ["A pagar", "14/12/2026", "SAKUMA E CARAMELAC LTDA", "FL 60672 BETONEIRA - PERÍODO 12/11/2026 A 12/12/2026", "350.00", "KRISTIANE OBRA", "BANCO BRA...", "DESPESAS COM FA...", "REFORMA CASA 4...", "Sim"],
    ["A pagar", "14/12/2026", "HIDROIMPER IMPERM E ABSILIZANTES", "NF 32936 BROXA/MC-PROOF 100", "250.00", "KRISTIANE OBRA", "BANCO BRA...", "DESPESAS COM FA...", "REFORMA CASA 4...", "Sim"],
    ["| EXT O", "14/12/2026", "CASA DAS CORES COMERCIO DE TINTAS LTDA", "2/6 NF 373878 COMPRA DE TINTAS DIVERSOS", "248.300", "KRISTIANE OBRA", "BANCO BRA...", "DESPESAS COM FA...", "REFORMA CASA 4...", "Sim"],
    ["A pagar", "14/12/2026", "ASSOCIAÇÃO DOS AMIGOS DAS CRIANÇAS COM CÂN...", "12/12 DOAÇÃO AACC", "500.00", "ELEANOR CRISTI...", "BANCO BRA...", "DOAÇÕES", "DESPESAS COM F...", "Sim"],
    ["A pagar", "14/12/2026", "CASA DAS CORES COMERCIO DE TINTAS LTDA", "6/6 NF 365865 MAT PINTURA - DEB. AUT.", "130.000", "KRISTIANE OBRA", "BANCO BRA...", "DESPESAS COM FA...", "REFORMA CASA 4...", "Sim"]
  ];
  data.forEach((row, rowIndex) => {
    const y = 155 + rowIndex * 34;
    row.forEach((text, colIndex) => {
      if (text) words.push(...cell(text, cols[colIndex], y));
    });
  });

  const { rows, diagnostics } = OcrPrint.parsePrintWords(words, {
    mode: "payments", imageWidth: 1400, imageHeight: 420,
    parseMoneyToCents: FinanceCore.parseMoneyToCents
  });
  assert.equal(diagnostics.found, true);
  assert.equal(rows.length, 5);
  /* valores com milhar certos, sem multiplicar por cem */
  assert.deepEqual(rows.map((r) => r.amountCents),
    [35000, 25000, 248300, 50000, 130000]);
  /* fornecedor inteiro, sem quebra nem letra trocada */
  assert.equal(rows[1].supplier, "HIDROIMPER IMPERMEABILIZANTES");
  /* A Autorizar nas 4 primeiras e Autorizado na DEB. AUT.,
     sem pedir confirmação */
  assert.deepEqual(rows.map((r) => r.status),
    ["pending", "pending", "pending", "pending", "authorized"]);
  assert.ok(rows.every((r) => !r.issues.some((i) =>
    /Confirme|não reconhecida|não lida/.test(i))));
  assert.deepEqual(rows.map((r) => r.dueDate), Array(5).fill("2026-12-14"));
  /* colunas extras ignoradas, sem contaminar */
  const ignored = diagnostics.ignoredColumns.map((c) => c.label);
  ["Correntista", "Conta", "Plano de Conta", "Centro de Custo"]
    .forEach((label) => assert.ok(ignored.includes(label), `ignorou ${label}`));
  assert.ok(ignored.some((label) => /Anexo/.test(label)), "ignorou Anexo(s)");
  const extracted = rows.map((r) => r.description).join(" ");
  ["KRISTIANE", "ELEANOR", "BANCO BRA", "DESPESAS", "REFORMA", "DOAÇÕES"]
    .forEach((extra) => assert.ok(!extracted.includes(extra), `sem contaminar com ${extra}`));
});

test("DEB. AUT. no histórico entra Autorizado, prevalecendo sobre A pagar", () => {
  /* Caso real do Thiago (13/12/2026, noite): print largo com selo
     "A pagar" nas 5 linhas; a última tem "DEB. AUT." no histórico
     — já autorizado pelo Master no banco e agendado, então entra
     Autorizado. As outras 4 seguem A Autorizar. */
  const word = (text, x, y, w) => ({
    text, confidence: 90,
    bbox: { x0: x, y0: y, x1: x + (w || Math.max(14, text.length * 5.5)), y1: y + 14 }
  });
  const cell = (text, x, y) => {
    const out = [];
    let cursor = x;
    String(text).split(/\s+/).filter(Boolean).forEach((token) => {
      const w = Math.max(14, token.length * 5.5);
      out.push(word(token, cursor, y, w));
      cursor += w + 6;
    });
    return out;
  };
  const cols = [15, 110, 190, 470, 790, 850, 950];
  const headers = ["Situação ..", "Vencimento ..", "Fornecedor", "Histórico",
    "Valor", "Correntista", "Conta"];
  const words = [...cell("Limpar filtros", 15, 80),
    ...cell("Data de vencimento: 14/12/2026 - 14/12/2026", 130, 80)];
  headers.forEach((header, index) => words.push(...cell(header, cols[index], 120)));
  const data = [
    ["A pagar", "14/12/2026", "SAKUMA E CARAMELAC LTDA", "FL 60672 BETONEIRA - PERÍODO 12/11/2026 A 12/12/2026", "350.00", "KRISTIANE OBRA", "BANCO BRA..."],
    ["A pagar", "14/12/2026", "HIDROIMPER IMPERMEABILIZANTES", "NF 32936 BROXA/MC-PROOF 100", "250.00", "KRISTIANE OBRA", "BANCO BRA..."],
    ["A pagar", "14/12/2026", "CASA DAS CORES COMERCIO DE TINTAS LTDA", "2/6 NF 373878 COMPRA DE TINTAS DIVERSOS", "2.483,00", "KRISTIANE OBRA", "BANCO BRA..."],
    ["A pagar", "14/12/2026", "ASSOCIAÇÃO DOS AMIGOS DAS CRIANÇAS COM CÂNCER - AACC", "12/12 DOAÇÃO AACC", "500.00", "ELEANOR CRISTI...", "BANCO BRA..."],
    ["A pagar", "14/12/2026", "CASA DAS CORES COMERCIO DE TINTAS LTDA", "6/6 NF 365865 MAT PINTURA - DEB. AUT.", "1.300,00", "KRISTIANE OBRA", "BANCO BRA..."]
  ];
  data.forEach((row, rowIndex) => {
    const y = 155 + rowIndex * 34;
    row.forEach((text, colIndex) => words.push(...cell(text, cols[colIndex], y)));
  });

  const { rows, diagnostics } = OcrPrint.parsePrintWords(words, {
    mode: "payments", imageWidth: 1100, imageHeight: 420,
    parseMoneyToCents: FinanceCore.parseMoneyToCents
  });
  assert.equal(rows.length, 5);
  assert.deepEqual(rows.map((r) => r.status),
    ["pending", "pending", "pending", "pending", "authorized"]);
  assert.equal(rows[4].statusFromDebAut, true);
  assert.ok(!rows[4].statusAssumed);
  /* histórico preservado como lido */
  assert.equal(rows[4].history, "6/6 NF 365865 MAT PINTURA - DEB. AUT.");
  assert.deepEqual(rows.map((r) => r.amountCents),
    [35000, 25000, 248300, 50000, 130000]);
  assert.ok(diagnostics.issues.some((i) => /DEB\. AUT\./.test(i)));
  assert.ok(rows.every((r) => !r.issues.some((i) =>
    /Confirme|não reconhecida|não lida/.test(i))));

  /* variações aceitas e o que não dispara a regra */
  const deb = OcrPrint._internals.hasAutomaticDebitHistory;
  ["DEB. AUT.", "DEB AUT", "DÉB. AUT.", "deb. automático",
   "DÉBITO AUTOMÁTICO", "MAT PINTURA - DEBAUT"].forEach((text) =>
    assert.equal(deb(text), true, text));
  ["DÉBITO", "AUTORIZADO", "DÉBITO AUTORIZADO", "DEB. EM CONTA",
   "AUT. DEB.", ""].forEach((text) =>
    assert.equal(deb(text), false, text));
});

test("situação Agrupado é o mesmo que A pagar: entra A Autorizar", () => {
  /* Caso real do Thiago (13/12/2026, noite): print com selo
     "Agrupa" nas parcelas 1/7 a 7/7 da MINERAÇÃO CAMPO GRANDE
     LTDA e "A pagar" nas demais, vencendo 15/12/2026. Regra
     dele: "quando aparecer situação agrupado, é o mesmo que
     a pagar" — tudo entra A Autorizar, sem confirmar. */
  const word = (text, x, y, w) => ({
    text, confidence: 90,
    bbox: { x0: x, y0: y, x1: x + (w || Math.max(14, text.length * 5.5)), y1: y + 14 }
  });
  const cell = (text, x, y) => {
    const out = [];
    let cursor = x;
    String(text).split(/\s+/).filter(Boolean).forEach((token) => {
      const w = Math.max(14, token.length * 5.5);
      out.push(word(token, cursor, y, w));
      cursor += w + 6;
    });
    return out;
  };
  const cols = [15, 110, 190, 470, 790, 850, 950, 1020];
  const headers = ["Situação ..", "Vencimento ..", "Fornecedor", "Histórico",
    "Valor", "Correntista", "Conta", "Plano de Conta"];
  const words = [...cell("Limpar filtros", 15, 80),
    ...cell("Data de vencimento: 15/12/2026 - 15/12/2026", 130, 80),
    ...cell("Registros por página: 100", 470, 80)];
  headers.forEach((header, index) => words.push(...cell(header, cols[index], 120)));
  const data = [
    ["A pagar", "15/12/2026", "METTA HIDRAULICA E ELETRICA LTDA", "NF 369196 JOELHO/LUVA/LAMINA SERRA/ADESIVO", "185.00", "KRISTIANE OBRA", "BANCO BRA...", "DESPESAS COM FA..."],
    ["A pagar", "15/12/2026", "JOAQUIM DIAS BISPO", "NF 58 SUPRESSÃO ARBÓREA, 157 ARVORES", "91.500,00", "KRISTIANE OBRA", "BANCO BRA...", "LOTEAMENTOS EXE..."],
    ["A pagar", "15/12/2026", "VIVO", "INTERNET CASA 128 - PERÍODO 27/10/2026 A 26/11/2026", "99.95", "KENNETH COELH...", "BANCO BRA...", "DESPESAS COM FA..."],
    ["Agrupa", "15/12/2026", "MINERAÇÃO CAMPO GRANDE LTDA", "7/7 NF 208008 BICA CORRIDA (DE 1/11 A 15/11)", "1.636,40", "MARKA EMPREEN...", "BANCO BRA...", "LOTEAMENTOS EXE..."],
    ["Agrupado", "15/12/2026", "MINERAÇÃO CAMPO GRANDE LTDA", "6/7 NF 208001 BICA CORRIDA (DE 1/11 A 15/11)", "1.580,00", "MARKA EMPREEN...", "BANCO BRA...", "LOTEAMENTOS EXE..."],
    ["Agrupada", "15/12/2026", "MINERAÇÃO CAMPO GRANDE LTDA", "5/7 NF 208007 BICA CORRIDA (DE 1/11 A 15/11)", "1.854,40", "MARKA EMPREEN...", "BANCO BRA...", "LOTEAMENTOS EXE..."],
    ["Agrupa", "15/12/2026", "MINERAÇÃO CAMPO GRANDE LTDA", "4/7 NF 208006 BICA CORRIDA (DE 1/11 A 15/11)", "1.554,00", "MARKA EMPREEN...", "BANCO BRA...", "LOTEAMENTOS EXE..."],
    ["Agrupa", "15/12/2026", "MINERAÇÃO CAMPO GRANDE LTDA", "3/7 NF 208005 BICA CORRIDA (DE 1/11 A 15/11)", "1.519,60", "MARKA EMPREEN...", "BANCO BRA...", "LOTEAMENTOS EXE..."],
    ["Agrupa", "15/12/2026", "MINERAÇÃO CAMPO GRANDE LTDA", "2/7 NF 208004 BICA CORRIDA (DE 1/11 A 15/11)", "1.462,40", "MARKA EMPREEN...", "BANCO BRA...", "LOTEAMENTOS EXE..."],
    ["Agrupa", "15/12/2026", "MINERAÇÃO CAMPO GRANDE LTDA", "1/7 NF 208003 BICA CORRIDA (DE 1/11 A 15/11)", "1.551,20", "MARKA EMPREEN...", "BANCO BRA...", "LOTEAMENTOS EXE..."],
    ["A pagar", "15/12/2026", "VASCON MATERIAIS PARA CONSTRUCAO", "NF 89080 ARGAMASSA COLANTE ACIII CINZA", "1.393,50", "KRISTIANE OBRA", "BANCO BRA...", "DESPESAS COM FA..."],
    ["A pagar", "15/12/2026", "VIVO", "INTERNET CASA 211 - PERÍODO 27/10/2026 A 26/11/2026", "99.76", "ELEANOR CRISTI...", "BANCO BRA...", "DESPESAS COM FA..."],
    ["A pagar", "15/12/2026", "PREFEITURA MUNICIPAL DE CAMPO GRANDE", "DARF 2511416 ISSQN", "250.00", "KRISTIANE OBRA", "BANCO BRA...", "ISS RETIDO"]
  ];
  data.forEach((row, rowIndex) => {
    const y = 155 + rowIndex * 34;
    row.forEach((text, colIndex) => words.push(...cell(text, cols[colIndex], y)));
  });

  const { rows, diagnostics } = OcrPrint.parsePrintWords(words, {
    mode: "payments", imageWidth: 1200, imageHeight: 700,
    parseMoneyToCents: FinanceCore.parseMoneyToCents
  });
  assert.equal(rows.length, 13);
  /* Agrupado/Agrupada/Agrupa e A pagar: tudo A Autorizar */
  assert.deepEqual(rows.map((r) => r.status), Array(13).fill("pending"));
  assert.ok(rows.every((r) => !r.statusAssumed));
  assert.ok(rows.every((r) => !r.issues.some((i) =>
    /Confirme|não reconhecida|não lida/.test(i))));
  assert.deepEqual(rows.map((r) => r.dueDate), Array(13).fill("2026-12-15"));
  assert.deepEqual(rows.map((r) => r.amountCents),
    [18500, 9150000, 9995, 163640, 158000, 185440, 155400, 151960,
     146240, 155120, 139350, 9976, 25000]);
  assert.equal(rows[3].supplier, "MINERAÇÃO CAMPO GRANDE LTDA");
  assert.equal(rows[3].history, "7/7 NF 208008 BICA CORRIDA (DE 1/11 A 15/11)");
  /* colunas extras ignoradas, sem contaminar */
  const ignored = diagnostics.ignoredColumns.map((c) => c.label);
  ["Correntista", "Conta", "Plano de Conta"]
    .forEach((label) => assert.ok(ignored.includes(label), `ignorou ${label}`));
  const extracted = rows.map((r) => r.description).join(" ");
  ["KRISTIANE", "KENNETH", "MARKA", "ELEANOR", "BANCO BRA", "DESPESAS", "LOTEAMENTOS"]
    .forEach((extra) => assert.ok(!extracted.includes(extra), `sem contaminar com ${extra}`));
});

test("print 15/12: separador perdido não multiplica por cem", () => {
  /* Teste real do Thiago (13/12/2026, noite) após o PR #14: a
     tela de origem mostra centavos com vírgula ("185,00",
     "91.500,00", "99,95", "1.636,40"...), mas o retorno veio com
     valores cem vezes maiores ("99,95" como 9.995,00, "1.854,40"
     como 185.440,00), o valor da linha 4 não lido ("1.636.40",
     vírgula lida como ponto), fornecedor quebrado ("M NERAÇÃO",
     "JOAQUIM DIAS 8/15SPO", "vivo" minúsculo) e nota "Assumido"
     em todas as linhas. Aqui os tokens crus reproduzem esses
     erros: separador perdido/agrupado sem decimal nas linhas
     multiplicadas e decimal explícito nas que vieram certas. */
  const word = (text, x, y, w) => ({
    text, confidence: 90,
    bbox: { x0: x, y0: y, x1: x + (w || Math.max(14, text.length * 5.5)), y1: y + 14 }
  });
  const cell = (text, x, y) => {
    const out = [];
    let cursor = x;
    String(text).split(/\s+/).filter(Boolean).forEach((token) => {
      const w = Math.max(14, token.length * 5.5);
      out.push(word(token, cursor, y, w));
      cursor += w + 6;
    });
    return out;
  };
  const cols = [15, 110, 190, 470, 790, 850, 950, 1020];
  const headers = ["Situação ..", "Vencimento ..", "Fornecedor", "Histórico",
    "Valor", "Correntista", "Conta", "Plano de Conta"];
  const words = [...cell("Limpar filtros", 15, 80),
    ...cell("Data de vencimento: 15/12/2026 - 15/12/2026", 130, 80),
    ...cell("Registros por página: 100", 470, 80)];
  headers.forEach((header, index) => words.push(...cell(header, cols[index], 120)));
  const data = [
    ["A pagar", "15/12/2026", "METTA HIDRAULICA E ELETRICA LTDA", "NF 369196 JOELHO/LUVA/LAMINA SERRA/ADESIVO", "185.00", "KRISTIANE OBRA", "BANCO BRA...", "DESPESAS COM FA..."],
    ["A pagar", "15/12/2026", "JOAQUIM DIAS 8/15SPO", "NF 58 SUPRESSÃO ARBÓREA, 157 ARVORES", "91.500,00", "KRISTIANE OBRA", "BANCO BRA...", "LOTEAMENTOS EXE..."],
    ["A pagar", "15/12/2026", "vivo", "INTERNET CASA 128 - PERÍODO 27/10/2026 A 26/11/2026", "9.995", "KENNETH COELH...", "BANCO BRA...", "DESPESAS COM FA..."],
    ["Agrupa", "15/12/2026", "M NERAÇÃO CAMPO GRANDE LTDA", "7/7 NF 208008 BICA CORRIDA (DE 1/11 A 15/11)", "1.636.40", "MARKA EMPREEN...", "BANCO BRA...", "LOTEAMENTOS EXE..."],
    ["Agrupa", "15/12/2026", "M NERAÇÃO CAMPO GRANDE LTDA", "6/7 NF 208001 BICA CORRIDA (DE 1/11 A 15/11)", "1.580,00", "MARKA EMPREEN...", "BANCO BRA...", "LOTEAMENTOS EXE..."],
    ["Agrupa", "15/12/2026", "M NERAÇÃO CAMPO GRANDE LTDA", "5/7 NF 208007 BICA CORRIDA (DE 1/11 A 15/11)", "185.440", "MARKA EMPREEN...", "BANCO BRA...", "LOTEAMENTOS EXE..."],
    ["Agrupa", "15/12/2026", "M NERAÇÃO CAMPO GRANDE LTDA", "4/7 NF 208006 BICA CORRIDA (DE 1/11 A 15/11)", "1.554,00", "MARKA EMPREEN...", "BANCO BRA...", "LOTEAMENTOS EXE..."],
    ["Agrupa", "15/12/2026", "M NERAÇÃO CAMPO GRANDE LTDA", "3/7 NF 208005 BICA CORRIDA (DE 1/11 A 15/11)", "151.960", "MARKA EMPREEN...", "BANCO BRA...", "LOTEAMENTOS EXE..."],
    ["Agrupa", "15/12/2026", "M NERAÇÃO CAMPO GRANDE LTDA", "2/7 NF 208004 BICA CORRIDA (DE 1/11 A 15/11)", "146.240", "MARKA EMPREEN...", "BANCO BRA...", "LOTEAMENTOS EXE..."],
    ["Agrupa", "15/12/2026", "M NERAÇÃO CAMPO GRANDE LTDA", "1/7 NF 208003 BICA CORRIDA (DE 1/11 A 15/11)", "1.551,20", "MARKA EMPREEN...", "BANCO BRA...", "LOTEAMENTOS EXE..."],
    ["A pagar", "15/12/2026", "VASCON MATERIAIS PARA CONSTRUCAO", "NF 89080 ARGAMASSA COLANTE ACIII CINZA", "139.350", "KRISTIANE OBRA", "BANCO BRA...", "DESPESAS COM FA..."],
    ["A pagar", "15/12/2026", "vivo", "INTERNET CASA 211 - PERÍODO 27/10/2026 A 26/11/2026", "9.976", "ELEANOR CRISTI...", "BANCO BRA...", "DESPESAS COM FA..."],
    ["A pagar", "15/12/2026", "PREFEITURA MUNICIPAL DE CAMPO GRANDE", "DARF 2511416 ISSQN", "250.00", "KRISTIANE OBRA", "BANCO BRA...", "ISS RETIDO"]
  ];
  data.forEach((row, rowIndex) => {
    const y = 155 + rowIndex * 34;
    row.forEach((text, colIndex) => words.push(...cell(text, cols[colIndex], y)));
  });

  const { rows, diagnostics } = OcrPrint.parsePrintWords(words, {
    mode: "payments", imageWidth: 1200, imageHeight: 700,
    parseMoneyToCents: FinanceCore.parseMoneyToCents
  });
  assert.equal(diagnostics.found, true);
  assert.equal(rows.length, 13);
  /* os 13 valores certos, sem multiplicar por cem e sem perder
     o da linha 4; 91.500,00 explícito continua 91.500,00 */
  assert.deepEqual(rows.map((r) => r.amountCents),
    [18500, 9150000, 9995, 163640, 158000, 185440, 155400, 151960,
     146240, 155120, 139350, 9976, 25000]);
  /* fornecedor inteiro e caixa consistente com a coluna */
  assert.equal(rows[1].supplier, "JOAQUIM DIAS BISPO");
  assert.equal(rows[2].supplier, "VIVO");
  assert.equal(rows[11].supplier, "VIVO");
  assert.ok(rows.slice(3, 10).every(
    (r) => r.supplier === "MINERAÇÃO CAMPO GRANDE LTDA"));
  /* selo reconhecido: A Autorizar sem nota de assumido */
  assert.deepEqual(rows.map((r) => r.status), Array(13).fill("pending"));
  assert.ok(rows.every((r) => !r.statusAssumed));
  assert.deepEqual(rows.map((r) => r.dueDate), Array(13).fill("2026-12-15"));

  /* token com dois pontos: último é o decimal */
  assert.equal(
    OcrPrint._internals.parseAmountCell("1.636.40",
      { parseMoneyToCents: FinanceCore.parseMoneyToCents }).cents, 163640);
  assert.equal(
    OcrPrint._internals.parseAmountCell("91.500.00",
      { parseMoneyToCents: FinanceCore.parseMoneyToCents }).cents, 9150000);
  /* caso anterior com vírgula continua igual */
  assert.equal(
    OcrPrint._internals.parseAmountCell("2.483,00",
      { parseMoneyToCents: FinanceCore.parseMoneyToCents }).cents, 248300);
});

test("fusão: selo reconhecido numa passada tira a nota Assumido", () => {
  const base = {
    dueDate: "2026-12-15", amount: 99.95, amountCents: 9995,
    supplier: "VIVO", history: "INTERNET", description: "VIVO | INTERNET",
    status: "pending", confidence: 90, issues: [], ocrAmountText: "99,95"
  };
  const assumed = { ...base, statusAssumed: true, confidence: 95 };
  const recognized = { ...base, statusAssumed: false, confidence: 80 };
  const merged = OcrPrint.mergeOcrRows([assumed], [recognized]);
  assert.equal(merged.length, 1);
  assert.equal(merged[0].status, "pending");
  assert.ok(!merged[0].statusAssumed);
  /* valor explícito vence o agrupado cem vezes maior */
  const grouped = { ...base, amount: 9995, amountCents: 999500, ocrAmountText: "9.995", confidence: 95 };
  const explicit = { ...base, confidence: 80 };
  const mergedAmount = OcrPrint.mergeOcrRows([grouped], [explicit]);
  assert.equal(mergedAmount[0].amountCents, 9995);
});

test("reteste 15/12: fusão não desfaz a correção nem sobra aviso", () => {
  /* Reteste real do Thiago após o PR #15: print legível, mas
     99,76 → R$ 9.976,00, 1.462,40 → R$ 146.240,00 e
     1.854,40 → R$ 185.440,00 COM o aviso "Valor lido sem
     separador de centavos", linha 4 (1.636,40) sem valor e nota
     "Assumido" em todas as linhas. Causas reproduzidas com o
     Tesseract sobre o print: a vírgula some mantendo o ponto de
     milhar ("1.63640", "1.85440") ou some de vez ("146240"); o
     selo "Agrupa" sai como ruído curto ("Em") e "A pagar" lê
     legível. E na fusão, a passada corrigida pelo padrão da
     coluna perdia para a cem vezes maior só pela confiança,
     mantendo o aviso da correção no valor errado. */
  const word = (text, x, y, w) => ({
    text, confidence: 88,
    bbox: { x0: x, y0: y, x1: x + (w || Math.max(14, text.length * 5.5)), y1: y + 14 }
  });
  const cell = (text, x, y) => {
    const out = [];
    let cursor = x;
    String(text).split(/\s+/).filter(Boolean).forEach((token) => {
      const w = Math.max(14, token.length * 5.5);
      out.push(word(token, cursor, y, w));
      cursor += w + 6;
    });
    return out;
  };
  const cols = [15, 110, 190, 470, 790, 850];
  const headers = ["Situação ..", "Vencimento ..", "Fornecedor",
    "Histórico", "Valor", "Correntista"];
  const buildWords = (amounts, badges) => {
    const words = [];
    headers.forEach((header, index) =>
      words.push(...cell(header, cols[index], 120)));
    amounts.forEach((amount, index) => {
      const y = 155 + index * 34;
      words.push(...cell(badges[index], cols[0], y));
      words.push(...cell("15/12/2026", cols[1], y));
      words.push(...cell("FORNECEDOR " + (index + 1) + " LTDA", cols[2], y));
      words.push(...cell("NF " + (1000 + index) + " MATERIAL", cols[3], y));
      words.push(...cell(amount, cols[4], y));
      words.push(...cell("KRISTIANE OBRA", cols[5], y));
    });
    return words;
  };
  const expected = [18500, 9150000, 9995, 163640, 158000, 185440,
    155400, 151960, 146240, 155120, 139350, 9976, 25000];
  /* tokens crus reproduzidos do print: vírgula perdida nas
     linhas 4, 6 e 9; selo Agrupa como "Em" nas linhas 4–10 */
  const amounts = ["185,00", "91.500,00", "99,95", "1.63640",
    "1.580,00", "1.85440", "1.554,00", "1.519,60", "146240",
    "1.551,20", "1.393,50", "99,76", "250,00"];
  const badges = ["A pagar", "A pagar", "A pagar", "Em", "Em", "Em",
    "Em", "Em", "Em", "Em", "A pagar", "A pagar", "A pagar"];
  const parsed = OcrPrint.parsePrintWords(buildWords(amounts, badges), {
    mode: "payments", imageWidth: 1000, imageHeight: 700,
    parseMoneyToCents: FinanceCore.parseMoneyToCents
  });
  assert.equal(parsed.rows.length, 13);
  assert.deepEqual(parsed.rows.map((r) => r.amountCents), expected);
  assert.ok(parsed.rows.every((r) => !r.issues.length),
    "sem aviso indevido: " + JSON.stringify(parsed.rows.map((r) => r.issues)));
  assert.deepEqual(parsed.rows.map((r) => r.status),
    Array(13).fill("pending"));
  assert.ok(parsed.rows.every((r) => !r.statusAssumed),
    "selo legível/consenso da coluna: sem nota de assumido");

  /* fusão: passada corrigida (confiança menor, com o aviso
     legado) contra passada cem vezes maior (confiança maior) —
     o valor corrigido vence e o aviso não sobra */
  const corrected = parsed.rows.map((row) => ({
    ...row, confidence: 80,
    issues: ["Valor lido sem separador de centavos — confira"]
  }));
  const multiplied = parsed.rows.map((row, index) => ({
    ...row, confidence: 96,
    amount: [3, 5, 8, 11].includes(index) ? row.amount * 100 : row.amount,
    amountCents: [3, 5, 8, 11].includes(index)
      ? row.amountCents * 100 : row.amountCents,
    amountSeparatorCorrected: false,
    ocrAmountText: ["163.640", "185.440", "146.240", "9.976"][
      [3, 5, 8, 11].indexOf(index)] || row.ocrAmountText,
    issues: []
  }));
  const merged = OcrPrint.mergeOcrRows(corrected, multiplied);
  assert.equal(merged.length, 13);
  assert.deepEqual(merged.map((r) => r.amountCents), expected);
  assert.ok(merged.every((r) =>
    !r.issues.some((i) => /sem separador de centavos/.test(i))));
  assert.ok(merged.every((r) => !r.statusAssumed));

  /* forma com vírgula perdida e ponto de milhar mantido */
  assert.equal(
    OcrPrint._internals.parseAmountCell("1.63640",
      { parseMoneyToCents: FinanceCore.parseMoneyToCents }).cents, 163640);
  assert.equal(
    OcrPrint._internals.parseAmountCell("1.85440",
      { parseMoneyToCents: FinanceCore.parseMoneyToCents }).cents, 185440);
});

test("centavos da direita para a esquerda: 198,70 certo e Previsto/Previsão A Autorizar", () => {
  /* Teste real do Thiago (13/12/2026, noite): 5 linhas vencendo
     18/12/2026, valores 2.037,50; 198,70; 39.667,49; 7.700,00;
     38.731,81 e situações A pagar/Previsto. Retorno anterior:
     198,70 virou R$ 19.870,00 e Previsto com nota "Assumido".
     Regra dele: "o centavos sempre vai vir inteiro (2 valores),
     então conta o valor da direita para a esquerda" — os dois
     últimos dígitos são os centavos. Aqui a vírgula do 198,70
     some ("19870") e a coluna vizinha cortada deixa resíduo
     depois do valor ("2.037,50 K"), que escondia os centavos
     explícitos das outras linhas. */
  const word = (text, x, y, w) => ({
    text, confidence: 90,
    bbox: { x0: x, y0: y, x1: x + (w || Math.max(14, text.length * 5.5)), y1: y + 14 }
  });
  const cell = (text, x, y) => {
    const out = [];
    let cursor = x;
    String(text).split(/\s+/).filter(Boolean).forEach((token) => {
      const w = Math.max(14, token.length * 5.5);
      out.push(word(token, cursor, y, w));
      cursor += w + 6;
    });
    return out;
  };
  const cols = [15, 110, 190, 470, 790, 850];
  const headers = ["Situação ..", "Vencimento ..", "Fornecedor",
    "Histórico", "Valor", "Correntista"];
  const data = [
    ["A pagar", "PROTEGE PISOS CAMPO GRANE", "FL PENDENTE LOCACAO DA PROTECAO DE PISOS", "2.037,50 K"],
    ["Previsto", "ELOS COMERCIO DE MATERIAIS DE CONSTRUÇÃO LTDA", "NF 550719 RALO/DISCO DIAM/BLOCO ESPUMA", "19870 K"],
    ["Previsão", "SECRETARIA DA RECEITA FEDERAL", "RETENÇÕES CRF/IR S/ NF - 11/2026", "39.667,49 K"],
    ["A pagar", "AUTOMATIQUE MS TECNOLOGIA LTDA", "7/10 AUTOMAÇÃO CASA 403 - DEB. AUT.", "7.700,00 K"],
    ["Previsto", "FINANCIAL IMOBILIÁRIA", "2/3 NF ESTUDO APROVAÇÃO E ADMINISTRAÇÃO", "38.731,81 K"]
  ];
  const words = [];
  headers.forEach((header, index) =>
    words.push(...cell(header, cols[index], 120)));
  data.forEach((row, index) => {
    const y = 155 + index * 34;
    words.push(...cell(row[0], cols[0], y));
    words.push(...cell("18/12/2026", cols[1], y));
    words.push(...cell(row[1], cols[2], y));
    words.push(...cell(row[2], cols[3], y));
    words.push(...cell(row[3], cols[4], y));
  });
  const parsed = OcrPrint.parsePrintWords(words, {
    mode: "payments", imageWidth: 1000, imageHeight: 500,
    parseMoneyToCents: FinanceCore.parseMoneyToCents
  });
  assert.equal(parsed.rows.length, 5);
  assert.deepEqual(parsed.rows.map((r) => r.amountCents),
    [203750, 19870, 3966749, 770000, 3873181]);
  /* Previsto/Previsão = A pagar = A Autorizar, sem nota de
     assumido; DEB. AUT. continua Autorizado */
  assert.deepEqual(parsed.rows.map((r) => r.status),
    ["pending", "pending", "pending", "authorized", "pending"]);
  assert.ok(parsed.rows.every((r) => !r.statusAssumed),
    "situação reconhecida: sem nota de assumido");
  assert.equal(parsed.rows[3].statusFromDebAut, true);
  assert.ok(parsed.rows.every((r) =>
    !r.issues.some((i) => /sem separador de centavos/.test(i))));

  /* fusão com a passada cem vezes maior não desfaz a regra */
  const multiplied = parsed.rows.map((row, index) => ({
    ...row, confidence: 97,
    amount: index === 1 ? row.amount * 100 : row.amount,
    amountCents: index === 1 ? row.amountCents * 100 : row.amountCents,
    amountSeparatorCorrected: false,
    ocrAmountText: index === 1 ? "19.870" : row.ocrAmountText,
    issues: []
  }));
  const merged = OcrPrint.mergeOcrRows(parsed.rows, multiplied);
  assert.deepEqual(merged.map((r) => r.amountCents),
    [203750, 19870, 3966749, 770000, 3873181]);
  assert.ok(merged.every((r) => !r.statusAssumed));

  /* sem padrão de centavos na coluna, inteiro não é dividido:
     a regra não se aplica fora do contexto da coluna */
  assert.equal(
    OcrPrint._internals.parseAmountCell("1234",
      { parseMoneyToCents: FinanceCore.parseMoneyToCents }).cents, 123400);
  assert.equal(
    OcrPrint._internals.parseStatusText("Previsão", "payments").status,
    "pending");
  assert.equal(
    OcrPrint._internals.parseStatusText("Pago", "payments").status,
    "paid");
});

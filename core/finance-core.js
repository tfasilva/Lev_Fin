/* LevFin — núcleo financeiro puro (Fase 2 + histórico semanal).
   Regras de cálculo sem DOM e sem armazenamento, para a tela, o WhatsApp,
   a observação, o PDF e o Excel usarem exatamente o mesmo número, e para
   os testes em Node exercitarem a regra sem executar o app inteiro.

   Dinheiro é sempre centavos inteiros aqui dentro, sem
   arredondamento em nenhuma etapa (exigência do Thiago,
   23/12/2026): valor que não é centavo exato não entra. */
(function (global) {
  "use strict";

  function roundHalfUp(value) {
    return Math.floor(Math.abs(value) + 0.5) * (value < 0 ? -1 : 1);
  }

  /* Parser único de moeda -> centavos inteiros (ou null se inválido).
     - "1.234,56" / "1234,56" / "1,5"  -> vírgula é o decimal
     - "1.234" / "1.234.567"           -> ponto é milhar, valor inteiro
     - "1234.56"                       -> ponto decimal (1-2 casas)
     - "1234"                          -> inteiro em reais (NÃO divide por 100)
     - "1,234"                         -> 3 casas não é centavo exato: null
       (sem arredondamento; "1,230" é exato e vale 123)
     Com { ocr: true }, confusões comuns de leitura (O->0, l/I->1) são aceitas. */
  function parseMoneyToCents(value, options) {
    if (value === null || value === undefined) return null;
    if (typeof value === "number") {
      if (!Number.isFinite(value)) return null;
      const scaled = value * 100;
      const nearest = Math.round(scaled);
      // Float legado de centavo exato (1234.56) volta ao centavo;
      // valor com fração de centavo (1.234) não arredonda: null.
      return Math.abs(scaled - nearest) < 1e-6 && Number.isSafeInteger(nearest)
        ? nearest : null;
    }
    let text = String(value).trim();
    if (!text) return null;
    if (options && options.ocr) text = text.replace(/[Oo]/g, "0").replace(/[lI]/g, "1");
    text = text.replace(/R\$/gi, "").replace(/\s/g, "");
    if (!/^-?[\d.,]+$/.test(text)) return null;
    const negative = text.startsWith("-");
    const body = negative ? text.slice(1) : text;
    let cents = null;
    if (body.includes(",")) {
      const parts = body.split(",");
      if (parts.length !== 2) return null;
      const intPart = parts[0].replace(/\./g, "");
      const decPart = parts[1];
      if (!/^\d+$/.test(intPart) || !/^\d+$/.test(decPart)) return null;
      // Sem arredondamento: casa além da 2ª só entra se for zero.
      if (decPart.length > 2 && /[1-9]/.test(decPart.slice(2))) return null;
      cents = Number(intPart) * 100 + Number(decPart.slice(0, 2).padEnd(2, "0"));
    } else if (/^\d{1,3}(?:\.\d{3})+\.\d{1,2}$/.test(body)) {
      // Milhar já formatado + ponto decimal: "44.806.71" = 44.806,71.
      const at = body.lastIndexOf(".");
      cents = Number(body.slice(0, at).replace(/\./g, "")) * 100 +
        Number(body.slice(at + 1).padEnd(2, "0"));
    } else if (/^\d{1,3}(?:\.\d{3})+$/.test(body)) {
      cents = Number(body.replace(/\./g, "")) * 100;
    } else if (/^\d[\d.]*\.$/.test(body)) {
      // Ponto decimal digitado e ainda sem centavos: "44.806." é o
      // inteiro 44.806 (a máscara mantém o ponto enquanto digita).
      cents = Number(body.replace(/\./g, "")) * 100;
    } else if (/^\d+\.\d{1,2}$/.test(body)) {
      const [intPart, decPart] = body.split(".");
      cents = Number(intPart) * 100 + Number(decPart.padEnd(2, "0"));
    } else if (/^\d+$/.test(body)) {
      cents = Number(body) * 100;
    } else {
      return null;
    }
    if (!Number.isSafeInteger(cents)) return null;
    return negative ? -cents : cents;
  }

  function centsFromValue(value) {
    if (value === null || value === undefined || value === "") return 0;
    const cents = parseMoneyToCents(value);
    return cents === null ? 0 : cents;
  }

  function amountCentsOf(item) {
    if (item && Number.isSafeInteger(item.amountCents)) return item.amountCents;
    return centsFromValue(item ? item.amount : 0);
  }

  function balanceCentsOf(company) {
    if (company && Number.isSafeInteger(company.balanceCents)) return company.balanceCents;
    return centsFromValue(company ? company.balance : 0);
  }

  function formatCentsBR(cents) {
    const value = Number.isSafeInteger(cents) ? cents : roundHalfUp(Number(cents) || 0);
    const negative = value < 0;
    const abs = Math.abs(value);
    const intPart = String(Math.floor(abs / 100)).replace(/\B(?=(\d{3})+(?!\d))/g, ".");
    const decPart = String(abs % 100).padStart(2, "0");
    return "R$ " + (negative ? "-" : "") + intPart + "," + decPart;
  }

  /* Máscara de valores centavos primeiro (pedido do Thiago,
     2026-12-23): digita só dígitos e os dois últimos são os
     centavos — 1 vira R$ 0,01; 12 vira R$ 0,12; 123 vira
     R$ 1,23; 123456 vira R$ 1.234,56, com ponto de milhar,
     milhão, bilhão e assim por diante conforme digita. Colar
     valor já formatado ("1.234,56") ou só dígitos entra
     normalizado do mesmo jeito, porque a máscara lê só os
     dígitos. Apagar recua um dígito por vez, sem prender no
     separador (o valor sempre termina em dígito). Vazio
     continua vazio; zero não trava. Com { prefix: true },
     mostra "R$ " na frente (padrão das caixas de valor). */
  function formatMoneyTyping(value, options) {
    const prefix = options && options.prefix ? "R$ " : "";
    const raw = String(value ?? "");
    const negative = raw.trim().startsWith("-") || raw.includes("R$ -");
    const digits = raw.replace(/\D/g, "").replace(/^0+(?=\d)/, "");
    if (!digits) {
      if (/0/.test(raw)) return prefix + (negative ? "-" : "") + "0,00";
      return negative && raw.includes("-") ? prefix + "-" : "";
    }
    const cents = digits.padStart(3, "0");
    const intPart = cents.slice(0, -2).replace(/\B(?=(\d{3})+(?!\d))/g, ".");
    return prefix + (negative ? "-" : "") + intPart + "," + cents.slice(-2);
  }

  function formatMoneyBR(valueReais) {
    if (valueReais === null || valueReais === undefined || valueReais === "") {
      return "R$ 0,00";
    }
    const cents = parseMoneyToCents(valueReais);
    return formatCentsBR(cents === null ? 0 : cents);
  }

  /* Hora da atualização do saldo: campo novo em ISO; legado
     "DD/MM/AAAA às HH:MM" é interpretado em hora local. */
  function balanceUpdatedAtMs(company) {
    if (!company) return null;
    if (typeof company.balanceUpdatedAtISO === "string") {
      const ms = Date.parse(company.balanceUpdatedAtISO);
      if (!Number.isNaN(ms)) return ms;
    }
    if (typeof company.balanceUpdatedAt === "string") {
      const iso = Date.parse(company.balanceUpdatedAt);
      if (!Number.isNaN(iso) && /T/.test(company.balanceUpdatedAt)) return iso;
      const match = company.balanceUpdatedAt.match(/(\d{2})\/(\d{2})\/(\d{4})(?:\s+às\s+|\s+)(\d{2}):(\d{2})/);
      if (match) {
        return new Date(Number(match[3]), Number(match[2]) - 1, Number(match[1]), Number(match[4]), Number(match[5])).getTime();
      }
    }
    return null;
  }

  function paidAtMs(payment) {
    if (!payment || typeof payment.paidAt !== "string") return null;
    const ms = Date.parse(payment.paidAt);
    return Number.isNaN(ms) ? null : ms;
  }

  /* Saldo anterior só com o tique dele (pedido do Thiago,
     23/12/2026): a caixa "Utilizar saldo anterior" nasce DESTICADA,
     porque às vezes entra/sai dinheiro fora do controle e o saldo
     calculado da semana anterior não bate com o banco — ele digita
     o saldo real manualmente, sem o anterior sobrescrever ao
     recalcular, salvar ou recarregar. Só quando ele tica é que a
     sobra da semana anterior é pré-selecionada como saldo inicial,
     como ponto de partida editável: editar depois do tique NÃO
     destica nem volta sozinho ao valor anterior. O valor do saldo
     anterior disponível fica gravado à parte
     (previousBalanceCents/previousBalanceFromWeekKey) para aparecer
     ao lado da caixa para conferência, mesmo desticado.
     Pré-aplicação antiga automática (PRs #40/#41), sem tique
     gravado, não entra mais: vira só saldo anterior disponível. */
  const PRE_APPLIED_BALANCE_LABEL = "Saldo anterior utilizado — confira/atualize";
  const PRE_APPLIED_ADJUSTED_BALANCE_LABEL =
    "Saldo anterior utilizado e ajustado — confira/atualize";
  const PREVIOUS_BALANCE_NOT_USED_LABEL = "Saldo anterior não utilizado";

  function previousBalanceCandidate(company) {
    if (!company) return null;
    if (Number.isSafeInteger(company.previousBalanceCents) &&
        isValidISODate(company.previousBalanceFromWeekKey)) {
      return {
        cents: company.previousBalanceCents,
        fromWeekKey: weekRangeForISODate(company.previousBalanceFromWeekKey).startDate
      };
    }
    if (isValidISODate(company.balancePreAppliedFromWeekKey)) {
      return {
        cents: Number.isSafeInteger(company.balancePreAppliedCents)
          ? company.balancePreAppliedCents : balanceCentsOf(company),
        fromWeekKey: weekRangeForISODate(company.balancePreAppliedFromWeekKey).startDate
      };
    }
    return null;
  }

  function setPreviousBalanceCandidate(company, cents, fromWeekKey) {
    if (!company || !Number.isSafeInteger(cents) || !isValidISODate(fromWeekKey)) {
      return null;
    }
    company.previousBalanceCents = cents;
    company.previousBalanceFromWeekKey =
      weekRangeForISODate(fromWeekKey).startDate;
    return previousBalanceCandidate(company);
  }

  function usesPreviousBalance(company) {
    return Boolean(company) && company.usePreviousBalance === true &&
      isValidISODate(company.balancePreAppliedFromWeekKey);
  }

  /* Saldo inicial vindo do anterior só existe com o tique dele.
     Editar depois do tique mantém o tique (e pode gravar carimbo de
     atualização do valor real ajustado), por isso o carimbo não
     apaga a origem aqui. */
  function isPreAppliedBalance(company) {
    return usesPreviousBalance(company);
  }

  function previousBalanceWasAdjusted(company) {
    if (!usesPreviousBalance(company)) return false;
    const candidate = previousBalanceCandidate(company);
    return Boolean(candidate) && balanceCentsOf(company) !== candidate.cents;
  }

  function balanceOriginLabel(company) {
    if (!usesPreviousBalance(company)) return "";
    return previousBalanceWasAdjusted(company)
      ? PRE_APPLIED_ADJUSTED_BALANCE_LABEL : PRE_APPLIED_BALANCE_LABEL;
  }

  function previousBalanceChoiceLabel(company) {
    if (usesPreviousBalance(company)) return balanceOriginLabel(company);
    return previousBalanceCandidate(company)
      ? PREVIOUS_BALANCE_NOT_USED_LABEL : "";
  }

  function clearPreAppliedBalance(company) {
    if (!company) return company;
    delete company.balancePreAppliedFromWeekKey;
    delete company.balancePreAppliedCents;
    company.usePreviousBalance = false;
    return company;
  }

  function clearBalanceBeforePrevious(company) {
    if (!company) return company;
    delete company.balanceBeforePreviousCents;
    delete company.balanceBeforePreviousUpdatedAt;
    delete company.balanceBeforePreviousUpdatedAtISO;
    return company;
  }

  /* Normaliza o estado gravado: pré-aplicação automática antiga,
     sem tique, sai do saldo e fica só como valor disponível ao lado
     da caixa. Se ele já tinha editado aquele valor na mão, o valor
     editado fica como saldo informado — nada dele é apagado. */
  function normalizePreviousBalanceChoice(company) {
    if (!company) return company;
    const candidate = previousBalanceCandidate(company);
    if (candidate) {
      setPreviousBalanceCandidate(company, candidate.cents, candidate.fromWeekKey);
    }
    if (company.usePreviousBalance === true) {
      if (candidate) {
        company.balancePreAppliedFromWeekKey = candidate.fromWeekKey;
        company.balancePreAppliedCents = candidate.cents;
      } else {
        company.usePreviousBalance = false;
        delete company.balancePreAppliedFromWeekKey;
        delete company.balancePreAppliedCents;
        clearBalanceBeforePrevious(company);
      }
      return company;
    }
    if (company.usePreviousBalance === false ||
        isValidISODate(company.balancePreAppliedFromWeekKey)) {
      company.usePreviousBalance = false;
    } else {
      delete company.usePreviousBalance;
    }
    if (isValidISODate(company.balancePreAppliedFromWeekKey)) {
      const appliedCents = Number.isSafeInteger(company.balancePreAppliedCents)
        ? company.balancePreAppliedCents : balanceCentsOf(company);
      if (balanceCentsOf(company) === appliedCents &&
          balanceUpdatedAtMs(company) === null) {
        company.balanceCents = 0;
        company.balance = 0;
      }
      delete company.balancePreAppliedFromWeekKey;
      delete company.balancePreAppliedCents;
      clearBalanceBeforePrevious(company);
    }
    return company;
  }

  /* Ticar/desticar a caixa. Ticar pré-seleciona o saldo anterior
     como ponto de partida editável, guardando o saldo que estava
     no campo para desticar sem ajuste devolver o que estava lá.
     Desticar sem ter ajustado remove o anterior; desticar depois
     de ajustar mantém o valor real digitado, só deixa de ser
     "saldo anterior utilizado". */
  function setUsePreviousBalance(company, use, candidateInput) {
    if (!company) return { applied: false, reason: "no-company", cents: 0 };
    normalizePreviousBalanceChoice(company);
    if (candidateInput && Number.isSafeInteger(candidateInput.cents) &&
        isValidISODate(candidateInput.fromWeekKey)) {
      setPreviousBalanceCandidate(
        company, candidateInput.cents, candidateInput.fromWeekKey);
    }
    const candidate = previousBalanceCandidate(company);
    if (!use) {
      const wasUsing = usesPreviousBalance(company);
      const adjusted = previousBalanceWasAdjusted(company);
      company.usePreviousBalance = false;
      delete company.balancePreAppliedFromWeekKey;
      delete company.balancePreAppliedCents;
      if (wasUsing && !adjusted) {
        const restoreCents = Number.isSafeInteger(company.balanceBeforePreviousCents)
          ? company.balanceBeforePreviousCents : 0;
        company.balanceCents = restoreCents;
        company.balance = restoreCents / 100;
        if (company.balanceBeforePreviousUpdatedAt) {
          company.balanceUpdatedAt = company.balanceBeforePreviousUpdatedAt;
        } else delete company.balanceUpdatedAt;
        if (company.balanceBeforePreviousUpdatedAtISO) {
          company.balanceUpdatedAtISO = company.balanceBeforePreviousUpdatedAtISO;
        } else delete company.balanceUpdatedAtISO;
      }
      clearBalanceBeforePrevious(company);
      return {
        applied: false,
        reason: wasUsing ? (adjusted ? "unused-adjusted-kept" : "unused") : "already-unused",
        cents: balanceCentsOf(company),
        availableCents: candidate ? candidate.cents : null,
        fromWeekKey: candidate ? candidate.fromWeekKey : null
      };
    }
    if (!candidate) {
      company.usePreviousBalance = false;
      return {
        applied: false, reason: "no-previous-balance",
        cents: balanceCentsOf(company), availableCents: null, fromWeekKey: null
      };
    }
    if (!usesPreviousBalance(company)) {
      company.balanceBeforePreviousCents = balanceCentsOf(company);
      if (company.balanceUpdatedAt) {
        company.balanceBeforePreviousUpdatedAt = company.balanceUpdatedAt;
      } else delete company.balanceBeforePreviousUpdatedAt;
      if (company.balanceUpdatedAtISO) {
        company.balanceBeforePreviousUpdatedAtISO = company.balanceUpdatedAtISO;
      } else delete company.balanceBeforePreviousUpdatedAtISO;
    }
    company.usePreviousBalance = true;
    company.balanceCents = candidate.cents;
    company.balance = candidate.cents / 100;
    company.balancePreAppliedFromWeekKey = candidate.fromWeekKey;
    company.balancePreAppliedCents = candidate.cents;
    /* Pré-seleção não é saldo atualizado no banco: sem carimbo até
       ele editar/confirmar o valor real. */
    delete company.balanceUpdatedAt;
    delete company.balanceUpdatedAtISO;
    return {
      applied: true, reason: "previous-balance-selected",
      cents: candidate.cents, availableCents: candidate.cents,
      fromWeekKey: candidate.fromWeekKey
    };
  }

  /* Atualizar o saldo (digitar o saldo real do banco, ou saldo
     confirmado vindo do gestão) grava o carimbo. Desticado, o
     anterior nunca volta por cima. Tocado depois do tique, o
     ajuste mantém o tique: preservePreviousChoice guarda a origem
     e o valor anterior disponível para conferência. */
  function markBalanceUpdated(company, cents, updatedAtISO, options) {
    if (!company) return company;
    const opts = options || {};
    const value = Number.isSafeInteger(cents) ? cents : centsFromValue(cents);
    company.balanceCents = value;
    company.balance = value / 100;
    const iso = typeof updatedAtISO === "string" && !Number.isNaN(Date.parse(updatedAtISO))
      ? new Date(updatedAtISO).toISOString() : new Date().toISOString();
    company.balanceUpdatedAtISO = iso;
    if (!(opts.preservePreviousChoice === true && usesPreviousBalance(company))) {
      clearPreAppliedBalance(company);
      clearBalanceBeforePrevious(company);
    }
    return company;
  }

  function isValidISODate(value) {
    if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
    const [y, m, d] = value.split("-").map(Number);
    const date = new Date(Date.UTC(y, m - 1, d));
    return date.getUTCFullYear() === y && date.getUTCMonth() === m - 1 && date.getUTCDate() === d;
  }

  function dateBR(isoDate) {
    if (!isValidISODate(isoDate)) return "|";
    const [year, month, day] = isoDate.split("-");
    return day + "/" + month + "/" + year;
  }

  function inPeriod(date, period) {
    if (!period || !isValidISODate(period.startDate) || !isValidISODate(period.endDate)) return true;
    return isValidISODate(date) && date >= period.startDate && date <= period.endDate;
  }

  function hasPeriod(period) {
    return Boolean(period && isValidISODate(period.startDate) && isValidISODate(period.endDate) && period.startDate <= period.endDate);
  }

  /* Resumo financeiro de uma empresa, em centavos.
     statusKind(payment) -> "paid" | "authorized" | "open" (ou outro = open).
     period {startDate,endDate} filtra de verdade quando válido.

     Regra do saldo (decisão do Thiago, 12/12/2026): o saldo bancário
     lançado já vem com os pagos debitados pelo banco até a hora da
     atualização. Logo:
     - pago até a atualização do saldo: NÃO subtrai de novo;
     - em aberto (a autorizar/autorizado/confirmação): subtrai;
     - virou pago DEPOIS da atualização: continua subtraindo daquele
       saldo até a próxima atualização.
     Pago legado sem paidAt é tratado como já debitado. */
  function companySummary(company, statusKind, period) {
    const kindOf = typeof statusKind === "function" ? statusKind : () => "open";
    const effectivePeriod = hasPeriod(period) ? period : null;
    const balanceCents = balanceCentsOf(company || {});
    const updatedMs = balanceUpdatedAtMs(company || {});
    const summary = {
      balanceCents,
      payableCents: 0,
      paidCents: 0,
      authorizedCents: 0,
      pendingCents: 0,
      openStatusCents: 0,
      paidAlreadyDebitedCents: 0,
      paidAfterBalanceUpdateCents: 0,
      openForBalanceCents: 0,
      receiptsCents: 0,
      receiptsAlreadyInBalanceCents: 0,
      afterOpenCents: 0,
      projectedCents: 0,
      outOfPeriodPayments: 0,
      outOfPeriodReceipts: 0,
      undatedPayments: 0,
      invalidAmounts: 0,
      balanceUpdatedAtMs: updatedMs
    };
    const payments = company && Array.isArray(company.payments) ? company.payments : [];
    payments.forEach((payment) => {
      if (!isValidISODate(payment && payment.dueDate)) summary.undatedPayments += 1;
      if (effectivePeriod && !inPeriod(payment && payment.dueDate, effectivePeriod)) {
        summary.outOfPeriodPayments += 1;
        return;
      }
      const cents = amountCentsOf(payment);
      if (cents < 0) summary.invalidAmounts += 1;
      summary.payableCents += cents;
      const kind = kindOf(payment);
      if (kind === "paid") {
        summary.paidCents += cents;
        const paidMs = paidAtMs(payment);
        if (paidMs !== null && updatedMs !== null && paidMs > updatedMs) {
          summary.paidAfterBalanceUpdateCents += cents;
          summary.openForBalanceCents += cents;
        } else {
          summary.paidAlreadyDebitedCents += cents;
        }
      } else if (kind === "authorized") {
        summary.authorizedCents += cents;
        summary.openStatusCents += cents;
        summary.openForBalanceCents += cents;
      } else {
        summary.pendingCents += cents;
        summary.openStatusCents += cents;
        summary.openForBalanceCents += cents;
      }
    });
    const receipts = company && Array.isArray(company.receipts) ? company.receipts : [];
    receipts.forEach((receipt) => {
      if (effectivePeriod && !inPeriod(receipt && receipt.date, effectivePeriod)) {
        summary.outOfPeriodReceipts += 1;
        return;
      }
      const cents = amountCentsOf(receipt);
      if (cents < 0) summary.invalidAmounts += 1;
      // Recebimento confirmado que já entrou no saldo informado não soma
      // de novo na projeção (espelho da regra dos pagos já debitados).
      // Sem a marca (manual/OCR/Pages), o comportamento é o de sempre.
      if (receipt && receipt.jaNoSaldo === true) summary.receiptsAlreadyInBalanceCents += cents;
      else summary.receiptsCents += cents;
    });
    summary.afterOpenCents = summary.balanceCents - summary.openForBalanceCents;
    summary.projectedCents = summary.afterOpenCents + summary.receiptsCents;
    summary.inconsistent = summary.payableCents !== summary.paidCents + summary.openStatusCents || summary.invalidAmounts > 0;
    return summary;
  }

  function sumSummaries(summaries) {
    const total = {
      balanceCents: 0, payableCents: 0, paidCents: 0, authorizedCents: 0,
      pendingCents: 0, openStatusCents: 0, paidAlreadyDebitedCents: 0,
      paidAfterBalanceUpdateCents: 0, openForBalanceCents: 0, receiptsCents: 0, receiptsAlreadyInBalanceCents: 0,
      afterOpenCents: 0, projectedCents: 0, outOfPeriodPayments: 0,
      outOfPeriodReceipts: 0, undatedPayments: 0, invalidAmounts: 0, inconsistent: false
    };
    (summaries || []).forEach((summary) => {
      Object.keys(total).forEach((key) => {
        if (key === "inconsistent") total.inconsistent = total.inconsistent || Boolean(summary.inconsistent);
        else total[key] += Number(summary[key]) || 0;
      });
    });
    return total;
  }

  /* Saldo corrido por data (observação do saldo): parte do saldo
     bancário atual e, dia a dia, soma o recebimento previsto do
     dia e subtrai o que conta contra o saldo naquele dia (em
     aberto + pago depois da atualização; pago já debitado não
     subtrai de novo). Último dia = saldo projetado com
     recebimentos; sem recebimentos, = saldo após pagamentos em
     aberto. Centavos inteiros, sem arredondamento. */
  function companyDayBalances(company, statusKind, period) {
    const kindOf = typeof statusKind === "function" ? statusKind : () => "open";
    const updatedMs = balanceUpdatedAtMs(company || {});
    const countsAgainstBalance = (payment) => {
      if (kindOf(payment) !== "paid") return true;
      const paidMs = paidAtMs(payment);
      return paidMs !== null && updatedMs !== null && paidMs > updatedMs;
    };
    const payments = company && Array.isArray(company.payments) ? company.payments : [];
    const receipts = company && Array.isArray(company.receipts) ? company.receipts : [];
    const movementDates = [
      ...payments.map((payment) => payment && payment.dueDate),
      ...receipts.map((receipt) => receipt && receipt.date)
    ];
    let runningCents = balanceCentsOf(company || {});
    return detailDates(period, movementDates).map((date) => {
      const dayPayments = payments.filter((payment) => payment && payment.dueDate === date);
      const dayReceipts = receipts.filter((receipt) => receipt && receipt.date === date);
      const payableCents = dayPayments.reduce((sum, payment) => sum + amountCentsOf(payment), 0);
      const openCents = dayPayments.filter(countsAgainstBalance)
        .reduce((sum, payment) => sum + amountCentsOf(payment), 0);
      const receiptCents = dayReceipts.filter((receipt) => receipt.jaNoSaldo !== true)
        .reduce((sum, receipt) => sum + amountCentsOf(receipt), 0);
      runningCents += receiptCents - openCents;
      return {
        date, payments: dayPayments, receipts: dayReceipts,
        payableCents, openCents, receiptCents, balanceAfterCents: runningCents
      };
    });
  }

  function addDaysISO(isoDate, days) {
    const [y, m, d] = isoDate.split("-").map(Number);
    const date = new Date(Date.UTC(y, m - 1, d + days));
    return date.toISOString().slice(0, 10);
  }

  function isWeekendISO(isoDate) {
    if (!isValidISODate(isoDate)) return false;
    const [y, m, d] = isoDate.split("-").map(Number);
    const day = new Date(Date.UTC(y, m - 1, d)).getUTCDay();
    return day === 0 || day === 6;
  }

  /* Datas do detalhe: dias úteis do período (com ou sem movimento, como
     antes) MAIS qualquer dia com movimento dentro do período — incluindo
     sábado/domingo. Assim detalhe e totais reconciliam. */
  /* Sexta-feira da semana (segunda a domingo) da data informada. */
  function fridayOfWeekISO(isoDate) {
    if (!isValidISODate(isoDate)) return null;
    const week = weekRangeForISODate(isoDate);
    return week ? addDaysISO(week.startDate, 4) : null;
  }

  /* Período automático do levantamento (regra do Thiago, 21/12/2026):
     semana útil de segunda a sexta, com a data inicial no dia atual
     (segunda começa segunda; terça começa terça, porque a segunda já
     passou) e a data final na sexta-feira da mesma semana — com ou
     sem lançamento. No sábado/domingo, o período aponta para a
     semana útil seguinte (segunda a sexta). O período é só a janela
     exibida/relatada: o salvamento continua considerando a semana
     toda, sem apagar lançamento de dia já passado. */
  function autoPeriodForWeek(todayISODate) {
    if (!isValidISODate(todayISODate)) return null;
    const week = weekRangeForISODate(todayISODate);
    if (!week) return null;
    if (isWeekendISO(todayISODate)) {
      const startDate = addDaysISO(week.startDate, 7);
      return { startDate, endDate: addDaysISO(startDate, 4) };
    }
    return { startDate: todayISODate, endDate: addDaysISO(week.startDate, 4) };
  }

  /* Período automático de um relatório aberto (regra do Thiago,
     21/12/2026): as datas são as da semana útil à qual o relatório
     pertence, não as da semana de hoje. Relatório da semana atual
     segue a regra do dia (inicial = dia atual, final = sexta);
     relatório de semana que vem abre de segunda a sexta daquela
     semana; relatório de semana já passada abre de segunda a sexta
     da semana passada à qual ele pertencia. weekKey é a segunda da
     semana do relatório (qualquer data daquela semana serve, ela é
     normalizada para a segunda). */
  function autoPeriodForReportWeek(weekKey, todayISODate) {
    if (!isValidISODate(weekKey) || !isValidISODate(todayISODate)) return null;
    const monday = weekRangeForISODate(weekKey).startDate;
    const current = autoPeriodForWeek(todayISODate);
    if (current && weekRangeForISODate(current.startDate).startDate === monday) {
      return current;
    }
    return { startDate: monday, endDate: addDaysISO(monday, 4) };
  }

  function detailDates(period, movementDates) {
    const movements = [...new Set((movementDates || []).filter(isValidISODate))].sort();
    if (!hasPeriod(period)) return movements;
    const dates = new Set(movements.filter((date) => inPeriod(date, period)));
    let cursor = period.startDate;
    let guard = 0;
    while (cursor <= period.endDate && guard < 3662) {
      if (!isWeekendISO(cursor)) dates.add(cursor);
      cursor = addDaysISO(cursor, 1);
      guard += 1;
    }
    return [...dates].sort();
  }

  /* Pendência (proposta da especificação, para o Thiago validar):
     lançamento que não esteja pago, ou recebimento ainda não confirmado.
     Recebimento legado sem o campo confirmed conta como confirmado, para
     dias antigos poderem fechar; recebimento novo nasce não confirmado. */
  function reportPendencies(report, statusKind) {
    const kindOf = typeof statusKind === "function" ? statusKind : () => "open";
    let payments = 0;
    let receipts = 0;
    ((report && report.companies) || []).forEach((company) => {
      (company.payments || []).forEach((payment) => {
        if (kindOf(payment) !== "paid") payments += 1;
      });
      (company.receipts || []).forEach((receipt) => {
        if (receipt && receipt.confirmed === false) receipts += 1;
      });
    });
    return { payments, receipts, total: payments + receipts };
  }

  /* Fechamento: a semana útil só fecha depois da sexta-feira dela.
     Relatório recortado (ex.: só a segunda, tudo pago) continua ativo
     durante a semana — fechar antes da sexta escondia o card da
     semana em curso. Sem pendência e sexta já passada, fecha. */
  function isClosedReport(report, todayISODate, statusKind) {
    if (!report || !isValidISODate(todayISODate)) return false;
    /* Semanas juntas fecham só depois da sexta da última semana. */
    const keys = reportWeekKeysOf(report);
    const monday = keys[keys.length - 1] || null;
    if (!monday) return false;
    if (addDaysISO(monday, 4) >= todayISODate) return false;
    return reportPendencies(report, statusKind).total === 0;
  }

  /* Totais sintéticos congelados no fechamento. */
  function frozenTotalsFor(report, statusKind, periodOf) {
    const summaries = ((report && report.companies) || []).map((company) =>
      companySummary(company, statusKind, typeof periodOf === "function" ? periodOf(company, report) : null));
    const total = sumSummaries(summaries);
    return {
      balanceCents: total.balanceCents,
      payableCents: total.payableCents,
      paidCents: total.paidCents,
      openForBalanceCents: total.openForBalanceCents,
      receiptsCents: total.receiptsCents,
      afterOpenCents: total.afterOpenCents,
      projectedCents: total.projectedCents,
      companies: ((report && report.companies) || []).map((company, index) => ({
        name: String((company && company.name) || ""),
        balanceCents: summaries[index].balanceCents,
        payableCents: summaries[index].payableCents,
        paidCents: summaries[index].paidCents,
        openForBalanceCents: summaries[index].openForBalanceCents,
        receiptsCents: summaries[index].receiptsCents,
        afterOpenCents: summaries[index].afterOpenCents,
        projectedCents: summaries[index].projectedCents
      }))
    };
  }

  /* Semana do histórico fechado: segunda a domingo, agrupando pelo dia
     final do levantamento (endDate). O rótulo usa DD/MM a DD/MM/AAAA. */
  function weekRangeForISODate(isoDate) {
    if (!isValidISODate(isoDate)) return null;
    const [y, m, d] = isoDate.split("-").map(Number);
    const date = new Date(Date.UTC(y, m - 1, d));
    const day = date.getUTCDay(); // 0 domingo ... 6 sábado
    const daysSinceMonday = (day + 6) % 7;
    const startDate = addDaysISO(isoDate, -daysSinceMonday);
    const endDate = addDaysISO(startDate, 6);
    return {
      startDate,
      endDate,
      key: startDate,
      label: "Semana de " + dateBR(startDate).slice(0, 5) + " a " + dateBR(endDate)
    };
  }

  /* Agrupa dias fechados por semana e soma somente os totais sintéticos
     congelados de cada dia. Saldos são somados como "soma dos dias" para
     conferência da semana; o saldo de cada dia continua no seu sintético. */
  function groupClosedReportsByWeek(reports, statusKind, periodOf) {
    const groups = new Map();
    (reports || []).forEach((report) => {
      if (!report || !isValidISODate(report.endDate)) return;
      const week = weekRangeForISODate(report.endDate);
      if (!week) return;
      if (!groups.has(week.key)) {
        groups.set(week.key, {
          ...week,
          reports: [],
          totals: {
            balanceCents: 0, payableCents: 0, paidCents: 0,
            openForBalanceCents: 0, receiptsCents: 0,
            afterOpenCents: 0, projectedCents: 0
          }
        });
      }
      const group = groups.get(week.key);
      group.reports.push(report);
      const fresh = frozenTotalsFor(
        report, statusKind, typeof periodOf === "function" ? (company) => periodOf(company, report) : null);
      const frozen = report.frozenTotals &&
        ["balanceCents", "payableCents", "paidCents", "openForBalanceCents", "receiptsCents"]
          .every((field) => Number(report.frozenTotals[field]) === Number(fresh[field]))
        ? report.frozenTotals : fresh;
      Object.keys(group.totals).forEach((field) => {
        group.totals[field] += Number(frozen && frozen[field]) || 0;
      });
    });
    return [...groups.values()]
      .map((group) => ({
        ...group,
        reports: [...group.reports].sort((a, b) =>
          String(b.endDate).localeCompare(String(a.endDate)) ||
          String(b.savedAt || "").localeCompare(String(a.savedAt || "")))
      }))
      .sort((a, b) => String(b.startDate).localeCompare(String(a.startDate)));
  }

  /* Semana útil do relatório (regra do Thiago, 21/12/2026): segunda a
     sexta. Lançamento de sábado/domingo pertence à semana útil que
     acabou de fechar (a mesma segunda), para não se perder na divisão. */
  function workWeekForISODate(isoDate) {
    const week = weekRangeForISODate(isoDate);
    if (!week) return null;
    return {
      startDate: week.startDate,
      endDate: addDaysISO(week.startDate, 4),
      key: week.key,
      label: "Semana de " + dateBR(week.startDate).slice(0, 5) + " a " + dateBR(addDaysISO(week.startDate, 4))
    };
  }

  /* Conjunto junto EM CIMA (área de trabalho e saídas no modo
     Juntos): um levantamento só, período cobrindo as semanas
     juntas e um saldo compartilhado. Isto NÃO é o formato de
     baixo: ao salvar, o histórico grava separado por semana
     (splitReportByWorkWeek abaixo). */
  function joinedWeeksSegment(report) {
    const clone = (value) => JSON.parse(JSON.stringify(value || {}));
    const keys = reportWeekKeysOf(report);
    const segment = clone(report);
    const itemDates = [];
    segment.companies.forEach((company) => {
      ((company && company.payments) || []).forEach((item) => {
        if (isValidISODate(item && item.dueDate)) itemDates.push(item.dueDate);
      });
      ((company && company.receipts) || []).forEach((item) => {
        if (isValidISODate(item && item.date)) itemDates.push(item.date);
      });
    });
    const starts = [keys[0], segment.startDate, ...itemDates].filter(isValidISODate).sort();
    const ends = [addDaysISO(keys[keys.length - 1], 4), segment.endDate, ...itemDates]
      .filter(isValidISODate).sort();
    segment.startDate = starts[0] < keys[0] ? starts[0] : keys[0];
    segment.endDate = ends[ends.length - 1];
    if (segment.startDate > segment.endDate) segment.endDate = addDaysISO(keys[keys.length - 1], 4);
    segment.weekKey = keys[0];
    segment.weeksMode = "juntas";
    /* Lançamento novo de outra semana dentro do conjunto junta
       aquela semana também. Semana do meio sem lançamento e sem
       escolha não vira semana do conjunto só pelo período. */
    segment.joinedWeekKeys = normalizeWeekKeys([
      ...keys,
      ...itemDates.map((date) => weekRangeForISODate(date).startDate)
    ]);
    delete segment.frozenTotals;
    delete segment.closedAt;
    segment.companies = segment.companies.map((company) => {
      const next = clone(company);
      next.startDate = segment.startDate;
      next.endDate = segment.endDate;
      next.periodManual = true;
      return next;
    });
    return segment;
  }

  /* Divide um levantamento que atravessa mais de uma semana útil em um
     relatório por semana (21/12 a 01/01 vira semana de 21/12 e semana
     de 28/12), cada um só com os lançamentos/recebimentos da sua
     semana — sem duplicar nem perder item: item sem data válida fica
     na primeira semana, item de fim de semana fica na semana dele.
     É o formato de BAIXO (salvar/histórico): mesmo trabalhando
     Juntos em cima compartilhando o saldo, ao salvar fica separado
     por semana, sem card junto lá embaixo (retorno do Thiago,
     22/12/2026). Na divisão do conjunto junto, a primeira semana
     fica com o saldo compartilhado e cada semana seguinte nasce
     DESTICADA: a sobra que ficou para ela (saldo compartilhado
     menos os abertos das semanas anteriores do conjunto; pago já
     debitado não subtrai de novo, recebimento previsto não entra)
     fica só como saldo anterior disponível ao lado da caixa, sem
     entrar no saldo inicial até ele ticar naquela semana.
     Semanas separadas atravessando o período mantêm
     o comportamento de sempre (saldo informado acompanha cada
     semana). Período de cada empresa é recortado para a semana e
     marcado manual quando há divisão, para abrir sem o automático
     puxar para a semana atual. Relatório de uma semana só volta
     inteiro, só ganhando a chave da semana. */
  function splitReportByWorkWeek(report, statusKind) {
    const clone = (value) => JSON.parse(JSON.stringify(value || {}));
    if (!report || !Array.isArray(report.companies)) return [clone(report)];
    const joined = isJoinedWeeksReport(report);
    const kindOf = typeof statusKind === "function" ? statusKind
      : (payment) => payment && payment.status === "paid" ? "paid"
        : payment && payment.status === "authorized" ? "authorized" : "open";
    const movementDates = [];
    report.companies.forEach((company) => {
      ((company && company.payments) || []).forEach((item) => {
        if (isValidISODate(item && item.dueDate)) movementDates.push(item.dueDate);
      });
      ((company && company.receipts) || []).forEach((item) => {
        if (isValidISODate(item && item.date)) movementDates.push(item.date);
      });
    });
    const bounds = [report.startDate, report.endDate, ...movementDates].filter(isValidISODate).sort();
    if (!bounds.length) return [clone(report)];
    const spanStart = bounds[0];
    const spanEnd = bounds[bounds.length - 1];
    let mondays;
    if (joined) {
      /* Só as semanas do conjunto (e semana de lançamento novo
         dentro dele): semana do meio sem escolha nem lançamento
         não nasce card embaixo. */
      mondays = normalizeWeekKeys([
        ...reportWeekKeysOf(report),
        ...movementDates.map((date) => weekRangeForISODate(date).startDate)
      ]);
    } else {
      const firstMonday = weekRangeForISODate(spanStart).startDate;
      const lastMonday = weekRangeForISODate(spanEnd).startDate;
      mondays = [];
      for (let monday = firstMonday; monday <= lastMonday; monday = addDaysISO(monday, 7)) {
        mondays.push(monday);
      }
    }
    const multiWeek = mondays.length > 1;
    return mondays.map((monday, segmentIndex) => {
      const sunday = addDaysISO(monday, 6);
      const friday = addDaysISO(monday, 4);
      const segment = clone(report);
      /* Segmento de baixo nunca é card junto. */
      delete segment.weeksMode;
      delete segment.joinedWeekKeys;
      delete segment.joinedFromReportIds;
      /* Movimento desta semana (sábado/domingo pertencem a ela):
         o segmento cobre do primeiro ao último movimento da semana,
         sem nunca inverter (start <= end). Período começando no
         sábado/domingo não cria segmento invertido da semana que
         fechou: sem movimento nela, o segmento é a semana útil
         (segunda a sexta) e quem salva decide não criar card vazio. */
      const weekMovements = movementDates.filter((date) =>
        weekRangeForISODate(date).startDate === monday).sort();
      let segStart = spanStart > monday ? spanStart : monday;
      let segEnd = spanEnd <= sunday ? spanEnd : friday;
      if (weekMovements.length) {
        if (weekMovements[0] < segStart) segStart = weekMovements[0];
        if (weekMovements[weekMovements.length - 1] > segEnd) {
          segEnd = weekMovements[weekMovements.length - 1];
        }
      }
      if (segStart > segEnd) { segStart = monday; segEnd = friday; }
      segment.startDate = segStart;
      segment.endDate = segEnd;
      segment.weekKey = monday;
      delete segment.frozenTotals;
      delete segment.closedAt;
      segment.companies = (report.companies || []).map((company) => {
        const next = clone(company);
        const inWeek = (date) => isValidISODate(date) &&
          weekRangeForISODate(date).startDate === monday;
        next.payments = ((company && company.payments) || [])
          .filter((item) => inWeek(item && item.dueDate) ||
            (segmentIndex === 0 && !isValidISODate(item && item.dueDate)))
          .map(clone);
        next.receipts = ((company && company.receipts) || [])
          .filter((item) => inWeek(item && item.date) ||
            (segmentIndex === 0 && !isValidISODate(item && item.date)))
          .map(clone);
        /* Período da empresa no segmento = período do segmento
           (expandido, nunca recortado para dentro dele): o sintético
           do card de baixo representa o mesmo conjunto do detalhe,
           incluindo segunda e sábado da semana. A janela de cima
           (dia atual até sexta) continua sendo regra da abertura,
           não do card salvo. */
        next.startDate = segment.startDate;
        next.endDate = segment.endDate;
        if (multiWeek) next.periodManual = true;
        normalizePreviousBalanceChoice(next);
        if (segmentIndex > 0 && (joined || usesPreviousBalance(next))) {
          /* Semana seguinte nasce desticada: a sobra que ficou
             para ela é só o valor disponível ao lado da caixa
             "Utilizar saldo anterior". Sem o tique dele naquela
             semana, o saldo inicial fica zerado para ele digitar
             o saldo real do banco. */
          const previousCompany = clone(company);
          normalizePreviousBalanceChoice(previousCompany);
          previousCompany.payments = ((company && company.payments) || [])
            .filter((item) => !isValidISODate(item && item.dueDate) ||
              weekRangeForISODate(item.dueDate).startDate < monday)
            .map(clone);
          previousCompany.receipts = [];
          const leftover = companySummary(previousCompany, kindOf, null).afterOpenCents;
          next.balanceCents = 0;
          next.balance = 0;
          delete next.balanceUpdatedAt;
          delete next.balanceUpdatedAtISO;
          clearPreAppliedBalance(next);
          clearBalanceBeforePrevious(next);
          setPreviousBalanceCandidate(next, leftover, mondays[segmentIndex - 1]);
        }
        return next;
      });
      return segment;
    });
  }

  /* Onde o relatório salvo mora na tela: semana atual/futura fica em
     "Levantamentos ativos"; quando a semana útil dele já passou
     (sexta-feira anterior a hoje) e ainda há pendência, desce para
     "Dias anteriores com pendência", visível e sem fechar; sem
     pendência e já passado, fecha no histórico semanal de sempre. */
  function reportWeekState(report, todayISODate, statusKind) {
    if (!report || !isValidISODate(todayISODate)) return "active";
    if (isClosedReport(report, todayISODate, statusKind)) return "closed";
    const keys = reportWeekKeysOf(report);
    const monday = keys[keys.length - 1] || null;
    if (monday && addDaysISO(monday, 4) < todayISODate &&
        reportPendencies(report, statusKind).total > 0) {
      return "past-pending";
    }
    return "active";
  }

  function reportHasContent(report) {
    return ((report && report.companies) || []).some((company) =>
      ((company && company.payments) || []).length > 0 ||
      ((company && company.receipts) || []).length > 0 ||
      balanceCentsOf(company || {}) !== 0);
  }

  /* Um relatório por semana útil (21/12/2026): a identidade do
     relatório salvo é a semana, não só o rootId. Rascunho novo
     (Novo/Limpar) perde o rootId e, salvando o mesmo período, nascia
     um segundo card da mesma semana ao lado do preservado — foi a
     duplicação que o Thiago mostrou. As funções abaixo acham o
     relatório da semana para reaproveitar no salvamento e consolidam
     duplicados já gravados no navegador, sem perder lançamento de
     nenhum dos dois: o card com dados prevalece, item idêntico não
     duplica, e o registro substituído continua no histórico/backup,
     só sai da lista. */
  /* weekKey é sempre a segunda-feira da semana: chave gravada fora
     da segunda (legado) normaliza, senão o mesmo relatório da semana
     não casa consigo mesmo na consolidação/reaproveitamento. */
  function reportWeekKeyOf(report) {
    if (!report) return null;
    if (isValidISODate(report.weekKey)) return weekRangeForISODate(report.weekKey).startDate;
    const base = isValidISODate(report.startDate) ? report.startDate
      : (isValidISODate(report.endDate) ? report.endDate : null);
    return base ? weekRangeForISODate(base).startDate : null;
  }

  /* Semanas de um relatório: juntas (escolha dele) trazem
     joinedWeekKeys com as segundas de cada semana; separadas, a
     semana única de sempre. weekKey continua sendo a primeira. */
  function normalizeWeekKeys(keys) {
    return [...new Set((Array.isArray(keys) ? keys : [])
      .filter(isValidISODate)
      .map((key) => weekRangeForISODate(key).startDate))].sort();
  }

  function reportWeekKeysOf(report) {
    if (!report) return [];
    if (report.weeksMode === "juntas") {
      const keys = normalizeWeekKeys(report.joinedWeekKeys);
      if (keys.length >= 2) return keys;
    }
    const single = reportWeekKeyOf(report);
    return single ? [single] : [];
  }

  function isJoinedWeeksReport(report) {
    return Boolean(report) && report.weeksMode === "juntas" &&
      normalizeWeekKeys(report.joinedWeekKeys).length >= 2;
  }

  function weekKeysForPeriod(startDate, endDate) {
    if (!isValidISODate(startDate) || !isValidISODate(endDate) || startDate > endDate) return [];
    const keys = [];
    let monday = weekRangeForISODate(startDate).startDate;
    const last = weekRangeForISODate(endDate).startDate;
    let guard = 0;
    while (monday <= last && guard < 260) {
      keys.push(monday);
      monday = addDaysISO(monday, 7);
      guard += 1;
    }
    return keys;
  }

  /* A caixa Juntos/Separados só abre quando ele está numa semana
     com conteúdo e abre uma semana que ainda não está no
     levantamento de cima. Rascunho vazio não tem o que juntar:
     abrir a outra semana é só abrir (separado). Semana já junta
     com item novo no card também pergunta, para o item novo não
     substituir o conjunto em silêncio. Cancelar não muda nada —
     quem chama só aplica depois da escolha. */
  function openingWeekDecision(input) {
    const opts = input || {};
    const currentWeekKeys = normalizeWeekKeys(opts.currentWeekKeys);
    const targetWeekKeys = normalizeWeekKeys(opts.targetWeekKeys);
    const newWeekKeys = targetWeekKeys.filter((key) => !currentWeekKeys.includes(key));
    const targetSubset = targetWeekKeys.length > 0 && newWeekKeys.length === 0;
    const needsChoice = Boolean(opts.currentHasContent) && targetWeekKeys.length > 0 &&
      (newWeekKeys.length > 0 ||
        (opts.currentJoined === true && targetSubset &&
          (opts.targetAlreadyContained !== true || opts.targetSeparateCard === true)));
    return {
      needsChoice,
      currentWeekKeys,
      targetWeekKeys,
      newWeekKeys,
      reason: !opts.currentHasContent ? "current-empty"
        : !targetWeekKeys.length ? "target-without-week"
        : newWeekKeys.length ? "other-week"
        : needsChoice ? "joined-week-with-new-items"
        : "same-week"
    };
  }

  function reportItemWeekKeys(report) {
    const keys = [];
    ((report && report.companies) || []).forEach((company) => {
      ((company && company.payments) || []).forEach((item) => {
        if (isValidISODate(item && item.dueDate)) {
          keys.push(weekRangeForISODate(item.dueDate).startDate);
        }
      });
      ((company && company.receipts) || []).forEach((item) => {
        if (isValidISODate(item && item.date)) {
          keys.push(weekRangeForISODate(item.date).startDate);
        }
      });
    });
    return normalizeWeekKeys(keys);
  }

  /* Juntos: um levantamento só com os lançamentos/recebimentos das
     duas semanas, sem duplicar item idêntico (união pela
     identidade estável) e compartilhando o saldo de cima — o saldo
     da semana em que ele estava, um só por empresa. Só quando o
     saldo de cima está vazio (sem carimbo, sem valor e sem
     pré-aplicação) o saldo da outra semana é aproveitado, para
     não apagar um saldo atualizado que só existia lá. Período
     cobre da segunda da primeira semana à sexta da última
     (expandido por movimento de fim de semana). Nenhum lançamento
     muda de data/semana: ele continua no vencimento dele. */
  function joinWeekReports(current, target, options) {
    const opts = options || {};
    const currentKeys = normalizeWeekKeys([
      ...reportWeekKeysOf(current),
      ...(isValidISODate(opts.currentWeekKey) ? [opts.currentWeekKey] : []),
      ...weekKeysForPeriod(current && current.startDate, current && current.endDate),
      ...reportItemWeekKeys(current)
    ]);
    const targetKeys = normalizeWeekKeys([
      ...reportWeekKeysOf(target),
      ...(isValidISODate(opts.targetWeekKey) ? [opts.targetWeekKey] : []),
      ...weekKeysForPeriod(target && target.startDate, target && target.endDate),
      ...reportItemWeekKeys(target)
    ]);
    const joinedWeekKeys = normalizeWeekKeys([...currentKeys, ...targetKeys]);
    const merged = mergeReportItems(current || {}, target || {}).report;
    const currentCompanyCount = ((current && current.companies) || []).length;
    const targetCompanies = (target && target.companies) || [];
    targetCompanies.forEach((targetCompany) => {
      const mergedCompany = matchCompanyForMerge(
        merged.companies || [], targetCompany, targetCompanies.length, currentCompanyCount);
      if (!mergedCompany) return;
      normalizePreviousBalanceChoice(mergedCompany);
      normalizePreviousBalanceChoice(targetCompany);
      const topHasBalance = balanceUpdatedAtMs(mergedCompany) !== null ||
        balanceCentsOf(mergedCompany) !== 0 || isPreAppliedBalance(mergedCompany);
      const targetHasBalance = balanceUpdatedAtMs(targetCompany) !== null ||
        balanceCentsOf(targetCompany) !== 0 || isPreAppliedBalance(targetCompany);
      if (!topHasBalance && targetHasBalance) {
        copyCompanyBalanceFields(mergedCompany, targetCompany);
      } else if (!previousBalanceCandidate(mergedCompany) &&
          previousBalanceCandidate(targetCompany)) {
        const candidate = previousBalanceCandidate(targetCompany);
        setPreviousBalanceCandidate(mergedCompany, candidate.cents, candidate.fromWeekKey);
      }
    });
    merged.weeksMode = "juntas";
    merged.joinedWeekKeys = joinedWeekKeys;
    merged.weekKey = joinedWeekKeys[0] || merged.weekKey;
    delete merged.splitGroupId;
    delete merged.frozenTotals;
    delete merged.closedAt;
    const joinedFrom = [
      ...((current && current._joinedFromReportIds) || []),
      ...((target && target._joinedFromReportIds) || []),
      current && current.id,
      target && target.id
    ].filter((id) => id !== null && id !== undefined && id !== "");
    merged._joinedFromReportIds = [...new Set(joinedFrom.map(String))]
      .map((id) => (/^\d+$/.test(id) ? Number(id) : id));
    /* Normaliza período/empresas como conjunto de cima (um só,
       saldo compartilhado); separar por semana é só ao salvar. */
    return joinedWeeksSegment(merged);
  }

  /* Sobra da semana anterior por empresa: saldo final dela após os
     abertos (afterOpenCents — pago na atualização não subtrai de
     novo, aberto subtrai, pago depois da atualização conta contra
     aquele saldo; recebimento previsto NÃO entra, a projeção com
     recebimentos continua separada). */
  function previousWeekLeftover(previousReport, targetCompany, statusKind, targetCompanyCount) {
    if (!previousReport || !targetCompany) return null;
    const previousCompanies = previousReport.companies || [];
    const previousCompany = matchCompanyForMerge(
      previousCompanies, targetCompany, targetCompanyCount || 1, previousCompanies.length);
    if (!previousCompany) return null;
    const summary = companySummary(
      previousCompany, statusKind, historyCompanyPeriod(previousCompany, previousReport));
    return { cents: summary.afterOpenCents, company: previousCompany, summary };
  }

  /* Separados: cada semana seu relatório. A sobra da semana
     anterior é calculada e fica disponível ao lado da caixa
     "Utilizar saldo anterior", mas NÃO entra sozinha: a caixa
     nasce desticada e ele digita o saldo real do banco, porque
     movimento fora do controle pode fazer o calculado não bater.
     Só escolha já ticada e salva naquela semana pré-seleciona o
     anterior; se ele ajustou depois do tique, o ajuste fica e só
     o valor disponível é conferido de novo. Saldo atualizado ou
     informado desticado nunca é sobrescrito aqui. */
  function preparePreviousBalance(company, previousReport, statusKind, companyCount) {
    if (!company) {
      return { applied: false, reason: "no-company", cents: 0, availableCents: null };
    }
    normalizePreviousBalanceChoice(company);
    const leftover = previousWeekLeftover(
      previousReport, company, statusKind, companyCount || 1);
    if (!leftover) {
      const candidate = previousBalanceCandidate(company);
      return {
        applied: usesPreviousBalance(company),
        reason: candidate ? "previous-balance-kept" : "no-previous-week",
        cents: balanceCentsOf(company),
        availableCents: candidate ? candidate.cents : null,
        fromWeekKey: candidate ? candidate.fromWeekKey : null
      };
    }
    const fromWeekKey = reportWeekKeysOf(previousReport).slice(-1)[0] || null;
    const wasUsing = usesPreviousBalance(company);
    const wasAdjusted = previousBalanceWasAdjusted(company);
    setPreviousBalanceCandidate(company, leftover.cents, fromWeekKey);
    if (wasUsing && !wasAdjusted) {
      company.balanceCents = leftover.cents;
      company.balance = leftover.cents / 100;
      company.balancePreAppliedFromWeekKey = fromWeekKey;
      company.balancePreAppliedCents = leftover.cents;
      delete company.balanceUpdatedAt;
      delete company.balanceUpdatedAtISO;
      return {
        applied: true, reason: "previous-balance-selected",
        cents: leftover.cents, availableCents: leftover.cents, fromWeekKey
      };
    }
    if (wasUsing && wasAdjusted) {
      company.balancePreAppliedFromWeekKey = fromWeekKey;
      company.balancePreAppliedCents = leftover.cents;
      return {
        applied: true, reason: "previous-balance-adjusted-kept",
        cents: balanceCentsOf(company), availableCents: leftover.cents, fromWeekKey
      };
    }
    company.usePreviousBalance = false;
    delete company.balancePreAppliedFromWeekKey;
    delete company.balancePreAppliedCents;
    clearBalanceBeforePrevious(company);
    return {
      applied: false,
      reason: balanceUpdatedAtMs(company) !== null
        ? "updated-own-balance"
        : balanceCentsOf(company) !== 0
          ? "balance-already-informed" : "previous-balance-not-used",
      cents: balanceCentsOf(company),
      availableCents: leftover.cents,
      fromWeekKey
    };
  }

  function applySeparateWeekBalance(targetReport, previousReport, statusKind) {
    const report = JSON.parse(JSON.stringify(targetReport || {}));
    if (!Array.isArray(report.companies)) report.companies = [];
    const decisions = report.companies.map((company, companyIndex) => ({
      companyIndex,
      ...preparePreviousBalance(
        company, previousReport, statusKind, report.companies.length)
    }));
    return { report, decisions };
  }

  /* Uma semana sozinha a partir de um conjunto junto (abrir aquela
     semana separada pelo período): só os itens dela, sem o saldo
     compartilhado. Na primeira semana, o saldo do conjunto é o
     saldo dela; da segunda em diante, a caixa nasce desticada e a
     sobra fica só disponível para conferência. Sem statusKind,
     quem chama prepara com applySeparateWeekBalance. */
  function extractWeekReport(report, weekKey, statusKind) {
    if (!report || !isValidISODate(weekKey)) return null;
    const monday = weekRangeForISODate(weekKey).startDate;
    const friday = addDaysISO(monday, 4);
    const keys = reportWeekKeysOf(report);
    const segment = JSON.parse(JSON.stringify(report));
    delete segment.weeksMode;
    delete segment.joinedWeekKeys;
    delete segment.splitGroupId;
    delete segment.frozenTotals;
    delete segment.closedAt;
    segment.startDate = monday;
    segment.endDate = friday;
    segment.weekKey = monday;
    segment.companies = (segment.companies || []).map((company) => {
      const next = { ...company };
      const inWeek = (date) => isValidISODate(date) &&
        weekRangeForISODate(date).startDate === monday;
      next.payments = (company.payments || []).filter((item) => inWeek(item && item.dueDate));
      next.receipts = (company.receipts || []).filter((item) => inWeek(item && item.date));
      next.startDate = monday;
      next.endDate = friday;
      next.periodManual = true;
      normalizePreviousBalanceChoice(next);
      if (keys[0] !== monday) {
        next.balanceCents = 0;
        next.balance = 0;
        delete next.balanceUpdatedAt;
        delete next.balanceUpdatedAtISO;
        clearPreAppliedBalance(next);
        clearBalanceBeforePrevious(next);
        delete next.previousBalanceCents;
        delete next.previousBalanceFromWeekKey;
      }
      return next;
    });
    if (typeof statusKind === "function" && keys[0] !== monday) {
      const throughPrevious = reportThroughWeek(report, addDaysISO(monday, -7));
      if (throughPrevious) {
        return applySeparateWeekBalance(segment, throughPrevious, statusKind).report;
      }
    }
    return segment;
  }

  /* Conjunto até uma semana (para a sobra da semana anterior que
     só existe dentro de um levantamento junto): saldo do conjunto
     menos os abertos até o fim daquela semana. */
  function reportThroughWeek(report, weekKey) {
    if (!report || !isValidISODate(weekKey)) return null;
    const monday = weekRangeForISODate(weekKey).startDate;
    const sunday = addDaysISO(monday, 6);
    const keys = reportWeekKeysOf(report).filter((key) => key <= monday);
    if (!keys.length) return null;
    const segment = JSON.parse(JSON.stringify(report));
    segment.startDate = keys[0];
    segment.endDate = addDaysISO(monday, 4);
    segment.weekKey = keys[0];
    if (keys.length >= 2) {
      segment.weeksMode = "juntas";
      segment.joinedWeekKeys = keys;
    } else {
      delete segment.weeksMode;
      delete segment.joinedWeekKeys;
    }
    delete segment.frozenTotals;
    delete segment.closedAt;
    segment.companies = (segment.companies || []).map((company) => {
      const next = { ...company };
      next.payments = (company.payments || []).filter((item) =>
        !isValidISODate(item && item.dueDate) || item.dueDate <= sunday);
      next.receipts = (company.receipts || []).filter((item) =>
        !isValidISODate(item && item.date) || item.date <= sunday);
      next.startDate = segment.startDate;
      next.endDate = segment.endDate;
      next.periodManual = true;
      return next;
    });
    return segment;
  }

  /* Saídas (WhatsApp/PDF/Excel) leem o modo escolhido EM CIMA:
     juntas = um bloco só cobrindo as semanas, saldo compartilhado;
     separadas = um bloco por semana com movimento, como antes.
     Separar por semana é o salvamento/histórico de baixo, não a
     saída de cima. */
  function reportOutputSegments(report) {
    if (isJoinedWeeksReport(report)) return [joinedWeeksSegment(report)];
    const segments = splitReportByWorkWeek(report);
    const withItems = segments.filter((segment) => reportItemCount(segment) > 0);
    return withItems.length ? withItems : segments.slice(0, 1);
  }

  /* Período da empresa para o sintético do card de baixo: cobre os
     movimentos da semana do relatório (segunda e sábado entram),
     mesmo se o período gravado da empresa era a janela recortada de
     cima (terça a sexta). Item de outra semana não entra aqui — ele
     mora no card da semana dele. Sem movimento, vale o período
     gravado/empresa ou a semana útil do relatório. */
  function historyCompanyPeriod(company, report) {
    /* Semanas juntas: o sintético cobre da primeira à última. */
    const keys = reportWeekKeysOf(report);
    const monday = keys[0] || null;
    const sunday = keys.length ? addDaysISO(keys[keys.length - 1], 6) : null;
    const itemDates = [
      ...((company && company.payments) || []).map((item) => item && item.dueDate),
      ...((company && company.receipts) || []).map((item) => item && item.date)
    ].filter((date) => isValidISODate(date) &&
      (!monday || (date >= monday && date <= sunday))).sort();
    const starts = [company && company.startDate, report && report.startDate, itemDates[0]]
      .filter(isValidISODate);
    const ends = [company && company.endDate, report && report.endDate,
      itemDates[itemDates.length - 1]].filter(isValidISODate);
    let startDate = starts.length ? starts.sort()[0] : monday;
    let endDate = ends.length ? ends.sort()[ends.length - 1]
      : (keys.length ? addDaysISO(keys[keys.length - 1], 4) : null);
    if (monday && startDate < monday) startDate = monday;
    if (sunday && endDate > sunday) endDate = sunday;
    if (!startDate || !endDate || startDate > endDate) {
      if (!monday) return null;
      return { startDate: monday, endDate: addDaysISO(keys[keys.length - 1], 4) };
    }
    return { startDate, endDate };
  }

  function reportItemCount(report) {
    return ((report && report.companies) || []).reduce((sum, company) =>
      sum + ((company && company.payments) || []).length +
      ((company && company.receipts) || []).length, 0);
  }

  function isSupersededReport(report) {
    return Boolean(report) &&
      (report.supersededBySplit === true || report.supersededByConsolidation === true ||
        report.supersededByJoin === true);
  }

  /* Relatório vigente da semana do segmento, para salvar como nova
     versão dele em vez de criar outro card. Entre duplicados ainda
     não consolidados, o com mais lançamentos vence. */
  function findWeekReportToReuse(reports, segment) {
    const weekKey = reportWeekKeyOf(segment);
    if (!weekKey) return null;
    /* Semanas juntas são um levantamento só: salvar separado não
       reaproveita (nem desfaz) o card junto, e salvar junto só
       reaproveita card junto das mesmas semanas. */
    const segmentJoined = isJoinedWeeksReport(segment);
    const segmentKeys = reportWeekKeysOf(segment).join(",");
    const candidates = (reports || []).filter((report) =>
      !isSupersededReport(report) && reportWeekKeyOf(report) === weekKey &&
      (segmentJoined
        ? isJoinedWeeksReport(report) && reportWeekKeysOf(report).join(",") === segmentKeys
        : !isJoinedWeeksReport(report)));
    if (!candidates.length) return null;
    const latestByRoot = new Map();
    candidates.forEach((report) => {
      const root = String(report.rootId || report.id);
      const current = latestByRoot.get(root);
      if (!current || (report.version || 1) > (current.version || 1) ||
          ((report.version || 1) === (current.version || 1) &&
            String(report.savedAt || "") > String(current.savedAt || ""))) {
        latestByRoot.set(root, report);
      }
    });
    /* Primário/saldo pela versão mais nova, não pela quantidade de
       itens: card antigo com mais itens não pode esconder o saldo
       novo do card recente (a união traz os itens que faltam). */
    return [...latestByRoot.values()].sort((a, b) =>
      String(b.savedAt || "").localeCompare(String(a.savedAt || "")) ||
      (b.version || 1) - (a.version || 1) ||
      reportItemCount(b) - reportItemCount(a))[0] || null;
  }

  /* Identidade estável do lançamento para união de relatórios da
     mesma semana: mesmo item evoluído (aberto -> autorizado -> pago,
     método/remessa definidos, recebimento confirmado) é UM item só —
     situação, método, data da remessa e paidAt não fazem parte da
     identidade, senão a cópia preservada aberta duplicava o item já
     pago no card consolidado. Vínculo de origem do gestão, quando
     existe, é a identidade mais forte. Multiplicidade é respeitada
     por contagem: dois itens idênticos legítimos continuam dois. */
  function itemIdentityKey(item, field) {
    if (!item || typeof item !== "object") return JSON.stringify(item);
    const origin = externalOriginKey(item);
    if (origin) return "origem:" + origin;
    const date = field === "receipts" ? (item.date || "") : (item.dueDate || item.date || "");
    const description = normalizeDescription(
      item.description || composeDetail(item.supplier || "", item.history || ""));
    return JSON.stringify([field || "", date, amountCentsOf(item), description]);
  }

  /* Empresa correspondente na união: casa pelo nome; sem nome, só
     casa com identidade segura (banco igual e único, ou relatório de
     empresa única dos dois lados). Sem nome e sem segurança, NÃO
     casa por índice com outra empresa — fica separada, sem misturar
     lançamento de uma empresa na outra. */
  function matchCompanyForMerge(mergedCompanies, company, sourceCompanyCount, baseCompanyCount) {
    const name = normalizeDescription(company && company.name);
    if (name) {
      return mergedCompanies.find((candidate) =>
        normalizeDescription(candidate && candidate.name) === name) || null;
    }
    const bank = normalizeDescription(company && (company.bankName ?? company.bank));
    if (bank) {
      const candidates = mergedCompanies.filter((candidate) =>
        !normalizeDescription(candidate && candidate.name) &&
        normalizeDescription(candidate && (candidate.bankName ?? candidate.bank)) === bank);
      if (candidates.length === 1) return candidates[0];
      return null;
    }
    if (sourceCompanyCount === 1 && baseCompanyCount === 1 && mergedCompanies.length >= 1) {
      return mergedCompanies[0];
    }
    return null;
  }

  function expandCompanyPeriodToItems(company) {
    const dates = [
      ...((company && company.payments) || []).map((item) => item && item.dueDate),
      ...((company && company.receipts) || []).map((item) => item && item.date)
    ].filter(isValidISODate).sort();
    const starts = [company.startDate, dates[0]].filter(isValidISODate).sort();
    const ends = [company.endDate, dates[dates.length - 1]].filter(isValidISODate).sort();
    if (starts.length) company.startDate = starts[0];
    if (ends.length) company.endDate = ends[ends.length - 1];
    if (isValidISODate(company.startDate) && isValidISODate(company.endDate) &&
        company.startDate > company.endDate) {
      const swap = company.startDate;
      company.startDate = company.endDate;
      company.endDate = swap;
    }
  }

  /* Une os itens de `source` em `base` sem perder nem duplicar:
     saldo, identidade e campos da empresa são os de `base` (versão
     mais nova); item que só existe em `source` entra; item evoluído
     não duplica. Períodos do relatório e de cada empresa expandem
     para cobrir o conjunto unido (sintético = detalhe). */
  function mergeReportItems(base, source) {
    const merged = JSON.parse(JSON.stringify(base || {}));
    if (!Array.isArray(merged.companies)) merged.companies = [];
    merged.companies.forEach(normalizePreviousBalanceChoice);
    const baseCompanyCount = merged.companies.length;
    const sourceCompanies = (source && source.companies) || [];
    let contributed = false;
    sourceCompanies.forEach((company) => {
      const target = matchCompanyForMerge(
        merged.companies, company, sourceCompanies.length, baseCompanyCount);
      if (!target) {
        const appended = JSON.parse(JSON.stringify(company));
        normalizePreviousBalanceChoice(appended);
        expandCompanyPeriodToItems(appended);
        merged.companies.push(appended);
        if (reportItemCount({ companies: [company] }) > 0 ||
            balanceCentsOf(company || {}) !== 0) contributed = true;
        return;
      }
      if (!target.name && company.name) target.name = company.name;
      ["payments", "receipts"].forEach((field) => {
        if (!Array.isArray(target[field])) target[field] = [];
        const counts = new Map();
        target[field].forEach((item) => {
          const key = itemIdentityKey(item, field);
          counts.set(key, (counts.get(key) || 0) + 1);
        });
        ((company && company[field]) || []).forEach((item) => {
          const key = itemIdentityKey(item, field);
          if (counts.get(key)) counts.set(key, counts.get(key) - 1);
          else {
            target[field].push(JSON.parse(JSON.stringify(item)));
            contributed = true;
          }
        });
      });
      const beforeStart = target.startDate;
      const beforeEnd = target.endDate;
      const starts = [target.startDate, company.startDate].filter(isValidISODate).sort();
      const ends = [target.endDate, company.endDate].filter(isValidISODate).sort();
      if (starts.length) target.startDate = starts[0];
      if (ends.length) target.endDate = ends[ends.length - 1];
      expandCompanyPeriodToItems(target);
      if (target.startDate !== beforeStart || target.endDate !== beforeEnd) {
        contributed = true;
      }
    });
    merged.companies.forEach(expandCompanyPeriodToItems);
    const starts = [merged.startDate, source && source.startDate,
      ...merged.companies.map((company) => company.startDate)].filter(isValidISODate).sort();
    const ends = [merged.endDate, source && source.endDate,
      ...merged.companies.map((company) => company.endDate)].filter(isValidISODate).sort();
    if (starts.length && starts[0] < merged.startDate) {
      merged.startDate = starts[0];
      contributed = true;
    }
    if (ends.length && ends[ends.length - 1] > merged.endDate) {
      merged.endDate = ends[ends.length - 1];
      contributed = true;
    }
    if (isValidISODate(merged.startDate) && isValidISODate(merged.endDate) &&
        merged.startDate > merged.endDate) {
      const swap = merged.startDate;
      merged.startDate = merged.endDate;
      merged.endDate = swap;
    }
    const weekKey = reportWeekKeyOf(merged) || reportWeekKeyOf(source);
    if (weekKey) merged.weekKey = weekKey;
    return { report: merged, contributed };
  }

  /* O relatório contém todos os itens de `source` (por identidade
     estável, respeitando multiplicidade e empresa)? Usado para não
     substituir original por segmento que não traz os itens dele. */
  function reportContainsReportItems(report, source) {
    if (!report || !source) return false;
    const baseCompanyCount = (report.companies || []).length;
    return ((source.companies) || []).every((company) => {
      const target = matchCompanyForMerge(
        report.companies || [], company,
        (source.companies || []).length, baseCompanyCount);
      if (!target) return reportItemCount({ companies: [company] }) === 0;
      return ["payments", "receipts"].every((field) => {
        const counts = new Map();
        ((target && target[field]) || []).forEach((item) => {
          const key = itemIdentityKey(item, field);
          counts.set(key, (counts.get(key) || 0) + 1);
        });
        return ((company && company[field]) || []).every((item) => {
          const key = itemIdentityKey(item, field);
          if (!counts.get(key)) return false;
          counts.set(key, counts.get(key) - 1);
          return true;
        });
      });
    });
  }

  function consolidateDuplicateWeekReports(input) {
    const reports = JSON.parse(JSON.stringify(Array.isArray(input) ? input : []));
    let changed = false;
    reports.forEach((report) => {
      (report.companies || []).forEach((company) => {
        const before = JSON.stringify(company);
        normalizePreviousBalanceChoice(company);
        if (JSON.stringify(company) !== before) {
          changed = true;
          delete report.frozenTotals;
        }
      });
    });
    const additions = [];
    let nextId = reports.reduce((max, report) =>
      Math.max(max, Number.isSafeInteger(report.id) ? report.id : 0), 0) + 1;

    const byWeek = new Map();
    reports.forEach((report) => {
      if (isSupersededReport(report)) return;
      const weekKey = reportWeekKeyOf(report);
      if (!weekKey) return;
      /* Card de semanas juntas não se consolida com o card separado
         da primeira semana: são levantamentos diferentes. */
      const groupKey = isJoinedWeeksReport(report)
        ? "juntas:" + reportWeekKeysOf(report).join(",") : weekKey;
      if (!byWeek.has(groupKey)) byWeek.set(groupKey, []);
      byWeek.get(groupKey).push(report);
    });

    byWeek.forEach((weekReports, groupKey) => {
      const weekKey = reportWeekKeyOf(weekReports[0]);
      const roots = new Map();
      weekReports.forEach((report) => {
        const root = String(report.rootId || report.id);
        if (!roots.has(root)) roots.set(root, []);
        roots.get(root).push(report);
      });
      const latestOf = (versions) => [...versions].sort((a, b) =>
        (b.version || 1) - (a.version || 1) ||
        String(b.savedAt || "").localeCompare(String(a.savedAt || "")))[0];

      /* Mesma cadeia: versão mais nova vazia só não esconde a cópia
         PRESERVADA com dados (em cima apaga, embaixo não). Vazia
         legítima, sem preservado por trás, prevalece — ressuscitar
         versão antiga apagada de propósito seria desfazer o apagar. */
      roots.forEach((versions) => {
        const latest = latestOf(versions);
        if (reportItemCount(latest) > 0) return;
        const preservedWithData = versions.filter((report) =>
          report !== latest && reportItemCount(report) > 0 &&
          report.preservedBeforeTopDeletion === true);
        if (!preservedWithData.length) return;
        latest.supersededByConsolidation = true;
        changed = true;
      });

      const activeRoots = [...roots.entries()]
        .map(([root, versions]) => ({
          root,
          versions: versions.filter((report) => !isSupersededReport(report))
        }))
        .filter((entry) => entry.versions.length);
      if (activeRoots.length < 2) return;

      /* Primário = versão mais nova (saldo novo manda); quantidade
         de itens só desempata. Os itens dos demais entram por união. */
      const ranked = activeRoots
        .map((entry) => ({ ...entry, latest: latestOf(entry.versions) }))
        .sort((a, b) =>
          String(b.latest.savedAt || "").localeCompare(String(a.latest.savedAt || "")) ||
          (b.latest.version || 1) - (a.latest.version || 1) ||
          reportItemCount(b.latest) - reportItemCount(a.latest) ||
          Number(b.latest.preservedBeforeTopDeletion === true) -
            Number(a.latest.preservedBeforeTopDeletion === true));
      const primary = ranked[0];
      const others = ranked.slice(1);

      let merged = JSON.parse(JSON.stringify(primary.latest));
      let contributed = false;
      others.forEach(({ latest }) => {
        const result = mergeReportItems(merged, latest);
        merged = result.report;
        if (result.contributed) contributed = true;
        /* Saldo atualizado próprio da semana manda sobre o
           anterior ticado sem ajuste, mesmo se o card ticado é
           mais novo. */
        const balancesBefore = JSON.stringify((merged.companies || [])
          .map((company) => [company.balanceCents, company.balanceUpdatedAtISO,
            company.usePreviousBalance, company.balancePreAppliedFromWeekKey,
            company.previousBalanceCents]));
        preserveUpdatedOwnBalances(merged, latest);
        if (JSON.stringify((merged.companies || [])
            .map((company) => [company.balanceCents, company.balanceUpdatedAtISO,
              company.usePreviousBalance, company.balancePreAppliedFromWeekKey,
              company.previousBalanceCents])) !== balancesBefore) {
          contributed = true;
        }
      });

      const anyPreserved = weekReports.some((report) => report.preservedBeforeTopDeletion === true);
      others.forEach(({ versions, latest }) => {
        versions.forEach((report) => { report.rootId = primary.latest.rootId || primary.latest.id; });
        latest.supersededByConsolidation = true;
      });
      changed = true;

      if (contributed) {
        merged.id = nextId;
        nextId += 1;
        merged.rootId = primary.latest.rootId || primary.latest.id;
        merged.parentId = primary.latest.id;
        merged.version = Math.max(...weekReports.map((report) => report.version || 1)) + 1;
        merged.weekKey = weekKey;
        if (isJoinedWeeksReport(primary.latest)) {
          merged.weeksMode = "juntas";
          merged.joinedWeekKeys = reportWeekKeysOf(primary.latest);
        }
        merged.savedAt = ranked
          .map((entry) => String(entry.latest.savedAt || ""))
          .sort()
          .pop() || merged.savedAt;
        if (anyPreserved) merged.preservedBeforeTopDeletion = true;
        delete merged.frozenTotals;
        delete merged.closedAt;
        additions.push(merged);
      } else if (anyPreserved && !primary.latest.preservedBeforeTopDeletion) {
        primary.latest.preservedBeforeTopDeletion = true;
      }
    });

    /* Card vazio de semana intermediária criado por divisão antiga
       (saldo copiado, nenhum movimento, mesmo grupo de divisão de
       semanas com movimento): sai da lista, continua no backup.
       Card vazio mais novo que os de movimento pode ser saldo
       atualizado de propósito — esse fica. */
    const all = [...additions, ...reports];
    const latestIds = new Set();
    const byRootAll = new Map();
    all.forEach((report) => {
      if (isSupersededReport(report)) return;
      const root = String(report.rootId || report.id);
      const current = byRootAll.get(root);
      if (!current || (report.version || 1) > (current.version || 1) ||
          ((report.version || 1) === (current.version || 1) &&
            String(report.savedAt || "") > String(current.savedAt || ""))) {
        byRootAll.set(root, report);
      }
    });
    byRootAll.forEach((report) => latestIds.add(String(report.id)));
    all.forEach((report) => {
      if (isSupersededReport(report) || !latestIds.has(String(report.id))) return;
      if (reportItemCount(report) > 0 || !report.splitGroupId || isJoinedWeeksReport(report)) return;
      const siblingsWithItems = all.filter((other) =>
        other !== report && !isSupersededReport(other) &&
        String(other.splitGroupId || "") === String(report.splitGroupId) &&
        reportItemCount(other) > 0);
      if (!siblingsWithItems.length) return;
      const newestSiblingSavedAt = siblingsWithItems
        .map((other) => String(other.savedAt || "")).sort().pop() || "";
      if (String(report.savedAt || "") > newestSiblingSavedAt) return;
      report.supersededByConsolidation = true;
      changed = true;
    });

    return { reports: [...additions, ...reports], changed };
  }

  /* Campos de saldo de uma empresa (valor, carimbo, tique do
     saldo anterior e valor disponível andam juntos: nunca misturar
     valor de um com escolha de outro). */
  function copyCompanyBalanceFields(target, source) {
    const sourceCompany = JSON.parse(JSON.stringify(source || {}));
    normalizePreviousBalanceChoice(sourceCompany);
    target.balanceCents = balanceCentsOf(sourceCompany);
    target.balance = target.balanceCents / 100;
    if (sourceCompany.balanceUpdatedAt) target.balanceUpdatedAt = sourceCompany.balanceUpdatedAt;
    else delete target.balanceUpdatedAt;
    if (sourceCompany.balanceUpdatedAtISO) {
      target.balanceUpdatedAtISO = sourceCompany.balanceUpdatedAtISO;
    } else delete target.balanceUpdatedAtISO;
    target.usePreviousBalance = sourceCompany.usePreviousBalance === true;
    const candidate = previousBalanceCandidate(sourceCompany);
    if (candidate) {
      setPreviousBalanceCandidate(target, candidate.cents, candidate.fromWeekKey);
    } else {
      delete target.previousBalanceCents;
      delete target.previousBalanceFromWeekKey;
    }
    if (isPreAppliedBalance(sourceCompany)) {
      target.balancePreAppliedFromWeekKey = sourceCompany.balancePreAppliedFromWeekKey;
      target.balancePreAppliedCents = Number.isSafeInteger(sourceCompany.balancePreAppliedCents)
        ? sourceCompany.balancePreAppliedCents : candidate.cents;
    } else {
      delete target.balancePreAppliedFromWeekKey;
      delete target.balancePreAppliedCents;
      target.usePreviousBalance = false;
    }
    if (Number.isSafeInteger(sourceCompany.balanceBeforePreviousCents)) {
      target.balanceBeforePreviousCents = sourceCompany.balanceBeforePreviousCents;
      if (sourceCompany.balanceBeforePreviousUpdatedAt) {
        target.balanceBeforePreviousUpdatedAt =
          sourceCompany.balanceBeforePreviousUpdatedAt;
      } else delete target.balanceBeforePreviousUpdatedAt;
      if (sourceCompany.balanceBeforePreviousUpdatedAtISO) {
        target.balanceBeforePreviousUpdatedAtISO =
          sourceCompany.balanceBeforePreviousUpdatedAtISO;
      } else delete target.balanceBeforePreviousUpdatedAtISO;
    } else {
      clearBalanceBeforePrevious(target);
    }
    return target;
  }

  /* Saldo atualizado próprio da semana manda sobre o anterior
     ticado sem ajuste: ao gravar embaixo o segmento separado de
     um conjunto junto, empresa cujo card daquela semana já tem
     saldo atualizado desticado mantém o atualizado. Ajuste feito
     depois do tique é valor real digitado e não é apagado aqui. */
  function preserveUpdatedOwnBalances(mergedReport, existingReport) {
    if (!mergedReport || !existingReport) return mergedReport;
    const existingCompanies = existingReport.companies || [];
    (mergedReport.companies || []).forEach((company) => {
      normalizePreviousBalanceChoice(company);
      if (!isPreAppliedBalance(company) || previousBalanceWasAdjusted(company)) return;
      const existing = matchCompanyForMerge(
        existingCompanies, company,
        (mergedReport.companies || []).length, existingCompanies.length);
      if (existing) normalizePreviousBalanceChoice(existing);
      if (existing && balanceUpdatedAtMs(existing) !== null &&
          !usesPreviousBalance(existing)) {
        copyCompanyBalanceFields(company, existing);
      }
    });
    return mergedReport;
  }

  /* Ao salvar separado por semana, a segunda semana em diante
     nasce desticada no segmento. Se o card daquela semana já tinha
     escolha dele — tique, ajuste depois do tique, saldo atualizado
     ou saldo informado desticado — ela é preservada, só conferindo
     o valor anterior disponível contra a sobra atual. */
  function preservePreviousBalanceChoices(segmentReport, existingReport) {
    if (!segmentReport || !existingReport) return segmentReport;
    const existingCompanies = existingReport.companies || [];
    (segmentReport.companies || []).forEach((company) => {
      normalizePreviousBalanceChoice(company);
      const existing = matchCompanyForMerge(
        existingCompanies, company,
        (segmentReport.companies || []).length, existingCompanies.length);
      if (!existing) return;
      normalizePreviousBalanceChoice(existing);
      const candidate = previousBalanceCandidate(company);
      const existingHasChoice = usesPreviousBalance(existing) ||
        balanceUpdatedAtMs(existing) !== null || balanceCentsOf(existing) !== 0;
      if (!existingHasChoice) return;
      copyCompanyBalanceFields(company, existing);
      if (candidate) {
        setPreviousBalanceCandidate(company, candidate.cents, candidate.fromWeekKey);
        if (usesPreviousBalance(company)) {
          company.balancePreAppliedFromWeekKey = candidate.fromWeekKey;
          company.balancePreAppliedCents = candidate.cents;
          if (!previousBalanceWasAdjusted(company)) {
            company.balanceCents = candidate.cents;
            company.balance = candidate.cents / 100;
            delete company.balanceUpdatedAt;
            delete company.balanceUpdatedAtISO;
          }
        }
      }
    });
    return segmentReport;
  }

  /* Card junto já salvo (PR #40) se separa por semana embaixo ao
     carregar/salvar, sem perder lançamento: cada semana vira (ou
     reaproveita) seu card separado — inclusive o card separado
     original que a junção tinha tirado da lista, que volta para a
     lista com os itens unidos — e o card junto sai da lista
     (continua no histórico/backup como substituído). Da segunda
     semana em diante a caixa nasce desticada, com a sobra só
     disponível para conferência; escolha já salva naquela semana
     é preservada. Cópia preservada
     ao apagar em cima continua preservada embaixo, por semana.
     Idempotente: sem card junto visível, nada muda. */
  function separateJoinedReportsBelow(input, statusKind) {
    const reports = JSON.parse(JSON.stringify(Array.isArray(input) ? input : []));
    let changed = false;
    const additions = [];
    let nextId = reports.reduce((max, report) =>
      Math.max(max, Number.isSafeInteger(report.id) ? report.id : 0), 0) + 1;
    const latestOf = (versions) => [...versions].sort((a, b) =>
      (b.version || 1) - (a.version || 1) ||
      String(b.savedAt || "").localeCompare(String(a.savedAt || "")))[0];

    const joinedRoots = new Map();
    reports.forEach((report) => {
      if (!isJoinedWeeksReport(report) || isSupersededReport(report)) return;
      const root = String(report.rootId || report.id);
      if (!joinedRoots.has(root)) joinedRoots.set(root, []);
      joinedRoots.get(root).push(report);
    });

    joinedRoots.forEach((versions, root) => {
      const latest = latestOf(versions);
      /* Versão preservada ao apagar em cima: os itens dela entram
         por união nos cards separados (em cima apaga, embaixo não). */
      let effective = JSON.parse(JSON.stringify(latest));
      let anyPreserved = latest.preservedBeforeTopDeletion === true;
      versions.filter((report) => report !== latest &&
        report.preservedBeforeTopDeletion === true).forEach((preserved) => {
        effective = mergeReportItems(effective, preserved).report;
        effective.weeksMode = "juntas";
        effective.joinedWeekKeys = reportWeekKeysOf(latest);
        anyPreserved = true;
      });
      const segments = splitReportByWorkWeek(effective, statusKind);
      const anyItems = segments.some((segment) => reportItemCount(segment) > 0);

      segments.forEach((segment, segmentIndex) => {
        const segmentEmpty = reportItemCount(segment) === 0;
        /* Card separado da semana para reaproveitar: o vigente da
           semana ou o original que esta junção tirou da lista. */
        const candidates = [...reports, ...additions].filter((report) =>
          !isJoinedWeeksReport(report) &&
          reportWeekKeyOf(report) === segment.weekKey &&
          report.supersededBySplit !== true &&
          report.supersededByConsolidation !== true &&
          (report.supersededByJoin !== true ||
            String(report.joinedIntoRootId || "") === root));
        const byRoot = new Map();
        candidates.forEach((report) => {
          const candidateRoot = String(report.rootId || report.id);
          if (!byRoot.has(candidateRoot)) byRoot.set(candidateRoot, []);
          byRoot.get(candidateRoot).push(report);
        });
        const existing = [...byRoot.values()].map(latestOf)
          .sort((a, b) =>
            Number(b.supersededByJoin !== true) - Number(a.supersededByJoin !== true) ||
            String(b.savedAt || "").localeCompare(String(a.savedAt || "")))[0] || null;

        if (segmentEmpty && !existing &&
            (anyItems || segmentIndex > 0 || !reportHasContent(segment))) {
          return;
        }
        if (!existing) {
          segment.id = nextId;
          nextId += 1;
          segment.rootId = segment.id;
          segment.version = 1;
          segment.splitGroupId = latest.splitGroupId || latest.rootId || latest.id;
          segment.splitFromId = latest.id;
          segment.savedAt = latest.savedAt;
          segment.schemaVersion = 2;
          if (anyPreserved) segment.preservedBeforeTopDeletion = true;
          additions.push(segment);
          changed = true;
          return;
        }
        const wasJoinedFrom = existing.supersededByJoin === true &&
          String(existing.joinedIntoRootId || "") === root;
        const merged = mergeReportItems(existing, segment).report;
        merged.id = existing.id;
        merged.rootId = existing.rootId || existing.id;
        merged.version = existing.version || 1;
        merged.weekKey = segment.weekKey;
        if (!merged.splitGroupId) {
          merged.splitGroupId = latest.splitGroupId || latest.rootId || latest.id;
        }
        merged.savedAt = String(existing.savedAt || "") > String(latest.savedAt || "")
          ? existing.savedAt : latest.savedAt;
        delete merged.weeksMode;
        delete merged.joinedWeekKeys;
        delete merged.joinedFromReportIds;
        delete merged.supersededByJoin;
        delete merged.joinedIntoRootId;
        delete merged.frozenTotals;
        delete merged.closedAt;
        if (anyPreserved || existing.preservedBeforeTopDeletion === true) {
          merged.preservedBeforeTopDeletion = true;
        }
        /* Saldo por empresa: primeira semana = compartilhado,
           salvo saldo atualizado/informado próprio mais novo;
           seguintes nascem desticadas no segmento, preservando
           tique, ajuste ou saldo real já salvos naquela semana. */
        const existingCompanies = existing.companies || [];
        (merged.companies || []).forEach((company) => {
          const segmentCompany = matchCompanyForMerge(
            segment.companies || [], company,
            (merged.companies || []).length, (segment.companies || []).length);
          if (!segmentCompany) return;
          const existingCompany = matchCompanyForMerge(
            existingCompanies, company,
            (merged.companies || []).length, existingCompanies.length);
          if (existingCompany) normalizePreviousBalanceChoice(existingCompany);
          const existingUpdated = existingCompany &&
            balanceUpdatedAtMs(existingCompany) !== null &&
            !usesPreviousBalance(existingCompany);
          const existingNewerInformed = existingCompany &&
            String(existing.savedAt || "") > String(latest.savedAt || "") &&
            (existingUpdated ||
              (balanceCentsOf(existingCompany) !== 0 &&
                !isPreAppliedBalance(existingCompany)));
          if (segmentIndex > 0) {
            copyCompanyBalanceFields(company, segmentCompany);
          } else if (existingCompany && ((existingUpdated && !wasJoinedFrom) ||
              existingNewerInformed)) {
            copyCompanyBalanceFields(company, existingCompany);
          } else {
            copyCompanyBalanceFields(company, segmentCompany);
          }
        });
        if (segmentIndex > 0) preservePreviousBalanceChoices(merged, existing);
        Object.keys(existing).forEach((key) => { delete existing[key]; });
        Object.assign(existing, merged);
        changed = true;
      });

      /* O card junto (todas as versões da cadeia) sai da lista e
         continua no histórico/backup como substituído pela
         separação por semana. */
      reports.forEach((report) => {
        if (String(report.rootId || report.id) === root &&
            isJoinedWeeksReport(report) && report.supersededBySplit !== true) {
          report.supersededBySplit = true;
          changed = true;
        }
      });
    });

    return { reports: [...additions, ...reports], changed };
  }

  /* Botão Salvar/Atualizar/Salvo fiel ao histórico (pedido do
     Thiago, 23/12/2026): compara os segmentos por semana que o
     salvamento gravaria com os cards vigentes do histórico.
     Autosave do rascunho não conta como salvo no histórico;
     desfazer a alteração até voltar ao gravado volta para Salvo.
     Metadados de versão/carimbo de cópia não sujam o estado. */
  const SAVE_STATE_VOLATILE_KEYS = new Set([
    "id", "rootId", "parentId", "version", "savedAt", "schemaVersion",
    "splitGroupId", "splitFromId", "weekKey", "frozenTotals", "closedAt",
    "preservedBeforeTopDeletion", "supersededBySplit",
    "supersededByConsolidation", "supersededByJoin", "joinedIntoRootId",
    "_storage", "_reopenedFrom", "_workDateISO", "_reportWeekKey",
    "_joinedFromReportIds", "_rejectedPayments", "_rejectedReceipts"
  ]);

  function canonicalSaveValue(value) {
    if (Array.isArray(value)) return value.map(canonicalSaveValue);
    if (!value || typeof value !== "object") {
      return Object.is(value, -0) ? 0 : value;
    }
    const out = {};
    Object.keys(value).sort().forEach((key) => {
      if (SAVE_STATE_VOLATILE_KEYS.has(key) || value[key] === undefined) return;
      out[key] = canonicalSaveValue(value[key]);
    });
    return out;
  }

  function canonicalSaveItem(item) {
    const next = JSON.parse(JSON.stringify(item || {}));
    if (Number.isSafeInteger(next.amountCents)) {
      next.amount = next.amountCents / 100;
    }
    /* Causa do botão preso em Atualizar (23/12/2026): renderizar a
       linha adiciona supplier/history ao item do rascunho, mas o
       histórico normalizado guardava só a description montada.
       Comparar os dois lados na mesma forma — partes derivadas da
       descrição quando faltam — senão o mesmo conteúdo acusa
       diferença fantasma para sempre e nunca volta para Salvo. */
    const parts = next.supplier !== undefined || next.history !== undefined
      ? { supplier: next.supplier || "", history: next.history || "" }
      : splitDetailParts(next.description || "");
    next.supplier = normalizeDetailSeparators(parts.supplier);
    next.history = normalizeDetailSeparators(parts.history);
    next.description = composeDetail(next.supplier, next.history);
    /* Opcionais vazios que a normalização do histórico descarta
       não são alteração: manualType "" e jaNoSaldo falso somem
       dos dois lados; carimbos valem pelo instante, não pelo
       formato gravado. */
    if (!next.manualType) delete next.manualType;
    if (next.jaNoSaldo !== true) delete next.jaNoSaldo;
    if (typeof next.confirmed !== "boolean") delete next.confirmed;
    ["paidAt", "confirmedAt", "createdAt"].forEach((key) => {
      if (next[key] === undefined) return;
      const parsed = typeof next[key] === "string" ? Date.parse(next[key]) : NaN;
      if (Number.isNaN(parsed)) delete next[key];
      else next[key] = new Date(parsed).toISOString();
    });
    return canonicalSaveValue(next);
  }

  function canonicalSaveCompany(company, report) {
    const next = JSON.parse(JSON.stringify(company || {}));
    normalizePreviousBalanceChoice(next);
    next.balanceCents = balanceCentsOf(next);
    next.balance = next.balanceCents / 100;
    next.usePreviousBalance = usesPreviousBalance(next);
    delete next.copiedAtISO;
    delete next._rejectedPayments;
    delete next._rejectedReceipts;
    if (next.periodManual !== true) {
      delete next.startDate;
      delete next.endDate;
      delete next.periodManual;
    }
    if (!next.referenceTime && report && report.referenceTime) {
      next.referenceTime = report.referenceTime;
    }
    next.payments = (next.payments || []).map(canonicalSaveItem);
    next.receipts = (next.receipts || []).map(canonicalSaveItem);
    return canonicalSaveValue(next);
  }

  function canonicalSaveReport(report) {
    const source = report || {};
    const companies = source.companies || [];
    let startDate = source.startDate || "";
    let endDate = source.endDate || "";
    /* Período automático da abertura (dia atual até sexta) não é
       alteração do card salvo segunda-sexta. Período manual conta. */
    if (companies.length &&
        companies.every((company) => !company || company.periodManual !== true)) {
      const weekKey = reportWeekKeyOf(source);
      if (weekKey) {
        startDate = weekKey;
        endDate = addDaysISO(weekKey, 4);
      }
    }
    return JSON.stringify(canonicalSaveValue({
      startDate,
      endDate,
      referenceTime: source.referenceTime || "",
      companies: companies.map((company) =>
        canonicalSaveCompany(company, source))
    }));
  }

  function saveButtonState(draft, historyInput, statusKind) {
    const base = JSON.parse(JSON.stringify(draft || {}));
    delete base._storage;
    delete base._reopenedFrom;
    delete base._workDateISO;
    delete base._reportWeekKey;
    const joinedDraft = isJoinedWeeksReport(base);
    const joinedFromIds = joinedDraft
      ? [...new Set([...(base._joinedFromReportIds || []),
          ...(base.joinedFromReportIds || [])]
          .filter((id) => id !== null && id !== undefined && id !== "")
          .map(String))]
      : [];
    delete base._joinedFromReportIds;
    const segments = splitReportByWorkWeek(base, statusKind);
    const separated = separateJoinedReportsBelow(
      Array.isArray(historyInput) ? historyInput : [], statusKind);
    const history = consolidateDuplicateWeekReports(separated.reports).reports;
    const splitGroupId = segments.length > 1
      ? (base.splitGroupId || base.rootId || base.id || null)
      : (base.splitGroupId || null);
    const anySegmentHasItems = segments.some((segment) =>
      reportItemCount(segment) > 0);
    let pending = false;
    let hasExisting = false;
    const details = [];

    segments.forEach((segment, segmentIndex) => {
      delete segment.weeksMode;
      delete segment.joinedWeekKeys;
      delete segment.joinedFromReportIds;
      const byIdentity = segments.length > 1
        ? (splitGroupId ? history.filter((report) =>
            String(report.splitGroupId || "") === String(splitGroupId) &&
            reportWeekKeyOf(report) === segment.weekKey &&
            !isSupersededReport(report))
            .sort((a, b) => (b.version || 1) - (a.version || 1) ||
              String(b.savedAt || "").localeCompare(String(a.savedAt || "")))[0] || null : null)
        : (base.id !== null && base.id !== undefined
            ? history.find((report) => String(report.id) === String(base.id) &&
                reportWeekKeyOf(report) === segment.weekKey &&
                !isSupersededReport(report)) || null
            : null);
      const existing = byIdentity || findWeekReportToReuse(history, segment);
      const foundByWeekReuse = Boolean(existing && !byIdentity);
      const segmentEmpty = reportItemCount(segment) === 0;
      if (segmentEmpty && !existing &&
          ((anySegmentHasItems && segments.length > 1) ||
           (!anySegmentHasItems && segmentIndex > 0))) {
        details.push({ weekKey: segment.weekKey || null, pending: false,
          existingId: null, skipped: true });
        return;
      }
      if (existing) hasExisting = true;
      if (segmentEmpty && !existing && !reportHasContent(segment)) {
        pending = true;
        details.push({ weekKey: segment.weekKey || null, pending: true,
          existingId: null, skipped: false });
        return;
      }
      let toSave = segment;
      if (existing && (foundByWeekReuse || segmentEmpty)) {
        toSave = mergeReportItems(segment, existing).report;
        delete toSave.weeksMode;
        delete toSave.joinedWeekKeys;
        delete toSave.joinedFromReportIds;
      }
      if (segmentIndex > 0 && existing) {
        preservePreviousBalanceChoices(toSave, existing);
      }
      if (joinedDraft && existing &&
          !joinedFromIds.includes(String(existing.id)) &&
          !joinedFromIds.includes(String(existing.rootId || existing.id))) {
        preserveUpdatedOwnBalances(toSave, existing);
      }
      const segmentPending = !existing ||
        canonicalSaveReport(existing) !== canonicalSaveReport(toSave);
      if (segmentPending) pending = true;
      details.push({ weekKey: segment.weekKey || null,
        pending: segmentPending,
        existingId: existing ? existing.id : null, skipped: false });
    });

    return {
      state: !pending ? "saved" : hasExisting ? "update" : "save",
      pending,
      hasExisting,
      segments: details
    };
  }

  /* Virada do dia: rascunho de dia anterior é salvo no histórico/backup e a
     área de trabalho abre no dia atual. Sem pendência, o dia anterior fica
     fechado/sintético. Com pendência, ele também sai da área de trabalho,
     mas NÃO é marcado como fechado: continua ativo e visível no histórico.
     Um levantamento antigo aberto intencionalmente hoje (_workDateISO de
     hoje) não é arquivado por esta regra. */
  function previousDayRolloverPlan(draft, todayISODate, statusKind) {
    const pendencies = reportPendencies(draft, statusKind);
    if (!draft || !isValidISODate(draft.endDate) || !isValidISODate(todayISODate) || draft.endDate >= todayISODate) {
      return { action: "keep", archive: false, startNew: false, closed: false, syntheticOnly: false, pendencies, reason: "current-or-future" };
    }
    if (isValidISODate(draft._workDateISO) && draft._workDateISO >= todayISODate) {
      return { action: "keep", archive: false, startNew: false, closed: false, syntheticOnly: false, pendencies, reason: "opened-intentionally-today" };
    }
    if (!reportHasContent(draft)) {
      return { action: "start-new", archive: false, startNew: true, closed: false, syntheticOnly: false, pendencies, reason: "empty-previous-day" };
    }
    const closed = pendencies.total === 0;
    return {
      action: "archive-and-start-new",
      archive: true,
      startNew: true,
      closed,
      syntheticOnly: closed,
      pendencies,
      reason: closed ? "previous-day-without-pendency" : "previous-day-with-pendency"
    };
  }

  /* Detalhes do lançamento: o separador " | " entra sozinho entre os
     trechos. Dois ou mais espaços (ou tab) viram separador; "|" digitado
     na mão é normalizado sem duplicar; detalhes antigos já salvos com
     "|" manual continuam iguais. Espaço simples dentro do nome fica. */
  function normalizeDetailSeparators(value) {
    return String(value || "")
      .split(/\s*\|\s*|\t+| {2,}/)
      .map((part) => part.replace(/\s+/g, " ").trim())
      .filter(Boolean)
      .join(" | ");
  }

  /* Detalhes em dois campos: "Fornecedor" e "Histórico". O sistema monta
     "Fornecedor | Histórico" na exibição e em todas as saídas; registro
     antigo salvo num campo só com "|" manual abre dividido no primeiro
     "|". Lado vazio não deixa separador sobrando. */
  function splitDetailParts(value) {
    const text = String(value || "");
    const at = text.indexOf("|");
    if (at < 0) return { supplier: normalizeDetailSeparators(text), history: "" };
    return {
      supplier: normalizeDetailSeparators(text.slice(0, at)),
      history: normalizeDetailSeparators(text.slice(at + 1))
    };
  }

  function composeDetail(supplier, history) {
    return [normalizeDetailSeparators(supplier), normalizeDetailSeparators(history)]
      .filter(Boolean).join(" | ");
  }

  function normalizeDescription(value) {
    return String(value || "")
      .normalize("NFD").replace(/[\u0300-\u036f]/g, "")
      .toLowerCase().replace(/\s+/g, " ").trim();
  }

  /* Chave de duplicidade do OCR: mesma data, mesmo valor em centavos e
     mesma descrição normalizada (situação entra quando informada). */
  function importDescriptionOf(item) {
    if (!item) return "";
    return item.description || composeDetail(item.supplier, item.history);
  }

  function importKey(item, includeStatus) {
    const date = (item && (item.dueDate || item.date)) || "";
    const cents = amountCentsOf(item || {});
    const description = normalizeDescription(importDescriptionOf(item));
    const status = includeStatus ? String((item && item.status) || "") : "";
    return [date, cents, description, status].join("|");
  }

  function importSupplierOf(item) {
    if (!item) return "";
    const supplier = item.supplier || splitDetailParts(importDescriptionOf(item)).supplier;
    return normalizeDescription(supplier).replace(/[^a-z0-9 ]/g, " ").replace(/\s+/g, " ").trim();
  }

  function importDateDiffDays(a, b) {
    const da = Date.parse(`${a || ""}T00:00:00Z`);
    const db = Date.parse(`${b || ""}T00:00:00Z`);
    if (Number.isNaN(da) || Number.isNaN(db)) return Infinity;
    return Math.abs(Math.round((da - db) / 86400000));
  }

  /* Classifica cada linha da leitura do print:
     - "exact": duplicado exato de lançamento já existente ou repetido
       dentro do próprio print — não entra ao confirmar, salvo força
       consciente (forceDuplicate) para lançamento legítimo repetido;
     - "similar": parecido (mesmo valor e mesmo fornecedor/cliente com
       data próxima, ou mesma data e valor com descrição diferente) —
       só avisa, não bloqueia;
     - "new": sem correspondência. */
  function classifyImportRows(rows, existing, includeStatus) {
    const existingList = existing || [];
    const seenExact = new Map();
    existingList.forEach((item, index) => {
      const key = importKey(item, includeStatus);
      if (!seenExact.has(key)) seenExact.set(key, { source: "existing", matchIndex: index });
    });
    const earlier = [];
    return (rows || []).map((row, index) => {
      const key = importKey(row, includeStatus);
      const exact = seenExact.get(key);
      let result;
      if (exact) {
        result = { row, index, kind: "exact", source: exact.source, matchIndex: exact.matchIndex };
      } else {
        const cents = amountCentsOf(row || {});
        const supplier = importSupplierOf(row);
        const date = (row && (row.dueDate || row.date)) || "";
        const candidates = [
          ...existingList.map((item, matchIndex) => ({ item, source: "existing", matchIndex })),
          ...earlier.map((item, matchIndex) => ({ item, source: "print", matchIndex }))
        ];
        const similar = candidates.find(({ item }) => {
          if (!Number.isFinite(cents) || amountCentsOf(item || {}) !== cents) return false;
          const itemDate = (item && (item.dueDate || item.date)) || "";
          const diff = importDateDiffDays(date, itemDate);
          if (diff > 7) return false;
          const itemSupplier = importSupplierOf(item);
          if (supplier && itemSupplier && supplier === itemSupplier) return true;
          return diff === 0;
        });
        result = similar
          ? { row, index, kind: "similar", source: similar.source, matchIndex: similar.matchIndex }
          : { row, index, kind: "new", source: "", matchIndex: -1 };
        if (!seenExact.has(key)) seenExact.set(key, { source: "print", matchIndex: index });
      }
      earlier.push(row);
      return result;
    });
  }

  function dedupeImportRows(rows, existing, includeStatus) {
    const accepted = [];
    const duplicates = [];
    const similar = [];
    classifyImportRows(rows, existing, includeStatus).forEach(({ row, kind }) => {
      if (kind === "exact" && row.forceDuplicate !== true) duplicates.push(row);
      else {
        accepted.push(row);
        if (kind === "similar") similar.push(row);
      }
    });
    return { accepted, duplicates, similar };
  }


  /* ---------------------------------------------------------------------
     Etapa 3 da interligação: semente externa (parcelas/saldo/previsão do
     gestão) mesclada ao dia sem duplicar e sem apagar linha manual/OCR.
     O vínculo é `origemLancamentoId`; atualizar de novo atualiza a mesma
     linha. Autorização local é preservada enquanto a parcela segue aberta;
     baixa/reabertura vindas do gestão vencem a situação local. Linha
     vinculada que some da semente NÃO é apagada em silêncio: fica marcada
     `origemAusente` para conferência. Pages não usa esta função. */
  function externalOriginKey(item) {
    const id = item && typeof item.origemLancamentoId === "string"
      ? item.origemLancamentoId.trim() : "";
    return id ? "gestao:" + id : "";
  }

  function clonePlain(value) {
    return JSON.parse(JSON.stringify(value || {}));
  }

  function validInstantISO(value) {
    return typeof value === "string" && !Number.isNaN(Date.parse(value))
      ? new Date(value).toISOString() : "";
  }

  function mergeExternalSeed(company, seed, options) {
    const opts = options || {};
    const statusKind = typeof opts.statusKind === "function" ? opts.statusKind : () => "open";
    const paidStatusId = opts.paidStatusId || "paid";
    const openStatusId = opts.openStatusId || "pending";
    const next = clonePlain(company);
    if (!Array.isArray(next.payments)) next.payments = [];
    if (!Array.isArray(next.receipts)) next.receipts = [];
    const stats = {
      paymentsAdded: 0, paymentsUpdated: 0, receiptsAdded: 0, receiptsUpdated: 0,
      reopened: 0, settled: 0, missingLinked: 0, rejected: 0,
      balanceApplied: false, balanceDivergenceCents: null
    };
    const seedCompany = seed && seed.company && typeof seed.company === "object" ? seed.company : {};
    const generatedAtISO = validInstantISO(seed && seed.generatedAtISO) || new Date().toISOString();
    if (Number.isSafeInteger(seedCompany.balanceCents)) {
      next.externalBalanceCents = seedCompany.balanceCents;
      stats.balanceDivergenceCents = seedCompany.balanceCents - balanceCentsOf(next);
      if (opts.applyBalance === true) {
        next.balanceCents = seedCompany.balanceCents;
        next.balance = seedCompany.balanceCents / 100;
        next.balanceUpdatedAtISO = validInstantISO(seedCompany.balanceUpdatedAtISO) || generatedAtISO;
        clearPreAppliedBalance(next);
        clearBalanceBeforePrevious(next);
        stats.balanceApplied = true;
        stats.balanceDivergenceCents = 0;
      }
    }
    if (Number.isSafeInteger(seedCompany.forecastCents)) next.externalForecastCents = seedCompany.forecastCents;
    if (typeof seedCompany.balanceSourceLabel === "string") next.externalBalanceSourceLabel = seedCompany.balanceSourceLabel.slice(0, 200);
    if (typeof seedCompany.forecastLabel === "string") next.externalForecastLabel = seedCompany.forecastLabel.slice(0, 200);
    next.externalGeneratedAtISO = generatedAtISO;
    next.externalWarnings = Array.isArray(seed && seed.warnings)
      ? seed.warnings.filter((w) => typeof w === "string").slice(0, 20).map((w) => w.slice(0, 300)) : [];
    const balanceUpdatedMs = balanceUpdatedAtMs(next);

    const mergeList = (current, incoming, isReceipt) => {
      const byOrigin = new Map();
      current.forEach((item) => {
        const key = externalOriginKey(item);
        if (key && !byOrigin.has(key)) byOrigin.set(key, item);
      });
      const seen = new Set();
      (Array.isArray(incoming) ? incoming : []).forEach((raw) => {
        const key = externalOriginKey(raw);
        const date = isReceipt ? raw && raw.date : raw && raw.dueDate;
        const cents = raw && Number.isSafeInteger(raw.amountCents) ? raw.amountCents : null;
        if (!key || seen.has(key) || !isValidISODate(date) || cents === null || cents < 0) {
          stats.rejected += 1;
          return;
        }
        seen.add(key);
        let item = byOrigin.get(key);
        const existed = Boolean(item);
        if (!item) {
          item = {};
          current.push(item);
          byOrigin.set(key, item);
        }
        const wasPaid = isReceipt ? item.confirmed === true : statusKind(item) === "paid";
        item.origemLancamentoId = raw.origemLancamentoId.trim();
        item.origemTipo = isReceipt ? "receber" : "pagar";
        if (typeof raw.origemParcelaInfo === "string" && raw.origemParcelaInfo) item.origemParcelaInfo = raw.origemParcelaInfo.slice(0, 20);
        else delete item.origemParcelaInfo;
        if (typeof raw.origemFaturaId === "string" && raw.origemFaturaId) item.origemFaturaId = raw.origemFaturaId.slice(0, 120);
        else delete item.origemFaturaId;
        if (typeof raw.origemConta === "string" && raw.origemConta) item.origemConta = raw.origemConta.slice(0, 160);
        else delete item.origemConta;
        if (typeof raw.origemSituacao === "string") item.origemSituacao = raw.origemSituacao.slice(0, 80);
        delete item.origemAusente;
        item.amountCents = cents;
        item.amount = cents / 100;
        item.supplier = typeof raw.supplier === "string" ? raw.supplier.slice(0, 300) : "";
        item.history = typeof raw.history === "string" ? raw.history.slice(0, 300) : "";
        item.description = composeDetail(item.supplier, item.history) ||
          (typeof raw.description === "string" ? raw.description.slice(0, 600) : "");
        if (isReceipt) {
          item.date = date;
          item.confirmed = raw.confirmed === true;
          const confirmedAt = validInstantISO(raw.confirmedAt);
          if (item.confirmed && confirmedAt) item.confirmedAt = confirmedAt;
          else delete item.confirmedAt;
          const confirmedMs = confirmedAt ? Date.parse(confirmedAt) : null;
          item.jaNoSaldo = Boolean(item.confirmed && (
            (confirmedMs !== null && balanceUpdatedMs !== null && confirmedMs <= balanceUpdatedMs) ||
            (confirmedMs === null && raw.jaNoSaldo === true)
          ));
          if (!item.jaNoSaldo) delete item.jaNoSaldo;
          if (existed) stats.receiptsUpdated += 1; else stats.receiptsAdded += 1;
        } else {
          item.dueDate = date;
          const seedPaid = statusKind(raw) === "paid" || raw.paid === true;
          if (seedPaid) {
            item.status = paidStatusId;
            item.paidAt = validInstantISO(raw.paidAt) || item.paidAt || generatedAtISO;
            item.remittanceType = "";
            item.remittanceDate = "";
            item.manualType = "";
            if (!wasPaid && existed) stats.settled += 1;
          } else {
            if (wasPaid) stats.reopened += 1;
            if (!existed || wasPaid || statusKind(item) === "paid") item.status = raw.status || openStatusId;
            delete item.paidAt;
            if (typeof raw.remittanceType === "string" && raw.remittanceType && !item.remittanceType) {
              item.remittanceType = raw.remittanceType.slice(0, 80);
            }
            if (!item.remittanceType) item.remittanceType = "gestao";
          }
          if (existed) stats.paymentsUpdated += 1; else stats.paymentsAdded += 1;
        }
        if (!wasPaid && (isReceipt ? item.confirmed === true : statusKind(item) === "paid") && existed && isReceipt) stats.settled += 1;
      });
      current.forEach((item) => {
        const key = externalOriginKey(item);
        const expectedType = isReceipt ? "receber" : "pagar";
        if (key && item.origemTipo === expectedType && !seen.has(key)) {
          item.origemAusente = true;
          stats.missingLinked += 1;
        }
      });
      return current;
    };

    next.payments = mergeList(next.payments, seed && seed.payments, false);
    next.receipts = mergeList(next.receipts, seed && seed.receipts, true);
    return { company: next, stats };
  }

  /* Relatório do WhatsApp por empresa (modelo do Thiago, 13/12/2026).
     Formatador puro: o app prepara os dados (mesmos números da tela via
     companySummary) e aqui só monta o texto que o analista manda para o
     Master aprovar. Por isso o método/remessa aparece em cada grupo:
     remessa tem processo no banco (aprova o lançamento e, após 1 hora,
     o pagamento); manual o Master só entra e aprova.
     Correspondência com a tela: "Saldo Atual" = saldo bancário atual;
     "Saldo Final" = saldo após pagamentos em aberto; a linha de
     recebimentos, quando existe, é o saldo projetado com recebimentos.
     Ícones intuitivos, os mesmos já usados na tela, um por linha/bloco
     onde ajudam a ler de relance: número da empresa, saldo
     atual/final/projetado, alertas, totais gerais e subtotais por data
     com o ícone da situação (✴️ a autorizar, ✳️ autorizado, ✅ pago),
     títulos dos blocos, datas de vencimento e da observação,
     método/remessa e suficiência por data.
     Formatação nativa do WhatsApp: *negrito* nos destaques, _itálico_
     no secundário (banco/conta, dia sem lançamento), citação (>) nos
     alertas e lista com • nos lançamentos — tudo copia e cola igual. */
  /* Divisória única do relatório (modelo do Thiago, 13/12/2026):
     a mesma linha cheia de 27 caracteres nos separadores principais
     e entre as datas, sem misturar pontilhada com cheia. No print
     dele no celular, a pontilhada de 27 quebrava para a linha de
     baixo e a cheia de 27 coube com folga — o caractere cheio é
     mais estreito — então 27 é o comprimento padrão seguro para a
     largura típica do WhatsApp mobile. */
  const WHATSAPP_SEPARATOR = "───────────────────────────";

  function whatsappBalanceObservationLines(days) {
    const list = Array.isArray(days) ? days : [];
    if (!list.length) return ["_Sem movimentações previstas no período._"];
    return list.map((day) => {
      const date = dateBR(day.date);
      if (!day.hasMovement) {
        return `📅 *${date}:* _Sem lançamento para o dia — saldo permanece_ *${formatCentsBR(day.balanceAfterCents)}*.`;
      }
      if (day.balanceAfterCents >= 0) {
        return `📅 *${date}:* 🟢 Saldo Suficiente - Sobram *${formatCentsBR(day.balanceAfterCents)}* após os vencimentos do dia.`;
      }
      return `📅 *${date}:* 🔴 Saldo Insuficiente - Faltam *${formatCentsBR(-day.balanceAfterCents)}* para cobrir os vencimentos do dia.`;
    });
  }

  /* Cabeçalho da Observação do Saldo (pedido dele, 23/12/2026):
     número em emoji da posição, nome em negrito e divisória de
     27 caracteres, igual em tela, WhatsApp, PDF e Excel. */
  function companyObservationHeaderLines(name, index) {
    return [`${(index || 0) + 1}️⃣ *${name || "Empresa"}*`, WHATSAPP_SEPARATOR];
  }

  function whatsappCompanyReportLines(input) {
    const data = input || {};
    const days = Array.isArray(data.days) ? data.days : [];
    const lines = [];
    lines.push(`${(data.index || 0) + 1}️⃣ *${data.name || "Empresa"}*`);
    lines.push(WHATSAPP_SEPARATOR);
    if (data.bank) lines.push(`_· ${data.bank}_`);
    if (data.weeksJoinedLabel) lines.push(`> 🗓️ ${data.weeksJoinedLabel}`);
    if (data.balancePreApplied || data.balanceOriginLabel) {
      lines.push(`💵 Saldo Inicial: *${formatCentsBR(data.balanceCents)}*`);
      lines.push(`> ⚠️ ${data.balanceOriginLabel || PRE_APPLIED_BALANCE_LABEL} (não é saldo atualizado no banco)`);
    } else {
      /* Pedido do Thiago (28/12/2026): nos dados da empresa não vai
         a linha "Saldo anterior não utilizado" — desticado é o
         normal; só o anterior UTILIZADO é avisado, acima. */
      lines.push(`💵 Saldo Atual: *${formatCentsBR(data.balanceCents)}*`);
    }
    lines.push(`${data.finalCents >= 0 ? "🟢" : "🔴"} Saldo Final: *${formatCentsBR(data.finalCents)}*`);
    var hasReceipts = data.hasReceipts === true ||
      (data.hasReceipts === undefined &&
        (Boolean(data.receiptsCents) || days.some(function (day) {
          return Array.isArray(day.receipts) && day.receipts.length > 0;
        })));
    if (hasReceipts) {
      lines.push(`📈 Saldo projetado com recebimentos: *${formatCentsBR(data.projectedCents)}*`);
    }
    days.filter((day) => day.hasMovement && day.balanceAfterCents < 0).forEach((day) => {
      lines.push(`> 🔴 *Saldo Insuficiente em ${dateBR(day.date)}:* Faltam ${formatCentsBR(-day.balanceAfterCents)}`);
    });
    if (data.paidAfterBalanceUpdateCents) {
      lines.push(`Pago após a atualização do saldo (ainda considerado): *${formatCentsBR(data.paidAfterBalanceUpdateCents)}*`);
    }
    if (data.outOfPeriodCount) {
      lines.push(data.outOfPeriodCount === 1
        ? "> ⚠️ 1 lançamento fora do período não entra nestes totais."
        : `> ⚠️ ${data.outOfPeriodCount} lançamentos fora do período não entram nestes totais.`);
    }
    lines.push(WHATSAPP_SEPARATOR);
    lines.push("🏢 *Lançamentos Geral:*");
    lines.push(`🧾 Total Geral: *${formatCentsBR(data.totalGeneralCents)}*`);
    lines.push(`✳️ Total Autorizado: *${formatCentsBR(data.totalAuthorizedCents)}*`);
    lines.push(`✴️ Total a Autorizar: *${formatCentsBR(data.totalPendingCents)}*`);
    lines.push(`✅ Total Pago: *${formatCentsBR(data.totalPaidCents)}*`);
    lines.push(WHATSAPP_SEPARATOR);
    lines.push("📅 *Descrição por Data:*");
    if (!days.length) {
      lines.push("_Sem movimentação no período._");
    }
    days.forEach((day) => {
      /* Divisória padrão colada antes de cada data, sem linha em
         branco ao redor, para as informações ficarem individuais
         por data no modelo do Thiago; a divisória antes da
         Observação do saldo fecha o último dia. */
      lines.push(WHATSAPP_SEPARATOR);
      lines.push(`➡️ *Vencimentos de ${dateBR(day.date)}*`);
      if (!day.hasMovement) {
        lines.push("🆗 _Sem lançamento para o dia._");
        return;
      }
      /* Detalhe por data só com o que ainda precisa de aprovação:
         pago/autorizado já foram analisados e ficam só nos totais
         gerais. Recebimento também não entra no detalhe; ele aparece
         no saldo projetado (quando existe) e na observação. */
      var pendingGroups = (day.groups || []).filter((group) => {
        if (group.kind) return group.kind === "open";
        return /a autorizar|confirma/i.test(group.label || "");
      });
      if (!pendingGroups.length) {
        lines.push("_Sem lançamento a autorizar para o dia._");
      }
      pendingGroups.forEach((group) => {
        lines.push("");
        /* Ícones da situação e do método/remessa, os mesmos da tela:
           ✴️ a autorizar distingue de relance o que espera aprovação
           e ✉️/📝 distingue o processo no banco da aprovação direta. */
        const groupLabel = String(group.label || "").trim();
        lines.push(`*${groupLabel}* | *${formatCentsBR(group.cents)}*`);
        (group.items || []).forEach((item) => {
          lines.push(`• ${formatCentsBR(item.cents)} | ${item.description || "Sem descrição"}`);
        });
      });
      /* Total do dia soma todos os métodos no banco/remessa do dia,
         mas só aparece quando há mais de um método/grupo para somar:
         com um único grupo, o valor já está no cabeçalho do grupo e
         repetir o total só confunde (regra do Thiago, 13/12/2026).
         A suficiência do dia continua no alerta do topo e na
         Observação do saldo, sem duplicar. */
      if ((day.groups || []).length > 1) {
        const sufficient = day.balanceAfterCents >= 0;
        /* Linha em branco antes do total geral da data, separando-o
           dos grupos de método acima (pedido do Thiago). */
        lines.push("");
        lines.push(`🧾 Total: *${formatCentsBR(day.totalCents)}* — ${sufficient
          ? "🟢 Saldo Suficiente"
          : `🔴 Saldo Insuficiente (Faltam ${formatCentsBR(-day.balanceAfterCents)})`}`);
      }
      /* Subtotais do dia por situação só quando acrescentam
         informação, sem duplicar grupo nem total: pago/autorizado
         aparecem porque não estão no detalhe; o subtotal a autorizar
         só quando há pago/autorizado junto para diferenciar do
         total — dia só a autorizar, com um ou vários métodos, já
         mostra o valor no grupo ou no total (pedido do Thiago).
         O detalhe acima continua só com a autorizar. */
      if (day.paidCents) lines.push(`✅ Pago: *${formatCentsBR(day.paidCents)}*`);
      if (day.authorizedCents) lines.push(`✳️ Autorizado: *${formatCentsBR(day.authorizedCents)}*`);
      if (day.pendingCents && (day.paidCents || day.authorizedCents)) {
        lines.push(`✴️ A Autorizar: *${formatCentsBR(day.pendingCents)}*`);
      }
    });
    lines.push(WHATSAPP_SEPARATOR);
    lines.push("💰 *Observação do saldo:*");
    lines.push(...companyObservationHeaderLines(data.name, data.index));
    lines.push(...whatsappBalanceObservationLines(days));
    return lines;
  }

  /* Limpeza de código de barras / linha digitável (ferramenta rápida
     do Thiago, 13/12/2026): remove espaços (inclusive tab/quebra de
     linha), pontos e hífens — os separadores comuns ao colar — sem
     alterar dígitos nem a ordem. Qualquer outro caractere é mantido
     como colado, para nada sumir em silêncio. */
  function cleanBarcode(value) {
    return String(value == null ? "" : value).replace(/[\s.\-]/g, "");
  }


  /* Leitura de código de barras por imagem (pedido do Thiago,
     21/12/2026): imagem do código isolado ou do boleto inteiro.
     O código do boleto é Interleaved 2 de 5 (ITF), 44 dígitos.
     A leitura é 100% no navegador, sem servidor e sem biblioteca
     nova: o app tenta o BarcodeDetector nativo quando existe e,
     como reserva, este leitor próprio varre a imagem linha a
     linha (e coluna a coluna, para foto virada) decodificando o
     ITF. Só entra código com dígito verificador conferido —
     leitura que não confere é descartada, nunca "corrigida". */
  function barcodeMod10(digits) {
    let sum = 0;
    let weight = 2;
    for (let i = digits.length - 1; i >= 0; i -= 1) {
      let product = Number(digits[i]) * weight;
      if (product > 9) product = Math.floor(product / 10) + (product % 10);
      sum += product;
      weight = weight === 2 ? 1 : 2;
    }
    return (10 - (sum % 10)) % 10;
  }
  function barcodeMod11(digits, arrecadacao) {
    let sum = 0;
    let weight = 2;
    for (let i = digits.length - 1; i >= 0; i -= 1) {
      sum += Number(digits[i]) * weight;
      weight = weight === 9 ? 2 : weight + 1;
    }
    const resto = sum % 11;
    if (arrecadacao) return resto === 0 || resto === 1 ? 0 : 11 - resto;
    return resto === 0 || resto === 1 ? 1 : 11 - resto;
  }
  /* Confere 44 (código de barras), 47 (linha digitável de boleto)
     ou 48 (linha digitável de arrecadação/concessionária). */
  function validateBarcode(value) {
    const digits = cleanBarcode(value);
    if (!/^\d+$/.test(digits)) return { ok: false, digits, kind: "" };
    if (digits.length === 44) {
      const semDv = digits.slice(0, 4) + digits.slice(5);
      const ok = barcodeMod11(semDv) === Number(digits[4]);
      return { ok, digits, kind: ok ? "codigo-barras" : "" };
    }
    if (digits.length === 47) {
      const camposOk =
        barcodeMod10(digits.slice(0, 9)) === Number(digits[9]) &&
        barcodeMod10(digits.slice(10, 20)) === Number(digits[20]) &&
        barcodeMod10(digits.slice(21, 31)) === Number(digits[31]);
      const barras = digits.slice(0, 4) + digits[32] + digits.slice(33) +
        digits.slice(4, 9) + digits.slice(10, 20) + digits.slice(21, 31);
      const ok = camposOk && validateBarcode(barras).ok;
      return { ok, digits, kind: ok ? "linha-digitavel" : "" };
    }
    if (digits.length === 48) {
      const mod11 = digits[2] === "8" || digits[2] === "9";
      let ok = true;
      for (let bloco = 0; bloco < 4 && ok; bloco += 1) {
        const trecho = digits.slice(bloco * 12, bloco * 12 + 11);
        const dv = mod11 ? barcodeMod11(trecho, true) : barcodeMod10(trecho);
        ok = dv === Number(digits[bloco * 12 + 11]);
      }
      return { ok, digits, kind: ok ? "arrecadacao" : "" };
    }
    return { ok: false, digits, kind: "" };
  }

  /* Padrões ITF: cada dígito tem 5 elementos, 2 largos e 3
     estreitos (W = largo, N = estreito). Nos pares, as barras
     carregam o primeiro dígito e os espaços, o segundo. */
  const ITF_PATTERNS = {
    NNWWN: "0", WNNNW: "1", NWNNW: "2", WWNNN: "3", NNWNW: "4",
    WNWNN: "5", NWWNN: "6", NNNWW: "7", WNNWN: "8", NWNWN: "9"
  };
  function itfDigitFromRuns(runs) {
    if (!runs || runs.length !== 5) return "";
    const order = runs.map((width, index) => [width, index]).sort((a, b) => b[0] - a[0]);
    /* Os 2 elementos mais largos são os W; exige folga mínima
       entre o 2º e o 3º para não aceitar ruído como dígito. */
    if (order[1][0] < order[2][0] * 1.35) return "";
    const wide = new Set([order[0][1], order[1][1]]);
    const pattern = runs.map((unused, index) => (wide.has(index) ? "W" : "N")).join("");
    return ITF_PATTERNS[pattern] || "";
  }
  /* Decodifica ITF a partir das larguras alternadas barra/espaço
     de uma linha da imagem (começando numa barra). Devolve os
     dígitos ou "" — quem chama confere o dígito verificador. */
  function decodeItfRuns(runs) {
    if (!Array.isArray(runs) || runs.length < 17) return "";
    for (let start = 0; start + 16 < runs.length; start += 2) {
      /* Início ITF: 4 elementos estreitos (barra/espaço/barra/espaço). */
      const head = runs.slice(start, start + 4);
      const narrow = Math.min(...head);
      if (Math.max(...head) > narrow * 1.8) continue;
      let digits = "";
      let pos = start + 4;
      let valid = true;
      while (pos + 9 < runs.length) {
        const pair = runs.slice(pos, pos + 10);
        const first = itfDigitFromRuns([pair[0], pair[2], pair[4], pair[6], pair[8]]);
        const second = itfDigitFromRuns([pair[1], pair[3], pair[5], pair[7], pair[9]]);
        if (!first || !second) { valid = false; break; }
        digits += first + second;
        pos += 10;
        /* Fim ITF: barra larga, espaço estreito, barra estreita. */
        const tail = runs.slice(pos, pos + 3);
        if (tail.length === 3 && tail[0] > tail[1] * 1.5 && tail[0] > tail[2] * 1.5 &&
            digits.length >= 20 && digits.length % 2 === 0 &&
            (digits.length === 44 || runs.length - (pos + 3) <= 1)) {
          return digits;
        }
      }
      if (valid && digits.length >= 44) return digits.slice(0, 44);
    }
    return "";
  }
  function barcodeRunsFromLine(line, threshold) {
    const runs = [];
    let current = line[0] < threshold;
    let width = 0;
    let started = false;
    for (let i = 0; i < line.length; i += 1) {
      const dark = line[i] < threshold;
      if (dark === current) { width += 1; continue; }
      if (started || current) { runs.push(width); started = true; }
      current = dark;
      width = 1;
    }
    if (started || current) runs.push(width);
    return runs;
  }
  /* Varre a imagem em tons de cinza (Uint8ClampedArray ou array)
     procurando um ITF válido: linhas e colunas (foto virada de
     lado), nos dois sentidos (de cabeça para baixo) e com três
     limiares de contraste. Devolve só código com dígito
     verificador conferido; sem leitura válida, "". */
  function scanBarcodeImage(gray, width, height) {
    if (!gray || !width || !height || gray.length < width * height) return "";
    let min = 255;
    let max = 0;
    const sampleStep = Math.max(1, Math.floor((width * height) / 20000));
    for (let i = 0; i < width * height; i += sampleStep) {
      if (gray[i] < min) min = gray[i];
      if (gray[i] > max) max = gray[i];
    }
    if (max - min < 40) return "";
    const thresholds = [0.5, 0.35, 0.65].map((f) => min + (max - min) * f);
    const tryLine = (line) => {
      for (const threshold of thresholds) {
        const runs = barcodeRunsFromLine(line, threshold);
        const found = decodeItfRuns(runs);
        if (found && validateBarcode(found).ok) return found;
        const reversed = decodeItfRuns([...runs].reverse());
        if (reversed && validateBarcode(reversed).ok) return reversed;
      }
      return "";
    };
    const rowStep = Math.max(1, Math.floor(height / 500));
    for (let y = 0; y < height; y += rowStep) {
      const line = new Array(width);
      for (let x = 0; x < width; x += 1) line[x] = gray[y * width + x];
      const found = tryLine(line);
      if (found) return found;
    }
    const colStep = Math.max(1, Math.floor(width / 500));
    for (let x = 0; x < width; x += colStep) {
      const line = new Array(height);
      for (let y = 0; y < height; y += 1) line[y] = gray[y * width + x];
      const found = tryLine(line);
      if (found) return found;
    }
    return "";
  }


  /* Leitor de arquivo retorno/remessa Bradesco — CNAB 240 (15/12/2026).
     Mapeado dos arquivos reais do Thiago (remessa O, J+J-52 e A+B/Pix;
     retorno de pagamento com Z/autenticação e captura DDA G+H+Y53),
     sem guardar dado nenhum: a leitura é só conferência na janela, não
     entra em lançamento, histórico nem backup.
     - Header de arquivo: posição 143 = 1 remessa / 2 retorno.
     - Ocorrências do retorno: posições 231–240 de cada detalhe
       (até 5 códigos de 2). Em remessa vêm em branco — o leitor avisa
       que ainda não há ocorrência do banco, em vez de fingir sucesso.
     - Valores CNAB já vêm em centavos (últimos 2 dígitos). */
  const BRADESCO_OCCURRENCES = {
    "00": "Crédito/débito efetuado",
    "01": "Insuficiência de fundos — débito não efetuado",
    "02": "Crédito/débito cancelado pelo pagador",
    "03": "Débito autorizado pela agência — efetuado",
    AA: "Controle inválido",
    AB: "Tipo de operação inválido",
    AC: "Tipo de serviço inválido",
    AD: "Forma de lançamento inválida",
    AE: "Tipo/número de inscrição inválido",
    AF: "Código de convênio inválido",
    AG: "Agência/conta/DV inválido",
    AH: "Número sequencial do registro no lote inválido",
    AI: "Código de segmento de detalhe inválido",
    AJ: "Tipo de movimento inválido",
    AK: "Código da câmara de compensação inválido",
    AL: "Código do banco do favorecido inválido",
    AM: "Agência do favorecido inválida",
    AN: "Conta/DV do favorecido inválido",
    AO: "Nome do favorecido não informado",
    AP: "Data de lançamento inválida",
    AQ: "Tipo/quantidade de moeda inválido",
    AR: "Valor do lançamento inválido",
    AS: "Aviso ao favorecido — identificação inválida",
    AT: "Tipo/número de inscrição do favorecido inválido",
    AU: "Logradouro do favorecido não informado",
    AV: "Número do local do favorecido não informado",
    AW: "Cidade do favorecido não informada",
    AX: "CEP/complemento inválido",
    AY: "Sigla do estado inválida",
    AZ: "Código/nome do banco depositário inválido",
    BA: "Código/nome da agência depositária não informado",
    BB: "Seu número inválido",
    BC: "Nosso número inválido",
    BD: "Inclusão efetuada com sucesso",
    BE: "Alteração efetuada com sucesso",
    BF: "Exclusão efetuada com sucesso",
    BG: "Agência/conta legalmente bloqueada",
    CA: "Código de barras — código do banco inválido",
    CB: "Código de barras — código da moeda inválido",
    CC: "Código de barras — dígito verificador geral inválido",
    CD: "Código de barras — valor do título inválido",
    CE: "Código de barras — campo livre inválido",
    CF: "Valor do documento inválido",
    CG: "Valor do abatimento inválido",
    CH: "Valor do desconto inválido",
    CI: "Valor da mora inválido",
    CJ: "Valor da multa inválido",
    HA: "Lote não aceito",
    HB: "Inscrição da empresa inválida para o contrato",
    HC: "Convênio da empresa inexistente/inválido para o contrato",
    HD: "Agência/conta da empresa inexistente/inválida para o contrato",
    HE: "Tipo de serviço inválido para o contrato",
    HF: "Conta da empresa com saldo insuficiente",
    HG: "Lote de serviço fora de sequência",
    HH: "Lote de serviço inválido",
    HI: "Arquivo não aceito",
    HJ: "Tipo de registro inválido",
    HK: "Código remessa/retorno inválido",
    HL: "Versão de layout inválida",
    TA: "Lote não aceito — totais do lote com diferença",
    TB: "Lote não aceito — quantidade de registros com diferença"
  };
  /* Verde é só pagamento efetuado (00/03). BD/BE/BF são inclusão,
     alteração ou exclusão aceita pelo banco, ainda sem pagamento:
     sucesso de processamento, mas visual amarelo. */
  const BRADESCO_PAID_CODES = new Set(["00", "03"]);
  const BRADESCO_SCHEDULED_CODES = new Set(["BD", "BE", "BF"]);
  const BRADESCO_SUCCESS_CODES = new Set([
    ...BRADESCO_PAID_CODES, ...BRADESCO_SCHEDULED_CODES
  ]);
  const BRADESCO_FORM_LABELS = {
    "01": "Crédito em conta corrente",
    "02": "Cheque administrativo",
    "03": "DOC/TED",
    "05": "Crédito em poupança",
    "10": "Ordem de pagamento",
    "11": "Pagamento de contas/tributos com código de barras",
    "12": "DARF normal",
    "13": "GPS",
    "14": "DARF simples",
    "16": "IPTU",
    "30": "Boleto de outro banco",
    "31": "Boleto Bradesco",
    "41": "TED — outra titularidade",
    "43": "TED — mesma titularidade",
    "45": "Pix — transferência",
    "47": "Pix — QR Code"
  };

  function cnabField(line, from, to) {
    return String(line || "").slice(from - 1, to);
  }
  function cnabText(line, from, to) {
    return cnabField(line, from, to).replace(/\s+/g, " ").trim();
  }
  function cnabCents(line, from, to) {
    const raw = cnabField(line, from, to).trim();
    if (!/^\d+$/.test(raw)) return null;
    const cents = Number(raw);
    return Number.isSafeInteger(cents) ? cents : null;
  }
  function cnabDateISO(line, from) {
    const raw = cnabField(line, from, from + 7);
    if (!/^\d{8}$/.test(raw) || raw === "00000000") return "";
    const iso = `${raw.slice(4, 8)}-${raw.slice(2, 4)}-${raw.slice(0, 2)}`;
    return isValidISODate(iso) ? iso : "";
  }
  function cnabOccurrences(line) {
    const raw = cnabField(line, 231, 240).toUpperCase();
    const codes = [];
    for (let i = 0; i + 1 < raw.length; i += 2) {
      const code = raw.slice(i, i + 2).trim();
      if (code) codes.push(code);
    }
    return codes;
  }

  function parseBradescoReturnFile(text) {
    const result = {
      ok: false, bank: "", bankName: "Bradesco", kind: "", kindLabel: "", generatedDate: "",
      lots: [], items: [], warnings: [], error: "",
      totals: { count: 0, totalCents: 0, successCount: 0, successCents: 0,
        paidCount: 0, paidCents: 0, scheduledCount: 0, scheduledCents: 0,
        errorCount: 0, errorCents: 0, pendingCount: 0, pendingCents: 0,
        ddaCount: 0, ddaCents: 0 }
    };
    const rawLines = String(text == null ? "" : text)
      .split(/\r\n|\r|\n/)
      .filter((line) => line.trim() !== "");
    const lines = rawLines.map((line) => line.padEnd(240, " "));
    if (!lines.length) {
      result.error = "O arquivo está vazio. Selecione o arquivo retorno do Bradesco (CNAB 240).";
      return result;
    }
    const short = rawLines.filter((line) => line.length < 240).length;
    const header = lines[0];
    result.bank = cnabField(header, 1, 3);
    if (cnabField(header, 8, 8) !== "0" || !/^\d{3}$/.test(result.bank)) {
      result.error = "Este arquivo não parece CNAB 240 (header de arquivo não encontrado). Confira se é o arquivo retorno do Bradesco.";
      return result;
    }
    if (result.bank !== "237") {
      result.error = `Este arquivo é do banco ${result.bank}, não do Bradesco (237). Por ora o leitor é só Bradesco; outros bancos entram depois, se o modelo for diferente.`;
      return result;
    }
    const kindCode = cnabField(header, 143, 143);
    result.kind = kindCode === "2" ? "retorno" : kindCode === "1" ? "remessa" : "";
    if (!result.kind) {
      result.error = "Não deu para identificar se o arquivo é remessa ou retorno (posição 143 do header). Confira o arquivo com o banco.";
      return result;
    }
    result.kindLabel = result.kind === "retorno" ? "Arquivo retorno" : "Arquivo de remessa";
    result.generatedDate = cnabDateISO(header, 144);
    if (short) result.warnings.push(`${short} registro(s) com menos de 240 posições — lidos completando com espaços; confira se o arquivo não foi cortado.`);

    let currentLot = null;
    let lastItem = null;
    lines.forEach((line, index) => {
      const type = cnabField(line, 8, 8);
      if (cnabField(line, 1, 3) !== "237") {
        result.warnings.push(`Linha ${index + 1} com banco diferente de 237 — ignorada na leitura.`);
        return;
      }
      if (type === "1") {
        const form = cnabField(line, 12, 13);
        currentLot = {
          number: cnabField(line, 4, 7),
          service: cnabField(line, 10, 11),
          form,
          formLabel: cnabField(line, 10, 11) === "03"
            ? "Captura de títulos DDA"
            : BRADESCO_FORM_LABELS[form] || `Forma de lançamento ${form.trim()}`,
          itemCount: 0, totalCents: 0,
          trailerCount: null, trailerCents: null
        };
        result.lots.push(currentLot);
        lastItem = null;
        return;
      }
      if (type === "5") {
        if (currentLot) {
          currentLot.trailerCount = cnabCents(line, 18, 23);
          currentLot.trailerCents = cnabCents(line, 24, 41);
        }
        lastItem = null;
        return;
      }
      if (type !== "3") return;
      const segment = cnabField(line, 14, 14).toUpperCase();
      /* Complementos do lançamento anterior: J-52 traz o cedente do
         boleto e B traz o documento do favorecido (Pix/transferência).
         Não contam como lançamento novo. */
      if (segment === "J" && cnabField(line, 18, 19) === "52") {
        if (lastItem) {
          const cedente = cnabText(line, 92, 131);
          if (cedente && !lastItem.name) lastItem.name = cedente;
          lastItem.payerName = cnabText(line, 36, 75);
        }
        return;
      }
      if (segment === "H" || segment === "Y") {
        /* Complementos do título DDA (segmento G): H traz sacador/
           avalista e descontos/multa; Y53, tipo de pagamento aceito.
           Não contam como lançamento novo nem têm ocorrência. */
        if (lastItem && segment === "H") {
          const sacador = cnabText(line, 34, 73);
          if (sacador) lastItem.guarantorName = sacador;
        }
        return;
      }
      if (segment === "Z") {
        /* Autenticação/comprovante do pagamento anterior (só retorno). */
        if (lastItem) {
          lastItem.authentication = cnabText(line, 15, 78);
          lastItem.protocol = cnabText(line, 79, 103);
        }
        return;
      }
      if (segment === "B") {
        if (lastItem) {
          lastItem.documentRef = lastItem.documentRef || cnabText(line, 211, 225);
          lastItem.dueDate = lastItem.dueDate || cnabDateISO(line, 128);
        }
        return;
      }
      let item = null;
      if (segment === "A") {
        const realDate = cnabDateISO(line, 155);
        const realCents = cnabCents(line, 163, 177);
        item = {
          segment, typeLabel: currentLot && currentLot.form === "45" ? "Pix" : "Transferência/crédito",
          name: cnabText(line, 44, 73),
          documentRef: cnabText(line, 74, 93),
          dueDate: cnabDateISO(line, 94),
          paymentDate: realDate || cnabDateISO(line, 94),
          amountCents: (realCents ? realCents : cnabCents(line, 120, 134)) || 0,
          barcode: ""
        };
      } else if (segment === "J") {
        item = {
          segment, typeLabel: "Boleto",
          name: cnabText(line, 62, 91),
          documentRef: cnabText(line, 183, 202),
          dueDate: cnabDateISO(line, 92),
          paymentDate: cnabDateISO(line, 145),
          amountCents: cnabCents(line, 153, 167) || cnabCents(line, 100, 114) || 0,
          titleCents: cnabCents(line, 100, 114),
          barcode: cnabField(line, 18, 61).trim()
        };
      } else if (segment === "G") {
        /* Captura DDA: título de cobrança apresentado ao sacado
           eletrônico. Não é pagamento efetuado nem erro: é título
           a pagar capturado (movimento 01 entrada, 02 baixa,
           31 alteração de dados, 75/76 entradas especiais). As
           posições 231-240 aqui são data limite/tipo, NÃO ocorrência. */
        const movement = cnabField(line, 16, 17);
        const movementLabels = {
          "01": "Entrada de título DDA", "02": "Pedido de baixa do título DDA",
          "09": "Protesto do título DDA", "31": "Alteração de dados do título DDA",
          "75": "Entrada de título DDA bloqueado", "76": "Entrada de título DDA conforme convênio"
        };
        item = {
          segment, typeLabel: "Título DDA capturado",
          name: cnabText(line, 78, 107),
          documentRef: cnabText(line, 148, 162),
          dueDate: cnabDateISO(line, 108),
          paymentDate: "",
          amountCents: cnabCents(line, 116, 130) || 0,
          barcode: cnabField(line, 18, 61).trim(),
          movement, movementLabel: movementLabels[movement] || `Movimento DDA ${movement}`,
          isDDA: true
        };
      } else if (segment === "O") {
        item = {
          segment, typeLabel: "Conta/tributo",
          name: cnabText(line, 62, 91),
          documentRef: cnabText(line, 158, 177),
          dueDate: cnabDateISO(line, 92),
          paymentDate: cnabDateISO(line, 100),
          amountCents: cnabCents(line, 108, 122) || 0,
          barcode: cnabField(line, 18, 61).trim()
        };
      } else {
        result.warnings.push(`Segmento ${segment || "?"} na linha ${index + 1} ainda não é lido por este leitor — lançamento não listado.`);
        lastItem = null;
        return;
      }
      item.lot = currentLot ? currentLot.number : cnabField(line, 4, 7);
      item.formLabel = currentLot ? currentLot.formLabel : "";
      item.occurrences = item.isDDA ? [] : cnabOccurrences(line).map((code) => ({
        code,
        label: BRADESCO_OCCURRENCES[code] || `Ocorrência ${code} (consultar tabela do Bradesco)`,
        success: BRADESCO_SUCCESS_CODES.has(code),
        paid: BRADESCO_PAID_CODES.has(code),
        scheduled: BRADESCO_SCHEDULED_CODES.has(code),
        tone: BRADESCO_PAID_CODES.has(code) ? "pago"
          : BRADESCO_SCHEDULED_CODES.has(code) ? "agendado" : "erro"
      }));
      if (item.isDDA) {
        item.status = "dda";
        item.statusLabel = item.movementLabel;
        item.syncAction = "";
      } else if (result.kind === "remessa") {
        item.status = "remessa";
        item.statusLabel = "Remessa — aguardando retorno do banco";
      } else if (!item.occurrences.length) {
        item.status = "sem-ocorrencia";
        item.statusLabel = "Sem ocorrência no retorno — conferir com o banco";
      } else if (item.occurrences.some((occ) => !occ.success)) {
        item.status = "erro";
        item.statusLabel = "Erro/rejeição no processamento";
      } else {
        item.status = "sucesso";
        item.statusLabel = item.occurrences.some((occ) => occ.paid)
          ? "Pagamento efetuado"
          : item.occurrences.some((occ) => occ.code === "BF") &&
              !item.occurrences.some((occ) => occ.code === "BD" || occ.code === "BE")
            ? "Exclusão aceita — sem pagamento"
            : "Inclusão/agendamento aceito — ainda não pago";
      }
      /* Estado visual separado do status de processamento: sucesso
         com 00/03 é pago (verde); sucesso só com BD/BE/BF é aceito/
         agendado e ainda não pago (amarelo). Erro, DDA, remessa e
         sem ocorrência mantêm os padrões próprios. */
      item.visualStatus = item.status === "sucesso"
        ? item.occurrences.some((occ) => occ.paid) ? "pago" : "agendado"
        : item.status;
      if (!item.isDDA) {
        /* Desenho do Thiago (15/12/2026): é ao ler a REMESSA que a
           parcela sai do método Pendente e seleciona Remessa + data
           da remessa = vencimento no relatório (situação não muda:
           quem autoriza é o Master). O RETORNO vem depois, para
           verificar o pagamento: débito efetuado (00/03) valida
           Pago; inclusão efetuada (BD/BE) é agendamento aceito,
           sincroniza como Autorizado, nunca como Pago. */
        const codes = item.occurrences.map((occ) => occ.code);
        item.syncAction = result.kind === "remessa" ? "remessa"
          : result.kind !== "retorno" || item.status !== "sucesso" ? ""
          : codes.some((code) => code === "00" || code === "03") ? "baixa"
          : codes.some((code) => code === "BD" || code === "BE") ? "autorizado" : "";
      }
      result.items.push(item);
      lastItem = item;
      if (currentLot) {
        currentLot.itemCount += 1;
        currentLot.totalCents += item.amountCents;
      }
    });

    if (!result.items.length) {
      result.error = "Nenhum lançamento foi encontrado neste arquivo (segmentos A, J, O ou G/DDA). Confira se é o arquivo retorno/remessa de pagamentos do Bradesco.";
      return result;
    }
    result.lots.forEach((lot) => {
      if (lot.service !== "03" && lot.trailerCents !== null && lot.trailerCents !== lot.totalCents) {
        result.warnings.push(`Lote ${lot.number}: total do trailer (${formatCentsBR(lot.trailerCents)}) diferente da soma dos lançamentos lidos (${formatCentsBR(lot.totalCents)}) — conferir.`);
      }
    });
    if (result.kind === "remessa") {
      result.warnings.push("Este arquivo é a remessa enviada ao banco (código 1 no header), ainda sem as ocorrências do retorno. Os lançamentos abaixo são os enviados; erro de processamento só aparece no arquivo retorno (código 2).");
    }
    result.items.forEach((item) => {
      result.totals.count += 1;
      result.totals.totalCents += item.amountCents;
      if (item.status === "sucesso") {
        result.totals.successCount += 1;
        result.totals.successCents += item.amountCents;
        if (item.visualStatus === "pago") {
          result.totals.paidCount += 1;
          result.totals.paidCents += item.amountCents;
        } else {
          result.totals.scheduledCount += 1;
          result.totals.scheduledCents += item.amountCents;
        }
      } else if (item.status === "erro") {
        result.totals.errorCount += 1;
        result.totals.errorCents += item.amountCents;
      } else if (item.status === "dda") {
        result.totals.ddaCount += 1;
        result.totals.ddaCents += item.amountCents;
      } else {
        result.totals.pendingCount += 1;
        result.totals.pendingCents += item.amountCents;
      }
    });
    result.ok = true;
    return result;
  }


  /* Bancos de remessa/retorno (15/12/2026): o botão é genérico
     ("Remessa | Retorno") e o banco é detectado automaticamente pelo
     código nas posições 1–3 do header CNAB; o botão Banco dentro da
     janela permite escolher manualmente como alternativa/confirmação.
     Hoje só o Bradesco tem leitura mapeada (CNAB 240 acima). Para
     cadastrar outro banco depois: mapear o layout DELE a partir de
     arquivos reais, escrever o parser próprio e adicionar uma
     entrada aqui com mapped: true e parse apontando para ele — o
     botão Banco é montado deste registro e passa a mostrá-lo.
     Nunca apontar o parser de um banco para outro nem marcar como
     mapeado sem leitura conferida: banco não mapeado não lê arquivo. */
  const REMESSA_RETORNO_BANKS = [
    { id: "bradesco", code: "237", name: "Bradesco", layout: "CNAB 240",
      mapped: true, parse: parseBradescoReturnFile }
  ];

  function listRemessaRetornoBanks() {
    return REMESSA_RETORNO_BANKS.map((bank) => ({
      id: bank.id, code: bank.code, name: bank.name,
      layout: bank.layout, mapped: bank.mapped === true,
      label: `${bank.name} (${bank.code}) — ${bank.layout}`
    }));
  }

  /* Detecção automática: código do banco nas posições 1–3 do header
     de arquivo CNAB (registro tipo 0 na posição 8). Só detecta; quem
     lê é o parser do banco, e só se ele estiver mapeado. */
  function detectRemessaRetornoBank(text) {
    const firstLine = String(text == null ? "" : text)
      .split(/\r\n|\r|\n/).find((line) => line.trim() !== "") || "";
    const code = cnabField(firstLine.padEnd(240, " "), 1, 3);
    if (cnabField(firstLine.padEnd(240, " "), 8, 8) !== "0" || !/^\d{3}$/.test(code)) {
      return { code: "", bank: null, mapped: false };
    }
    const entry = REMESSA_RETORNO_BANKS.find((bank) => bank.code === code) || null;
    return {
      code,
      bank: entry ? { id: entry.id, code: entry.code, name: entry.name, layout: entry.layout } : null,
      mapped: Boolean(entry && entry.mapped === true && typeof entry.parse === "function")
    };
  }

  function parseRemessaRetornoFile(text, bankId) {
    const wanted = String(bankId == null ? "" : bankId).trim().toLowerCase();
    const automatic = !wanted || wanted === "auto" || wanted === "automatico";
    const detected = detectRemessaRetornoBank(text);
    const bank = automatic
      ? REMESSA_RETORNO_BANKS.find((entry) => entry.code === detected.code) || null
      : REMESSA_RETORNO_BANKS.find((entry) =>
          entry.id === wanted || entry.code === wanted) || null;
    if (!bank || bank.mapped !== true || typeof bank.parse !== "function") {
      const mappedNames = REMESSA_RETORNO_BANKS
        .filter((entry) => entry.mapped === true)
        .map((entry) => `${entry.name} (${entry.code})`).join(", ");
      const error = automatic && detected.code
        ? `Banco ${detected.code} detectado no arquivo, mas ele ainda não tem leitura de remessa/retorno mapeada — o arquivo não foi lido. Por ora, só ${mappedNames} tem leitura; outros bancos entram quando o layout deles for mapeado.`
        : automatic
          ? `Não deu para detectar o banco neste arquivo (header CNAB não encontrado), então ele não foi lido. Confira se é um arquivo de remessa/retorno ou selecione o banco manualmente na caixa — por ora, só ${mappedNames} tem leitura mapeada.`
          : `Este banco ainda não tem leitura de remessa/retorno mapeada, então o arquivo não foi lido. Por ora, selecione um banco mapeado: ${mappedNames}.`;
      return {
        ok: false, bank: detected.code || "", bankName: "", selectedBank: null,
        detectedBankCode: detected.code || "",
        detection: automatic ? "automatica" : "manual",
        kind: "", kindLabel: "", generatedDate: "", lots: [], items: [],
        warnings: [], error,
        totals: { count: 0, totalCents: 0, successCount: 0, successCents: 0,
          paidCount: 0, paidCents: 0, scheduledCount: 0, scheduledCents: 0,
          errorCount: 0, errorCents: 0, pendingCount: 0, pendingCents: 0,
          ddaCount: 0, ddaCents: 0 }
      };
    }
    const reading = bank.parse(text);
    reading.selectedBank = { id: bank.id, code: bank.code, name: bank.name, layout: bank.layout };
    reading.bankName = bank.name;
    reading.detectedBankCode = detected.code || bank.code;
    reading.detection = automatic ? "automatica" : "manual";
    if (!reading.ok && reading.bank && reading.bank !== bank.code) {
      reading.error = `Este arquivo é do banco ${reading.bank}, mas o banco selecionado na janela é ${bank.name} (${bank.code}). Volte para "Automático" para detectar pelo arquivo ou selecione o banco dele — por ora só ${bank.name} tem leitura mapeada.`;
    }
    return reading;
  }

  /* Correspondência retorno x parcela do levantamento (15/12/2026):
     só sugere sincronizar quando valor bate ao centavo E (vencimento
     igual com nome parecido OU referência do documento na descrição).
     Empate no topo = ambíguo, sem botão; cada parcela casa uma vez só;
     já paga não baixa de novo. Quem confirma é o Thiago, na janela. */
  function cnabNameTokens(value) {
    return normalizeDescription(value).split(" ")
      .filter((token) => token.length >= 3 && !/^\d+$/.test(token));
  }
  function matchReturnItemsToPayments(items, companies) {
    const candidates = [];
    (items || []).forEach((item, itemIndex) => {
      if (!item || !item.syncAction) return;
      const itemTokens = new Set(cnabNameTokens(item.name));
      const docDigits = String(item.documentRef || "").replace(/\D/g, "");
      (companies || []).forEach((company, companyIndex) => {
        ((company && company.payments) || []).forEach((payment, paymentIndex) => {
          const cents = Number.isSafeInteger(payment.amountCents)
            ? payment.amountCents : centsFromValue(payment.amount);
          if (!cents || cents !== item.amountCents) return;
          const text = [payment.supplier, payment.history, payment.description]
            .filter(Boolean).join(" | ");
          const payTokens = new Set(cnabNameTokens(text));
          const shared = [...itemTokens].filter((token) => payTokens.has(token)).length;
          const nameRatio = itemTokens.size ? shared / itemTokens.size : 0;
          const dueMatch = Boolean(item.dueDate && payment.dueDate === item.dueDate);
          const payDateMatch = Boolean(item.paymentDate && payment.dueDate === item.paymentDate);
          const docMatch = docDigits.length >= 4 &&
            String(text).replace(/\D/g, "").includes(docDigits);
          if (!docMatch && !(dueMatch && nameRatio >= 0.5)) return;
          const score = (docMatch ? 4 : 0) + (dueMatch ? 2 : 0) +
            (payDateMatch ? 1 : 0) + nameRatio;
          candidates.push({ itemIndex, companyIndex, paymentIndex, score,
            remittanceType: payment.remittanceType || "",
            remittanceDate: payment.remittanceDate || "",
            dueDate: payment.dueDate || "",
            statusKind: payment.statusKind || (payment.status === "paid" ? "paid"
              : payment.status === "authorized" ? "authorized" : "open") });
        });
      });
    });
    const results = {};
    const byItem = new Map();
    candidates.forEach((cand) => {
      if (!byItem.has(cand.itemIndex)) byItem.set(cand.itemIndex, []);
      byItem.get(cand.itemIndex).push(cand);
    });
    const ambiguous = new Set();
    byItem.forEach((list, itemIndex) => {
      const top = Math.max(...list.map((cand) => cand.score));
      if (list.filter((cand) => cand.score === top).length > 1) ambiguous.add(itemIndex);
    });
    const usedPayments = new Set();
    candidates
      .filter((cand) => !ambiguous.has(cand.itemIndex))
      .sort((a, b) => b.score - a.score)
      .forEach((cand) => {
        const key = `${cand.companyIndex}:${cand.paymentIndex}`;
        if (results[cand.itemIndex] || usedPayments.has(key)) return;
        usedPayments.add(key);
        const action = items[cand.itemIndex].syncAction;
        results[cand.itemIndex] = {
          state: action === "remessa"
            ? (cand.remittanceType === "standard" &&
                cand.remittanceDate === (cand.dueDate || items[cand.itemIndex].dueDate)
                ? "already-remessa" : "matched")
            : cand.statusKind === "paid" ? "already-paid"
            : cand.statusKind === "authorized" && action === "autorizado"
              ? "already-authorized" : "matched",
          companyIndex: cand.companyIndex, paymentIndex: cand.paymentIndex,
          score: cand.score
        };
      });
    (items || []).forEach((item, itemIndex) => {
      if (!item || !item.syncAction || results[itemIndex]) return;
      results[itemIndex] = { state: ambiguous.has(itemIndex) ? "ambiguous" : "none" };
    });
    return results;
  }

  const api = {
    parseMoneyToCents,
    centsFromValue,
    amountCentsOf,
    balanceCentsOf,
    formatCentsBR,
    formatMoneyBR,
    formatMoneyTyping,
    balanceUpdatedAtMs,
    paidAtMs,
    isValidISODate,
    dateBR,
    inPeriod,
    hasPeriod,
    companySummary,
    companyDayBalances,
    sumSummaries,
    addDaysISO,
    isWeekendISO,
    detailDates,
    fridayOfWeekISO,
    autoPeriodForWeek,
    autoPeriodForReportWeek,
    reportPendencies,
    isClosedReport,
    frozenTotalsFor,
    weekRangeForISODate,
    workWeekForISODate,
    splitReportByWorkWeek,
    joinedWeeksSegment,
    separateJoinedReportsBelow,
    preserveUpdatedOwnBalances,
    reportWeekState,
    groupClosedReportsByWeek,
    reportHasContent,
    reportWeekKeyOf,
    PRE_APPLIED_BALANCE_LABEL,
    PRE_APPLIED_ADJUSTED_BALANCE_LABEL,
    PREVIOUS_BALANCE_NOT_USED_LABEL,
    previousBalanceCandidate,
    setPreviousBalanceCandidate,
    usesPreviousBalance,
    isPreAppliedBalance,
    previousBalanceWasAdjusted,
    balanceOriginLabel,
    previousBalanceChoiceLabel,
    clearPreAppliedBalance,
    normalizePreviousBalanceChoice,
    setUsePreviousBalance,
    markBalanceUpdated,
    normalizeWeekKeys,
    reportWeekKeysOf,
    isJoinedWeeksReport,
    weekKeysForPeriod,
    openingWeekDecision,
    joinWeekReports,
    previousWeekLeftover,
    preparePreviousBalance,
    applySeparateWeekBalance,
    preservePreviousBalanceChoices,
    canonicalSaveReport,
    saveButtonState,
    extractWeekReport,
    reportThroughWeek,
    reportOutputSegments,
    reportItemCount,
    isSupersededReport,
    findWeekReportToReuse,
    consolidateDuplicateWeekReports,
    itemIdentityKey,
    mergeReportItems,
    reportContainsReportItems,
    historyCompanyPeriod,
    previousDayRolloverPlan,
    normalizeDescription,
    normalizeDetailSeparators,
    splitDetailParts,
    composeDetail,
    importKey,
    classifyImportRows,
    dedupeImportRows,
    externalOriginKey,
    mergeExternalSeed,
    WHATSAPP_SEPARATOR,
    whatsappBalanceObservationLines,
    companyObservationHeaderLines,
    whatsappCompanyReportLines,
    cleanBarcode,
    validateBarcode,
    decodeItfRuns,
    scanBarcodeImage,
    parseBradescoReturnFile,
    listRemessaRetornoBanks,
    detectRemessaRetornoBank,
    parseRemessaRetornoFile,
    matchReturnItemsToPayments
  };

  global.LevFinCore = api;
  if (typeof module !== "undefined" && module.exports) module.exports = api;
})(typeof window !== "undefined" ? window : globalThis);

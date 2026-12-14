/* LevFin — motor puro de leitura de print (OCR).
   Recebe as palavras já lidas pelo OCR do hospedeiro ({text, confidence,
   bbox:{x0,y0,x1,y1}}) e devolve linhas + diagnóstico. Sem DOM, sem
   armazenamento e sem rede: a mesma regra vale no GitHub Pages e no
   futuro módulo do gestão.

   Regra central (pedido do Thiago): o usuário não prepara o print.
   O motor procura a tabela em qualquer ponto da imagem, reconhece as
   colunas necessárias pelo cabeçalho (sinônimos, abreviações e erro
   leve de OCR), segmenta TODAS as colunas — conhecidas e
   desconhecidas — como zonas separadas e extrai só o necessário.
   Coluna desconhecida é zona explicitamente ignorada e nunca
   contamina o campo vizinho.

   Regra do espaço (Thiago, 2026-12-12): dentro da linha, um espaço
   maior que o padrão encerra o campo. O trecho depois do vão só
   entra se pertencer a uma coluna necessária reconhecida; senão é
   ignorado. Isso é aplicado na escolha do trecho (chunk) de cada
   célula: trechos separados por vão grande não são juntados. */
(function (global) {
  "use strict";

  var FIELDS = ["dueDate", "amount", "description", "status"];
  var FIELD_NAMES = {
    dueDate: "vencimento",
    amount: "valor",
    description: "descrição",
    status: "situação"
  };

  /* ---------------- normalização e semelhança ---------------- */

  function normalizeText(value) {
    return String(value == null ? "" : value)
      .normalize("NFD")
      .replace(/[\u0300-\u036f]/g, "")
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, " ")
      .trim()
      .replace(/\s+/g, " ");
  }

  /* Para casar cabeçalho: confusão típica de OCR dentro de palavra
     (Va1or, Forneced0r) vira letra antes da comparação. */
  function matchNormalize(value) {
    return normalizeText(value)
      .split(" ")
      .map(function (token) {
        if (!/[a-z]/.test(token)) return token;
        return token
          .replace(/0/g, "o")
          .replace(/1/g, "l")
          .replace(/5/g, "s")
          .replace(/8/g, "b");
      })
      .join(" ");
  }

  function levenshtein(a, b) {
    if (a === b) return 0;
    var prev = [];
    var curr = [];
    var i, j;
    for (j = 0; j <= b.length; j++) prev[j] = j;
    for (i = 1; i <= a.length; i++) {
      curr[0] = i;
      for (j = 1; j <= b.length; j++) {
        curr[j] = Math.min(
          prev[j] + 1,
          curr[j - 1] + 1,
          prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1)
        );
      }
      var tmp = prev; prev = curr; curr = tmp;
    }
    return prev[b.length];
  }

  function similarity(a, b) {
    if (!a || !b) return 0;
    if (a === b) return 1;
    return 1 - levenshtein(a, b) / Math.max(a.length, b.length);
  }

  function median(values) {
    if (!values.length) return 0;
    var sorted = values.slice().sort(function (a, b) { return a - b; });
    return sorted[Math.floor(sorted.length / 2)];
  }

  function clamp(value, min, max) {
    return Math.max(min, Math.min(max, value));
  }

  /* ---------------- dicionário de cabeçalhos ----------------
     tier maior = coluna mais específica para o campo. Colunas
     ignoradas conhecidas têm tier negativo como candidatas: nunca
     são escolhidas sozinhas (emissão não vira vencimento, valor
     bruto não vira valor), mas ficam disponíveis no mapeamento
     para o usuário trocar na prévia. */

  function headerEntries(mode) {
    var receipts = mode === "receipts";
    var entries = [];
    function add(field, tier, phrases, part) {
      phrases.forEach(function (phrase) {
        entries.push({
          field: field, tier: tier, phrase: phrase, ignored: false,
          part: part || null
        });
      });
    }
    function ignore(candidateField, candidateTier, kind, reason, phrases) {
      phrases.forEach(function (phrase) {
        entries.push({
          field: null, tier: 0, phrase: phrase, ignored: true,
          candidateField: candidateField, candidateTier: candidateTier,
          kind: kind, reason: reason
        });
      });
    }

    if (receipts) {
      add("dueDate", 100, [
        "data de recebimento", "data recebimento", "dt recebimento",
        "recebimento", "receber em", "data prevista de recebimento",
        "previsao de recebimento", "vencimento", "data de vencimento",
        "dt vencimento", "dt vencto", "vencto", "venc"
      ]);
      add("dueDate", 90, ["data prevista", "previsao"]);
    } else {
      add("dueDate", 100, [
        "vencimento", "data de vencimento", "dt vencimento",
        "data vencimento", "dt vencto", "data vencto", "vencto", "venc",
        "data de pagamento", "data pagamento", "dt pagamento",
        "pagar em", "data prevista de pagamento",
        "data prevista pagamento", "previsao de pagamento"
      ]);
      add("dueDate", 80, ["data prevista", "previsao"]);
    }
    add("dueDate", 60, ["data", "dt"]);

    add("amount", 110, receipts
      ? ["valor liquido", "liquido", "valor final", "valor a receber",
         "total a receber", "a receber", "valor a pagar", "total a pagar"]
      : ["valor liquido", "liquido", "valor final", "valor a pagar",
         "total a pagar", "a pagar", "valor devido",
         "valor a receber", "total a receber"]);
    add("amount", 100, [
      "valor", "montante", "importancia", "vlr", "valor total", "vlr total"
    ]);
    add("amount", 90, ["total"]);

    if (receipts) {
      add("description", 100, [
        "cliente", "origem", "pagador", "razao social",
        "nome do cliente", "cliente origem"
      ], "supplier");
      add("description", 70, ["fornecedor", "favorecido", "beneficiario"], "supplier");
    } else {
      add("description", 100, [
        "fornecedor", "favorecido", "razao social", "beneficiario",
        "nome do fornecedor", "fornecedor favorecido"
      ], "supplier");
      add("description", 70, ["cliente", "origem", "pagador"], "supplier");
    }
    add("description", 90, [
      "descricao", "historico", "lancamento", "titulo", "discriminacao"
    ], "history");
    add("description", 80, ["nome fantasia"], "supplier");
    add("description", 60, ["nome"], "supplier");

    add("status", 100, [
      "situacao", "status", "estado", "condicao", "etapa",
      "situacao do pagamento", "status do pagamento"
    ]);
    add("status", 90, ["confirmado", "confirmacao"]);

    var knownReason = "coluna conhecida que não entra nesta importação";
    ignore("dueDate", -10, "date",
      "data que não é o vencimento; ignorada nesta importação", [
        "emissao", "data de emissao", "data emissao", "dt emissao",
        "criacao", "data de criacao", "competencia", "cadastro",
        "data de cadastro", "data de lancamento", "data do documento"
      ]);
    ignore("amount", -10, "money",
      "valor que não é o valor final; ignorado nesta importação", [
        "valor bruto", "bruto", "valor original"
      ]);
    ignore("amount", -20, "money",
      "ajuste do valor; ignorado nesta importação", [
        "desconto", "juros", "multa", "acrescimo", "abatimento",
        "percentual", "taxa"
      ]);
    ignore("description", -10, "text", knownReason, [
      "observacao", "observacoes", "complemento"
    ]);
    ignore(null, 0, "other", knownReason, [
      "codigo", "cod", "numero", "documento", "doc", "parcela",
      "plano de contas", "plano de conta", "plano",
      "centro de custo", "centro de custos", "centro", "correntista",
      "ccusto", "categoria", "banco", "conta", "conta bancaria",
      "metodo", "forma de pagamento", "forma", "criado por",
      "criador", "anexo", "anexos", "anexo s", "acoes", "acao", "id", "referencia",
      "nosso numero", "agencia", "carteira", "tipo", "empresa",
      "filial", "unidade", "responsavel", "vendedor", "saldo",
      "metodo de pagamento", "remessa"
    ]);
    return entries;
  }

  function tokensOf(text) {
    return text ? text.split(" ") : [];
  }

  function containsTokens(haystack, needle) {
    if (!needle.length || needle.length > haystack.length) return false;
    for (var i = 0; i + needle.length <= haystack.length; i++) {
      var ok = true;
      for (var j = 0; j < needle.length; j++) {
        if (haystack[i + j] !== needle[j]) { ok = false; break; }
      }
      if (ok) return true;
    }
    return false;
  }

  /* Pontuação de casamento de um rótulo com um sinônimo (0-100).
     Com cache: os candidatos a cabeçalho repetem as mesmas
     comparações muitas vezes num print grande. */
  var matchScoreCache = new Map();
  function matchEntryScore(cellNorm, entryPhrase) {
    var key = cellNorm + "\u0000" + entryPhrase;
    if (matchScoreCache.has(key)) return matchScoreCache.get(key);
    var score = computeMatchEntryScore(cellNorm, entryPhrase);
    if (matchScoreCache.size > 20000) matchScoreCache.clear();
    matchScoreCache.set(key, score);
    return score;
  }

  function computeMatchEntryScore(cellNorm, entryPhrase) {
    if (!cellNorm || !entryPhrase) return 0;
    if (cellNorm === entryPhrase) return 100;
    var cellTokens = tokensOf(cellNorm);
    var entryTokens = tokensOf(entryPhrase);
    if (containsTokens(cellTokens, entryTokens)) {
      return 90 - Math.min(12, (cellTokens.length - entryTokens.length) * 3);
    }
    if (cellNorm.length >= 3 && containsTokens(entryTokens, cellTokens)) {
      return 78;
    }
    if (cellTokens.length === entryTokens.length) {
      var sum = 0;
      var min = 1;
      for (var i = 0; i < cellTokens.length; i++) {
        var sim = similarity(cellTokens[i], entryTokens[i]);
        sum += sim;
        min = Math.min(min, sim);
      }
      var avg = sum / cellTokens.length;
      if (avg >= 0.8 && min >= 0.6) return Math.round(avg * 92);
    }
    if (entryTokens.length === 1) {
      var entry = entryTokens[0];
      for (var k = 0; k < cellTokens.length; k++) {
        var token = cellTokens[k];
        if (token.length >= 4 && entry.length > token.length &&
            entry.indexOf(token) === 0) return 84;
        var tokenSim = similarity(token, entry);
        if (tokenSim >= 0.85) return Math.round(tokenSim * 84);
      }
    }
    return 0;
  }

  function classifyLabel(label, entries) {
    var norm = matchNormalize(label);
    if (!entries._classifyCache) entries._classifyCache = new Map();
    if (entries._classifyCache.has(norm)) {
      return entries._classifyCache.get(norm);
    }
    var result = computeClassifyLabel(norm, entries);
    entries._classifyCache.set(norm, result);
    return result;
  }

  function computeClassifyLabel(norm, entries) {
    var best = null;
    var candidateTiers = {};
    entries.forEach(function (entry) {
      var score = matchEntryScore(norm, entry.phrase);
      if (score < 70) return;
      var field = entry.ignored ? entry.candidateField : entry.field;
      var tier = entry.ignored ? entry.candidateTier : entry.tier;
      if (field && (candidateTiers[field] === undefined ||
          tier > candidateTiers[field])) {
        candidateTiers[field] = tier;
      }
      if (!best || score > best.score ||
          (score === best.score && !entry.ignored && best.entry.ignored)) {
        best = { entry: entry, score: score };
      }
    });
    if (!best) {
      return {
        field: null, tier: 0, matchScore: 0, ignoredReason: null,
        kind: "unknown", candidateTiers: candidateTiers
      };
    }
    if (best.entry.ignored) {
      return {
        field: null, tier: 0, matchScore: best.score,
        ignoredReason: best.entry.reason, kind: best.entry.kind,
        candidateTiers: candidateTiers
      };
    }
    return {
      field: best.entry.field, tier: best.entry.tier,
      part: best.entry.part || null,
      matchScore: best.score, ignoredReason: null, kind: "field",
      candidateTiers: candidateTiers
    };
  }

  /* ---------------- palavras e linhas ---------------- */

  function sanitizeWords(words) {
    if (!Array.isArray(words)) return [];
    return words.filter(function (word) {
      return word && typeof word.text === "string" && word.text.trim() &&
        word.bbox &&
        Number.isFinite(word.bbox.x0) && Number.isFinite(word.bbox.x1) &&
        Number.isFinite(word.bbox.y0) && Number.isFinite(word.bbox.y1);
    }).map(function (word) {
      return {
        text: word.text.trim(),
        confidence: Number.isFinite(word.confidence)
          ? clamp(word.confidence, 0, 100) : 75,
        bbox: {
          x0: Math.min(word.bbox.x0, word.bbox.x1),
          x1: Math.max(word.bbox.x0, word.bbox.x1),
          y0: Math.min(word.bbox.y0, word.bbox.y1),
          y1: Math.max(word.bbox.y0, word.bbox.y1)
        }
      };
    });
  }

  function wordCenterX(word) { return (word.bbox.x0 + word.bbox.x1) / 2; }
  function wordCenterY(word) { return (word.bbox.y0 + word.bbox.y1) / 2; }
  function wordHeight(word) { return Math.max(1, word.bbox.y1 - word.bbox.y0); }

  function groupIntoLines(words) {
    if (!words.length) return [];
    var heights = words.map(wordHeight);
    var tolerance = Math.max(5, median(heights) * 0.65);
    var sorted = words.slice().sort(function (a, b) {
      return wordCenterY(a) - wordCenterY(b) || a.bbox.x0 - b.bbox.x0;
    });
    var lines = [];
    sorted.forEach(function (word) {
      var y = wordCenterY(word);
      var line = null;
      for (var i = lines.length - 1; i >= Math.max(0, lines.length - 3); i--) {
        if (Math.abs(lines[i].centerY - y) <= tolerance) { line = lines[i]; break; }
      }
      if (!line) {
        line = { words: [], centerY: y };
        lines.push(line);
      }
      line.words.push(word);
      line.centerY = median(line.words.map(wordCenterY));
    });
    lines.forEach(function (line, index) {
      line.index = index;
      line.words.sort(function (a, b) { return a.bbox.x0 - b.bbox.x0; });
      line.top = Math.min.apply(null, line.words.map(function (w) { return w.bbox.y0; }));
      line.bottom = Math.max.apply(null, line.words.map(function (w) { return w.bbox.y1; }));
      line.height = median(line.words.map(wordHeight));
      line.text = line.words.map(function (w) { return w.text; }).join(" ");
    });
    return lines.sort(function (a, b) { return a.centerY - b.centerY; })
      .map(function (line, index) { line.index = index; return line; });
  }

  /* ---------------- segmentação do cabeçalho ----------------
     Frases conhecidas são travadas como uma célula (mesmo com vão
     pequeno até a coluna vizinha); palavras restantes agrupam por
     vão pequeno; segmentos empilhados (cabeçalho em 2-3 linhas)
     fundem por sobreposição horizontal. */

  function segmentBand(bandLines, entries, medianHeight) {
    var segments = [];
    bandLines.forEach(function (line, lineOffset) {
      var words = line.words;
      var locked = words.map(function () { return false; });
      var lineSegments = [];
      var i = 0;
      while (i < words.length) {
        var lockedHere = null;
        for (var len = Math.min(4, words.length - i); len >= 1; len--) {
          var slice = words.slice(i, i + len);
          var gapsOk = true;
          for (var g = 1; g < slice.length; g++) {
            if (slice[g].bbox.x0 - slice[g - 1].bbox.x1 > medianHeight * 2.5) {
              gapsOk = false; break;
            }
          }
          if (!gapsOk) continue;
          var phrase = matchNormalize(slice.map(function (w) { return w.text; }).join(" "));
          var bestScore = 0;
          entries.forEach(function (entry) {
            var score = matchEntryScore(phrase, entry.phrase);
            if (score > bestScore) bestScore = score;
          });
          /* Tabela compacta: rótulos vizinhos ("Situação Vencimento",
             "Fornecedor Histórico") só contêm um sinônimo e pontuam
             ~87; travar isso fundiria duas colunas numa só e perderia
             a situação. Frase de cabeçalho de verdade ("Data de
             Vencimento", "Valor líquido") casa quase exata. */
          if ((len >= 2 && bestScore >= 92) || (len === 1 && bestScore >= 100)) {
            lockedHere = { words: slice, length: len };
            break;
          }
        }
        if (lockedHere) {
          for (var k = 0; k < lockedHere.length; k++) locked[i + k] = true;
          lineSegments.push({ words: lockedHere.words, lineOffset: lineOffset, locked: true });
          i += lockedHere.length;
        } else {
          i += 1;
        }
      }
      /* palavras não travadas agrupam por vão pequeno */
      var current = null;
      words.forEach(function (word, index) {
        if (locked[index]) { current = null; return; }
        if (current &&
            word.bbox.x0 - current.words[current.words.length - 1].bbox.x1 <=
              medianHeight * 0.75) {
          current.words.push(word);
        } else {
          current = { words: [word], lineOffset: lineOffset, locked: false };
          lineSegments.push(current);
        }
      });
      lineSegments.sort(function (a, b) { return a.words[0].bbox.x0 - b.words[0].bbox.x0; });
      segments = segments.concat(lineSegments);
    });

    segments.forEach(function (segment) {
      segment.x0 = Math.min.apply(null, segment.words.map(function (w) { return w.bbox.x0; }));
      segment.x1 = Math.max.apply(null, segment.words.map(function (w) { return w.bbox.x1; }));
      segment.label = segment.words.map(function (w) { return w.text; }).join(" ");
    });

    /* funde segmentos vizinhos da mesma linha se juntos formam um
       sinônimo bem melhor (ex.: "Valor" + vão + "líquido") */
    var merged = true;
    var guard = 0;
    while (merged && guard++ < 20) {
      merged = false;
      segments.sort(function (a, b) {
        return a.lineOffset - b.lineOffset || a.x0 - b.x0;
      });
      for (var s = 0; s < segments.length - 1 && !merged; s++) {
        var a = segments[s];
        var b = segments[s + 1];
        if (a.lineOffset !== b.lineOffset) continue;
        if (b.x0 - a.x1 > medianHeight * 3) continue;
        var combined = a.label + " " + b.label;
        var combinedClass = classifyLabel(combined, entries);
        var aClass = classifyLabel(a.label, entries);
        var bClass = classifyLabel(b.label, entries);
        if (combinedClass.matchScore >= 92 &&
            combinedClass.matchScore > aClass.matchScore &&
            combinedClass.matchScore > bClass.matchScore) {
          segments.splice(s, 2, {
            words: a.words.concat(b.words),
            lineOffset: a.lineOffset,
            locked: true,
            x0: Math.min(a.x0, b.x0),
            x1: Math.max(a.x1, b.x1),
            label: combined
          });
          merged = true;
        }
      }
    }

    /* funde segmentos empilhados de linhas vizinhas do cabeçalho */
    var parent = segments.map(function (_, index) { return index; });
    function find(x) { return parent[x] === x ? x : (parent[x] = find(parent[x])); }
    for (var p = 0; p < segments.length; p++) {
      for (var q = p + 1; q < segments.length; q++) {
        var sp = segments[p];
        var sq = segments[q];
        if (sp.lineOffset === sq.lineOffset) continue;
        var overlap = Math.min(sp.x1, sq.x1) - Math.max(sp.x0, sq.x0);
        var narrower = Math.min(sp.x1 - sp.x0, sq.x1 - sq.x0);
        if (overlap > 0 && overlap >= narrower * 0.25) {
          parent[find(p)] = find(q);
        }
      }
    }
    var groups = {};
    segments.forEach(function (segment, index) {
      var root = find(index);
      if (!groups[root]) groups[root] = [];
      groups[root].push(segment);
    });
    var cells = Object.keys(groups).map(function (root) {
      var group = groups[root].sort(function (a, b) {
        return a.lineOffset - b.lineOffset || a.x0 - b.x0;
      });
      var words = [];
      group.forEach(function (segment) { words = words.concat(segment.words); });
      var label = group.map(function (segment) { return segment.label; }).join(" ");
      var cell = {
        label: label,
        words: words,
        x0: Math.min.apply(null, group.map(function (s) { return s.x0; })),
        x1: Math.max.apply(null, group.map(function (s) { return s.x1; }))
      };
      cell.centerX = (cell.x0 + cell.x1) / 2;
      var classification = classifyLabel(label, entries);
      cell.field = classification.field;
      cell.detailPart = classification.part || null;
      cell.tier = classification.tier;
      cell.matchScore = classification.matchScore;
      cell.ignoredReason = classification.ignoredReason;
      cell.kind = classification.kind;
      cell.candidateTiers = classification.candidateTiers;
      return cell;
    });
    cells.sort(function (a, b) { return a.x0 - b.x0 || a.centerX - b.centerX; });
    /* célula só com símbolo de moeda ("Valor (R$)") não é coluna;
       setinha de ordenação do cabeçalho lida como "x"/"v"/".." também
       não é coluna: fora da lista, sem virar coluna ignorada nem
       opção de mapeamento, e sem deslocar a fronteira das vizinhas */
    return cells.filter(function (cell) {
      if (/^\(?R\$\)?$/i.test(cell.label.trim())) return false;
      var norm = matchNormalize(cell.label);
      if (!norm) return false;
      var tokens = norm.split(" ");
      if (!cell.field && tokens.every(function (token) {
        return token.length <= 1;
      })) return false;
      return true;
    });
  }

  /* ---------------- zonas das colunas ---------------- */

  function preliminaryZones(cells) {
    cells.forEach(function (cell, index) {
      var prev = cells[index - 1];
      var next = cells[index + 1];
      cell.zoneLeft = !prev ? -Infinity
        : (prev.x1 < cell.x0 ? (prev.x1 + cell.x0) / 2
           : (prev.centerX + cell.centerX) / 2);
      cell.zoneRight = !next ? Infinity
        : (cell.x1 < next.x0 ? (cell.x1 + next.x0) / 2
           : (cell.centerX + next.centerX) / 2);
    });
  }

  /* Fronteira entre colunas vizinhas. O meio do vão entre os
     rótulos do cabeçalho NÃO serve para coluna larga de texto com
     rótulo curto ("Fornecedor" com nome comprido, "Histórico" ao
     lado): esse meio cai dentro do texto e a fronteira acabava num
     espaço entre palavras do fornecedor, vazando o fim do nome
     (ex.: "CÂN...") para o histórico. A fronteira é ancorada no
     início da próxima coluna (o x do rótulo seguinte, nas colunas
     alinhadas à esquerda) e refinada pelo vão vertical persistente
     entre as linhas, pelo alinhamento dos inícios/fins de palavra e
     pelo padrão do campo (valor/data/situação não aceitam texto
     solto do vizinho). */
  function refineZones(cells, dataWords, medianHeight, options) {
    var height = medianHeight || 14;
    /* agrupa as palavras de dados por linha para medir o vão */
    var sorted = dataWords.slice().sort(function (a, b) {
      return wordCenterY(a) - wordCenterY(b) || a.bbox.x0 - b.bbox.x0;
    });
    var dataLines = [];
    sorted.forEach(function (word) {
      var y = wordCenterY(word);
      var line = dataLines[dataLines.length - 1];
      if (!line || Math.abs(line.centerY - y) > Math.max(5, height * 0.65)) {
        line = { centerY: y, words: [] };
        dataLines.push(line);
      }
      line.words.push(word);
    });
    dataLines.forEach(function (line) {
      line.words.sort(function (a, b) { return a.bbox.x0 - b.bbox.x0; });
    });
    var wordInfo = dataWords.map(function (word) {
      var text = word.text || "";
      return {
        word: word,
        center: wordCenterX(word),
        isDate: findDateCandidates(text).length > 0,
        isMoney: /[.,]/.test(text) && Boolean(parseMoneyToken(text, options)),
        isStatus: Boolean(parseStatusText(text, options && options.mode).status),
        isAlpha: /[A-Za-zÀ-ÿ]{3,}/.test(text)
      };
    });
    function semanticPenalty(info, cell) {
      if (!cell || !cell.field) return 0;
      if (cell.field === "amount" && info.isAlpha && !info.isMoney) return 600;
      if (cell.field === "dueDate" && info.isAlpha && !info.isDate && !info.isStatus) return 300;
      if (cell.field === "status" && info.isAlpha && !info.isStatus) return 300;
      if (cell.field !== "dueDate" && info.isDate && cell.field !== "description") return 300;
      return 0;
    }
    var boundaries = [];
    for (var i = 0; i < cells.length - 1; i++) {
      var left = cells[i];
      var right = cells[i + 1];
      var lo = Math.min(left.centerX, right.centerX);
      var hi = Math.max(left.centerX, right.centerX);
      var ideal = left.x1 < right.x0
        ? (left.x1 + right.x0) / 2
        : (left.centerX + right.centerX) / 2;
      ideal = clamp(ideal, lo, hi);
      var prior;
      if (right.field === "amount") {
        /* Valor é alinhado à direita: o rótulo fica longe do início
           da coluna. Ancora no primeiro valor lido abaixo. */
        var moneyStarts = wordInfo.filter(function (info) {
          return info.isMoney && info.word.bbox.x0 > left.centerX;
        }).map(function (info) { return info.word.bbox.x0; });
        prior = moneyStarts.length
          ? clamp(Math.min.apply(null, moneyStarts) - height * 1.2, lo, hi)
          : ideal;
      } else {
        prior = clamp(right.x0 - height * 0.35, lo, hi);
      }
      var candidates = [ideal, prior, right.x0 - height * 0.35, left.x1 + height * 0.35];
      dataWords.forEach(function (word) {
        [word.bbox.x0, word.bbox.x1].forEach(function (edge) {
          if (edge > lo && edge < hi) candidates.push(edge);
        });
      });
      candidates = Array.from(new Set(candidates.map(function (point) {
        return Math.round(point * 10) / 10;
      }))).sort(function (a, b) { return a - b; });
      var points = [prior, ideal];
      for (var c = 1; c < candidates.length; c++) {
        points.push((candidates[c - 1] + candidates[c]) / 2);
      }
      var best = prior;
      var bestCost = Infinity;
      points.forEach(function (point) {
        if (point <= lo || point >= hi) return;
        var cost = Math.abs(point - prior) * 10;
        wordInfo.forEach(function (info) {
          var word = info.word;
          if (word.bbox.x0 < point - 1 && word.bbox.x1 > point + 1) cost += 300;
          cost += semanticPenalty(info, info.center < point ? left : right);
        });
        dataLines.forEach(function (line) {
          var prevEnd = null;
          var nextStart = null;
          line.words.forEach(function (word) {
            if (word.bbox.x1 <= point && (prevEnd === null || word.bbox.x1 > prevEnd)) prevEnd = word.bbox.x1;
            if (word.bbox.x0 >= point && (nextStart === null || word.bbox.x0 < nextStart)) nextStart = word.bbox.x0;
          });
          if (prevEnd !== null && nextStart !== null) {
            cost -= Math.min(nextStart - prevEnd, height * 4) * 1.5;
          }
          if (nextStart !== null && nextStart - point <= height * 1.2) cost -= 80;
          if (prevEnd !== null && point - prevEnd <= height * 1.2) cost -= 40;
        });
        if (cost < bestCost) { bestCost = cost; best = point; }
      });
      boundaries.push(best);
    }
    cells.forEach(function (cell, index) {
      cell.zoneLeft = index === 0 ? -Infinity : boundaries[index - 1];
      cell.zoneRight = index === cells.length - 1 ? Infinity : boundaries[index];
    });
  }

  /* Palavra pertence à coluna onde ela COMEÇA: nome truncado da
     coluna do fornecedor ("...COM CÂN...") pode encostar na zona do
     histórico, mas começou no fornecedor e fica lá; o mesmo vale
     para a última palavra do histórico encostando no valor. */
  function wordsInZone(words, cell) {
    return words.filter(function (word) {
      return word.bbox.x0 >= cell.zoneLeft - 1 &&
        word.bbox.x0 < cell.zoneRight - 1;
    }).sort(function (a, b) { return a.bbox.x0 - b.bbox.x0; });
  }

  /* Regra do espaço: separa os trechos da célula por vão maior que
     o padrão. Trechos separados nunca são juntados num campo só. */
  function splitChunks(words, medianHeight) {
    var chunks = [];
    var threshold = Math.max(10, medianHeight * 1.5);
    words.forEach(function (word) {
      var current = chunks[chunks.length - 1];
      if (current &&
          word.bbox.x0 - current.words[current.words.length - 1].bbox.x1 <= threshold) {
        current.words.push(word);
      } else {
        chunks.push({ words: [word] });
      }
    });
    chunks.forEach(function (chunk) {
      chunk.x0 = chunk.words[0].bbox.x0;
      chunk.x1 = chunk.words[chunk.words.length - 1].bbox.x1;
      chunk.text = chunk.words.map(function (w) { return w.text; }).join(" ");
      chunk.confidence = chunk.words.reduce(function (sum, w) {
        return sum + w.confidence;
      }, 0) / chunk.words.length;
    });
    return chunks;
  }

  function chunkHeaderScore(chunk, cell) {
    var overlap = Math.max(0, Math.min(chunk.x1, cell.x1) - Math.max(chunk.x0, cell.x0));
    var distance = chunk.x1 < cell.x0 ? cell.x0 - chunk.x1
      : chunk.x0 > cell.x1 ? chunk.x0 - cell.x1 : 0;
    return overlap * 2 - distance;
  }

  /* Escolhe o trecho da célula: o que pertence à coluna (perto do
     cabeçalho) e, para data/valor/situação, o que tem o padrão do
     campo. Trecho depois de vão grande que não é o escolhido é
     tratado como outra coluna e ignorado. */
  function chooseChunk(chunks, cell, field, options) {
    if (!chunks.length) return null;
    if (chunks.length === 1) return chunks[0];
    var scored = chunks.map(function (chunk, index) {
      var score = chunkHeaderScore(chunk, cell) - index * 2;
      if (field === "dueDate" && findDateCandidates(chunk.text).length) score += 10000;
      if (field === "amount" && findMoneyCandidates(chunk.text, options).length) score += 10000;
      if (field === "status" && parseStatusText(chunk.text).status) score += 10000;
      if (field === "description" && /[a-zA-ZÀ-ÿ]/.test(chunk.text)) score += 500;
      return { chunk: chunk, score: score };
    }).sort(function (a, b) { return b.score - a.score; });
    return scored[0].chunk;
  }

  /* ---------------- datas ---------------- */

  var MONTHS = {
    jan: 1, janeiro: 1, fev: 2, fevereiro: 2, mar: 3, marco: 3,
    abr: 4, abril: 4, mai: 5, maio: 5, jun: 6, junho: 6,
    jul: 7, julho: 7, ago: 8, agosto: 8, set: 9, setembro: 9,
    out: 10, outubro: 10, nov: 11, novembro: 11, dez: 12, dezembro: 12
  };

  function isValidCalendarDate(year, month, day) {
    if (month < 1 || month > 12 || day < 1 || day > 31) return false;
    var date = new Date(Date.UTC(year, month - 1, day));
    return date.getUTCFullYear() === year &&
      date.getUTCMonth() === month - 1 &&
      date.getUTCDate() === day;
  }

  function isoDate(year, month, day) {
    return String(year).padStart(4, "0") + "-" +
      String(month).padStart(2, "0") + "-" +
      String(day).padStart(2, "0");
  }

  /* Confusões de OCR só dentro do token de data. */
  function fixDateToken(text) {
    return text.replace(/[0-9OolISB]+/g, function (token) {
      if (!/\d/.test(token)) return token;
      return token.replace(/[Oo]/g, "0").replace(/[lI]/g, "1")
        .replace(/S/g, "5").replace(/B/g, "8");
    });
  }

  var dateCandidatesCache = new Map();
  function findDateCandidates(text) {
    var key = String(text || "");
    if (dateCandidatesCache.has(key)) return dateCandidatesCache.get(key);
    var result = computeDateCandidates(key);
    if (dateCandidatesCache.size > 5000) dateCandidatesCache.clear();
    dateCandidatesCache.set(key, result);
    return result;
  }

  function computeDateCandidates(text) {
    var source = fixDateToken(String(text || ""));
    var candidates = [];
    var seenSpans = [];
    function overlaps(start, end) {
      return seenSpans.some(function (span) {
        return start < span[1] && end > span[0];
      });
    }
    function push(raw, start, end, year, month, day, flags) {
      if (overlaps(start, end)) return;
      seenSpans.push([start, end]);
      candidates.push({
        raw: raw, year: year, month: month, day: day,
        shortYear: Boolean(flags && flags.shortYear),
        noYear: Boolean(flags && flags.noYear),
        valid: year !== null && isValidCalendarDate(year, month, day)
      });
    }
    var match;
    var isoRe = /\b(\d{4})\s*[-/.]\s*(\d{1,2})\s*[-/.]\s*(\d{1,2})\b/g;
    while ((match = isoRe.exec(source))) {
      push(match[0], match.index, match.index + match[0].length,
        Number(match[1]), Number(match[2]), Number(match[3]));
    }
    var monthNameRe = /\b(\d{1,2})\s*(?:\/|-|\.|de\s+|\s)\s*([A-Za-zÀ-ÿ]{3,9})\.?(?:\s*(?:\/|-|\.|de\s+|\s)\s*(\d{4}|\d{2}))?\b/gi;
    while ((match = monthNameRe.exec(source))) {
      var month = MONTHS[normalizeText(match[2])];
      if (!month) continue;
      var year = match[3]
        ? (match[3].length === 2 ? 2000 + Number(match[3]) : Number(match[3]))
        : null;
      push(match[0], match.index, match.index + match[0].length,
        year, month, Number(match[1]),
        { shortYear: Boolean(match[3] && match[3].length === 2), noYear: !match[3] });
    }
    var brRe = /\b(\d{1,2})\s*[/.\-]\s*(\d{1,2})(?:\s*[/.\-]\s*(\d{4}|\d{2}))?\b/g;
    while ((match = brRe.exec(source))) {
      var y = match[3]
        ? (match[3].length === 2 ? 2000 + Number(match[3]) : Number(match[3]))
        : null;
      push(match[0], match.index, match.index + match[0].length,
        y, Number(match[2]), Number(match[1]),
        { shortYear: Boolean(match[3] && match[3].length === 2), noYear: !match[3] });
    }
    return candidates;
  }

  function parseDateCell(text, options) {
    var candidates = findDateCandidates(text);
    if (!candidates.length) {
      return { iso: "", issues: [], found: false };
    }
    var distinct = [];
    candidates.forEach(function (candidate) {
      var key = candidate.noYear
        ? "sem-ano-" + candidate.day + "-" + candidate.month
        : candidate.valid
          ? isoDate(candidate.year, candidate.month, candidate.day)
          : "invalida-" + candidate.raw;
      if (!distinct.some(function (item) { return item.key === key; })) {
        distinct.push({ key: key, candidate: candidate });
      }
    });
    if (distinct.length > 1) {
      return {
        iso: "", found: true,
        issues: ["Duas datas na mesma célula (" +
          distinct.map(function (d) { return d.candidate.raw; }).join(" e ") +
          ") — confira qual vale"]
      };
    }
    var candidate = distinct[0].candidate;
    if (candidate.noYear) {
      var referenceYear = options && Number(options.referenceYear);
      if (Number.isInteger(referenceYear) && referenceYear >= 2000 &&
          referenceYear <= 2100 &&
          isValidCalendarDate(referenceYear, candidate.month, candidate.day)) {
        return {
          iso: isoDate(referenceYear, candidate.month, candidate.day),
          found: true,
          issues: ["Ano completado: " + referenceYear + " — confira"]
        };
      }
      return {
        iso: "", found: true,
        issues: ["Data sem ano (" + candidate.raw + ") — confira"]
      };
    }
    if (!candidate.valid) {
      return {
        iso: "", found: true,
        issues: ["Data inválida lida: " + candidate.raw + " — confira"]
      };
    }
    var issues = [];
    if (candidate.shortYear) {
      issues.push("Ano de dois dígitos interpretado como " +
        candidate.year + " — confira");
    }
    return {
      iso: isoDate(candidate.year, candidate.month, candidate.day),
      found: true, issues: issues
    };
  }

  /* ---------------- valores ---------------- */

  function roundHalfUp(value) {
    return Math.floor(Math.abs(value) + 0.5) * (value < 0 ? -1 : 1);
  }

  /* Fallback equivalente ao parser único do finance-core, usado só
     se o hospedeiro não entregar options.parseMoneyToCents. */
  function fallbackParseMoneyToCents(value) {
    if (value === null || value === undefined) return null;
    var text = String(value).trim().replace(/R\$/gi, "").replace(/\s/g, "");
    if (!/^-?[\d.,]+$/.test(text)) return null;
    var negative = text.charAt(0) === "-";
    var body = negative ? text.slice(1) : text;
    if (/^\d{1,3}(?:\.\d{3})+\.\d{1,2}$/.test(body)) {
      var lastDotAt = body.lastIndexOf(".");
      body = body.slice(0, lastDotAt).replace(/\./g, "") + "," +
        body.slice(lastDotAt + 1);
    } else if (/^\d{1,3}(?:\.\d{3})+\d{2}$/.test(body)) {
      /* Vírgula perdida mantendo o ponto de milhar: "1.636,40"
         vira "1.63640" — os dois últimos dígitos são os centavos. */
      var digits = body.replace(/\./g, "");
      body = digits.slice(0, -2) + "," + digits.slice(-2);
    }
    var cents = null;
    if (body.indexOf(",") >= 0) {
      var parts = body.split(",");
      if (parts.length !== 2) return null;
      var intPart = parts[0].replace(/\./g, "");
      if (!/^\d+$/.test(intPart) || !/^\d+$/.test(parts[1])) return null;
      cents = Number(intPart) * 100 +
        roundHalfUp(Number("0." + parts[1]) * 100);
    } else if (/^\d{1,3}(?:\.\d{3})+$/.test(body)) {
      cents = Number(body.replace(/\./g, "")) * 100;
    } else if (/^\d+\.\d{1,2}$/.test(body)) {
      var dotParts = body.split(".");
      cents = Number(dotParts[0]) * 100 +
        Number(dotParts[1].padEnd(2, "0"));
    } else if (/^\d+$/.test(body)) {
      cents = Number(body) * 100;
    } else {
      return null;
    }
    if (!Number.isSafeInteger(cents)) return null;
    return negative ? -cents : cents;
  }

  function parseMoneyToken(token, options) {
    var raw = String(token || "").trim();
    if (!raw || raw.indexOf("%") >= 0) return null;
    var issues = [];
    var text = raw.replace(/\s+/g, "");
    text = text.replace(/R\$/gi, "");
    var accountingNegative = false;
    if (/^\(.*\)[DC]?$/i.test(text)) {
      accountingNegative = true;
      text = text.slice(1, text.lastIndexOf(")")) +
        text.slice(text.lastIndexOf(")") + 1);
      issues.push("Valor negativo (parênteses contábil) — confira");
    }
    var suffix = "";
    var suffixMatch = text.match(/([DC])$/i);
    if (suffixMatch && /\d/.test(text.slice(0, -1))) {
      suffix = suffixMatch[1].toUpperCase();
      text = text.slice(0, -1);
      issues.push("Sufixo " + suffix + " lido como contexto — confira o sinal");
    }
    text = text.replace(/R\$/gi, "");
    var corrected = false;
    if (/\d/.test(text) && /[OolISB]/.test(text)) {
      var fixed = text.replace(/[Oo]/g, "0").replace(/[lI]/g, "1")
        .replace(/S/g, "5").replace(/B/g, "8");
      if (/^-?[\d.,]+$/.test(fixed)) {
        text = fixed;
        corrected = true;
      }
    }
    if (!/^-?[\d.,]+$/.test(text)) return null;
    /* Vírgula dos centavos lida como ponto numa tela que já usa
       ponto de milhar: "1.636,40" vira "1.636.40" (e "91.500,00"
       vira "91.500.00"). Com dois ou mais pontos e grupo final de
       1-2 dígitos, o último ponto é o decimal e os anteriores são
       milhar — sem isso o valor nem era lido. */
    if (/^-?\d{1,3}(?:\.\d{3})+\.\d{1,2}$/.test(text)) {
      var lastDot = text.lastIndexOf(".");
      text = text.slice(0, lastDot).replace(/\./g, "") + "," +
        text.slice(lastDot + 1);
    } else if (/^-?\d{1,3}(?:\.\d{3})+\d{2}$/.test(text)) {
      /* Vírgula dos centavos perdida, ponto de milhar mantido:
         "1.636,40" vira "1.63640" e "1.854,40" vira "1.85440" —
         sem isso o valor nem era lido (linha 4 do reteste) ou
         entrava cem vezes maior. Os dois últimos dígitos são os
         centavos; o restante, com os pontos removidos, é a parte
         inteira. Forma inequívoca em coluna de dinheiro. */
      var sign = text.charAt(0) === "-" ? "-" : "";
      var onlyDigits = text.replace(/[-.]/g, "");
      text = sign + onlyDigits.slice(0, -2) + "," + onlyDigits.slice(-2);
    }
    var cents = null;
    var external = options && options.parseMoneyToCents;
    if (typeof external === "function") {
      try {
        cents = external(text, { ocr: true });
      } catch (error) {
        cents = null;
      }
      if (!Number.isSafeInteger(cents)) cents = fallbackParseMoneyToCents(text);
    } else {
      cents = fallbackParseMoneyToCents(text);
    }
    if (cents === null || cents === undefined) return null;
    if (accountingNegative && cents > 0) cents = -cents;
    if (corrected) {
      issues.push("Valor lido com correção de OCR — confira");
    }
    return { cents: cents, raw: raw, issues: issues, corrected: corrected };
  }

  /* Candidatos monetários dentro do trecho escolhido. Dois valores
     distintos no mesmo trecho são conflito — nunca concatenados. */
  var moneyCandidatesCache = new WeakMap();
  var fallbackMoneyCache = new Map();
  function findMoneyCandidates(text, options) {
    var parser = options && options.parseMoneyToCents;
    var cache = fallbackMoneyCache;
    if (typeof parser === "function") {
      if (!moneyCandidatesCache.has(parser)) {
        moneyCandidatesCache.set(parser, new Map());
      }
      cache = moneyCandidatesCache.get(parser);
    }
    var key = String(text || "");
    if (cache.has(key)) return cache.get(key);
    var result = computeMoneyCandidates(key, options);
    if (cache.size > 5000) cache.clear();
    cache.set(key, result);
    return result;
  }

  function computeMoneyCandidates(text, options) {
    var tokens = String(text || "").split(/\s+/).filter(Boolean);
    var merged = [];
    for (var i = 0; i < tokens.length; i++) {
      var token = tokens[i];
      if (/^(R\$|-|\(|-\()$/i.test(token) && i + 1 < tokens.length) {
        merged.push(token + tokens[i + 1]);
        i++;
      } else if (/^\)[DC]?$/i.test(token) && merged.length) {
        merged[merged.length - 1] += token;
      } else if (/^\d{1,3}$/.test(token) && i + 1 < tokens.length &&
                 /^\d{3},\d{1,2}$/.test(tokens[i + 1])) {
        merged.push(token + tokens[i + 1]);
        i++;
      } else if (/[\d][.,]$/.test(token) && i + 1 < tokens.length &&
                 /^\d+$/.test(tokens[i + 1])) {
        merged.push(token + tokens[i + 1]);
        i++;
      } else if (/^[DC]$/i.test(token) && merged.length) {
        merged[merged.length - 1] += token;
      } else {
        merged.push(token);
      }
    }
    var candidates = [];
    merged.forEach(function (token) {
      var parsed = parseMoneyToken(token, options);
      if (parsed) candidates.push(parsed);
    });
    return candidates;
  }

  function parseAmountCell(text, options) {
    var candidates = findMoneyCandidates(text, options);
    if (!candidates.length) {
      return { cents: null, issues: [], found: false, conflict: false };
    }
    var distinct = [];
    candidates.forEach(function (candidate) {
      if (!distinct.some(function (item) { return item.cents === candidate.cents; })) {
        distinct.push(candidate);
      }
    });
    if (distinct.length > 1) {
      return {
        cents: null, found: true, conflict: true,
        issues: ["Dois valores na mesma célula (" +
          distinct.map(function (d) { return d.raw; }).join(" e ") +
          ") — confira qual vale"]
      };
    }
    var chosen = distinct[0];
    var issues = chosen.issues.slice();
    if (chosen.cents < 0 &&
        !issues.some(function (issue) { return /negativo/i.test(issue); })) {
      issues.push("Valor negativo — confira antes de importar");
    }
    if (chosen.cents === 0) issues.push("Valor zerado — confira");
    return {
      cents: chosen.cents, issues: issues, found: true,
      conflict: false, corrected: chosen.corrected
    };
  }

  /* ---------------- situação ---------------- */

  function parseStatusText(text, mode) {
    var norm = normalizeText(text);
    if (!norm) return { status: "", confirmed: false, issues: [] };
    var found = [];
    function mark(status) {
      if (found.indexOf(status) < 0) found.push(status);
    }
    var confirmed = false;
    if (/\b(confirmacao|aguardando pagamento|aguardando confirmacao|a confirmar|em confirmacao)\b/.test(norm)) {
      mark("confirmation");
    }
    if (/\b(pago|paga|quitado|quitada|liquidado|liquidada|baixado|baixada)\b/.test(norm)) {
      mark("paid");
    }
    if (mode === "receipts" && /\b(recebido|recebida)\b/.test(norm)) {
      mark("paid");
      confirmed = true;
    }
    if (mode === "receipts" && /\b(confirmado|confirmada)\b/.test(norm)) {
      confirmed = true;
    }
    if (/\b(autorizado|autorizada|aprovado|aprovada|liberado|liberada)\b/.test(norm)) {
      mark("authorized");
    }
    /* "Agrupado" e "Previsão/Previsto" são o mesmo que "A pagar"
       (Thiago, 13/12/2026): entram A Autorizar, sem pedir
       confirmação e sem nota de assumido. Aceita também
       "Agrupada" e o selo cortado "Agrupa" da tela de origem. */
    if (/\b(a autorizar|autorizar|aguardando autorizacao|pendente|aberto|em aberto|a pagar|apagar|a paga|pagar|a vencer|vencido|vencida|previsto|prevista|previstos|previstas|previsao|previsoes|agrupado|agrupada|agrupados|agrupadas|agrupa)\b/.test(norm)) {
      mark("pending");
    }
    if (!found.length && !confirmed) {
      /* erro leve de OCR numa palavra de situação */
      var keywords = {
        autorizado: "authorized", pendente: "pending", agrupado: "pending",
        agrupa: "pending", pagar: "pending",
        previsao: "pending", previsto: "pending",
        quitado: "paid",
        confirmacao: "confirmation"
      };
      tokensOf(norm).forEach(function (token) {
        Object.keys(keywords).forEach(function (keyword) {
          if (similarity(token, keyword) >= 0.8) mark(keywords[keyword]);
        });
      });
    }
    if (found.length > 1) {
      return {
        status: "", confirmed: false,
        issues: ["Situação ambígua lida: \"" + text + "\" — confira"]
      };
    }
    if (!found.length && !confirmed && norm) {
      return {
        status: "", confirmed: false,
        issues: ["Situação lida não reconhecida: \"" + text + "\" — confirme"]
      };
    }
    return { status: found[0] || "", confirmed: confirmed, issues: [] };
  }

  /* DEB. AUT. no histórico = débito automático já autorizado pelo
     Master no banco e agendado para pagamento (regra do Thiago):
     entra como Autorizado, prevalecendo sobre o selo "A pagar".
     Aceita "DEB. AUT.", "DEB AUT", "DÉB. AUT.", "DEB. AUTOMÁTICO",
     "DÉBITO AUTOMÁTICO" e a forma grudada "DEBAUT" da leitura.
     Não dispara com "débito" sozinho, "autorizado" sozinho nem
     "débito autorizado" — precisa da abreviação/forma completa. */
  function hasAutomaticDebitHistory(text) {
    var norm = normalizeText(text);
    if (!norm) return false;
    return /\bdeb(?:ito)?\s+(?:aut|automatico|automatica)\b/.test(norm) ||
      /\bdebaut\b/.test(norm);
  }

  /* ---------------- mapeamento de colunas ---------------- */

  function buildMapping(cells, options) {
    var used = {};
    var ambiguities = [];
    var superseded = [];
    var mappingIssues = [];
    var requested = (options && options.mapping) || {};

    FIELDS.forEach(function (field) {
      if (Object.prototype.hasOwnProperty.call(requested, field)) {
        var wanted = requested[field];
        if (wanted === "" || wanted === null) {
          used[field] = null;
          return;
        }
        var wantedNorm = matchNormalize(wanted);
        var forced = cells.filter(function (cell) {
          return matchNormalize(cell.label) === wantedNorm;
        })[0];
        if (forced) {
          used[field] = forced;
          return;
        }
        mappingIssues.push("A coluna \"" + wanted + "\" indicada para " +
          FIELD_NAMES[field] + " não foi achada no print; usei o " +
          "reconhecimento automático.");
      }
      var candidates = cells.filter(function (cell) {
        return cell.field === field;
      }).sort(function (a, b) {
        return b.tier - a.tier || b.matchScore - a.matchScore ||
          a.x0 - b.x0;
      });
      if (!candidates.length) {
        used[field] = null;
        return;
      }
      used[field] = candidates[0];
      candidates.slice(1).forEach(function (cell) {
        var tie = cell.tier === candidates[0].tier &&
          Math.abs(cell.matchScore - candidates[0].matchScore) <= 5;
        superseded.push({ cell: cell, field: field, winner: candidates[0], tie: tie });
      });
      var ties = candidates.filter(function (cell) {
        return cell.tier === candidates[0].tier &&
          Math.abs(cell.matchScore - candidates[0].matchScore) <= 5;
      });
      if (ties.length > 1) {
        ambiguities.push({ field: field, cells: ties });
      }
    });
    var seenCells = [];
    FIELDS.forEach(function (field) {
      var cell = used[field];
      if (cell && seenCells.indexOf(cell) >= 0) {
        mappingIssues.push("A coluna \"" + cell.label + "\" está " +
          "mapeada para mais de um campo — confira o mapeamento.");
      } else if (cell) {
        seenCells.push(cell);
      }
    });
    /* Fornecedor e Histórico em colunas separadas: cada uma cai no seu
       campo. A coluna principal de descrição ganha a companheira do
       outro lado (fornecedor x histórico) quando o print traz as duas. */
    var detail = { supplier: null, history: null };
    var mainDetail = used.description;
    if (mainDetail && mainDetail.detailPart) {
      detail[mainDetail.detailPart] = mainDetail;
      var otherPart = mainDetail.detailPart === "supplier" ? "history" : "supplier";
      var companion = cells.filter(function (cell) {
        return cell !== mainDetail && cell.field === "description" &&
          cell.detailPart === otherPart && cell.tier >= 70 &&
          FIELDS.every(function (field) { return used[field] !== cell; });
      }).sort(function (a, b) {
        return b.tier - a.tier || b.matchScore - a.matchScore || a.x0 - b.x0;
      })[0] || null;
      if (companion) {
        detail[otherPart] = companion;
        superseded = superseded.filter(function (item) {
          return item.cell !== companion;
        });
        ambiguities = ambiguities.filter(function (ambiguity) {
          return !(ambiguity.field === "description" &&
            ambiguity.cells.indexOf(companion) >= 0);
        });
      }
    } else if (mainDetail) {
      detail.supplier = mainDetail;
    }
    return {
      used: used, ambiguities: ambiguities, detail: detail,
      superseded: superseded, mappingIssues: mappingIssues
    };
  }

  /* ---------------- candidato a cabeçalho ---------------- */

  var PENALTY_PHRASES = [
    "buscar", "filtro", "filtrar", "periodo", "menu", "dashboard",
    "contas a pagar", "contas a receber", "em aberto", "registros",
    "pagina", "exportar", "imprimir", "novo lancamento", "inicio",
    "total do periodo", "saldo em conta"
  ];

  function evaluateCandidate(bandLines, lines, entries, options, medianHeight) {
    var cells = segmentBand(bandLines, entries, medianHeight);
    if (!cells.length) return null;
    preliminaryZones(cells);
    var mapping = buildMapping(cells, options);
    var fieldsPresent = FIELDS.filter(function (field) {
      return mapping.used[field];
    });

    var bandText = bandLines.map(function (line) { return line.text; }).join(" ");
    var bandNorm = normalizeText(bandText);

    /* coerência das linhas abaixo: datas/valores nas zonas certas */
    var below = lines.slice(bandLines[bandLines.length - 1].index + 1,
      bandLines[bandLines.length - 1].index + 13);
    var coherentLines = 0;
    var patternBonus = 0;
    cells.forEach(function (cell) {
      cell.pattern = { date: 0, money: 0, status: 0, text: 0 };
    });
    below.forEach(function (line) {
      var lineCoherent = false;
      cells.forEach(function (cell) {
        var zoneWords = wordsInZone(line.words, cell);
        if (!zoneWords.length) return;
        var zoneText = zoneWords.map(function (w) { return w.text; }).join(" ");
        if (findDateCandidates(zoneText).length) cell.pattern.date++;
        if (findMoneyCandidates(zoneText, options).length) cell.pattern.money++;
        if (parseStatusText(zoneText, options.mode).status) cell.pattern.status++;
        if (/[a-zA-ZÀ-ÿ]{2,}/.test(zoneText)) cell.pattern.text++;
      });
      if (mapping.used.dueDate &&
          findDateCandidates(wordsInZone(line.words, mapping.used.dueDate)
            .map(function (w) { return w.text; }).join(" ")).length) {
        lineCoherent = true;
      }
      if (mapping.used.amount &&
          findMoneyCandidates(wordsInZone(line.words, mapping.used.amount)
            .map(function (w) { return w.text; }).join(" "),
            options).length) {
        lineCoherent = true;
      }
      if (lineCoherent) coherentLines++;
    });
    cells.forEach(function (cell) {
      if (cell.field) return;
      if (!mapping.used.amount && cell.pattern.money >= 1 &&
          cell.pattern.money >= cell.pattern.date) patternBonus += 15;
      if (!mapping.used.dueDate && cell.pattern.date >= 1 &&
          cell.pattern.date > cell.pattern.money) patternBonus += 15;
    });
    patternBonus = Math.min(patternBonus, 30);

    var score = 0;
    if (mapping.used.dueDate) score += 40;
    if (mapping.used.amount) score += 40;
    if (mapping.used.description) score += 25;
    if (mapping.used.status) score += 15;
    fieldsPresent.forEach(function (field) {
      var cell = mapping.used[field];
      score += cell.tier / 20 + cell.matchScore / 20 + cell.words.length;
    });
    score += Math.min(coherentLines, 6) * 6 + patternBonus;
    score += Math.min(cells.length, 8);
    if (cells.length === 1) score -= 30;
    if (cells.length === 2) score -= 5;
    var unknownCells = cells.filter(function (cell) { return !cell.field; });
    score -= Math.min(unknownCells.length * 1.5, 12);

    var penalty = 0;
    PENALTY_PHRASES.forEach(function (phrase) {
      if (bandNorm.indexOf(phrase) >= 0) penalty += 18;
    });
    score -= Math.min(penalty, 54);

    var bandWords = [];
    bandLines.forEach(function (line) { bandWords = bandWords.concat(line.words); });
    var dateTokens = findDateCandidates(bandText).filter(function (c) {
      return !c.noYear;
    }).length;
    var moneyTokens = bandWords.filter(function (word) {
      return parseMoneyToken(word.text, options) &&
        /[.,]/.test(word.text);
    }).length;
    score -= Math.min((dateTokens + moneyTokens) * 25, 60);

    return {
      startIndex: bandLines[0].index,
      endIndex: bandLines[bandLines.length - 1].index,
      bandLines: bandLines,
      cells: cells,
      mapping: mapping,
      fieldsPresent: fieldsPresent,
      coherentLines: coherentLines,
      score: score,
      headerText: cells.map(function (cell) { return cell.label; }).join(" | "),
      labelSet: cells.map(function (cell) { return matchNormalize(cell.label); })
    };
  }

  function labelSimilarity(a, b) {
    if (!a.length || !b.length) return 0;
    var common = a.filter(function (label) { return b.indexOf(label) >= 0; }).length;
    return common / Math.max(a.length, b.length);
  }

  /* ---------------- classificação de linhas de dados ---------------- */

  function footerReason(lineText, hasValidDate) {
    var norm = normalizeText(lineText);
    if (!/[a-z0-9]/.test(norm)) return "Separador — ignorado";
    if (!hasValidDate &&
        (/\b(registros encontrados|mostrando|itens por pagina)\b/.test(norm) ||
         /\bpagina\s+\d+/.test(norm) ||
         /^pagina\b/.test(norm))) {
      return "Paginação — ignorado";
    }
    if (!hasValidDate) {
      if (/^subtotal\b/.test(norm) || /\bsubtotal\b/.test(norm)) {
        return "Subtotal — ignorado";
      }
      if (/^(total|total geral|total do periodo|total da pagina|total geral do periodo)\b/.test(norm) ||
          /\b(total geral|total do periodo|total da pagina)\b/.test(norm)) {
        return "Total do rodapé — ignorado";
      }
      if (/^(saldo|saldo anterior|saldo final|saldo atual)\b/.test(norm) ||
          /\b(saldo anterior|saldo final)\b/.test(norm)) {
        return "Saldo — ignorado";
      }
    }
    var buttonWords = ["exportar", "imprimir", "voltar", "fechar",
      "cancelar", "confirmar", "filtrar", "buscar", "novo", "salvar"];
    var tokens = tokensOf(norm);
    if (tokens.length && tokens.length <= 4 &&
        tokens.every(function (token) { return buttonWords.indexOf(token) >= 0; })) {
      return "Botões da tela — ignorado";
    }
    return null;
  }

  /* Palavra grudada pelo OCR ("CASADAS" por "CASA DAS"): só separa
     quando os dois lados são palavras comuns do português de
     fornecedor/histórico. Nome próprio fora do vocabulário não é
     mexido. */
  var GLUED_VOCAB = {};
  ("casa das dos de da do cores tintas comercio material materiais " +
   "compra venda servico servicos pagamento fornecedor cliente banco " +
   "conta nota fiscal doacao associacao amigos criancas loja papelaria " +
   "central energia eletrica agua aluguel internet telefone parcela " +
   "boleto pix transferencia deposito saque tarifa juros multa desconto " +
   "diversos diversas pintura impermeabilizantes betoneira periodo " +
   "mineracao bispo vivo")
    .split(" ").forEach(function (word) { GLUED_VOCAB[word] = true; });

  function splitGluedToken(core) {
    var norm = normalizeText(core).replace(/ /g, "");
    if (norm.length !== core.length || core.length < 6) return core;
    /* palavra conhecida inteira não é grudada ("IMPERMEABILIZANTES") */
    if (GLUED_VOCAB[norm]) return core;
    for (var at = 2; at <= norm.length - 2; at++) {
      var leftPart = norm.slice(0, at);
      var rightPart = norm.slice(at);
      if (GLUED_VOCAB[leftPart] && GLUED_VOCAB[rightPart]) {
        return core.slice(0, at) + " " + core.slice(at);
      }
    }
    /* sufixo societário grudado: "CARAMELACLTDA" -> "CARAMELAC LTDA" */
    var suffix = core.match(/^(.{4,}?)(LTDA|EIRELI)$/i);
    if (suffix) return splitGluedToken(suffix[1]) + " " + suffix[2];
    /* conjunção grudada em nome comprido todo em maiúsculas, quando
       há um único "E" separando dois nomes ("SAKUMAECARAMELAC" ->
       "SAKUMA E CARAMELAC"); palavra comum com vários "E" não mexe */
    if (core.length >= 12 && core === core.toUpperCase()) {
      var candidates = [];
      for (var i = 4; i <= core.length - 5; i++) {
        if (core[i] === "E") candidates.push(i);
      }
      if (candidates.length === 1) {
        var cut = candidates[0];
        return core.slice(0, cut) + " E " + core.slice(cut + 1);
      }
    }
    return core;
  }

  /* Palavra quebrada pelo OCR com letra solta no meio
     ("IMPERM E ABILIZANTES" por "IMPERMEABILIZANTES"): só junta
     quando os pedaços formam palavra conhecida do vocabulário —
     nome próprio fora dele não é mexido. No print largo a mesma
     palavra veio "IMPERM E ABSILIZANTES" (letra trocada além da
     quebra): aceita também a palavra conhecida quase igual
     (similaridade alta e única), devolvendo a grafia do
     vocabulário na caixa dos pedaços. */
  /* Palavra conhecida quase igual, única no vocabulário, na caixa
     do texto original — ou null. */
  function vocabNearMatch(norm, original, minSim) {
    var best = null;
    var bestSim = 0;
    var secondSim = 0;
    Object.keys(GLUED_VOCAB).forEach(function (word) {
      if (word.length < 4) return;
      var sim = similarity(norm, word);
      if (sim > bestSim) {
        secondSim = bestSim;
        bestSim = sim;
        best = word;
      } else if (sim > secondSim) {
        secondSim = sim;
      }
    });
    if (!best || bestSim < (minSim || 0.85) || bestSim <= secondSim) return null;
    var result = original === original.toUpperCase() ? best.toUpperCase() : best;
    /* acento do texto original não se perde na remontagem:
       "M NERAÇÃO" volta "MINERAÇÃO", não "MINERACAO" */
    if (/[ÇÃçã]/.test(original)) {
      result = result.replace(/CAO$/, "ÇÃO").replace(/cao$/, "ção");
    }
    return result;
  }

  function repairBrokenWords(text) {
    var tokens = String(text || "").split(" ").filter(Boolean);
    var out = [];
    for (var i = 0; i < tokens.length; i++) {
      var joined = null;
      /* Letra solta grudada na palavra seguinte com uma letra
         perdida: "M NERAÇÃO" por "MINERAÇÃO". Só junta quando o
         conjunto é palavra conhecida quase igual e única. */
      if (!joined && i + 1 < tokens.length &&
          /^[A-Za-zÀ-ÿ]$/.test(tokens[i]) && tokens[i + 1].length >= 4) {
        var pairNorm = normalizeText(tokens[i] + tokens[i + 1]).replace(/ /g, "");
        var pairMatch = vocabNearMatch(pairNorm, tokens[i] + tokens[i + 1]);
        if (pairMatch) joined = pairMatch;
      }
      /* Token com dígitos/barra no meio de nome: "8/15SPO" por
         "BISPO" (8=B, 1=I, 5=S). Só troca quando o resultado é
         palavra conhecida quase igual e única. */
      if (!joined && /\d/.test(tokens[i]) && /[A-Za-zÀ-ÿ]/.test(tokens[i])) {
        var digitFixed = tokens[i].replace(/\//g, "")
          .replace(/8/g, "B").replace(/1/g, "I").replace(/5/g, "S")
          .replace(/0/g, "O").replace(/3/g, "E");
        if (/^[A-Za-zÀ-ÿ]+$/.test(digitFixed)) {
          var digitMatch = vocabNearMatch(
            normalizeText(digitFixed).replace(/ /g, ""), tokens[i], 0.8);
          if (digitMatch) joined = digitMatch;
        }
      }
      if (i + 2 < tokens.length && /^[A-Za-zÀ-ÿ]$/.test(tokens[i + 1])) {
        var triple = tokens[i] + tokens[i + 1] + tokens[i + 2];
        var tripleNorm = normalizeText(triple).replace(/ /g, "");
        if (GLUED_VOCAB[tripleNorm]) {
          joined = triple;
        } else if (tripleNorm.length >= 10) {
          var best = null;
          var bestSim = 0;
          var secondSim = 0;
          Object.keys(GLUED_VOCAB).forEach(function (word) {
            if (word.length < 8) return;
            var sim = similarity(tripleNorm, word);
            if (sim > bestSim) {
              secondSim = bestSim;
              bestSim = sim;
              best = word;
            } else if (sim > secondSim) {
              secondSim = sim;
            }
          });
          if (best && bestSim >= 0.85 && bestSim > secondSim) {
            joined = triple === triple.toUpperCase()
              ? best.toUpperCase() : best;
          }
        }
      }
      if (!joined && i + 1 < tokens.length) {
        var pair = tokens[i] + tokens[i + 1];
        if (tokens[i].length >= 4 && tokens[i + 1].length >= 4 &&
            GLUED_VOCAB[normalizeText(pair).replace(/ /g, "")]) joined = pair;
      }
      if (joined) {
        out.push(joined);
        /* avanço conforme quantos tokens a remontagem consumiu:
           triple (letra no meio) consome 3, par consome 2 e o
           token único com dígitos consome 1 */
        if (i + 2 < tokens.length &&
            /^[A-Za-zÀ-ÿ]$/.test(tokens[i + 1]) &&
            joined.length >= tokens[i].length + tokens[i + 2].length - 2 &&
            normalizeText(joined).replace(/ /g, "") ===
              normalizeText(tokens[i] + tokens[i + 1] + tokens[i + 2]).replace(/ /g, "") ||
            (i + 2 < tokens.length && /^[A-Za-zÀ-ÿ]$/.test(tokens[i + 1]) &&
             similarity(normalizeText(joined).replace(/ /g, ""),
               normalizeText(tokens[i] + tokens[i + 1] + tokens[i + 2]).replace(/ /g, "")) >= 0.85 &&
             tokens[i].length >= 4)) {
          i += 2;
        } else if (i + 1 < tokens.length &&
                   (/^[A-Za-zÀ-ÿ]$/.test(tokens[i]) ||
                    joined === tokens[i] + tokens[i + 1])) {
          i += 1;
        }
      } else {
        out.push(tokens[i]);
      }
    }
    return out.join(" ");
  }

  function splitGluedWords(text) {
    return repairBrokenWords(String(text || "")).split(" ").map(function (token) {
      var match = token.match(/^([^A-Za-zÀ-ÿ]*)([A-Za-zÀ-ÿ]{6,})([^A-Za-zÀ-ÿ]*)$/);
      if (!match) return token;
      return match[1] + splitGluedToken(match[2]) + match[3];
    }).join(" ");
  }


  /* Valor com separador de centavos perdido pelo OCR vira cem
     vezes o valor: "99,76" lido como "9.976", "1.462,40" como
     "146240"/"146.240". A tela de origem mostra centavos em
     todas as linhas, então o padrão da coluna inteira decide:
     quando pelo menos duas linhas e metade das linhas com valor trazem separador decimal
     com 2 casas (vírgula, a vírgula lida como ponto "350.00" ou
     a forma recuperada "1.63640"), linha sem separador decimal
     cujos dígitos são os centavos (4+ dígitos, puros ou
     agrupados com ponto de milhar) é dividida por cem. Quem já
     traz separador decimal ("91.500,00", "99.95") está certo e
     não é mexido; valor curto sem separador ("250") também não.
     Numa coluna sem centavos, nada é dividido.
     A correção marca a linha (amountSeparatorCorrected) para a
     fusão das passadas não desfazê-la: no reteste, uma passada
     corrigia e avisava, a outra não, e a fusão escolhia pela
     confiança o valor cem vezes maior mantendo o aviso. Valor
     corrigido pelo padrão da coluna não leva aviso — o aviso
     só polui a prévia quando o valor já está certo. */
  /* Token monetário dentro do texto da célula: a coluna vizinha
     cortada no print pode deixar resíduo depois do valor
     ("2.037,50 K"), e regex ancorada no fim do texto não
     reconhecia os centavos explícitos — a correção da coluna
     nem disparava e "198,70" sem vírgula virava 19.870,00. */
  function amountTokenFromText(text) {
    var match = String(text || "").match(/-?\d[\d.,]*/);
    return match ? match[0].replace(/[.,]+$/, "") : "";
  }

  function hasExplicitCents(text) {
    var raw = amountTokenFromText(text);
    return /[.,]\d{2}$/.test(raw) ||
      /^-?\d{1,3}(?:\.\d{3})+\d{2}$/.test(raw);
  }

  /* Regra do Thiago (13/12/2026): "o centavos sempre vai vir
     inteiro (2 valores), então conta o valor da direita para a
     esquerda, assim consegue saber o valor exato e onde vai a
     virgula e o ponto". Ou seja: na coluna de valores da tela de
     origem, os dois últimos dígitos são sempre os centavos —
     a sequência de dígitos lida JÁ é o valor em centavos
     ("19870" = 198,70; "146240" = 1.462,40; "976" = 9,76),
     independente de o separador ter sido lido, perdido ou
     trocado. A regra só vale com o padrão da coluna confirmado:
     pelo menos duas linhas e metade das linhas com valor
     trazendo separador decimal de 2 casas. Sem esse padrão
     (coluna de inteiros, valor digitado, parser isolado sem
     contexto de coluna), nada é dividido — "1234" continua
     1.234,00 e "91.500,00" continua 91.500,00. Quem já traz
     separador decimal explícito não é mexido. */
  function applyLostCentSeparatorCorrection(rows) {
    var valuedRows = rows.filter(function (row) {
      return row.amountCents !== null && row.amountCents !== undefined;
    });
    var decimalRows = valuedRows.filter(function (row) {
      return hasExplicitCents(row.ocrAmountText);
    });
    if (decimalRows.length < 2 ||
        decimalRows.length < Math.ceil(valuedRows.length / 2)) {
      return rows;
    }
    rows.forEach(function (row) {
      if (row.amountSeparatorCorrected) return;
      var rawAmount = amountTokenFromText(row.ocrAmountText);
      if (row.amountCents === null || row.amountCents === undefined ||
          /[.,]\d{1,2}$/.test(rawAmount)) return;
      if (!/^-?\d+$/.test(rawAmount) &&
          !/^-?\d{1,3}(?:\.\d{3})+$/.test(rawAmount)) return;
      var digitsOnly = rawAmount.replace(/[-.]/g, "");
      if (!/^\d{3,}$/.test(digitsOnly)) return;
      /* da direita para a esquerda: os dígitos são os centavos */
      var cents = Number(digitsOnly);
      if (!Number.isSafeInteger(cents)) return;
      row.amountCents = rawAmount.charAt(0) === "-" ? -cents : cents;
      row.amount = row.amountCents / 100;
      row.amountSeparatorCorrected = true;
      row.issues = (row.issues || []).filter(function (issue) {
        return !/sem separador de centavos/.test(issue);
      });
    });
    return rows;
  }

  /* Consenso da coluna de situação: selo "Agrupa" branco em
     caixa colorida costuma sair como ruído curto ("Em", "CE")
     enquanto "A pagar" lê legível nas outras linhas. Quando
     pelo menos duas linhas reconheceram a mesma situação do
     selo e nenhuma reconheceu situação diferente, a linha de
     selo ilegível assume essa situação SEM a nota de assumido
     — a coluna inteira diz o mesmo. Se a coluna mistura
     situações reconhecidas (pago + a pagar), a nota fica. */
  function applyStatusColumnConsensus(rows) {
    var recognized = rows.filter(function (row) {
      return row.status && !row.statusAssumed && !row.statusFromDebAut;
    });
    if (recognized.length < 2) return rows;
    var status = recognized[0].status;
    if (!recognized.every(function (row) { return row.status === status; })) {
      return rows;
    }
    rows.forEach(function (row) {
      if (!row.statusAssumed || row.status !== status) return;
      var rawStatus = String(row.ocrStatusText || "").trim();
      if (rawStatus.replace(/[^A-Za-zÀ-ÿ]/g, "").length > 6) return;
      row.statusAssumed = false;
    });
    return rows;
  }

  /* ---------------- fusão das duas passadas de OCR ----------------
     A segunda passada (PSM 6) pode ler melhor um campo e pior
     outro. Fundir linha inteira pela confiança descartava a
     leitura boa de fornecedor/histórico ("CASA DAS" virava
     "CASADAS", "DIVERSOS" perdia o S). Aqui cada campo fica com a
     melhor leitura: campo vazio completa, texto com espaços vence
     o grudado de mesmo conteúdo, texto mais completo vence o
     truncado que é prefixo dele. */
  function detailTextScore(text) {
    var value = String(text || "").trim();
    if (!value) return -1;
    var spaces = (value.match(/\s/g) || []).length;
    var ellipsis = /\.\.\.|…/.test(value) ? 1 : 0;
    return value.length + spaces * 4 - ellipsis * 6;
  }

  function betterDetailText(a, b) {
    var left = String(a || "").trim();
    var right = String(b || "").trim();
    if (!left) return right;
    if (!right) return left;
    var normLeft = normalizeText(left).replace(/ /g, "");
    var normRight = normalizeText(right).replace(/ /g, "");
    if (normLeft === normRight) {
      return detailTextScore(left) >= detailTextScore(right) ? left : right;
    }
    if (normRight.indexOf(normLeft) === 0) return right;
    if (normLeft.indexOf(normRight) === 0) return left;
    return detailTextScore(left) >= detailTextScore(right) ? left : right;
  }

  function mergeOcrRowPair(first, second) {
    var best = (second.confidence || 0) > (first.confidence || 0) ? second : first;
    var other = best === first ? second : first;
    var supplier = betterDetailText(first.supplier, second.supplier);
    var history = betterDetailText(first.history, second.history);
    if (!supplier && !history) {
      var description = betterDetailText(first.description, second.description);
      var pipeAt = description.indexOf("|");
      if (pipeAt >= 0) {
        supplier = description.slice(0, pipeAt).trim();
        history = description.slice(pipeAt + 1).trim();
      } else {
        supplier = description;
      }
    }
    var dueDate = best.dueDate || other.dueDate || "";
    var amount = best.amount !== "" && best.amount !== null && best.amount !== undefined
      ? best.amount : other.amount;
    var amountRow = amount === best.amount ? best : other;
    /* Valor cem vezes o outro: quem traz separador decimal
       explícito ("1.854,40"/"1.854.40") vence o agrupado sem
       decimal ("185.440"), que é separador perdido. */
    if (first.amount !== "" && first.amount !== null &&
        second.amount !== "" && second.amount !== null &&
        Number(first.amount) > 0 && Number(second.amount) > 0 &&
        (Math.abs(Number(first.amount) - Number(second.amount) * 100) <= 0.01 ||
         Math.abs(Number(second.amount) - Number(first.amount) * 100) <= 0.01)) {
      var firstExplicit = hasExplicitCents(first.ocrAmountText) ||
        Boolean(first.amountSeparatorCorrected);
      var secondExplicit = hasExplicitCents(second.ocrAmountText) ||
        Boolean(second.amountSeparatorCorrected);
      /* Quem foi corrigido pelo padrão da coluna (separador
         perdido dividido por cem) também vence: no reteste a
         passada corrigida perdia para a cem vezes maior só pela
         confiança, e o aviso da correção sobrava no valor errado. */
      if (firstExplicit && !secondExplicit) { amount = first.amount; amountRow = first; }
      if (secondExplicit && !firstExplicit) { amount = second.amount; amountRow = second; }
    }
    var status = best.status || other.status || "";
    /* DEB. AUT. em qualquer passada vale na linha fundida */
    var statusFromDebAut = Boolean(first.statusFromDebAut || second.statusFromDebAut) ||
      hasAutomaticDebitHistory(history) ||
      hasAutomaticDebitHistory(first.history) ||
      hasAutomaticDebitHistory(second.history);
    if (statusFromDebAut && (!status || status === "pending")) {
      status = "authorized";
    } else if (status !== "authorized") {
      statusFromDebAut = false;
    }
    var recovered = Number(!best.dueDate && Boolean(other.dueDate)) +
      Number((best.amount === "" || best.amount === null) &&
        other.amount !== "" && other.amount !== null) +
      Number(!best.status && Boolean(other.status));
    var issues = [];
    (first.issues || []).concat(second.issues || []).forEach(function (issue) {
      if (dueDate && /Vencimento não lido|Data não lida|Data inválida|Duas datas/.test(issue)) return;
      if (status && /Situação não lida|Situação lida não reconhecida|Situação ambígua/.test(issue)) return;
      if (amount !== "" && amount !== null && /Valor não lido|Dois valores/.test(issue)) return;
      if (amountRow && (amountRow.amountSeparatorCorrected ||
          hasExplicitCents(amountRow.ocrAmountText)) &&
          /sem separador de centavos/.test(issue)) return;
      if ((supplier || history) && /Descrição não lida/.test(issue)) return;
      if (issues.indexOf(issue) < 0) issues.push(issue);
    });
    return Object.assign({}, best, {
      dueDate: dueDate,
      amount: amount,
      amountCents: amount === "" || amount === null
        ? null : Math.round(Number(amount) * 100),
      ocrAmountText: amountRow ? (amountRow.ocrAmountText || "") : "",
      amountSeparatorCorrected: Boolean(
        amountRow && amountRow.amountSeparatorCorrected),
      supplier: supplier,
      history: history,
      description: [supplier, history].filter(Boolean).join(" | "),
      status: status,
      /* Assumido só quando nenhuma passada reconheceu o selo:
         se uma passada leu "A pagar"/"Agrupa" de verdade, a nota
         "Assumido" não aparece na prévia. */
      statusAssumed: !statusFromDebAut && Boolean(status) &&
        ![first, second].some(function (row) {
          return row.status === status && !row.statusAssumed;
        }) &&
        [first, second].some(function (row) {
          return row.status === status && row.statusAssumed;
        }),
      statusFromDebAut: statusFromDebAut,
      confirmed: Boolean(first.confirmed || second.confirmed),
      issues: issues,
      confidence: Math.max(25, Math.min(100,
        Math.max(first.confidence || 0, second.confidence || 0) - recovered * 5)),
      ocrAmountMissing: amount === "" || amount === null
    });
  }

  function mergeOcrRows(firstRows, secondRows) {
    var first = Array.isArray(firstRows) ? firstRows : [];
    var second = Array.isArray(secondRows) ? secondRows : [];
    if (!first.length) return second;
    if (!second.length) return first;
    var usedSecond = {};
    var merged = first.map(function (row, index) {
      var bestIndex = -1;
      var bestScore = -Infinity;
      second.forEach(function (candidate, candidateIndex) {
        if (usedSecond[candidateIndex]) return;
        var score = 0;
        var rowCents = row.amountCents !== null && row.amountCents !== undefined
          ? row.amountCents : Math.round(Number(row.amount || 0) * 100);
        var candCents = candidate.amountCents !== null && candidate.amountCents !== undefined
          ? candidate.amountCents : Math.round(Number(candidate.amount || 0) * 100);
        if (rowCents && candCents && rowCents === candCents) score += 50;
        if (row.dueDate && candidate.dueDate && row.dueDate === candidate.dueDate) score += 20;
        var a = normalizeText(row.description || row.supplier || "");
        var b = normalizeText(candidate.description || candidate.supplier || "");
        if (a && b) score += similarity(a, b) * 40;
        score -= Math.abs(index - candidateIndex) * 2;
        if (score > bestScore) { bestScore = score; bestIndex = candidateIndex; }
      });
      if (bestIndex < 0 || bestScore < 20) return row;
      usedSecond[bestIndex] = true;
      return mergeOcrRowPair(row, second[bestIndex]);
    });
    /* Linhas só da segunda passada entram se forem lançamento de
       verdade (valor ou vencimento), sem duplicar as fundidas. */
    second.forEach(function (row, index) {
      if (usedSecond[index]) return;
      var duplicate = merged.some(function (item) {
        return item.amountCents !== null && row.amountCents !== null &&
          item.amountCents === row.amountCents &&
          normalizeText(item.description) === normalizeText(row.description);
      });
      if (!duplicate && (row.amountCents !== null || row.dueDate)) merged.push(row);
    });
    /* O padrão da coluna vale sobre o conjunto fundido: uma
       passada sozinha pode não ter linhas explícitas suficientes
       para corrigir, mas as duas juntas têm. Idempotente pela
       marca amountSeparatorCorrected. */
    applyLostCentSeparatorCorrection(merged);
    applyStatusColumnConsensus(merged);
    return merged;
  }

  /* ---------------- função principal ---------------- */

  function emptyDiagnostics(explanation) {
    return {
      found: false,
      explanation: explanation,
      headerText: "",
      usedColumns: [],
      ignoredColumns: [],
      ignoredRows: [],
      issues: [],
      mappingOptions: { dueDate: [], amount: [], description: [], status: [] },
      duplicates: []
    };
  }

  function parsePrintWords(words, options) {
    options = options || {};
    var mode = options.mode === "receipts" ? "receipts" : "payments";
    var opts = {
      mode: mode,
      referenceYear: options.referenceYear,
      parseMoneyToCents: options.parseMoneyToCents,
      mapping: options.mapping || null
    };
    var positioned = sanitizeWords(words);
    if (!positioned.length) {
      return {
        rows: [],
        diagnostics: emptyDiagnostics(
          "Não consegui ler texto nesta imagem. Tente um print mais " +
          "nítido, mostrando a tabela inteira.")
      };
    }
    var imageWidth = Number.isFinite(options.imageWidth) && options.imageWidth > 0
      ? options.imageWidth
      : Math.max.apply(null, positioned.map(function (w) { return w.bbox.x1; }));
    var medianHeight = median(positioned.map(wordHeight)) || 14;
    var lines = groupIntoLines(positioned);
    var entries = headerEntries(mode);

    /* candidatos: faixas de 1 a 3 linhas vizinhas, na imagem inteira */
    var candidates = [];
    lines.forEach(function (line, start) {
      for (var size = 1; size <= 3 && start + size <= lines.length; size++) {
        var band = lines.slice(start, start + size);
        var neighboring = true;
        for (var i = 1; i < band.length; i++) {
          if (band[i].centerY - band[i - 1].centerY > medianHeight * 2.8) {
            neighboring = false;
          }
        }
        if (!neighboring) break;
        var candidate = evaluateCandidate(band, lines, entries, opts, medianHeight);
        if (candidate) candidates.push(candidate);
      }
    });
    candidates.sort(function (a, b) {
      return b.score - a.score ||
        a.startIndex - b.startIndex ||
        (b.endIndex - b.startIndex) - (a.endIndex - a.startIndex);
    });
    var best = candidates[0];
    var found = best && best.score >= 65 &&
      (best.fieldsPresent.length >= 2 || best.score >= 75);
    if (!found) {
      var sawDate = positioned.some(function (word) {
        return findDateCandidates(word.text).length;
      });
      var sawMoney = positioned.some(function (word) {
        return /[.,]/.test(word.text) && parseMoneyToken(word.text, opts);
      });
      var explanation = "Não achei uma tabela com cabeçalho reconhecível " +
        "nesta imagem" +
        (sawDate || sawMoney
          ? " (vi " + (sawDate && sawMoney ? "datas e valores"
              : sawDate ? "datas" : "valores") +
            ", mas sem as colunas da tabela)"
          : "") +
        ". Tente um print que mostre a primeira linha da tabela, " +
        "com os nomes das colunas.";
      return { rows: [], diagnostics: emptyDiagnostics(explanation) };
    }

    var cells = best.cells;
    var mapping = best.mapping;
    var diagnostics = {
      found: true,
      explanation: "",
      headerText: best.headerText,
      usedColumns: [],
      ignoredColumns: [],
      ignoredRows: [],
      issues: [],
      mappingOptions: { dueDate: [], amount: [], description: [], status: [] },
      duplicates: []
    };

    /* outra tabela com pontuação parecida: avisa, não mistura */
    var rival = candidates.filter(function (candidate) {
      return candidate !== best &&
        candidate.score >= 65 &&
        candidate.score >= best.score - 5 &&
        (candidate.endIndex < best.startIndex ||
         candidate.startIndex > best.endIndex) &&
        labelSimilarity(candidate.labelSet, best.labelSet) < 0.6 &&
        candidate.fieldsPresent.length >= 2;
    })[0];
    if (rival) {
      diagnostics.issues.push(
        "Achei duas tabelas possíveis no print. Usei a que combina " +
        "com esta importação e ignorei a outra — confira.");
    }
    diagnostics.issues = diagnostics.issues.concat(mapping.mappingIssues);

    /* zonas refinadas com as palavras abaixo do cabeçalho,
       fora linhas de total/cabeçalho repetido/paginação */
    var dataLinesAll = lines.slice(best.endIndex + 1);
    var zoneWords = [];
    dataLinesAll.slice(0, 40).forEach(function (line) {
      if (footerReason(line.text, false)) return;
      if (normalizeText(line.text) === normalizeText(best.headerText.replace(/\|/g, " "))) return;
      zoneWords = zoneWords.concat(line.words);
    });
    refineZones(cells, zoneWords, medianHeight, opts);

    /* colunas usadas / ignoradas / opções de mapeamento */
    var usedCells = FIELDS.map(function (field) { return mapping.used[field]; })
      .filter(Boolean);
    ["supplier", "history"].forEach(function (part) {
      var cell = mapping.detail && mapping.detail[part];
      if (cell && usedCells.indexOf(cell) < 0) usedCells.push(cell);
    });
    FIELDS.forEach(function (field) {
      if (mapping.used[field]) {
        diagnostics.usedColumns.push({
          field: field, label: mapping.used[field].label
        });
        if (mapping.used[field].matchScore < 85 &&
            !(opts.mapping && opts.mapping[field])) {
          diagnostics.issues.push("O cabeçalho \"" +
            mapping.used[field].label + "\" foi reconhecido como " +
            FIELD_NAMES[field] + " — confira.");
        }
      }
    });
    ["supplier", "history"].forEach(function (part) {
      var cell = mapping.detail && mapping.detail[part];
      if (cell && cell !== mapping.used.description) {
        diagnostics.usedColumns.push({
          field: part, label: cell.label
        });
      }
    });
    var supersededByCell = {};
    mapping.superseded.forEach(function (item) {
      supersededByCell[cells.indexOf(item.cell)] = item;
    });
    cells.forEach(function (cell, index) {
      if (usedCells.indexOf(cell) >= 0) return;
      var reason;
      var superseded = supersededByCell[index];
      if (superseded) {
        reason = superseded.tie
          ? "outra coluna também pode ser " + FIELD_NAMES[superseded.field] +
            "; confira o mapeamento"
          : "\"" + superseded.winner.label + "\" foi preferida para " +
            FIELD_NAMES[superseded.field];
      } else if (cell.ignoredReason) {
        reason = cell.ignoredReason;
      } else {
        reason = "coluna não necessária para esta importação";
      }
      diagnostics.ignoredColumns.push({ label: cell.label, reason: reason });
    });
    mapping.ambiguities.forEach(function (ambiguity) {
      diagnostics.issues.push("Duas colunas podem ser " +
        FIELD_NAMES[ambiguity.field] + ": " +
        ambiguity.cells.map(function (cell) {
          return "\"" + cell.label + "\"";
        }).join(" e ") + ". Confira o mapeamento.");
    });

    FIELDS.forEach(function (field) {
      var labels = [];
      cells.forEach(function (cell) {
        var isCandidate = mapping.used[field] === cell ||
          cell.candidateTiers[field] !== undefined ||
          (!cell.field && (
            (field === "amount" && cell.pattern && cell.pattern.money >= 1) ||
            (field === "dueDate" && cell.pattern && cell.pattern.date >= 1) ||
            (field === "description" && cell.pattern && cell.pattern.text >= 1) ||
            (field === "status" && cell.pattern && cell.pattern.status >= 1)
          ));
        if (isCandidate && labels.indexOf(cell.label) < 0) {
          labels.push(cell.label);
        }
      });
      diagnostics.mappingOptions[field] = labels;
    });

    var missing = FIELDS.filter(function (field) { return !mapping.used[field]; });
    missing.forEach(function (field) {
      /* Situação ausente não deixa a linha parcial: no levantamento
         o padrão é A Autorizar ("quando estiver a pagar, pode
         deixar automaticamente como a autorizar" — Thiago). */
      if (field === "status") return;
      var alternative = diagnostics.mappingOptions[field][0];
      diagnostics.issues.push(
        "Não achei a coluna de " + FIELD_NAMES[field] + ". " +
        (alternative
          ? "A coluna \"" + alternative + "\" pode ser usada pelo mapeamento. "
          : "") +
        "As linhas vieram parciais para você completar na prévia.");
    });

    /* melhor candidato por linha inicial (cabeçalho repetido /
       outra tabela abaixo) */
    var candidateByStart = {};
    candidates.forEach(function (candidate) {
      var current = candidateByStart[candidate.startIndex];
      if (!current || candidate.score > current.score) {
        candidateByStart[candidate.startIndex] = candidate;
      }
    });

    var rows = [];
    var previousDataLine = null;
    var stopped = false;
    for (var lineIndex = best.endIndex + 1;
         lineIndex < lines.length && !stopped; lineIndex++) {
      var line = lines[lineIndex];

      var lineCandidate = candidateByStart[lineIndex];
      if (lineCandidate && lineCandidate.score >= 70 &&
          lineCandidate.fieldsPresent.length >= 2) {
        var similarityToHeader = labelSimilarity(
          lineCandidate.labelSet, best.labelSet);
        if (similarityToHeader >= 0.6) {
          diagnostics.ignoredRows.push({
            text: line.text, reason: "Cabeçalho repetido — ignorado"
          });
          lineIndex = lineCandidate.endIndex;
          continue;
        }
        if (lineCandidate.score >= 85 && rows.length) {
          diagnostics.ignoredRows.push({
            text: line.text, reason: "Outra tabela — ignorada"
          });
          if (!rival) {
            diagnostics.issues.push(
              "Achei outra tabela abaixo desta no print e ignorei " +
              "as linhas dela — confira.");
          }
          stopped = true;
          break;
        }
      }
      if (normalizeText(line.text) ===
          normalizeText(best.headerText.replace(/\|/g, " "))) {
        diagnostics.ignoredRows.push({
          text: line.text, reason: "Cabeçalho repetido — ignorado"
        });
        continue;
      }

      /* extrai as células das colunas usadas, com a regra do espaço */
      var extracted = {};
      FIELDS.forEach(function (field) {
        var cell = mapping.used[field];
        if (!cell) {
          extracted[field] = { text: "", chunk: null, words: [] };
          return;
        }
        var zoneWordsInLine = wordsInZone(line.words, cell);
        var chunks = splitChunks(zoneWordsInLine, medianHeight);
        var chunk = chooseChunk(chunks, cell, field, opts);
        extracted[field] = {
          text: chunk ? chunk.text : "",
          chunk: chunk,
          words: chunk ? chunk.words : []
        };
      });

      var dateResult = mapping.used.dueDate
        ? parseDateCell(extracted.dueDate.text, opts)
        : { iso: "", issues: [], found: false };
      var amountResult = mapping.used.amount
        ? parseAmountCell(extracted.amount.text, opts)
        : { cents: null, issues: [], found: false, conflict: false };
      var statusResult = mapping.used.status
        ? parseStatusText(extracted.status.text, mode)
        : { status: "", confirmed: false, issues: [] };
      /* Selo de situação em caixa colorida ("A pagar" branco no
         azul) às vezes volta partido em trechos ou grudado na
         fronteira da coluna: relê a zona da situação inteira,
         com uma folga de uma altura de linha para cada lado,
         antes de desistir do campo. Só dentro da zona da coluna
         reconhecida — nada de outra coluna entra. */
      if (mapping.used.status && !statusResult.status) {
        var statusCell = mapping.used.status;
        /* O selo é uma caixinha colorida que pode começar antes
           do rótulo "Situação" ou terminar depois da fronteira
           calculada: a releitura cobre da esquerda da coluna até
           o início da coluna de vencimento (o selo fica antes da
           data), sem alcançar fornecedor/histórico. */
        var statusRight = statusCell.zoneRight + medianHeight;
        if (mapping.used.dueDate &&
            mapping.used.dueDate.zoneLeft > statusCell.zoneLeft) {
          statusRight = Math.max(statusRight,
            mapping.used.dueDate.zoneLeft);
        }
        var statusZoneText = line.words.filter(function (word) {
          var center = wordCenterX(word);
          return center >= statusCell.zoneLeft - medianHeight * 3 &&
            center < statusRight;
        }).sort(function (a, b) { return a.bbox.x0 - b.bbox.x0; })
          .map(function (word) { return word.text; }).join(" ");
        var statusRetry = parseStatusText(statusZoneText, mode);
        if (statusRetry.status || statusRetry.confirmed) {
          statusResult = statusRetry;
          extracted.status.text = statusZoneText;
        }
      }
      /* Vencimento partido em trechos ("14/12/202" + "6") ou um
         pouco fora da zona: relê a faixa da coluna de vencimento
         com folga, sem alcançar o histórico (que também tem data). */
      if (mapping.used.dueDate && !dateResult.iso && !dateResult.found) {
        var dateCell = mapping.used.dueDate;
        var dateZoneWords = line.words.filter(function (word) {
          var center = wordCenterX(word);
          return center >= dateCell.zoneLeft - medianHeight &&
            center < dateCell.zoneRight + medianHeight;
        }).sort(function (a, b) { return a.bbox.x0 - b.bbox.x0; });
        var dateRetry = parseDateCell(
          dateZoneWords.map(function (word) { return word.text; }).join(" "), opts);
        if (!dateRetry.iso) {
          dateRetry = parseDateCell(
            dateZoneWords.map(function (word) { return word.text; }).join(""), opts);
        }
        if (dateRetry.iso) {
          dateResult = dateRetry;
          extracted.dueDate.text =
            dateZoneWords.map(function (word) { return word.text; }).join(" ");
        }
      }
      function cleanDetailText(text) {
        return splitGluedWords(String(text || "").replace(/\s+/g, " ")
          .replace(/^[\s\-–—|•·]+|[\s|•·]+$/g, "").trim());
      }
      function extractDetailCell(cell) {
        if (!cell) return "";
        var chunks = splitChunks(wordsInZone(line.words, cell), medianHeight);
        var chunk = chooseChunk(chunks, cell, "description", opts);
        if (!chunk) return "";
        var text = chunk.text;
        var lastChunk = chunk;
        for (var ci = chunks.indexOf(chunk) + 1; ci < chunks.length; ci++) {
          var nextChunk = chunks[ci];
          var gap = nextChunk.x0 - lastChunk.x1;
          if (gap > medianHeight * 4) break;
          /* Última letra separada pelo OCR ("DIVERSO" + "S") continua
             a palavra, não é outra coluna: junta sem espaço. Trecho
             vizinho dentro da mesma coluna reconhecida (nome
             truncado "...COM CÂN...") também fica no campo; trecho
             depois de vão grande continua fora (regra do espaço). */
          if (/^[A-Za-zÀ-ÿ]$/.test(nextChunk.text.trim())) {
            text += nextChunk.text.trim();
          } else {
            text += " " + nextChunk.text;
          }
          lastChunk = nextChunk;
        }
        return cleanDetailText(text);
      }
      var supplierText = "";
      var historyText = "";
      var detailCells = mapping.detail || {};
      if (detailCells.supplier && detailCells.history) {
        supplierText = extractDetailCell(detailCells.supplier);
        historyText = extractDetailCell(detailCells.history);
      } else {
        /* coluna única: "Fornecedor | Histórico" divide no primeiro "|" */
        var single = cleanDetailText(extracted.description.text);
        var pipeAt = single.indexOf("|");
        if (pipeAt >= 0) {
          supplierText = cleanDetailText(single.slice(0, pipeAt));
          historyText = cleanDetailText(single.slice(pipeAt + 1));
        } else if (detailCells.history && !detailCells.supplier) {
          historyText = single;
        } else {
          supplierText = single;
        }
      }
      var description = [supplierText, historyText].filter(Boolean).join(" | ");

      var reason = footerReason(line.text, Boolean(dateResult.iso));
      if (reason) {
        diagnostics.ignoredRows.push({ text: line.text, reason: reason });
        continue;
      }

      var hasAnchor = dateResult.found || amountResult.found ||
        Boolean(statusResult.status) || statusResult.confirmed;
      var gapFromPrevious = previousDataLine
        ? line.centerY - previousDataLine.centerY
        : Infinity;

      if (!hasAnchor && description) {
        /* descrição em segunda linha anexa à anterior; senão é
           linha parcial a conferir (nunca descartada em silêncio) */
        var previousRow = rows[rows.length - 1];
        if (previousRow && gapFromPrevious <= medianHeight * 2.6) {
          var continuationPart = previousRow.history ? "history" : "supplier";
          previousRow[continuationPart] =
            ((previousRow[continuationPart] || "") + " " + description).trim();
          previousRow.description = [previousRow.supplier, previousRow.history]
            .filter(Boolean).join(" | ");
          previousRow.issues = previousRow.issues.filter(function (issue) {
            return !/^Descrição não lida/.test(issue);
          });
          previousDataLine = line;
          continue;
        }
        if (rows.length && gapFromPrevious > medianHeight * 4) {
          diagnostics.ignoredRows.push({
            text: line.text, reason: "Texto fora da tabela — ignorado"
          });
          continue;
        }
      }
      if (!hasAnchor && !description) {
        var onlyIgnoredText = line.words.length &&
          line.words.every(function (word) {
            return usedCells.every(function (cell) {
              var center = wordCenterX(word);
              return center < cell.zoneLeft || center >= cell.zoneRight;
            });
          });
        if (!onlyIgnoredText || !rows.length ||
            gapFromPrevious > medianHeight * 4) {
          diagnostics.ignoredRows.push({
            text: line.text, reason: "Texto fora da tabela — ignorado"
          });
        }
        continue;
      }

      var issues = [];
      issues = issues.concat(dateResult.issues);
      issues = issues.concat(amountResult.issues);
      issues = issues.concat(statusResult.issues);
      if (!dateResult.iso && !dateResult.issues.length) {
        issues.push((mode === "receipts" ? "Data" : "Vencimento") +
          " não lido — confira");
      }
      if (amountResult.cents === null && !amountResult.issues.length) {
        issues.push("Valor não lido — confira");
      }
      if (!description) issues.push("Descrição não lida — confira");
      if (mode === "payments" && !statusResult.status &&
          !statusResult.issues.length) {
        issues.push("Situação não lida — confirme");
      }

      var usedWords = [];
      FIELDS.forEach(function (field) {
        usedWords = usedWords.concat(extracted[field].words);
      });
      var confidence = usedWords.length
        ? usedWords.reduce(function (sum, w) { return sum + w.confidence; }, 0) /
          usedWords.length
        : 45;
      if (!dateResult.iso) confidence -= 10;
      if (amountResult.cents === null) confidence -= 10;
      if (!description) confidence -= 10;
      if (amountResult.corrected) confidence -= 10;
      if (amountResult.conflict) confidence -= 15;

      var row = {
        dueDate: dateResult.iso || "",
        amount: amountResult.cents === null
          ? "" : Math.round(amountResult.cents) / 100,
        amountCents: amountResult.cents,
        description: description.slice(0, 600),
        supplier: supplierText.slice(0, 300),
        history: historyText.slice(0, 300),
        status: statusResult.status || "",
        confirmed: mode === "receipts" ? Boolean(statusResult.confirmed) : false,
        confidence: Math.round(clamp(confidence, 0, 100)),
        issues: issues,
        ocrY: line.centerY,
        ocrAmountText: extracted.amount.text || "",
        amountConfidence: extracted.amount.chunk
          ? Math.round(extracted.amount.chunk.confidence) : 0,
        ocrAmountMissing: amountResult.cents === null,
        ocrStatusText: extracted.status.text || ""
      };
      if (mapping.used.amount) {
        row.ocrCrop = {
          amountLeft: clamp(
            mapping.used.amount.zoneLeft === -Infinity
              ? 0 : mapping.used.amount.zoneLeft, 0, imageWidth),
          amountRight: clamp(
            mapping.used.amount.zoneRight === Infinity
              ? imageWidth : mapping.used.amount.zoneRight, 0, imageWidth),
          top: Math.max(0, line.top - 2),
          bottom: line.bottom + 2,
          imageWidth: imageWidth
        };
      } else {
        row.ocrCrop = null;
      }
      if (amountResult.conflict) row.amountConflict = true;
      rows.push(row);
      previousDataLine = line;
    }

    /* Consenso da coluna: selo colorido pouco legível numa linha
       ("CE", "EF", "ET" no lugar de "A pagar") não apaga a situação
       quando todas as outras linhas lidas da mesma coluna têm a
       mesma situação. Só completa texto curto/ilegível, com a
       coluna unânime; situação legível diferente nunca é trocada.
       O mesmo vale para vencimento não lido quando todas as
       outras linhas vencem no mesmo dia. */
    var recognizedStatuses = rows.filter(function (row) { return row.status; });
    var unanimousStatus = recognizedStatuses.length >= 2 &&
      recognizedStatuses.every(function (row) {
        return row.status === recognizedStatuses[0].status;
      }) ? recognizedStatuses[0].status : "";
    if (unanimousStatus) {
      rows.forEach(function (row) {
        if (row.status) return;
        var rawStatus = String(row.ocrStatusText || "").trim();
        if (rawStatus.length > 4) return;
        row.status = unanimousStatus;
        row.issues = row.issues.filter(function (issue) {
          return !/Situação não lida|Situação lida não reconhecida|Situação ambígua/.test(issue);
        });
        row.confidence = Math.round(clamp(row.confidence + 8, 0, 100));
      });
    }
    var datedRows = rows.filter(function (row) { return row.dueDate; });
    var unanimousDate = datedRows.length >= 3 &&
      datedRows.every(function (row) {
        return row.dueDate === datedRows[0].dueDate;
      }) ? datedRows[0].dueDate : "";
    if (unanimousDate) {
      rows.forEach(function (row) {
        if (row.dueDate || row.amountCents === null || !row.description) return;
        row.dueDate = unanimousDate;
        row.issues = row.issues.filter(function (issue) {
          return !/Vencimento não lido|Data não lida/.test(issue);
        });
        row.confidence = Math.round(clamp(row.confidence + 5, 0, 100));
      });
    }

    applyLostCentSeparatorCorrection(rows);

    /* Caixa do fornecedor consistente com a coluna: se a maioria
       dos fornecedores vem toda em maiúsculas (padrão da tela de
       origem) e um veio todo em minúsculas ("vivo" por "VIVO"),
       sobe para maiúsculas. Nome misto não é mexido. */
    var supplierRows = rows.filter(function (row) {
      return /[A-Za-zÀ-ÿ]/.test(row.supplier || "");
    });
    var upperSuppliers = supplierRows.filter(function (row) {
      return row.supplier === row.supplier.toUpperCase();
    });
    if (supplierRows.length >= 3 &&
        upperSuppliers.length >= Math.ceil(supplierRows.length * 0.6)) {
      rows.forEach(function (row) {
        if (row.supplier && row.supplier === row.supplier.toLowerCase()) {
          row.supplier = row.supplier.toUpperCase();
          row.description = [row.supplier, row.history]
            .filter(Boolean).join(" | ");
        }
      });
    }

    /* DEB. AUT. no histórico prevalece sobre o selo "A pagar":
       já foi autorizado pelo Master no banco e está agendado,
       então entra como Autorizado. Situação legível de pago ou
       confirmação não é rebaixada. Histórico fica como lido. */
    var debAutCount = 0;
    if (mode === "payments") {
      rows.forEach(function (row) {
        if (!hasAutomaticDebitHistory(row.history || row.description)) return;
        if (row.status && row.status !== "pending") return;
        row.status = "authorized";
        row.statusFromDebAut = true;
        debAutCount++;
        row.issues = row.issues.filter(function (issue) {
          return !/Situação não lida|Situação lida não reconhecida|Situação ambígua/.test(issue);
        });
      });
      if (debAutCount) {
        diagnostics.issues.push(
          debAutCount + " linha(s) com DEB. AUT. no histórico: " +
          "marquei Autorizado, pois já foi autorizado no banco " +
          "e está agendado — pode trocar na prévia.");
      }
    }

    /* Situação padrão do levantamento: "A pagar" já entra como
       A Autorizar; coluna ausente ou selo ilegível/ruído curto
       ("CE", "EF", "ET", "| EXT O") também assume A Autorizar, sem bloquear
       a prévia nem baixar a confiança só por isso — fica marcado
       como assumido e pode trocar na tabela. Situação legível
       diferente (pago, autorizado, ambígua) nunca é trocada. */
    var assumedStatusCount = 0;
    if (mode === "payments") {
      rows.forEach(function (row) {
        if (row.status) return;
        var rawStatus = String(row.ocrStatusText || "").trim();
        var illegible = !mapping.used.status || !rawStatus ||
          rawStatus.replace(/[^A-Za-zÀ-ÿ]/g, "").length <= 6;
        if (!illegible) return;
        row.status = "pending";
        row.statusAssumed = true;
        assumedStatusCount++;
        row.issues = row.issues.filter(function (issue) {
          return !/Situação não lida|Situação lida não reconhecida/.test(issue);
        });
      });
      if (assumedStatusCount) {
        diagnostics.issues.push(
          "A situação não veio legível no print em " +
          assumedStatusCount + " linha(s): assumi A Autorizar, " +
          "o padrão do levantamento — pode trocar na prévia.");
      }
    }

    applyStatusColumnConsensus(rows);

    /* explicação em linguagem simples */
    var usedLabels = diagnostics.usedColumns.map(function (column) {
      return column.label;
    });
    var explanation = "Achei a tabela começando em \"" +
      (cells[0] ? cells[0].label : "") + "\". Vou usar " +
      usedLabels.join(", ") + ".";
    if (diagnostics.ignoredColumns.length) {
      explanation += " Ignorei " +
        diagnostics.ignoredColumns.slice(0, 6).map(function (column) {
          return column.label;
        }).join(", ") + ".";
    }
    var missingRelevant = missing.filter(function (field) {
      return field !== "status";
    });
    if (missingRelevant.length) {
      explanation += " Faltou a coluna de " +
        missingRelevant.map(function (field) { return FIELD_NAMES[field]; })
          .join(" e ") + " — as linhas vieram parciais para conferir.";
    }
    if (!rows.length) {
      explanation += " Não achei linhas de lançamento abaixo do cabeçalho.";
    }
    diagnostics.explanation = explanation;

    return { rows: rows, diagnostics: diagnostics };
  }

  var api = {
    parsePrintWords: parsePrintWords,
    mergeOcrRows: mergeOcrRows,
    version: "1.0.0",
    /* expostos para o hospedeiro/testes reutilizarem a mesma regra */
    _internals: {
      normalizeText: normalizeText,
      parseDateCell: parseDateCell,
      parseAmountCell: parseAmountCell,
      parseStatusText: parseStatusText,
      hasAutomaticDebitHistory: hasAutomaticDebitHistory,
      fallbackParseMoneyToCents: fallbackParseMoneyToCents
    }
  };

  global.LevFinOcrPrint = api;
  if (typeof module !== "undefined" && module.exports) module.exports = api;
})(typeof window !== "undefined" ? window : globalThis);

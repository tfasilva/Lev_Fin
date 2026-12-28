// Etapa 4 da interligação: contrato da automação que propaga o núcleo
// para o gestão. Estes testes leem o workflow e a documentação como
// texto e travam as garantias combinadas com o Thiago: PR sempre draft,
// nunca merge automático, sem duplicar, segredo só pelo nome, e o
// passo de ativação documentado.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const raiz = join(dirname(fileURLToPath(import.meta.url)), '..');
const doc = readFileSync(join(raiz, 'docs/propagacao-gestao.md'), 'utf8');
// O arquivo do workflow é a fonte da verdade. Enquanto ele não puder ser
// enviado pela integração (permissão Workflows), o conteúdo exato vive no
// apêndice da documentação e o contrato é conferido nele.
const caminhoWorkflow = join(raiz, '.github/workflows/propagar-nucleo-gestao.yml');
// O contrato vigente é o do apêndice: o arquivo do workflow só muda
// quando o Thiago cola o conteúdo novo (a integração não tem permissão
// Workflows), então conferir o arquivo antigo travaria a propagação.
const workflow = doc.match(/````yaml\n([\s\S]*?)\n````/)?.[1] ?? '';
const workflowArquivo = existsSync(caminhoWorkflow)
  ? readFileSync(caminhoWorkflow, 'utf8') : '';
const readme = readFileSync(join(raiz, 'README.md'), 'utf8');

test('dispara em merge na main e em execução manual', () => {
  assert.match(workflow, /push:\s*\n\s+branches: \[main\]/);
  assert.match(workflow, /workflow_dispatch:/);
});

test('roda os testes do núcleo antes de propagar', () => {
  assert.match(workflow, /node --test tests\/\*\.test\.mjs/);
});

test('PR nasce draft e nada mergeia sozinho', () => {
  assert.match(workflow, /gh pr create[^\n]*--draft/);
  assert.doesNotMatch(workflow, /gh pr merge/);
  assert.doesNotMatch(workflow, /--auto/);
});

test('não duplica PR e não faz nada se o ponteiro já está atualizado', () => {
  assert.match(workflow, /atualizar-nucleo-levantamento-\$curto/);
  assert.match(workflow, /gh pr list[^\n]*--head "\$branch" --state open/);
  assert.match(workflow, /if \[ "\$atual" = "\$novo" \]/);
});

test('troca só o ponteiro gitlink, sem copiar o núcleo e sem force-push', () => {
  assert.match(workflow, /update-index --add --cacheinfo "160000,\$novo,\$SUBMODULE_PATH"/);
  assert.match(workflow, /SUBMODULE_PATH: modules\/levantamento/);
  assert.doesNotMatch(workflow, /push[^\n]*(--force|-f\b)/);
});

test('token só pelo nome do segredo, nunca embutido', () => {
  assert.match(workflow, /secrets\.LEVVFINN_PROPAGACAO_TOKEN/);
  assert.doesNotMatch(workflow, /ghp_[A-Za-z0-9]/);
  assert.doesNotMatch(workflow, /github_pat_[A-Za-z0-9]/);
});

test('sem o segredo, avisa e não abre PR (ativação pendente não é erro)', () => {
  assert.match(workflow, /Propagação ainda não ativada/);
  assert.match(workflow, /if: steps\.ativacao\.outputs\.ativo == 'true'/);
});

test('documentação traz o passo único de ativação e a regra de ouro', () => {
  assert.match(doc, /LEVVFINN_PROPAGACAO_TOKEN/);
  assert.match(doc, /Fine-grained tokens/);
  assert.match(doc, /Only select repositories/);
  assert.match(doc, /Contents: Read and\s+write/);
  assert.match(doc, /Pull requests: Read and write/);
  assert.match(doc, /só nasce neste repositório/);
  assert.match(readme, /docs\/propagacao-gestao\.md/);
});

test('falha do token é nomeada por causa, sem imprimir o valor', () => {
  assert.match(workflow, /Conferir acesso do token ao gestão/);
  assert.match(workflow, /Token sem acesso ao LevvFinn/);
  assert.match(workflow, /Token sem permissão de Pull requests/);
  assert.match(workflow, /Token sem permissão de escrita \(Contents\)/);
  assert.match(workflow, /Se a execução ficar vermelha/);
  assert.match(doc, /## Se a execução ficar vermelha/);
  assert.match(doc, /execução verde sem PR/);
  assert.match(doc, /Repository secrets/);
  assert.match(doc, /Vermelho, sozinho, \*\*não prova\*\*/);
  if (workflowArquivo) {
    assert.match(workflowArquivo, /secrets\.LEVVFINN_PROPAGACAO_TOKEN/);
  }
});

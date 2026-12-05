const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

// Exercita as funções usadas no jogo, com áudio e DOM substituídos no teste.
const fonte = fs.readFileSync(path.join(__dirname, '../web/game.js'), 'utf8');
const contexto = vm.createContext({
  J: null,
  dono: () => true,
  $: () => ({classList: {add() {}}, offsetWidth: 0}),
});
const obter = (inicio, fim) => {
  const a = fonte.indexOf(inicio), b = fonte.indexOf(fim, a);
  assert(a >= 0 && b > a, `Trecho ausente: ${inicio}`);
  return fonte.slice(a, b);
};
vm.runInContext([
  fonte.match(/const TOL_AFINACAO = [^;]+;/)[0],
  fonte.match(/const PTS_POR_SEG = [^;]+;/)[0],
  obter('  const AVALIACOES =', '  const fmtTempo ='),
  obter('  function dobrarOitava(', '  // ===================================================================== painel'),
  obter('  function pontuar(', '  // feedback para o celular'),
].join('\n'), contexto);

function jogador(seq = 0) {
  return {i: 0, iNota: 0, iFrase: 0, ultimoTs: null, pontos: 0,
    seq, maxSeq: seq, mult: 1 + Math.min(3, seq), dist: {}, avalId: 0};
}

function cantar(erro, dono = true) {
  const j = jogador();
  const n = {t: 0, d: 1, p: 60, frase: 0, cred: [0, 0], segs: [[], []]};
  contexto.J = {notas: [n], frases: [{t0: 0, t1: 2, notas: [0]}], jogadores: [j], publico: .5};
  contexto.dono = () => dono;
  for (let i = 0; i <= 100; i++) contexto.pontuar(j, i / 100, erro === null ? null : 60 + erro);
  return {j, n};
}

const afinado = cantar(0);
assert(Math.abs(afinado.j.pontos - 300) < 1e-6, 'Um segundo afinado rende 300 pontos');
assert(Math.abs(cantar(.7).j.pontos - afinado.j.pontos) < 1e-6, 'Desvio pequeno ainda recebe crédito integral');
const parcial = cantar(1.1).j.pontos;
assert(parcial > 0 && parcial < afinado.j.pontos, 'Desvios maiores recebem crédito parcial');
assert.equal(cantar(3).j.pontos, 0, 'Erro grande não pontua');
assert.equal(cantar(null).j.pontos, 0, 'Silêncio não pontua');
assert.equal(cantar(0, false).j.pontos, 0, 'Não pontua fora da vez do cantor');
assert.equal(afinado.n.t, 0);
assert.equal(afinado.n.d, 1);
assert.equal(afinado.n.p, 60);

function frase(precisao, seq = 3, pontos = 1000) {
  const j = jogador(seq);
  j.pontos = pontos;
  const f = {notas: [0]};
  contexto.J = {notas: [{d: 1, cred: [precisao / 1.08, 0]}], jogadores: [j], publico: .5};
  contexto.fecharFrase(j, f);
  return j;
}

assert.equal(frase(.45).mult, 4, 'Frase mediana preserva o multiplicador');
assert.equal(frase(.56, 1).seq, 2, 'Frase razoável permite recuperar sequência');
const falha = frase(0);
assert.equal(falha.seq, 2, 'Frase errada reduz somente um passo');
assert.equal(falha.mult, 3);
assert.equal(falha.pontos, 1000, 'Erros não removem pontos já ganhos');
assert.equal(frase(0, 0).seq, 0, 'Sequência nunca fica negativa');
assert.equal(frase(1, 3, 0).pontos, 1440, 'Bônus completo no multiplicador máximo rende 1440 pontos');
console.log('Pontuação: tolerância, crédito parcial, bônus, dueto e preservação de sequência verificados.');

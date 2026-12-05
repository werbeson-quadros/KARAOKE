const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const L = require('../web/letra.js');

const palavra = {t0: 10, t1: 12, w: 'Teste'};
assert.equal(L.progresso(palavra, L.tempo(11, {}, 10)), .5);
assert.equal(L.progresso(palavra, L.tempo(11, {atraso: 1}, 10)), 0);
assert.equal(L.progresso(palavra, L.tempo(11, {atraso: -1}, 10)), 1);
assert.equal(L.tempo(10, {velocidade: 1.25}, 10), 10);
assert(L.tempo(110, {velocidade: 1.25}, 10) > 110);
assert(L.tempo(110, {velocidade: .75}, 10) < 110);
assert.equal(L.tempo(11, {velocidade: .75, atraso: 1}, 10), 10);
assert.deepEqual(L.ajuste({velocidade: Infinity, atraso: NaN}), {velocidade: 1, atraso: 0});
assert.deepEqual(L.ajuste({velocidade: 10, atraso: -100}), {velocidade: 1.25, atraso: -5});
const linhas = L.preparar([palavra, {t0: 20, t1: 22, w: 'Outra'}], s => s.length, 100);
assert.equal(L.selecionar(linhas, L.tempo(20, {atraso: -1}, 10)).atual.t0, 20);

const campos = {};
for (const seletor of ['.letra-vel', '.letra-atraso', '.letra-vel-v', '.letra-atraso-v', '.letra-restaurar']) campos[seletor] = {};
const painel = {querySelector: s => campos[s]};
const salvos = new Map();
const notas = [{t: 1, d: 2, p: 60}];
const contexto = vm.createContext({
  LetraKaraoke: L, J: {id: 'musica1', notas},
  $: () => painel,
  carregar: (k, def) => salvos.get(k) || def,
  gravar: (k, v) => salvos.set(k, JSON.parse(JSON.stringify(v))),
});
const fonte = fs.readFileSync(path.join(__dirname, '../web/game.js'), 'utf8');
const inicio = fonte.indexOf('  function carregarAjusteLetra(');
const fim = fonte.indexOf('  function textoFrase(', inicio);
assert(inicio >= 0 && fim > inicio);
vm.runInContext(fonte.slice(inicio, fim), contexto);
contexto.montarAjusteLetra('musica1', 'painel');
campos['.letra-vel'].value = 1.12;
campos['.letra-atraso'].value = .65;
campos['.letra-atraso'].oninput();
assert.equal(contexto.J.ajusteLetra.velocidade, 1.12);
assert.equal(contexto.carregarAjusteLetra('musica1').atraso, .65);
assert.equal(contexto.carregarAjusteLetra('musica2').atraso, 0);
assert.equal(contexto.J.notas, notas);
contexto.montarAjusteLetra('musica1', 'painel');
assert.equal(campos['.letra-vel'].value, 1.12);
campos['.letra-restaurar'].onclick();
assert.equal(contexto.J.ajusteLetra.velocidade, 1);
assert.equal(contexto.J.ajusteLetra.atraso, 0);
console.log('Letra: velocidade, atraso, persistência por música e restauração verificados.');

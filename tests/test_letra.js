const assert = require('node:assert/strict');
const L = require('../web/letra.js');
const medir = s => s.length * 10;
const p = [
  {t0: 1, t1: 2, w: 'Uma'}, {t0: 2.2, t1: 3.5, w: 'canção'},
  {t0: 4, t1: 5, w: 'para'}, {t0: 5.1, t1: 6, w: 'cantar'},
  {t0: 20, t1: 21, w: 'Outra'}, {t0: 21, t1: 22, w: 'canção'},
];
const linhas = L.preparar(p, medir, 150);
assert.deepEqual(linhas.flatMap(l => l.palavras.map(p => p.w)), p.map(p => p.w));
assert(linhas.every(l => l.largura <= 150));
assert.equal(L.selecionar(linhas, -3).atual.t0, 1);
assert.equal(L.selecionar(linhas, -3).espera, 4);
assert.equal(L.selecionar(linhas, 20.5).atual.t0, 20);
assert.equal(L.selecionar(linhas, 2).atual.t0, 1); // voltar/reiniciar
assert.equal(L.selecionar(linhas, 30).atual, null);
assert.equal(L.progresso(p[1], 2.85), .5);
assert.equal(L.progresso(p[1], 0), 0);
assert.equal(L.progresso(p[1], 4), 1);
assert.equal(L.selecionar(linhas, 1.5).proxima, linhas[1]);
assert.equal(L.preparar([{t0: 0, t1: 2, w: 'palavra-muito-longa'}], medir, 80)[0].largura, 80);
assert.equal(L.preparar(p.slice(0, 2), medir, 1000, [
  {t0: 0, t1: 2.1, voz: 1}, {t0: 2.1, t1: 4, voz: 2}]).length, 2);
assert.equal(L.validar([...p, {t0: NaN, t1: 5, w: 'inválida'}]).length, p.length);
console.log('Letra: linhas, prévia, pausas, destaque, dueto e reinício verificados.');

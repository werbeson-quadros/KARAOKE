/* Linhas de letra independentes das notas: cada palavra pertence a uma só linha. */
(function (raiz) {
  'use strict';
  const validar = palavras => (palavras || []).filter(p => p && typeof p.w === 'string' &&
    Number.isFinite(p.t0) && Number.isFinite(p.t1) && p.t0 >= 0 && p.t1 > p.t0)
    .map(p => ({...p})).sort((a, b) => a.t0 - b.t0);

  function preparar(palavras, medir, largura, frases = []) {
    const linhas = [];
    let grupo = [], tamanho = 0, cantor;
    const espaco = medir(' ');
    function concluir() {
      if (grupo.length) linhas.push({palavras: grupo, t0: grupo[0].t0,
        t1: Math.max(...grupo.map(p => p.t1)), largura: tamanho, voz: cantor || 0});
      grupo = []; tamanho = 0;
    }
    for (const p of validar(palavras)) {
      const voz = frases.find(f => p.t0 >= f.t0 - 0.1 && p.t0 < f.t1)?.voz || 0;
      const medida = Math.min(largura, medir(p.w));
      if (grupo.length && (tamanho + espaco + medida > largura ||
          p.t0 - grupo[grupo.length - 1].t1 > 0.85 || p.t1 - grupo[0].t0 > 6.5 ||
          voz !== cantor)) concluir();
      cantor = voz;
      tamanho += (grupo.length ? espaco : 0) + medida;
      grupo.push({...p, largura: medida});
    }
    concluir();
    return linhas;
  }

  function selecionar(linhas, t) {
    // Busca binária também funciona ao pausar, voltar ou reiniciar uma música.
    let a = 0, b = linhas.length;
    while (a < b) {
      const meio = (a + b) >> 1;
      const fim = Math.min(linhas[meio].t1 + 0.7, linhas[meio + 1]?.t0 ?? Infinity);
      if (fim <= t) a = meio + 1; else b = meio;
    }
    const atual = linhas[a] || null, proxima = linhas[a + 1] || null;
    return {atual, proxima, espera: atual ? Math.max(0, atual.t0 - t) : 0};
  }
  function progresso(palavra, t) {
    return Math.max(0, Math.min(1, (t - palavra.t0) / (palavra.t1 - palavra.t0)));
  }
  function ajuste(valores = {}) {
    const v = Number(valores?.velocidade), a = Number(valores?.atraso);
    return {velocidade: Number.isFinite(v) ? Math.max(0.75, Math.min(1.25, v)) : 1,
      atraso: Number.isFinite(a) ? Math.max(-5, Math.min(5, a)) : 0};
  }
  function tempo(t, valores, ancora = 0) {
    const {velocidade, atraso} = ajuste(valores);
    // A primeira palavra é a âncora: velocidade não desloca o início do canto.
    // Atraso positivo faz o destaque aparecer mais tarde em relação ao áudio.
    return ancora + (t - ancora - atraso) * velocidade;
  }
  raiz.LetraKaraoke = {validar, preparar, selecionar, progresso, ajuste, tempo};
  if (typeof module !== 'undefined') module.exports = raiz.LetraKaraoke;
})(typeof window === 'undefined' ? globalThis : window);

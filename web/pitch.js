// Detecção de afinação em tempo real (algoritmo YIN).
// Recebe um bloco de 2048 amostras do microfone e devolve {freq, conf, rms}.
(function () {
  class DetectorAfinacao {
    constructor(sampleRate) {
      this.sr = sampleRate / 2;            // trabalha com o sinal reduzido pela metade
      this.N = 1024;
      this.W = 512;
      this.x = new Float32Array(this.N);
      this.d = new Float32Array(this.W);
      this.minTau = Math.max(2, Math.floor(this.sr / 1100)); // até ~1100 Hz
      this.limiar = 0.15;
    }

    detectar(bloco) {
      const N = this.N, W = this.W, x = this.x, d = this.d;
      let soma = 0;
      for (let i = 0; i < N; i++) {
        const v = 0.5 * (bloco[2 * i] + bloco[2 * i + 1]);
        x[i] = v;
        soma += v * v;
      }
      const rms = Math.sqrt(soma / N);
      if (rms < 1e-4) return { freq: 0, conf: 0, rms };

      // função diferença
      d[0] = 1;
      let acumulado = 0;
      for (let tau = 1; tau < W; tau++) {
        let s = 0;
        for (let i = 0; i < W; i++) {
          const dif = x[i] - x[i + tau];
          s += dif * dif;
        }
        acumulado += s;
        d[tau] = acumulado > 0 ? (s * tau) / acumulado : 1; // diferença normalizada cumulativa
      }

      // primeiro mínimo abaixo do limiar
      let tau = -1;
      for (let t = this.minTau; t < W - 1; t++) {
        if (d[t] < this.limiar) {
          while (t + 1 < W - 1 && d[t + 1] < d[t]) t++;
          tau = t;
          break;
        }
      }
      if (tau < 0) {
        // sem mínimo claro: usa o mínimo global, com confiança baixa
        let melhor = 1e9;
        for (let t = this.minTau; t < W - 1; t++) if (d[t] < melhor) { melhor = d[t]; tau = t; }
        if (tau < 0) return { freq: 0, conf: 0, rms };
      }

      // interpolação parabólica para precisão sub-amostra
      let tauF = tau;
      if (tau > 0 && tau < W - 1) {
        const a = d[tau - 1], b = d[tau], c = d[tau + 1];
        const den = a + c - 2 * b;
        if (Math.abs(den) > 1e-12) tauF = tau + (a - c) / (2 * den);
      }
      const conf = Math.max(0, Math.min(1, 1 - d[tau]));
      return { freq: this.sr / tauF, conf, rms };
    }
  }

  const NOMES = ["Dó", "Dó#", "Ré", "Ré#", "Mi", "Fá", "Fá#", "Sol", "Sol#", "Lá", "Lá#", "Si"];
  const hzParaMidi = (f) => 69 + 12 * Math.log2(f / 440);
  const nomeNota = (m) => {
    const r = Math.round(m);
    return NOMES[((r % 12) + 12) % 12] + (Math.floor(r / 12) - 1);
  };

  window.DetectorAfinacao = DetectorAfinacao;
  window.hzParaMidi = hzParaMidi;
  window.nomeNota = nomeNota;
})();

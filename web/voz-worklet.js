// Processadores de áudio em tempo real (rodam na thread de áudio do navegador).
//
// "captura" (no celular): junta a voz em pacotes de 10 ms em PCM 16 bits e entrega para envio.
// "tocador" (no PC):     recebe os pacotes pela rede e toca com o menor buffer que não "engasga".
//                         Começa com 30 ms; se faltar áudio, aumenta 10 ms; se ficar estável, volta a diminuir.
//                         Se a rede atrasar e acumular áudio, descarta o excesso para o atraso não crescer.

class Captura extends AudioWorkletProcessor {
  constructor() {
    super();
    this.tam = Math.round(sampleRate * 0.01);
    this.buf = new Float32Array(this.tam);
    this.i = 0;
    this.ativo = false;
    this.port.onmessage = (e) => { if ("ativo" in e.data) { this.ativo = e.data.ativo; this.i = 0; } };
  }
  process(inputs) {
    const ch = inputs[0] && inputs[0][0];
    if (!ch || !this.ativo) return true;
    for (let k = 0; k < ch.length; k++) {
      this.buf[this.i++] = ch[k];
      if (this.i === this.tam) {
        const pacote = new ArrayBuffer(2 + this.tam * 2);
        const dv = new DataView(pacote);
        dv.setUint16(0, Math.round(sampleRate / 10), true);  // taxa / 10 (cabe em 16 bits)
        for (let j = 0; j < this.tam; j++) {
          const v = Math.max(-1, Math.min(1, this.buf[j]));
          dv.setInt16(2 + j * 2, v * 32767, true);
        }
        this.port.postMessage(pacote, [pacote]);
        this.i = 0;
      }
    }
    return true;
  }
}
registerProcessor("captura", Captura);

class Tocador extends AudioWorkletProcessor {
  constructor() {
    super();
    const ms = (x) => Math.round(sampleRate * x / 1000);
    this.ms = ms;
    this.cap = sampleRate;                 // até 1 s guardado
    this.ring = new Float32Array(this.cap);
    this.r = 0; this.frac = 0; this.w = 0; this.n = 0;
    this.min = ms(20);                     // reserva mínima
    this.max = ms(90);                     // nunca passa disso: prefere um engasgo raro a atraso grande
    this.alvo = ms(30);
    this.esperando = true;
    this.estavel = 0;
    this.faltas = 0;
    this.descartes = 0;
    this.ultimoAviso = 0;
    this.port.onmessage = (e) => this.receber(e.data);
  }

  receber(pacote) {
    const dv = new DataView(pacote);
    const taxa = dv.getUint16(0, true) * 10;
    const qtd = (pacote.byteLength - 2) >> 1;
    const razao = taxa / sampleRate;
    const nSaida = Math.floor(qtd / razao);
    for (let i = 0; i < nSaida; i++) {
      const x = i * razao, i0 = Math.floor(x), f = x - i0;
      const a = dv.getInt16(2 + i0 * 2, true);
      const b = i0 + 1 < qtd ? dv.getInt16(2 + (i0 + 1) * 2, true) : a;
      if (this.n >= this.cap - 1) break;
      this.ring[this.w] = (a + (b - a) * f) / 32768;
      this.w = (this.w + 1) % this.cap;
      this.n++;
    }
    // acumulou muito (a rede segurou e soltou tudo de uma vez): corta direto para o alvo
    if (this.n > this.alvo + this.ms(80)) {
      const sobra = this.n - this.alvo;
      this.r = (this.r + sobra) % this.cap;
      this.n -= sobra;
      this.descartes++;
    }
  }

  process(_entradas, saidas) {
    const out = saidas[0][0];
    const L = out.length;
    // excesso pequeno: toca 1–3% mais rápido até voltar ao alvo (sem cortes audíveis)
    const excesso = this.n - this.alvo;
    const passo = excesso > this.ms(40) ? 1.03 : excesso > this.ms(8) ? 1.01 : 1;
    const precisa = Math.ceil(L * passo) + 2;

    if (this.esperando) {
      if (this.n >= Math.max(this.alvo, precisa)) this.esperando = false;
      else return this.silencio(saidas, out);
    }
    if (this.n < precisa) {
      // faltou áudio: silêncio curto e aumenta a reserva em 10 ms
      this.esperando = true;
      this.faltas++;
      this.estavel = 0;
      this.alvo = Math.min(this.max, this.alvo + this.ms(10));
      return this.silencio(saidas, out);
    }
    let r = this.r, frac = this.frac;
    for (let i = 0; i < L; i++) {
      const a = this.ring[r], b = this.ring[(r + 1) % this.cap];
      out[i] = a + (b - a) * frac;
      frac += passo;
      while (frac >= 1) { frac -= 1; r = (r + 1) % this.cap; this.n--; }
    }
    this.r = r; this.frac = frac;
    this.estavel += L;
    // 4 s sem faltas: diminui a reserva (menos atraso)
    if (this.estavel > sampleRate * 4 && this.alvo > this.min) {
      this.alvo = Math.max(this.min, this.alvo - this.ms(5));
      this.estavel = 0;
    }
    this.copiar(saidas, out);
    this.avisar();
    return true;
  }

  silencio(saidas, out) { out.fill(0); this.copiar(saidas, out); this.avisar(); return true; }

  copiar(saidas, out) { for (let c = 1; c < saidas[0].length; c++) saidas[0][c].set(out); }

  avisar() {
    if (currentTime - this.ultimoAviso < 1) return;
    this.ultimoAviso = currentTime;
    this.port.postMessage({ bufferMs: (this.n / sampleRate) * 1000, alvoMs: (this.alvo / sampleRate) * 1000, faltas: this.faltas, descartes: this.descartes });
  }
}
registerProcessor("tocador", Tocador);

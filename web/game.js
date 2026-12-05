// Karaokê Stage — jogo de canto inspirado no modo vocal do Rock Band.
// Solo ou dueto; microfone do PC e/ou celulares (rotas /mic/1 e /mic/2).
(() => {
  "use strict";
  const $ = (id) => document.getElementById(id);
  const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

  // ===================================================================== ajustes
  const PADRAO = {
    sens: 0.012, lat: 60, latCel: 150, volInst: 0.9, volVoz: 0.2, eco: false, mic: "",
    modo: "solo", fonte1: "pc", fonte2: "cel2",
    retorno: false, volRetorno: 0.8, reverb: false, volCel: 0.9,
  };
  const carregar = (k, def) => {
    try { return Object.assign({}, def, JSON.parse(localStorage.getItem(k) || "{}")); }
    catch { return Object.assign({}, def); }
  };
  const gravar = (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch { /* sem storage */ } };
  const cfg = carregar("karaoke_cfg", PADRAO);
  delete cfg.dif;
  const salvarCfg = () => gravar("karaoke_cfg", cfg);

  // Margem fixa de medição, sem simplificar a melodia.
  const TOL_AFINACAO = 0.8;
  const MODOS = { solo: "Solo", partes: "Dueto", juntos: "Dueto juntos" };
  const FONTES = { pc: "Microfone do PC", cel1: "Celular 1 (/mic/1)", cel2: "Celular 2 (/mic/2)" };
  const CORES = [
    { rgb: "94,168,255", hex: "#5ea8ff" },   // jogador / voz 1
    { rgb: "255,111,207", hex: "#ff6fcf" },  // jogador / voz 2
  ];
  const COR_JUNTOS = "180,140,255";
  const PTS_POR_SEG = 300, BONUS_FRASE = 360, ANTECEDENCIA = 3, JANELA_FUTURO = 4.5;

  const AVALIACOES = [
    { min: 0.9,  txt: "INCRÍVEL!", cls: "a-incrivel" },
    { min: 0.75, txt: "ÓTIMO!",    cls: "a-otimo" },
    { min: 0.6,  txt: "BOM",       cls: "a-bom" },
    { min: 0.4,  txt: "OK",        cls: "a-ok" },
    { min: 0.2,  txt: "FRACO",     cls: "a-fraco" },
    { min: -1,   txt: "PÉSSIMO",   cls: "a-pessimo" },
  ];
  const avaliar = (acc) => AVALIACOES.find((a) => acc >= a.min);
  const fmtTempo = (s) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, "0")}`;
  const fmtPts = (n) => Math.round(n).toLocaleString("pt-BR");
  const estrelasTxt = (n) => "★".repeat(n) + "☆".repeat(5 - n);

  function mostrarTela(id) {
    document.querySelectorAll(".tela").forEach((t) => t.classList.toggle("ativa", t.id === id));
  }

  // ===================================================================== microfone do PC
  let testeAtivo = false;
  let ctx = null, micStream = null, micSrc = null, analisador = null, detector = null, bufMic = null, ultimoMidi = null;
  let ganhoRetorno = null, ganhoReverb = null, ganhoReverbEntrada = null;

  function garantirCtx() {
    if (!ctx) {
      const AC = window.AudioContext || window.webkitAudioContext;
      // latencyHint 0 = pede ao sistema o menor buffer de saída possível (menos atraso no retorno da voz)
      try { ctx = new AC({ latencyHint: 0 }); } catch { ctx = new AC({ latencyHint: "interactive" }); }
    }
    if (ctx.state === "suspended") ctx.resume();
    return ctx;
  }

  // ---------------------------------------------------------------- retorno da voz (monitor)
  // Caminho direto e sem processamento: microfone -> volume -> caixa de som.
  // Não passa por compressor, filtro ou analisador (nada que acrescente atraso).
  function montarRetorno() {
    ganhoRetorno = ctx.createGain();
    ganhoRetorno.gain.value = 0;
    ganhoRetorno.connect(ctx.destination);
    // reverb opcional em paralelo: a voz "seca" continua sem atraso, só a cauda do eco soma por cima
    const conv = ctx.createConvolver();
    const dur = 1.4, n = Math.floor(ctx.sampleRate * dur);
    const ir = ctx.createBuffer(2, n, ctx.sampleRate);
    for (let c = 0; c < 2; c++) {
      const d = ir.getChannelData(c);
      for (let i = 0; i < n; i++) d[i] = (Math.random() * 2 - 1) * Math.pow(1 - i / n, 3.2);
    }
    conv.buffer = ir;
    ganhoReverb = ctx.createGain();
    ganhoReverb.gain.value = 0;
    ganhoReverbEntrada = ctx.createGain();  // entrada comum do reverb (PC e celulares)
    ganhoReverb.connect(ganhoReverbEntrada);
    ganhoReverbEntrada.connect(conv);
    conv.connect(ctx.destination);
  }

  function retornoDeveTocar() {
    if (!cfg.retorno || !micSrc) return false;
    if (testeAtivo) return true;
    return !!(J && J.rodando && J.jogadores.some((j) => j.fonte === "pc"));
  }

  function atualizarRetorno() {
    if (!ganhoRetorno) return;
    const on = retornoDeveTocar();
    const t = ctx.currentTime;
    ganhoRetorno.gain.setTargetAtTime(on ? cfg.volRetorno : 0, t, 0.015);
    ganhoReverb.gain.setTargetAtTime(on && cfg.reverb ? cfg.volRetorno * 0.25 : 0, t, 0.015);
    mostrarLatencia();
  }

  // estimativa do atraso entre cantar e ouvir: entrada + buffer de saída
  function latenciaRetornoMs() {
    if (!ctx) return null;
    let entrada = 0;
    try { entrada = micStream?.getAudioTracks()[0]?.getSettings().latency || 0; } catch { /* */ }
    return Math.round(((ctx.baseLatency || 0) + (ctx.outputLatency || 0) + entrada) * 1000);
  }
  function mostrarLatencia() {
    const ms = latenciaRetornoMs();
    const txt = ms ? `Atraso estimado da sua voz: ~${ms} ms${ms <= 30 ? " (imperceptível)" : ms <= 60 ? " (baixo)" : " — alto: veja as dicas no LEIA-ME"}` : "";
    document.querySelectorAll(".retorno-lat").forEach((el) => { el.textContent = cfg.retorno && micSrc ? txt : ""; });
  }

  function sincronizarRetornoUI() {
    document.querySelectorAll(".chk-retorno").forEach((c) => { c.checked = cfg.retorno; });
    document.querySelectorAll(".vol-retorno").forEach((c) => { c.value = cfg.volRetorno; });
    document.querySelectorAll(".chk-reverb").forEach((c) => { c.checked = cfg.reverb; });
    document.querySelectorAll(".retorno-extra").forEach((el) => el.classList.toggle("oculto", !cfg.retorno));
    $("cfg-eco").disabled = cfg.retorno;
    mostrarLatencia();
  }

  function configurarRetorno() {
    document.querySelectorAll(".chk-retorno").forEach((c) => {
      c.onchange = async () => {
        cfg.retorno = c.checked;
        salvarCfg();
        sincronizarRetornoUI();
        garantirCtx();
        // o cancelamento de eco do navegador atrasa e "come" a própria voz: desliga quando o retorno está ativo
        if (micSrc) await iniciarMic().catch(() => {});
        atualizarRetorno();
      };
    });
    document.querySelectorAll(".vol-retorno").forEach((c) => {
      c.oninput = () => { cfg.volRetorno = +c.value; salvarCfg(); sincronizarRetornoUI(); atualizarRetorno(); };
    });
    document.querySelectorAll(".vol-cel").forEach((c) => {
      c.value = cfg.volCel;
      c.oninput = () => {
        cfg.volCel = +c.value; salvarCfg(); volumeVozCel();
        document.querySelectorAll(".vol-cel").forEach((o) => { if (o !== c) o.value = cfg.volCel; });
      };
    });
    document.querySelectorAll(".chk-reverb").forEach((c) => {
      c.onchange = () => { cfg.reverb = c.checked; salvarCfg(); sincronizarRetornoUI(); atualizarRetorno(); volumeVozCel(); };
    });
    sincronizarRetornoUI();
  }

  async function iniciarMic() {
    garantirCtx();
    if (micStream) micStream.getTracks().forEach((t) => t.stop());
    if (micSrc) micSrc.disconnect();
    micStream = await navigator.mediaDevices.getUserMedia({
      audio: {
        deviceId: cfg.mic ? { exact: cfg.mic } : undefined,
        // todo processamento do navegador desligado: cada um deles acrescenta atraso
        echoCancellation: cfg.eco && !cfg.retorno, noiseSuppression: false, autoGainControl: false,
        channelCount: 1, latency: 0, sampleRate: ctx.sampleRate,  // mesma taxa do jogo = sem conversão
      },
    });
    micSrc = ctx.createMediaStreamSource(micStream);
    analisador = ctx.createAnalyser();
    analisador.fftSize = 2048;
    micSrc.connect(analisador);
    if (!ganhoRetorno) montarRetorno();
    micSrc.connect(ganhoRetorno);
    micSrc.connect(ganhoReverb);
    atualizarRetorno();
    detector = new DetectorAfinacao(ctx.sampleRate);
    bufMic = new Float32Array(2048);
    listarMics();
  }

  async function listarMics() {
    try {
      const devs = (await navigator.mediaDevices.enumerateDevices()).filter((d) => d.kind === "audioinput");
      const sel = $("sel-mic");
      sel.innerHTML = '<option value="">Padrão do sistema</option>' +
        devs.map((d, i) => `<option value="${esc(d.deviceId)}">${esc(d.label || "Microfone " + (i + 1))}</option>`).join("");
      sel.value = devs.some((d) => d.deviceId === cfg.mic) ? cfg.mic : "";
    } catch { /* ignore */ }
  }

  function lerMicPC() {
    if (!analisador) return { midi: null, rms: 0 };
    analisador.getFloatTimeDomainData(bufMic);
    const r = detector.detectar(bufMic);
    let midi = null;
    if (r.freq > 60 && r.freq < 1100 && r.conf > 0.82 && r.rms > cfg.sens) {
      midi = hzParaMidi(r.freq);
      if (ultimoMidi != null && Math.abs(midi - ultimoMidi) < 0.6) midi = 0.6 * midi + 0.4 * ultimoMidi;
    }
    ultimoMidi = midi;
    return { midi, rms: r.rms };
  }

  // ===================================================================== celulares (via servidor)
  const cel = { 1: { m: null, r: 0, t: 0, on: false }, 2: { m: null, r: 0, t: 0, on: false } };
  let central = null;

  function conectarCentral() {
    central = new WebSocket(`${location.protocol === "https:" ? "wss" : "ws"}://${location.host}/ws/jogo`);
    central.binaryType = "arraybuffer";
    central.onmessage = (ev) => {
      if (ev.data instanceof ArrayBuffer) { receberAudioDireto(ev.data); return; }
      const d = JSON.parse(ev.data);
      if (d.tipo === "mic" && cel[d.n]) {
        Object.assign(cel[d.n], { m: d.m, r: d.r, t: performance.now() });
      } else if (d.tipo === "status") {
        for (const n of [1, 2]) {
          cel[n].on = d.mics.includes(n);
          if (!cel[n].on) { pararVozCel(n, false); pararAudioDireto(n); }
        }
        atualizarSelos();
      } else if (d.tipo === "rtc") {
        if (d.pedido === "iniciar") { pararAudioDireto(d.n); iniciarVozCel(d.n); }
        else if (d.pedido === "parar") pararVozCel(d.n, false);
        else if (d.sdp) respostaVozCel(d);
      }
    };
    central.onclose = () => {
      cel[1].on = cel[2].on = false;
      atualizarSelos();
      setTimeout(conectarCentral, 2000);
    };
  }
  // ---------------------------------------------------------------- voz dos celulares na caixa do PC (WebRTC)
  // O celular escolhe "Caixa do PC (Wi-Fi)" -> pede -> o jogo cria a conexão só de recebimento.
  const vozCel = { 1: null, 2: null };

  async function iniciarVozCel(n) {
    pararVozCel(n, false);
    garantirCtx();
    if (!ganhoRetorno) montarRetorno();
    const sid = Math.random().toString(36).slice(2);
    const pc = new RTCPeerConnection({ iceServers: [] });
    const v = (vozCel[n] = { pc, sid, ms: null, estado: "conectando" });
    pc.addTransceiver("audio", { direction: "recvonly" });
    pc.ontrack = (e) => {
      if (vozCel[n] !== v) return;
      RTCKaraoke.receptorSemBuffer(e.receiver);
      const st = e.streams[0] || new MediaStream([e.track]);
      // o Chrome só entrega áudio remoto ao Web Audio se um <audio> estiver tocando o fluxo (mudo)
      v.el = new Audio();
      v.el.muted = true;
      v.el.srcObject = st;
      v.el.play().catch(() => {});
      v.src = ctx.createMediaStreamSource(st);
      v.ganho = ctx.createGain();
      v.ganho.gain.value = cfg.volCel;
      v.src.connect(v.ganho);
      v.ganho.connect(ctx.destination);
      v.reverb = ctx.createGain();
      v.reverb.gain.value = cfg.reverb ? cfg.volCel * 0.25 : 0;
      v.src.connect(v.reverb);
      v.reverb.connect(ganhoReverbEntrada);
      v.medidor = ctx.createAnalyser();
      v.medidor.fftSize = 512;
      v.src.connect(v.medidor);
      v.amostra = new Float32Array(512);
    };
    pc.onconnectionstatechange = () => {
      if (vozCel[n] !== v) return;
      v.estado = pc.connectionState;
      atualizarSelos();
    };
    const oferta = await pc.createOffer();
    oferta.sdp = RTCKaraoke.sdpBaixaLatencia(oferta.sdp);
    await pc.setLocalDescription(oferta);
    await RTCKaraoke.esperarIce(pc);
    if (vozCel[n] !== v) return;
    enviarCentral({ tipo: "rtc", n, sid, sdp: pc.localDescription.sdp });
    atualizarSelos();
  }

  async function respostaVozCel(d) {
    const v = vozCel[d.n];
    if (!v || v.sid !== d.sid) return;
    try { await v.pc.setRemoteDescription({ type: "answer", sdp: d.sdp }); } catch (e) { console.warn(e); }
  }

  function pararVozCel(n, avisar = true) {
    const v = vozCel[n];
    if (!v) return;
    vozCel[n] = null;
    try { v.pc.close(); } catch { /* */ }
    if (v.src) v.src.disconnect();
    if (v.el) { v.el.srcObject = null; }
    if (avisar) enviarCentral({ tipo: "rtc", n, sid: v.sid, parar: true });
    atualizarSelos();
  }

  // ---------------------------------------------------------------- voz dos celulares pela conexão direta
  // Pacotes PCM de 10 ms chegam pelo mesmo WebSocket das notas; o "tocador" (AudioWorklet) toca com
  // buffer mínimo adaptativo. Usado quando o WebRTC não conecta (ou se o celular escolher).
  const vozDireta = { 1: null, 2: null };
  let workletPronto = null;

  function receberAudioDireto(dados) {
    const n = new Uint8Array(dados, 0, 1)[0];
    if (n !== 1 && n !== 2) return;
    const v = vozDireta[n];
    if (v && v.no) { const pcm = dados.slice(1); v.no.port.postMessage(pcm, [pcm]); v.ultimo = performance.now(); return; }
    if (!v) iniciarAudioDireto(n);
  }

  async function iniciarAudioDireto(n) {
    if (vozCel[n]) pararVozCel(n, false);
    garantirCtx();
    if (!ganhoRetorno) montarRetorno();
    const v = (vozDireta[n] = { no: null, ms: null, ultimo: performance.now() });
    try {
      workletPronto = workletPronto || ctx.audioWorklet.addModule("voz-worklet.js");
      await workletPronto;
    } catch (e) {
      console.warn("AudioWorklet indisponível", e);
      return;
    }
    if (vozDireta[n] !== v) return;
    v.no = new AudioWorkletNode(ctx, "tocador", { numberOfInputs: 0, numberOfOutputs: 1, outputChannelCount: [1] });
    v.ganho = ctx.createGain();
    v.ganho.gain.value = cfg.volCel;
    v.no.connect(v.ganho);
    v.ganho.connect(ctx.destination);
    v.reverb = ctx.createGain();
    v.reverb.gain.value = cfg.reverb ? cfg.volCel * 0.25 : 0;
    v.no.connect(v.reverb);
    v.reverb.connect(ganhoReverbEntrada);
    v.no.port.onmessage = (e) => {
      // atraso = reserva do tocador + pacote de 10 ms + captura no celular + rede + saída de som
      v.ms = Math.round(e.data.bufferMs + 10 + 15 + 5 + ((ctx.baseLatency || 0) + (ctx.outputLatency || 0)) * 1000);
      enviarCentral({ tipo: "rtc_info", n, ms: v.ms, via: "ws" });
      atualizarSelos();
    };
    atualizarSelos();
  }

  function pararAudioDireto(n) {
    const v = vozDireta[n];
    if (!v) return;
    vozDireta[n] = null;
    if (v.no) { v.no.disconnect(); v.no.port.onmessage = null; }
    atualizarSelos();
  }

  // se o celular parar de mandar áudio por 3 s, desmonta o tocador
  setInterval(() => {
    for (const n of [1, 2]) if (vozDireta[n] && performance.now() - vozDireta[n].ultimo > 3000) pararAudioDireto(n);
    // navegador segurando o som (falta um clique na página): mostra o aviso
    const temVoz = [1, 2].some((n) => vozDireta[n] || (vozCel[n] && vozCel[n].estado === "connected"));
    $("aviso-som").classList.toggle("oculto", !(temVoz && ctx && ctx.state !== "running" && !(J && J.pausado)));
  }, 1000);

  function volumeVozCel() {
    if (!ctx) return;
    for (const n of [1, 2]) {
      const d = vozDireta[n];
      if (d && d.ganho) {
        d.ganho.gain.setTargetAtTime(cfg.volCel, ctx.currentTime, 0.015);
        d.reverb.gain.setTargetAtTime(cfg.reverb ? cfg.volCel * 0.25 : 0, ctx.currentTime, 0.015);
      }
      const v = vozCel[n];
      if (v && v.direto && v.el) v.el.volume = Math.min(1, cfg.volCel);
      if (!v || !v.ganho) continue;
      v.ganho.gain.setTargetAtTime(cfg.volCel, ctx.currentTime, 0.015);
      v.reverb.gain.setTargetAtTime(cfg.reverb ? cfg.volCel * 0.25 : 0, ctx.currentTime, 0.015);
    }
  }

  // mede o atraso real (rede + buffer + saída de som) e avisa o celular a cada 2 s
  setInterval(async () => {
    for (const n of [1, 2]) {
      const v = vozCel[n];
      if (!v || v.pc.connectionState !== "connected") continue;
      try {
        const stats = await v.pc.getStats();
        let buffer = 0, rtt = 0, nivelRede = 0;
        stats.forEach((r) => {
          if (r.type === "inbound-rtp" && r.kind === "audio" && r.jitterBufferEmittedCount) {
            buffer = r.jitterBufferDelay / r.jitterBufferEmittedCount;
          }
          if (r.type === "inbound-rtp" && r.kind === "audio") nivelRede = Math.max(nivelRede, r.audioLevel || 0);
          if (r.type === "candidate-pair" && r.nominated && r.currentRoundTripTime != null) rtt = r.currentRoundTripTime;
        });
        // Chrome às vezes entrega silêncio ao Web Audio mesmo com o áudio chegando: se a rede tem som
        // e o Web Audio só lê zeros, passa a tocar direto pelo elemento <audio>
        if (v.medidor && !v.direto && nivelRede > 0.02) {
          v.medidor.getFloatTimeDomainData(v.amostra);
          const pico = v.amostra.reduce((m, x) => Math.max(m, Math.abs(x)), 0);
          if (pico === 0 && (v.zeros = (v.zeros || 0) + 1) >= 2) {
            console.warn(`Voz do celular ${n}: Web Audio mudo; tocando pelo elemento <audio>`);
            v.direto = true;
            v.src.disconnect();
            v.el.muted = false;
            v.el.volume = Math.min(1, cfg.volCel);
          }
        }
        // + ~10 ms do pacote Opus + ~15 ms de captura no celular
        v.ms = Math.round((buffer + rtt / 2 + (ctx.baseLatency || 0) + (ctx.outputLatency || 0) + 0.025) * 1000);
        enviarCentral({ tipo: "rtc_info", n, ms: v.ms });
        atualizarSelos();
      } catch { /* */ }
    }
  }, 2000);

  const enviarCentral = (obj) => { if (central && central.readyState === 1) central.send(JSON.stringify(obj)); };

  function atualizarSelos() {
    for (const n of [1, 2]) {
      $(`selo-mic${n}`).classList.toggle("on", cel[n].on);
      const st = $(`qr-st${n}`);
      st.textContent = cel[n].on ? "conectado" : "desconectado";
      st.classList.toggle("on", cel[n].on);
      const v = vozCel[n], vd = vozDireta[n], vz = $(`qr-voz${n}`);
      if (vz) {
        vz.textContent = !cel[n].on ? "" : vd ? `🔊 Voz na caixa do PC (conexão direta)${vd.ms ? ` · ~${vd.ms} ms de atraso` : ""}` :
          !v ? "Voz: não sai no PC" :
          v.estado === "connected" ? `🔊 Voz na caixa do PC${v.ms ? ` · ~${v.ms} ms de atraso` : ""}` :
          v.estado === "failed" ? "⚠ Voz não conectou (Firewall?)" : "Voz: conectando…";
      }
    }
  }

  const numCel = (fonte) => (fonte === "cel1" ? 1 : fonte === "cel2" ? 2 : 0);
  function lerFonte(fonte) {
    if (fonte === "pc") return lerMicPC();
    const c = cel[numCel(fonte)];
    if (!c.on || performance.now() - c.t > 200) return { midi: null, rms: c.r };
    return { midi: c.m, rms: c.r };
  }

  // Como no Rock Band, a oitava não importa.
  function dobrarOitava(midi, alvo) {
    let d = midi - alvo;
    d -= 12 * Math.round(d / 12);
    return alvo + d;
  }

  // ===================================================================== painel da partida
  function montarPartida() {
    document.querySelectorAll("#modos button").forEach((b) => {
      b.classList.toggle("sel", b.dataset.modo === cfg.modo);
      b.onclick = () => { cfg.modo = b.dataset.modo; salvarCfg(); montarPartida(); renderBiblioteca(); };
    });
    for (const k of [1, 2]) {
      const sel = $(`sel-j${k}`);
      sel.innerHTML = Object.entries(FONTES).map(([v, t]) => `<option value="${v}">${t}</option>`).join("");
      sel.value = cfg[`fonte${k}`];
      sel.onchange = () => { cfg[`fonte${k}`] = sel.value; salvarCfg(); };
    }
    $("linha-j2").classList.toggle("oculto", cfg.modo === "solo");
  }

  // ===================================================================== biblioteca
  let biblioteca = [];
  // Regras únicas; recordes antigos continuam armazenados separadamente.
  const chaveRecorde = (id, modo = cfg.modo) => `karaoke_rec_original_v1_${id}_${modo}`;
  function lerRecorde(id, modo = cfg.modo) {
    try { return JSON.parse(localStorage.getItem(chaveRecorde(id, modo)) || "null"); } catch { return null; }
  }
  function cantadaAlgumaVez(id) {
    return Object.keys(MODOS).some((m) => lerRecorde(id, m));
  }
  const matiz = (id) => [...id].reduce((h, c) => (h * 31 + c.charCodeAt(0)) % 360, 7);
  const iniciais = (t) => t.split(/\s+/).filter(Boolean).slice(0, 2).map((p) => p[0]).join("").toUpperCase();

  async function carregarBiblioteca(destacar) {
    try { biblioteca = await (await fetch("/api/musicas")).json(); }
    catch { $("bib-grade").innerHTML = '<div class="vazio">O servidor não respondeu. Ele está rodando?</div>'; return; }
    renderBiblioteca(destacar);
  }

  function renderBiblioteca(destacar) {
    const grade = $("bib-grade");
    const busca = $("bib-busca").value.trim().toLowerCase();
    const filtro = $("bib-filtro").value, ordem = $("bib-ordem").value;
    let itens = biblioteca.filter((m) => {
      if (busca && !`${m.titulo} ${m.artista}`.toLowerCase().includes(busca)) return false;
      if (filtro === "letra" && !m.tem_letra) return false;
      if (filtro === "sem-letra" && m.tem_letra) return false;
      if (filtro === "nunca" && cantadaAlgumaVez(m.id)) return false;
      return true;
    });
    const cmp = {
      recentes: (a, b) => b.criado - a.criado,
      titulo: (a, b) => a.titulo.localeCompare(b.titulo, "pt"),
      artista: (a, b) => (a.artista || "~").localeCompare(b.artista || "~", "pt") || a.titulo.localeCompare(b.titulo, "pt"),
      duracao: (a, b) => a.duracao - b.duracao,
      recorde: (a, b) => ((lerRecorde(b.id) || {}).pontos || 0) - ((lerRecorde(a.id) || {}).pontos || 0),
    }[ordem];
    itens = itens.slice().sort(cmp);
    $("bib-contagem").textContent = biblioteca.length ? `(${itens.length} de ${biblioteca.length})` : "";

    if (!biblioteca.length) { grade.innerHTML = '<div class="vazio">Nenhuma música ainda. Arraste um MP3 em "Adicionar músicas".</div>'; return; }
    if (!itens.length) { grade.innerHTML = '<div class="vazio">Nenhuma música encontrada.</div>'; return; }

    grade.innerHTML = "";
    for (const m of itens) {
      const rec = lerRecorde(m.id);
      const el = document.createElement("div");
      el.className = "cartao" + (m.id === destacar ? " novo" : "");
      el.style.setProperty("--h", matiz(m.id));
      el.innerHTML = `
        <div class="capa"><span>${esc(iniciais(m.titulo))}</span><button class="play" title="Cantar">▶</button></div>
        <div class="c-info">
          <div class="c-titulo" title="${esc(m.titulo)}">${esc(m.titulo)}</div>
          <div class="c-artista">${esc(m.artista || "Artista desconhecido")}</div>
          <div class="c-meta">${fmtTempo(m.duracao)} · ${m.frases} frases</div>
          <div class="c-selos">
            <span class="selo ${m.tem_letra ? "on" : ""}">${m.tem_letra ? "Letra" : "Sem letra"}</span>
            ${m.vozes_metodo === "registro" ? '<span class="selo duo">2 vozes</span>' : ""}
          </div>
          <div class="c-rec">${rec ? `🏆 ${fmtPts(rec.pontos)} <span class="c-est">${estrelasTxt(rec.estrelas)}</span>` : '<span class="c-nunca">Sem recorde neste modo</span>'}</div>
        </div>
        <button class="c-mais" title="Detalhes">⋯</button>`;
      el.querySelector(".play").onclick = () => iniciarJogo(m.id);
      el.querySelector(".capa").ondblclick = () => iniciarJogo(m.id);
      el.querySelector(".c-mais").onclick = () => abrirDetalhes(m.id);
      grade.appendChild(el);
    }
  }

  // ===================================================================== envio e fila de processamento
  const envios = new Map(); // uploads em andamento (antes de virar trabalho no servidor)
  let trabalhos = [], consultando = false, timerTrabalhos;
  const estadosVistos = {};

  function configurarEnvio() {
    const zona = $("zona-envio"), input = $("input-arquivo");
    input.onchange = () => { [...input.files].forEach(enviar); input.value = ""; };
    ["dragenter", "dragover"].forEach((ev) => zona.addEventListener(ev, (e) => { e.preventDefault(); zona.classList.add("arrastando"); }));
    ["dragleave", "drop"].forEach((ev) => zona.addEventListener(ev, (e) => { e.preventDefault(); zona.classList.remove("arrastando"); }));
    zona.addEventListener("drop", (e) => [...e.dataTransfer.files].forEach(enviar));
  }

  function enviar(arquivo) {
    const chave = Math.random().toString(36).slice(2);
    const item = { titulo: arquivo.name.replace(/\.[^.]+$/, ""), progresso: 0, mensagem: "Enviando…", estado: "enviando" };
    envios.set(chave, item);
    renderTrabalhos();
    const fd = new FormData();
    fd.append("arquivo", arquivo);
    fd.append("idioma", $("sel-idioma").value);
    const xhr = new XMLHttpRequest();
    xhr.open("POST", "/api/enviar");
    xhr.upload.onprogress = (e) => {
      if (e.lengthComputable) { item.mensagem = `Enviando… ${Math.round((e.loaded / e.total) * 100)}%`; renderTrabalhos(); }
    };
    xhr.onload = () => {
      let r = {};
      try { r = JSON.parse(xhr.responseText); } catch { /* */ }
      if (xhr.status >= 400) {
        Object.assign(item, { estado: "erro", mensagem: r.detail || `Erro ${xhr.status}`, progresso: 1 });
        renderTrabalhos();
        setTimeout(() => { envios.delete(chave); renderTrabalhos(); }, 8000);
        return;
      }
      envios.delete(chave);
      if (r.pronto) {
        Object.assign(item, { estado: "pronto", mensagem: "Já estava na biblioteca!", progresso: 1 });
        envios.set(chave, item);
        setTimeout(() => { envios.delete(chave); renderTrabalhos(); }, 5000);
        carregarBiblioteca(r.id);
      }
      consultarTrabalhos();
    };
    xhr.onerror = () => { Object.assign(item, { estado: "erro", mensagem: "Falha ao enviar. O servidor está rodando?" }); renderTrabalhos(); };
    xhr.send(fd);
  }

  async function consultarTrabalhos() {
    if (consultando) return;
    consultando = true;
    try {
      trabalhos = await (await fetch("/api/trabalhos")).json();
      for (const t of trabalhos) {
          if (t.estado === "pronto" && estadosVistos[t.id] !== "pronto") {
          carregarBiblioteca(t.musica_id);
          if (detalhe && detalhe.id === t.musica_id) abrirDetalhes(t.musica_id);
        }
        estadosVistos[t.id] = t.estado;
      }
      renderTrabalhos();
    } catch { /* tenta de novo */ }
    consultando = false;
    const ativos = trabalhos.some((t) => t.estado === "na_fila" || t.estado === "processando");
      clearTimeout(timerTrabalhos);
      timerTrabalhos = setTimeout(consultarTrabalhos, ativos ? 1000 : 3000);
  }

  function renderTrabalhos() {
    const itens = [...envios.values(), ...trabalhos.filter((t) => t.estado !== "pronto" || Date.now() / 1000 - t.criado < 120)];
    $("lista-trabalhos").innerHTML = itens.map((t) => `
      <li class="trab ${t.estado}">
        <div class="trab-titulo">${esc(t.titulo)}</div>
        <div class="barra"><div class="barra-preench" style="width:${Math.round((t.progresso || 0) * 100)}%"></div></div>
        <div class="proc-msg"><span>${esc(t.estado === "na_fila" ? "Na fila…" : t.mensagem)}</span><span>${t.decorrido ? fmtTempo(t.decorrido) : ""}</span></div>
      </li>`).join("");
  }

  // ===================================================================== detalhes da música
  let detalhe = null; // { id, dados, vozes }

  function carregarAjusteLetra(id) {
    return LetraKaraoke.ajuste(carregar(`karaoke_letra_${id}`, {}));
  }

  function montarAjusteLetra(id, painelId) {
    const painel = $(painelId);
    let ajuste = carregarAjusteLetra(id);
    const vel = painel.querySelector(".letra-vel"), atraso = painel.querySelector(".letra-atraso");
    function exibir() {
      vel.value = ajuste.velocidade; atraso.value = ajuste.atraso;
      painel.querySelector(".letra-vel-v").textContent = `(${Math.round(ajuste.velocidade * 100)}%)`;
      painel.querySelector(".letra-atraso-v").textContent = ajuste.atraso === 0 ? "(original)"
        : `(${ajuste.atraso > 0 ? "atrasar" : "adiantar"} ${Math.abs(ajuste.atraso).toFixed(2)} s)`;
    }
    function salvar() {
      ajuste = LetraKaraoke.ajuste({velocidade: +vel.value, atraso: +atraso.value});
      gravar(`karaoke_letra_${id}`, ajuste);
      if (J?.id === id) J.ajusteLetra = ajuste;
      exibir();
    }
    vel.oninput = salvar; atraso.oninput = salvar;
    painel.querySelector(".letra-restaurar").onclick = () => {
      vel.value = 1; atraso.value = 0; salvar();
    };
    exibir();
  }

  function textoFrase(dados, f) {
    const palavras = (dados.letra || []).filter((w) => w.t0 >= f.t0 - 0.35 && w.t0 <= f.t1 + 0.3).map((w) => w.w);
    return palavras.length ? palavras.join(" ") : `♪ ${f.notas.length} nota${f.notas.length > 1 ? "s" : ""}`;
  }

  async function abrirDetalhes(id) {
    let dados;
    try { dados = await (await fetch(`/api/musicas/${id}`)).json(); } catch { return; }
    detalhe = { id, dados, vozes: [...dados.vozes] };
    montarAjusteLetra(id, "det-ajuste-letra");
    $("det-titulo").value = dados.titulo || "";
    $("det-artista").value = dados.artista || "";
    const fx = dados.faixa || {};
    $("det-info").innerHTML = `
      <span>⏱ ${fmtTempo(dados.duracao)}</span><span>♪ ${dados.notas.length} notas</span>
      <span>💬 ${dados.frases.length} frases</span>
      <span>🎼 ${fx.min != null ? `${nomeNota(fx.min)} a ${nomeNota(fx.max)}` : "—"}</span>
      ${dados.criado ? `<span>📅 ${new Date(dados.criado * 1000).toLocaleDateString("pt-BR")}</span>` : ""}`;
    $("det-recordes").innerHTML = Object.entries(MODOS).map(([k, nome]) => {
      const r = lerRecorde(id, k);
      return `<div><small>${nome}</small><b>${r ? fmtPts(r.pontos) : "—"}</b><span>${r ? estrelasTxt(r.estrelas) : ""}</span></div>`;
    }).join("");
    const temLetra = (dados.letra || []).length > 0;
    $("det-letra-status").textContent = temLetra ? `✔ Letra com ${dados.letra.length} palavras${dados.letra_info ? ` (${dados.letra_info})` : ""}` : "Esta música ainda não tem letra.";
    const sinc = dados.letra_sincronizacao;
    if (sinc?.referencia) $("det-letra-status").textContent += ` · Referência: ${sinc.referencia.fonte} (texto de referência)`;
    if (dados.melodia_versao !== 3) $("det-letra-status").textContent += " · Refaça a trilha para aplicar a nova extração.";
    if (temLetra) $("det-letra-status").textContent += sinc?.aproximados
      ? ` · ${sinc.aproximados} palavras com tempo aproximado; tente melhorar a sincronização.`
      : sinc?.metodo === "whisper_align" ? " · Alinhada à voz" : " · Sincronização antiga";
    $("det-letra-btn").textContent = dados.letra_original ? "Melhorar sincronização" : temLetra ? "Refazer e sincronizar letra" : "Gerar letra";
    const metodos = { registro: "detectei duas vozes de alturas diferentes", secoes: "dividido por seções da música", alternado: "alternando frases" };
    $("det-metodo").textContent = metodos[dados.vozes_metodo] ? `(automático: ${metodos[dados.vozes_metodo]})` : "";
    renderFrases();
    $("detalhes").classList.remove("oculto");
  }

  function renderFrases() {
    const { dados, vozes } = detalhe;
    $("det-frases").innerHTML = dados.frases.map((f, i) => `
      <li class="v${vozes[i]}" data-i="${i}">
        <span class="f-tempo">${fmtTempo(f.t0)}</span>
        <span class="f-texto">${esc(textoFrase(dados, f))}</span>
        <span class="seg3">
          <button data-v="1" class="${vozes[i] === 1 ? "sel" : ""}">1</button>
          <button data-v="2" class="${vozes[i] === 2 ? "sel" : ""}">2</button>
          <button data-v="0" class="${vozes[i] === 0 ? "sel" : ""}">Juntos</button>
        </span>
      </li>`).join("");
  }

  function configurarDetalhes() {
    $("det-frases").onclick = (e) => {
      const b = e.target.closest("button[data-v]");
      if (!b) return;
      detalhe.vozes[+b.closest("li").dataset.i] = +b.dataset.v;
      renderFrases();
    };
    document.querySelectorAll("[data-todas]").forEach((b) => {
      b.onclick = () => { detalhe.vozes = detalhe.vozes.map(() => +b.dataset.todas); renderFrases(); };
    });
    $("det-auto").onclick = () => { detalhe.vozes = [...(detalhe.dados.vozes_auto || detalhe.dados.vozes)]; renderFrases(); };
    const fechar = () => { $("detalhes").classList.add("oculto"); detalhe = null; };
    $("det-fechar").onclick = fechar;
    const salvar = async () => {
      const r = await fetch(`/api/musicas/${detalhe.id}`, {
        method: "PATCH", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ titulo: $("det-titulo").value, artista: $("det-artista").value, vozes: detalhe.vozes }),
      });
      if (!r.ok) { alert("Não consegui salvar."); return false; }
      return true;
    };
    $("det-salvar").onclick = async () => { if (await salvar()) { fechar(); carregarBiblioteca(); } };
    $("det-cantar").onclick = async () => {
      const id = detalhe.id;
      if (await salvar()) { fechar(); carregarBiblioteca(); iniciarJogo(id); }
    };
    $("det-apagar").onclick = async () => {
      if (!confirm(`Apagar "${detalhe.dados.titulo}" da biblioteca? A separação de voz precisará ser refeita se enviar de novo.`)) return;
      await fetch(`/api/musicas/${detalhe.id}`, { method: "DELETE" });
      delete cacheAudio[detalhe.id];
      fechar();
      carregarBiblioteca();
    };
    $("det-notas-btn").onclick = async () => {
      const r = await fetch(`/api/musicas/${detalhe.id}/notas`, {method: "POST"});
      const d = await r.json().catch(() => ({}));
      if (!r.ok) { alert(d.detail || "Erro ao refazer notas."); return; }
      $("det-letra-status").textContent = "Reextraindo a melodia; acompanhe em Adicionar músicas.";
      consultarTrabalhos();
    };
    $("det-letra-btn").onclick = async () => {
      const r = await fetch(`/api/musicas/${detalhe.id}/letra`, {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ idioma: $("det-letra-idioma").value }),
      });
      const d = await r.json().catch(() => ({}));
      if (!r.ok) { alert(d.detail || "Erro ao pedir a letra."); return; }
      $("det-letra-status").textContent = "⏳ Gerando a letra… acompanhe em \"Adicionar músicas\".";
      consultarTrabalhos();
    };
  }

  // ===================================================================== configuração / teste do mic
  function abrirConfig() {
    $("config").classList.remove("oculto");
    $("cfg-sens").value = cfg.sens;
    $("cfg-lat").value = cfg.lat;
    $("cfg-latcel").value = cfg.latCel;
    $("cfg-inst").value = cfg.volInst;
    $("cfg-voz").value = cfg.volVoz;
    $("cfg-eco").checked = cfg.eco;
    $("cfg-lat-v").textContent = `(${cfg.lat} ms)`;
    $("cfg-latcel-v").textContent = `(${cfg.latCel} ms)`;
    iniciarMic().catch((e) => { $("teste-nota").textContent = "Sem acesso: " + e.message; });
    testeAtivo = true;
    sincronizarRetornoUI();
    atualizarRetorno();
    requestAnimationFrame(loopTeste);
  }
  function loopTeste() {
    if (!testeAtivo) return;
    requestAnimationFrame(loopTeste);
    const m = lerMicPC();
    $("medidor-nivel").style.width = `${Math.min(100, (m.rms / 0.08) * 100)}%`;
    $("medidor-porta").style.left = `${Math.min(100, (cfg.sens / 0.08) * 100)}%`;
    if (m.midi != null) $("teste-nota").textContent = nomeNota(m.midi);
  }
  function configurarAjustes() {
    $("btn-config").onclick = abrirConfig;
    $("btn-fechar-config").onclick = () => { testeAtivo = false; atualizarRetorno(); $("config").classList.add("oculto"); };
    $("sel-mic").onchange = (e) => { cfg.mic = e.target.value; salvarCfg(); iniciarMic().catch(() => {}); };
    $("cfg-sens").oninput = (e) => { cfg.sens = +e.target.value; salvarCfg(); };
    $("cfg-lat").oninput = (e) => { cfg.lat = +e.target.value; $("cfg-lat-v").textContent = `(${cfg.lat} ms)`; salvarCfg(); };
    $("cfg-latcel").oninput = (e) => { cfg.latCel = +e.target.value; $("cfg-latcel-v").textContent = `(${cfg.latCel} ms)`; salvarCfg(); };
    $("cfg-inst").oninput = (e) => { cfg.volInst = +e.target.value; salvarCfg(); };
    $("cfg-voz").oninput = (e) => { cfg.volVoz = +e.target.value; salvarCfg(); };
    $("cfg-eco").onchange = (e) => { cfg.eco = e.target.checked; salvarCfg(); iniciarMic().catch(() => {}); };

    $("btn-celulares").onclick = async () => {
      $("celulares").classList.remove("oculto");
      try {
        const r = await (await fetch("/api/rede")).json();
        for (const n of ["1", "2"]) {
          $(`url${n}`).textContent = r.mics[n];
          $(`qr${n}`).src = `/api/qr?texto=${encodeURIComponent(r.mics[n])}`;
        }
        $("cel-ip").textContent = `${r.ip}  (porta ${r.porta})`;
        $("cel-wifi").textContent = r.wifi ? `: "${r.wifi}"` : "";
        const outros = $("cel-outros");
        outros.classList.toggle("oculto", !r.outros.length);
        outros.innerHTML = "Não conectou? Tente estes outros IPs deste PC:" + r.outros.map((o) =>
          `<code>${esc(o.url)}</code>${o.adaptador ? ` <small>(${esc(o.adaptador)})</small>` : ""}`).join("");
        const aviso = $("cel-aviso");
        aviso.classList.toggle("oculto", r.https && r.ip !== "127.0.0.1");
        aviso.textContent = !r.https
          ? "O HTTPS para celulares está desligado (falta o pacote 'cryptography'). Rode o instalar.bat de novo."
          : "Não encontrei a rede local deste PC. Verifique se ele está conectado ao Wi-Fi/cabo.";
      } catch { /* */ }
      atualizarSelos();
    };
    $("btn-fechar-cel").onclick = () => $("celulares").classList.add("oculto");
    $("bib-busca").oninput = () => renderBiblioteca();
    $("bib-ordem").onchange = () => renderBiblioteca();
    $("bib-filtro").onchange = () => renderBiblioteca();
  }

  // ===================================================================== jogo
  let J = null;
  const cacheAudio = {};

  async function baixarAudio(url) {
    const resp = await fetch(url);
    if (!resp.ok) throw new Error(`não achei ${url}`);
    return ctx.decodeAudioData(await resp.arrayBuffer());
  }

  const fontesDaPartida = () => (cfg.modo === "solo" ? [cfg.fonte1] : [cfg.fonte1, cfg.fonte2]);

  async function iniciarJogo(id) {
    garantirCtx();
    const fontes = fontesDaPartida();
    if (fontes.length === 2 && fontes[0] === fontes[1]) {
      alert("No dueto, cada jogador precisa de um microfone diferente (ex.: PC + Celular 2, ou Celular 1 + Celular 2).");
      return;
    }
    const faltando = fontes.filter((f) => f !== "pc" && !cel[numCel(f)].on);
    if (faltando.length && !confirm(`${faltando.map((f) => FONTES[f]).join(" e ")} não está conectado.\nAbra "📱 Celulares" para conectar.\n\nComeçar mesmo assim?`)) return;

    mostrarTela("tela-jogo");
    $("carregando").classList.remove("oculto");
    if (fontes.includes("pc") && !analisador) {
      try { await iniciarMic(); }
      catch (e) { alert("Não consegui acessar o microfone do PC (" + e.message + ")."); }
    }
    let song;
    try {
      song = await (await fetch(`/api/musicas/${id}`)).json();
      if (!cacheAudio[id]) {
        const [inst, voz] = await Promise.all([
          baixarAudio(`/musicas/${id}/${song.audio.instrumental}`),
          baixarAudio(`/musicas/${id}/${song.audio.voz}`),
        ]);
        cacheAudio[id] = { inst, voz };
      }
    } catch (e) {
      alert("Erro ao carregar a música: " + e.message);
      mostrarTela("tela-menu");
      return;
    } finally {
      $("carregando").classList.add("oculto");
    }
    novoJogo(id, song);
  }

  function dono(f, i) {
    if (!J || J.modo !== "partes") return true;
    return !f || f.voz === 0 || f.voz === i + 1;
  }

  function novoJogo(id, song) {
    const modo = cfg.modo;
    const notas = song.notas.map((n) => ({ ...n, cred: [0, 0], segs: [[], []], frase: -1 }));
    const frases = song.frases.map((f, i) => ({ ...f, voz: modo === "partes" ? (song.vozes?.[i] ?? 1) : 0 }));
    frases.forEach((f, i) => f.notas.forEach((k) => { if (notas[k]) notas[k].frase = i; }));
    let pMin = song.faixa.min - 2, pMax = song.faixa.max + 2;
    if (pMax - pMin < 12) { const c = (pMax + pMin) / 2; pMin = c - 6; pMax = c + 6; }

    J = { id, song, modo, notas, frases, letra: LetraKaraoke.validar(song.letra), pMin, pMax, publico: 0.5, iDesenho: 0,
          pausado: false, rodando: false, fontes: [], ultimoEnvio: 0 };
    J.ajusteLetra = carregarAjusteLetra(id);
    montarAjusteLetra(id, "pausa-ajuste-letra");
    J.jogadores = fontesDaPartida().map((fonte, i) => ({
      i, fonte, pontos: 0, mult: 1, seq: 0, maxSeq: 0, iNota: 0, iFrase: 0, ultimoTs: null, ts: null,
      alvo: null, acertando: false, midi: null, rastro: [], aval: null, avalId: 0,
      dist: Object.fromEntries(AVALIACOES.map((a) => [a.txt, 0])),
    }));
    for (const jog of J.jogadores) {
      const minhas = frases.filter((f) => dono(f, jog.i));
      jog.durDono = minhas.reduce((s, f) => s + f.notas.reduce((a, k) => a + notas[k].d, 0), 0) || 1;
      jog.nFrases = minhas.length;
      jog.referencia = (jog.durDono * PTS_POR_SEG + jog.nFrases * BONUS_FRASE) * 2.0;
    }

    const duo = J.jogadores.length === 2;
    document.body.classList.toggle("duo", duo);
    $("hud-j1").classList.toggle("oculto", !duo);
    $("hud-j0").querySelector(".hud-nome").textContent = duo ? `JOGADOR 1 · ${FONTES[J.jogadores[0].fonte].split(" (")[0]}` : "";
    if (duo) $("hud-j1").querySelector(".hud-nome").textContent = `JOGADOR 2 · ${FONTES[J.jogadores[1].fonte].split(" (")[0]}`;
    $("hud-titulo").textContent = song.artista ? `${song.titulo} — ${song.artista}` : song.titulo;
    comecar();
  }

  function comecar() {
    garantirCtx();
    const { inst, voz } = cacheAudio[J.id];
    J.inicio = ctx.currentTime + ANTECEDENCIA;
    J.ganhoInst = ctx.createGain(); J.ganhoInst.gain.value = cfg.volInst; J.ganhoInst.connect(ctx.destination);
    J.ganhoVoz = ctx.createGain(); J.ganhoVoz.gain.value = cfg.volVoz; J.ganhoVoz.connect(ctx.destination);
    for (const [buf, ganho] of [[inst, J.ganhoInst], [voz, J.ganhoVoz]]) {
      const s = ctx.createBufferSource();
      s.buffer = buf; s.connect(ganho); s.start(J.inicio);
      J.fontes.push(s);
    }
    J.rodando = true;
    atualizarRetorno();
    requestAnimationFrame(loop);
  }

  function pararAudio() {
    if (!J) return;
    J.fontes.forEach((s) => { try { s.stop(); } catch { /* */ } s.disconnect(); });
    J.fontes = [];
    J.rodando = false;
    atualizarRetorno();
    if (ctx.state === "suspended") ctx.resume();
  }

  const tempoMusica = () => ctx.currentTime - J.inicio - (ctx.outputLatency || ctx.baseLatency || 0);
  const atrasoDe = (fonte) => (fonte === "pc" ? cfg.lat : cfg.latCel) / 1000;

  function loop() {
    if (!J || !J.rodando) return;
    requestAnimationFrame(loop);
    const t = tempoMusica();
    for (const jog of J.jogadores) {
      jog.midi = lerFonte(jog.fonte).midi;
      jog.ts = t - atrasoDe(jog.fonte);
      if (!J.pausado) pontuar(jog, jog.ts, jog.midi);
    }
    desenhar(t);
    atualizarHud(t);
    avisarCelulares();
    if (t > J.song.duracao + 1.2) terminar();
  }

  function pontuar(jog, ts, midi) {
    const dt = jog.ultimoTs == null ? 0 : Math.max(0, Math.min(0.05, ts - jog.ultimoTs));
    jog.ultimoTs = ts;
    const notas = J.notas;
    while (jog.iNota < notas.length && notas[jog.iNota].t + notas[jog.iNota].d < ts) jog.iNota++;
    const n = notas[jog.iNota];
    jog.alvo = n && n.t <= ts && dono(J.frases[n.frase], jog.i) ? n : null;
    jog.acertando = false;

    if (jog.alvo && midi != null && dt > 0) {
      const tol = TOL_AFINACAO;
      const dif = Math.abs(dobrarOitava(midi, jog.alvo.p) - jog.alvo.p);
      const cred = dif <= tol ? 1 : dif <= tol * 1.8 ? 1 - (dif - tol) / (tol * 0.8) : 0;
      if (cred > 0) {
        jog.alvo.cred[jog.i] += cred * dt;
        jog.pontos += cred * dt * PTS_POR_SEG * jog.mult;
        if (cred >= 0.5) {
          jog.acertando = true;
          const segs = jog.alvo.segs[jog.i], ult = segs[segs.length - 1];
          if (ult && ts - ult[1] < 0.08) ult[1] = ts; else segs.push([ts - dt, ts]);
        }
      }
    }
    while (jog.iFrase < J.frases.length && J.frases[jog.iFrase].t1 < ts) {
      const f = J.frases[jog.iFrase++];
      if (dono(f, jog.i)) fecharFrase(jog, f);
    }
  }

  function fecharFrase(jog, f) {
    let dur = 0, cred = 0;
    for (const k of f.notas) { dur += J.notas[k].d; cred += J.notas[k].cred[jog.i]; }
    const acc = dur > 0 ? Math.min(1, (cred / dur) * 1.08) : 0;
    const av = avaliar(acc);
    jog.dist[av.txt]++;
    // Erros ocasionais conservam a sequência; uma frase muito fraca perde só um nível.
    if (acc >= 0.55) jog.seq++;
    else if (acc < 0.3) jog.seq = Math.max(0, jog.seq - 1);
    jog.maxSeq = Math.max(jog.maxSeq, jog.seq);
    jog.mult = 1 + Math.min(3, jog.seq);
    jog.pontos += acc * BONUS_FRASE * jog.mult;
    J.publico = Math.max(0, Math.min(1, J.publico + (acc - 0.5) * (J.jogadores.length === 2 ? 0.2 : 0.35)));
    jog.aval = av.txt;
    jog.avalId++;
    const el = $(`aval-${jog.i}`);
    el.textContent = J.jogadores.length === 2 ? `${jog.i + 1}: ${av.txt}` : av.txt;
    el.className = `avaliacao ${av.cls} p${J.jogadores.length === 2 ? jog.i : "s"}`;
    void el.offsetWidth;
    el.classList.add("mostrar");
  }

  // feedback para o celular de cada jogador (~10x por segundo)
  function avisarCelulares() {
    const agora = performance.now();
    if (agora - J.ultimoEnvio < 100) return;
    J.ultimoEnvio = agora;
    for (const jog of J.jogadores) {
      const n = numCel(jog.fonte);
      if (!n) continue;
      const f = J.frases[jog.iFrase];
      enviarCentral({
        tipo: "estado", n, ok: jog.acertando, cantando: jog.midi != null,
        alvo: jog.alvo ? nomeNota(jog.alvo.p) : null, vez: f ? dono(f, jog.i) : true,
        pontos: jog.pontos, mult: jog.mult, aval: jog.aval, aval_id: jog.avalId,
      });
    }
  }

  function pausar(sim) {
    if (!J || !J.rodando) return;
    J.pausado = sim;
    $("pausa").classList.toggle("oculto", !sim);
    if (sim) {
      $("vol-inst-p").value = cfg.volInst;
      $("vol-voz-p").value = cfg.volVoz;
      ctx.suspend();
    } else {
      J.jogadores.forEach((j) => { j.ultimoTs = null; });
      ctx.resume();
    }
  }

  function terminar() {
    for (const jog of J.jogadores) {
      while (jog.iFrase < J.frases.length) {
        const f = J.frases[jog.iFrase++];
        if (dono(f, jog.i)) fecharFrase(jog, f);
      }
    }
    pararAudio();
    const duo = J.jogadores.length === 2;
    const res = J.jogadores.map((jog) => {
      const cred = J.notas.reduce((s, n) => s + n.cred[jog.i], 0);
      const fr = jog.pontos / jog.referencia;
      return { jog, precisao: Math.min(1, cred / jog.durDono), estrelas: Math.min(5, Math.floor(fr * 5)), ouro: fr >= 1.5, pontos: Math.round(jog.pontos) };
    });
    const total = res.reduce((s, r) => s + r.pontos, 0);
    const estrelasRec = Math.min(...res.map((r) => r.estrelas));

    const ant = lerRecorde(J.id, J.modo);
    const recorde = !ant || total > ant.pontos;
    if (recorde) gravar(chaveRecorde(J.id, J.modo), { pontos: total, estrelas: estrelasRec, data: Date.now() });

    $("res-titulo").textContent = `${J.song.titulo} — ${MODOS[J.modo]} · Melodia original`;
    $("res-jogadores").innerHTML = res.map((r) => `
      <div class="res-jog j${r.jog.i + 1}">
        ${duo ? `<div class="res-nome">JOGADOR ${r.jog.i + 1}</div>` : ""}
        <div class="res-estrelas">${Array.from({ length: 5 }, (_, k) => `<span class="${k < r.estrelas ? (r.ouro ? "ouro" : "cheia") : ""}">★</span>`).join("")}</div>
        <div class="res-pontos">${fmtPts(r.pontos)}</div>
        <div class="res-grade">
          <div><span>${Math.round(r.precisao * 100)}%</span><small>afinação</small></div>
          <div><span>${r.jog.dist["INCRÍVEL!"]}/${r.jog.nFrases}</span><small>"Incrível"</small></div>
          <div><span>${r.jog.maxSeq}</span><small>sequência</small></div>
        </div>
        <div class="res-dist">${AVALIACOES.map((a) => `<div class="${a.cls}"><b>${r.jog.dist[a.txt]}</b> ${a.txt}</div>`).join("")}</div>
      </div>`).join("") + (duo ? `<div class="res-total">Total da dupla: <b>${fmtPts(total)}</b></div>` : "");
    $("res-recorde").textContent = recorde ? (ant ? "NOVO RECORDE!" : "Primeiro recorde!") : `Recorde: ${fmtPts(ant.pontos)}`;
    mostrarTela("tela-resultado");
  }

  // ===================================================================== desenho
  const cv = $("palco"), g = cv.getContext("2d");
  let W = 0, H = 0;
  function redimensionar() {
    const dpr = window.devicePixelRatio || 1;
    W = window.innerWidth; H = window.innerHeight;
    cv.width = W * dpr; cv.height = H * dpr;
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
  }
  window.addEventListener("resize", redimensionar);
  redimensionar();

  function caixa(x, y, w, h, r) {
    r = Math.max(0, Math.min(r, h / 2, w / 2));
    g.beginPath();
    g.moveTo(x + r, y);
    g.arcTo(x + w, y, x + w, y + h, r);
    g.arcTo(x + w, y + h, x, y + h, r);
    g.arcTo(x, y + h, x, y, r);
    g.arcTo(x, y, x + w, y, r);
    g.closePath();
  }

  const corDaFrase = (f) => (J.modo !== "partes" ? "110,150,255" : f.voz === 0 ? COR_JUNTOS : CORES[f.voz - 1].rgb);

  function desenhar(t) {
    g.clearRect(0, 0, W, H);
    const duo = J.jogadores.length === 2;
    const topo = H * 0.17, alt = H * 0.45, base = topo + alt;
    const agoraX = Math.round(W * 0.22);
    const pps = (W - agoraX) / JANELA_FUTURO;
    const X = (tt) => agoraX + (tt - t) * pps;
    const Y = (p) => topo + ((J.pMax - p) / (J.pMax - J.pMin)) * alt;
    const pxSemi = alt / (J.pMax - J.pMin);
    const tMin = t - agoraX / pps, tMax = t + JANELA_FUTURO;
    const tsRef = J.jogadores[0].ts ?? t;

    // pista
    const grad = g.createLinearGradient(0, topo, 0, base);
    grad.addColorStop(0, "rgba(20,26,60,0.85)");
    grad.addColorStop(1, "rgba(10,12,32,0.85)");
    g.fillStyle = grad;
    g.fillRect(0, topo, W, alt);
    g.strokeStyle = "rgba(120,140,255,0.6)";
    g.lineWidth = 2;
    g.beginPath(); g.moveTo(0, topo); g.lineTo(W, topo); g.moveTo(0, base); g.lineTo(W, base); g.stroke();

    g.font = "11px system-ui, sans-serif";
    g.textBaseline = "middle";
    g.textAlign = "left";
    for (let p = Math.ceil(J.pMin); p <= Math.floor(J.pMax); p++) {
      const y = Y(p), doo = ((p % 12) + 12) % 12 === 0;
      g.strokeStyle = doo ? "rgba(160,170,255,0.18)" : "rgba(160,170,255,0.05)";
      g.lineWidth = 1;
      g.beginPath(); g.moveTo(0, y); g.lineTo(W, y); g.stroke();
      if (doo) { g.fillStyle = "rgba(180,190,255,0.45)"; g.fillText(nomeNota(p), 6, y - 7); }
    }

    // fim de frase + etiqueta de quem canta (dueto por partes)
    g.setLineDash([4, 6]);
    for (const f of J.frases) {
      if (f.t1 + 0.2 < tMin) continue;
      if (f.t0 > tMax) break;
      const x = X(f.t1 + 0.2);
      g.strokeStyle = "rgba(255,255,255,0.12)";
      g.beginPath(); g.moveTo(x, topo); g.lineTo(x, base); g.stroke();
      if (J.modo === "partes" && duo) {
        g.save();
        g.setLineDash([]);
        g.font = "800 13px system-ui, sans-serif";
        g.fillStyle = `rgb(${corDaFrase(f)})`;
        g.fillText(f.voz === 0 ? "🎤 1+2" : `🎤 ${f.voz}`, Math.max(4, X(f.t0)), topo + 12);
        g.restore();
      }
    }
    g.setLineDash([]);

    // notas
    const tol = TOL_AFINACAO;
    const esp = Math.max(8, Math.min(30, pxSemi * tol * 1.1));
    while (J.iDesenho < J.notas.length && J.notas[J.iDesenho].t + J.notas[J.iDesenho].d < tMin) J.iDesenho++;
    let anterior = J.iDesenho > 0 ? J.notas[J.iDesenho - 1] : null;
    for (let i = J.iDesenho; i < J.notas.length; i++) {
      const n = J.notas[i];
      if (n.t > tMax) break;
      const f = J.frases[n.frase];
      const rgb = f ? corDaFrase(f) : "110,150,255";
      const x0 = X(n.t), x1 = X(n.t + n.d), y = Y(n.p);
      const passou = n.t + n.d < tsRef;

      if (anterior && n.t - (anterior.t + anterior.d) < 0.15) {
        g.strokeStyle = `rgba(${rgb},0.35)`;
        g.lineWidth = esp * 0.35;
        g.beginPath(); g.moveTo(X(anterior.t + anterior.d), Y(anterior.p)); g.lineTo(x0, y); g.stroke();
      }
      anterior = n;

      caixa(x0, y - esp / 2, Math.max(2, x1 - x0), esp, esp / 2);
      g.fillStyle = passou ? "rgba(90,100,150,0.3)" : `rgba(${rgb},0.28)`;
      g.fill();
      g.strokeStyle = passou ? "rgba(130,140,190,0.4)" : `rgba(${rgb},0.9)`;
      g.lineWidth = 1.5;
      g.stroke();

      // trechos acertados acendem (no dueto cantado junto, cada jogador ocupa meia faixa)
      const metade = duo && (J.modo === "juntos" || (f && f.voz === 0));
      for (const jog of J.jogadores) {
        const segs = n.segs[jog.i];
        if (!segs.length) continue;
        const h = metade ? esp * 0.34 : esp * 0.64;
        const yy = metade ? (jog.i === 0 ? y - esp * 0.38 : y + esp * 0.04) : y - esp * 0.32;
        g.save();
        g.shadowColor = duo ? CORES[jog.i].hex : "rgba(255,210,80,0.9)";
        g.shadowBlur = 14;
        g.fillStyle = duo ? CORES[jog.i].hex : "#ffd75a";
        for (const [a, b] of segs) {
          const sx0 = Math.max(x0, X(a)), sx1 = Math.min(x1, X(b) + 1);
          if (sx1 > sx0) { caixa(sx0, yy, sx1 - sx0, h, h / 2); g.fill(); }
        }
        g.restore();
      }
    }

    // linha "agora"
    g.save();
    g.shadowColor = "rgba(120,200,255,0.9)"; g.shadowBlur = 12;
    g.strokeStyle = "rgba(200,230,255,0.9)"; g.lineWidth = 3;
    g.beginPath(); g.moveTo(agoraX, topo - 6); g.lineTo(agoraX, base + 6); g.stroke();
    g.restore();

    // voz de cada jogador
    const centro = (J.pMin + J.pMax) / 2;
    for (const jog of J.jogadores) {
      let ref = jog.alvo;
      if (!ref) {
        for (let k = jog.iNota; k < Math.min(J.notas.length, jog.iNota + 40); k++) {
          const nn = J.notas[k];
          if (nn.t - jog.ts > 2) break;
          if (dono(J.frases[nn.frase], jog.i)) { ref = nn; break; }
        }
        if (!ref) ref = J.notas[jog.iNota - 1] || null;
      }
      let pUser = null;
      if (jog.midi != null) {
        pUser = dobrarOitava(jog.midi, ref ? ref.p : centro);
        pUser = Math.max(J.pMin + 0.3, Math.min(J.pMax - 0.3, pUser));
      }
      if (!J.pausado) jog.rastro.push({ t, p: pUser, ok: jog.acertando });
      while (jog.rastro.length && jog.rastro[0].t < t - 1.4) jog.rastro.shift();

      const corOk = duo ? CORES[jog.i].rgb : "255,220,90";
      const corErro = duo ? CORES[jog.i].rgb : "255,120,160";
      g.lineWidth = 3; g.lineCap = "round";
      for (let k = 1; k < jog.rastro.length; k++) {
        const a = jog.rastro[k - 1], b = jog.rastro[k];
        if (a.p == null || b.p == null || Math.abs(a.p - b.p) > 3) continue;
        const alfa = 1 - (t - b.t) / 1.4;
        g.strokeStyle = b.ok ? `rgba(${corOk},${alfa})` : `rgba(${corErro},${alfa * (duo ? 0.4 : 0.8)})`;
        g.beginPath(); g.moveTo(X(a.t), Y(a.p)); g.lineTo(X(b.t), Y(b.p)); g.stroke();
      }
      if (pUser != null) {
        const y = Y(pUser);
        const cor = jog.acertando ? (duo ? CORES[jog.i].hex : "#ffd75a") : (duo ? `rgba(${CORES[jog.i].rgb},0.55)` : "#ff7aa8");
        g.save();
        g.shadowColor = jog.acertando ? (duo ? "#fff" : "rgba(255,220,90,1)") : "rgba(255,120,160,0.6)";
        g.shadowBlur = jog.acertando ? 20 : 8;
        g.fillStyle = cor;
        const s = jog.acertando ? 1.2 : 1;
        g.beginPath();
        g.moveTo(agoraX + 4 * s, y);
        g.lineTo(agoraX - 18 * s, y - 11 * s);
        g.lineTo(agoraX - 13 * s, y);
        g.lineTo(agoraX - 18 * s, y + 11 * s);
        g.closePath(); g.fill();
        if (duo) {
          g.shadowBlur = 0;
          g.font = "900 12px system-ui, sans-serif";
          g.textAlign = "right";
          g.fillStyle = CORES[jog.i].hex;
          g.fillText(String(jog.i + 1), agoraX - 22 * s, y);
        }
        g.restore();
      }
    }

    desenharLetra(t);
  }

  function desenharLetra(t) {
    if (!J.letra.length) return;
    t = LetraKaraoke.tempo(t, J.ajusteLetra, J.letra[0].t0);
    g.save();
    const fonte = Math.max(18, Math.min(40, W * 0.039, H * 0.052));
    g.font = `700 ${fonte}px system-ui, sans-serif`;
    g.textBaseline = "middle"; g.textAlign = "left";
    const largura = Math.max(80, W - 56);
    if (J.letraLargura !== W || J.letraAltura !== H) {
      J.linhasLetra = LetraKaraoke.preparar(J.letra, s => g.measureText(s).width,
        largura, J.modo === "partes" ? J.frases : []);
      J.letraLargura = W; J.letraAltura = H;
    }
    const {atual, proxima, espera} = LetraKaraoke.selecionar(J.linhasLetra, t);
    if (!atual) {g.restore(); return;}
    const y = H * 0.79, yProxima = H * 0.88;
    g.fillStyle = "rgba(6,9,24,0.84)";
    caixa(12, H * 0.685, W - 24, H * 0.265, 18); g.fill();
    g.font = `600 ${Math.max(12, fonte * 0.4)}px system-ui, sans-serif`;
    g.textAlign = "center";
    let aviso = espera > 3 ? `Instrumental · prepare-se em ${Math.ceil(espera)} s`
      : espera > 0 ? `Prepare-se · ${Math.ceil(espera)}` : "CANTE AGORA";
    if (J.modo === "partes") aviso += atual.voz ? ` · JOGADOR ${atual.voz}` : " · JUNTOS";
    g.fillStyle = espera > 0 ? "#aeb9dd" : "#ffd75a";
    g.fillText(aviso, W / 2, H * 0.72);
    g.textAlign = "left";
    function linha(l, yy, futura) {
      if (!l) return;
      g.font = `700 ${fonte}px system-ui, sans-serif`;
      const espaco = g.measureText(" ").width;
      let x = (W - l.largura) / 2;
      const cor = J.modo === "partes" ? `rgb(${corDaFrase({voz: l.voz})})` : "#f0f2ff";
      g.globalAlpha = futura ? 0.48 : 1;
      for (const p of l.palavras) {
        g.fillStyle = cor;
        g.fillText(p.w, x, yy, p.largura);
        if (!futura) {
          const fracao = LetraKaraoke.progresso(p, t);
          if (fracao > 0) {
            g.save(); g.beginPath();
            g.rect(x - 1, yy - fonte, (p.largura + 2) * fracao, fonte * 2); g.clip();
            g.fillStyle = "#ffd75a"; g.fillText(p.w, x, yy, p.largura); g.restore();
          }
        }
        x += p.largura + espaco;
      }
      g.globalAlpha = 1;
    }
    linha(atual, y, false);
    linha(proxima, yProxima, true);
    g.restore();
  }

  function atualizarHud(t) {
    let total = 0;
    for (const jog of J.jogadores) {
      total += jog.pontos;
      const el = $(`hud-j${jog.i}`);
      el.querySelector(".hud-pontos").textContent = fmtPts(jog.pontos);
      const m = el.querySelector(".hud-mult");
      m.textContent = `x${jog.mult}`;
      m.className = `hud-mult m${jog.mult}`;
      const fr = jog.pontos / jog.referencia;
      const cheias = Math.min(5, fr * 5), ouro = fr >= 1.5;
      el.querySelector(".hud-estrelas").innerHTML = Array.from({ length: 5 }, (_, k) => {
        const p = Math.max(0, Math.min(1, cheias - k)) * 100;
        return `<span class="estrela${ouro ? " ouro" : ""}"><i style="width:${p}%">★</i>★</span>`;
      }).join("");
      el.classList.toggle("vez", !!jog.alvo);
    }
    $("hud-total").textContent = J.jogadores.length === 2 ? `Dupla: ${fmtPts(total)}` : "";
    $("publico-nivel").style.height = `${J.publico * 100}%`;
    $("publico-nivel").className = J.publico > 0.66 ? "alto" : J.publico < 0.33 ? "baixo" : "";
    $("progresso-musica").style.width = `${Math.max(0, Math.min(100, (t / J.song.duracao) * 100))}%`;

    const c = $("contagem");
    if (t < 0) { c.textContent = Math.ceil(-t); c.style.display = "block"; }
    else if (t < 0.6) { c.textContent = "CANTE!"; c.style.display = "block"; }
    else c.style.display = "none";

    $("nota-atual").textContent = J.jogadores.map((jog) =>
      `${J.jogadores.length === 2 ? `J${jog.i + 1} ` : ""}Você: ${jog.midi != null ? nomeNota(jog.midi) : "—"} · Alvo: ${jog.alvo ? nomeNota(jog.alvo.p) : "—"}`,
    ).join("      ");
  }

  // ===================================================================== controles
  function configurarJogo() {
    document.addEventListener("keydown", (e) => {
      if (e.key !== "Escape") return;
      if (J && J.rodando && $("tela-jogo").classList.contains("ativa")) { pausar(!J.pausado); return; }
      document.querySelectorAll(".sobreposicao:not(.oculto)").forEach((s) => {
        if (s.id === "detalhes") { s.classList.add("oculto"); detalhe = null; }
        else if (s.id === "config") $("btn-fechar-config").click();
        else if (s.id === "celulares") s.classList.add("oculto");
      });
    });
    $("btn-continuar").onclick = () => pausar(false);
    $("btn-reiniciar").onclick = () => { pausar(false); pararAudio(); novoJogo(J.id, J.song); };
    $("btn-sair").onclick = () => { pausar(false); pararAudio(); J = null; mostrarTela("tela-menu"); carregarBiblioteca(); };
    $("vol-inst-p").oninput = (e) => { cfg.volInst = +e.target.value; salvarCfg(); if (J) J.ganhoInst.gain.value = cfg.volInst; };
    $("vol-voz-p").oninput = (e) => { cfg.volVoz = +e.target.value; salvarCfg(); if (J) J.ganhoVoz.gain.value = cfg.volVoz; };
    $("btn-de-novo").onclick = () => iniciarJogo(J.id);
    $("btn-menu").onclick = () => { mostrarTela("tela-menu"); carregarBiblioteca(); };
  }

  // o navegador só libera som depois de um clique na página: retoma o áudio no primeiro clique
  document.addEventListener("pointerdown", () => { if (ctx && ctx.state === "suspended" && !(J && J.pausado)) ctx.resume(); });

  // ===================================================================== início
  montarPartida();
  configurarEnvio();
  configurarAjustes();
  configurarDetalhes();
  configurarJogo();
  configurarRetorno();
  conectarCentral();
  carregarBiblioteca();
  consultarTrabalhos();
})();

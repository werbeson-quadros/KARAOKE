// Página do celular: vira um microfone sem fio para o jogo.
// - A afinação é detectada aqui mesmo (YIN) e só a nota vai pela rede (leve e rápido).
// - A VOZ em si pode: não sair, sair no fone do celular, ou ir por Wi-Fi para a caixa do PC.
//   Para o PC há duas vias: WebRTC (menor atraso) e conexão direta por WebSocket (funciona sempre
//   que a página funciona). No automático, tenta WebRTC e, se não conectar em 5 s, usa a direta.
//
// Caminho do som no celular:
//   microfone → [volume da captação] ─┬→ detector de afinação
//                                     └→ [corte de ruído] ─┬→ fone do celular
//                                                          ├→ WebRTC
//                                                          └→ conexão direta
(() => {
  "use strict";
  const $ = (id) => document.getElementById(id);
  const n = +((location.pathname.match(/\/mic\/(\d)/) || [])[1] || 0);
  if (n !== 1 && n !== 2) {
    $("principal").classList.add("oculto");
    $("escolha").classList.remove("oculto");
    return;
  }
  document.body.classList.add(`j${n}`);
  $("cel-jogador").textContent = `MIC ${n}`;
  document.title = `Mic ${n} — Karaokê Stage`;

  const cfg = (() => {
    const def = { sens: 0.02, ganho: 0.7, portao: true, eco: false, saida: "nada", vol: 0.8, envio: "auto" };
    try {
      const salvo = JSON.parse(localStorage.getItem("karaoke_cel") || "{}");
      if (salvo.retorno && !salvo.saida) salvo.saida = "fone";  // versão anterior
      return Object.assign(def, salvo);
    } catch { return def; }
  })();
  const salvar = () => { try { localStorage.setItem("karaoke_cel", JSON.stringify(cfg)); } catch { /* */ } };

  function erro(msg) {
    $("cel-erro").textContent = msg;
    $("cel-erro").classList.remove("oculto");
  }

  if (!window.isSecureContext || !navigator.mediaDevices) {
    $("btn-comecar").classList.add("oculto");
    erro(`O navegador só libera o microfone em conexão segura. Abra pelo endereço https://${location.hostname}:8443/mic/${n} (aparece na tela do jogo).`);
    return;
  }

  // ------------------------------------------------------------------ conexão com o jogo (notas + comandos)
  let ws = null, tentarDeNovo = true;
  const enviar = (obj) => { if (ws && ws.readyState === 1) ws.send(JSON.stringify(obj)); };

  function conectar() {
    ws = new WebSocket(`wss://${location.host}/ws/mic/${n}`);
    ws.onopen = () => { status(true); if (cfg.saida === "pc") iniciarEnvioPC(); };
    ws.onclose = () => {
      status(false);
      pararEnvioPC(false);
      if (tentarDeNovo) setTimeout(conectar, 1500);
    };
    ws.onmessage = (ev) => {
      const d = JSON.parse(ev.data);
      if (d.tipo === "substituido") {
        tentarDeNovo = false;
        pararEnvioPC(false);
        erro(`Outro celular entrou como Microfone ${n}. Recarregue a página para voltar.`);
      } else if (d.tipo === "estado") {
        mostrarEstado(d);
      } else if (d.tipo === "jogo_conectado") {
        if (cfg.saida === "pc") iniciarEnvioPC();
      } else if (d.tipo === "rtc") {
        receberRTC(d);
      } else if (d.tipo === "rtc_info") {
        const via = d.via === "ws" ? "conexão direta" : "WebRTC";
        infoSaida(d.ms != null ? `🔊 Voz na caixa do PC via ${via} · atraso ~${d.ms} ms` : "", d.ms > 130);
      }
    };
  }
  function status(ok) {
    $("cel-con").classList.toggle("ok", ok);
    $("cel-con").querySelector("span").textContent = ok ? "conectado" : "desconectado";
  }

  // ------------------------------------------------------------------ microfone e caminho do som
  let ctx = null, stream = null, fonte = null, ganhoEntrada = null, analisador = null, porta = null,
      ganhoFone = null, destinoRTC = null, captura = null, detector = null, buf = null, ultimo = null, timer = null;

  async function montarGrafo() {
    const AC = window.AudioContext || window.webkitAudioContext;
    try { ctx = new AC({ latencyHint: 0 }); } catch { ctx = new AC({ latencyHint: "interactive" }); }
    ganhoEntrada = ctx.createGain();
    analisador = ctx.createAnalyser();
    analisador.fftSize = 2048;
    porta = ctx.createGain();
    porta.gain.value = cfg.portao ? 0 : 1;
    ganhoFone = ctx.createGain();
    ganhoFone.gain.value = 0;
    destinoRTC = ctx.createMediaStreamDestination();
    ganhoEntrada.connect(analisador);
    ganhoEntrada.connect(porta);
    porta.connect(ganhoFone);
    ganhoFone.connect(ctx.destination);
    porta.connect(destinoRTC);
    try {
      await ctx.audioWorklet.addModule("/voz-worklet.js");
      captura = new AudioWorkletNode(ctx, "captura", { numberOfInputs: 1, numberOfOutputs: 0 });
      porta.connect(captura);
      captura.port.onmessage = (e) => enviarPacote(e.data);
    } catch (e) {
      console.warn("Sem AudioWorklet: só WebRTC disponível", e);
    }
    detector = new DetectorAfinacao(ctx.sampleRate);
    buf = new Float32Array(2048);
  }

  async function ligarMic() {
    if (!ctx) await montarGrafo();
    await ctx.resume();
    const antigo = stream;
    if (fonte) fonte.disconnect();
    stream = await navigator.mediaDevices.getUserMedia({
      audio: {
        // processamento do navegador acrescenta atraso: desligado quando a voz sai em algum lugar
        echoCancellation: cfg.eco && cfg.saida === "nada", noiseSuppression: false, autoGainControl: false,
        channelCount: 1, latency: 0, sampleRate: ctx.sampleRate,
      },
    });
    fonte = ctx.createMediaStreamSource(stream);
    fonte.connect(ganhoEntrada);
    aplicarVolumes();
    if (antigo) antigo.getTracks().forEach((t) => t.stop());
  }

  function aplicarVolumes() {
    if (!ctx) return;
    const t = ctx.currentTime;
    ganhoEntrada.gain.setTargetAtTime(cfg.ganho, t, 0.01);
    ganhoFone.gain.setTargetAtTime(cfg.saida === "fone" ? cfg.vol : 0, t, 0.015);
  }

  // ------------------------------------------------------------------ leitura (50x por segundo)
  let abertoAte = 0, calibrando = null;
  function tick() {
    if (!analisador) return;
    analisador.getFloatTimeDomainData(buf);
    const r = detector.detectar(buf);
    const agora = performance.now();

    if (calibrando) {
      calibrando.picos.push(r.rms);
      if (agora > calibrando.fim) terminarCalibracao();
    }

    // corte de ruído: só deixa a voz passar quando o som está acima da linha (segura 250 ms)
    const acima = r.rms > cfg.sens;
    if (acima) abertoAte = agora + 250;
    const aberto = !cfg.portao || agora < abertoAte;
    porta.gain.setTargetAtTime(aberto ? 1 : 0, ctx.currentTime, aberto ? 0.004 : 0.06);

    let m = null;
    if (acima && r.freq > 60 && r.freq < 1100 && r.conf > 0.82) {
      m = hzParaMidi(r.freq);
      if (ultimo != null && Math.abs(m - ultimo) < 0.6) m = 0.6 * m + 0.4 * ultimo;
    }
    ultimo = m;
    enviar({ m, r: r.rms });
    $("cel-nivel").style.width = `${Math.min(100, (r.rms / 0.15) * 100)}%`;
    $("cel-nivel").classList.toggle("abaixo", !acima);
    $("cel-porta").style.left = `${Math.min(100, (cfg.sens / 0.15) * 100)}%`;
    if (m != null) $("cel-nota").textContent = nomeNota(m);
  }

  // calibração: mede o ruído do ambiente (música da caixa, conversa) e põe a linha um pouco acima
  function calibrar() {
    if (!analisador) { erro("Ligue o microfone primeiro."); return; }
    calibrando = { fim: performance.now() + 3000, picos: [] };
    const b = $("cel-calibrar");
    b.classList.add("calibrando");
    b.textContent = "🤫 Medindo o ruído… silêncio!";
  }
  function terminarCalibracao() {
    const picos = calibrando.picos.sort((a, b) => a - b);
    calibrando = null;
    const p95 = picos[Math.floor(picos.length * 0.95)] || 0.01;
    cfg.sens = Math.min(0.15, Math.max(0.006, p95 * 1.6 + 0.004));
    salvar();
    $("cel-sens").value = cfg.sens;
    const b = $("cel-calibrar");
    b.classList.remove("calibrando");
    b.textContent = "✔ Calibrado! (toque para calibrar de novo)";
  }

  // ------------------------------------------------------------------ voz para a caixa do PC
  let rtc = null, sidAtual = null, wsVoz = null, tFallback = null, viaAtual = null;

  function iniciarEnvioPC() {
    if (!stream || !ws || ws.readyState !== 1) return;
    pararEnvioPC(true);
    if (cfg.envio === "ws") { usarConexaoDireta(); return; }
    infoSaida("Conectando a voz à caixa do PC (WebRTC)…");
    enviar({ tipo: "rtc", pedido: "iniciar" });
    if (cfg.envio === "auto") {
      tFallback = setTimeout(() => {
        if (!rtc || rtc.connectionState !== "connected") {
          console.warn("WebRTC não conectou; usando conexão direta");
          fecharRTC(true);
          usarConexaoDireta();
        }
      }, 5000);
    }
  }

  function pararEnvioPC(avisar) {
    clearTimeout(tFallback);
    fecharRTC(avisar);
    if (wsVoz) { wsVoz.onclose = null; wsVoz.close(); wsVoz = null; }
    if (captura) captura.port.postMessage({ ativo: false });
    viaAtual = null;
  }

  function fecharRTC(avisar) {
    if (rtc) {
      try { rtc.close(); } catch { /* */ }
      if (avisar) enviar({ tipo: "rtc", pedido: "parar" });
    }
    rtc = null; sidAtual = null;
  }

  async function receberRTC(d) {
    if (d.parar) { if (d.sid === sidAtual) fecharRTC(false); return; }
    if (!d.sdp || cfg.saida !== "pc" || !stream || viaAtual === "ws") return;
    fecharRTC(false);
    sidAtual = d.sid;
    const pc = (rtc = new RTCPeerConnection({ iceServers: [] }));
    const faixa = destinoRTC.stream.getAudioTracks()[0];
    const envio = pc.addTrack(faixa, destinoRTC.stream);
    try {
      const p = envio.getParameters();
      p.encodings = p.encodings && p.encodings.length ? p.encodings : [{}];
      p.encodings[0].priority = "high";
      p.encodings[0].networkPriority = "high";
      p.encodings[0].maxBitrate = 96000;
      await envio.setParameters(p);
    } catch { /* nem todo navegador aceita */ }
    pc.onconnectionstatechange = () => {
      if (pc !== rtc) return;
      if (pc.connectionState === "connected") { viaAtual = "rtc"; clearTimeout(tFallback); infoSaida("🔊 Voz indo para a caixa do PC (WebRTC)"); }
      if (pc.connectionState === "failed") {
        if (cfg.envio === "auto") { fecharRTC(true); usarConexaoDireta(); }
        else infoSaida("WebRTC não conectou. Escolha 'conexão direta' em Modo de envio.", true);
      }
    };
    await pc.setRemoteDescription({ type: "offer", sdp: d.sdp });
    const resposta = await pc.createAnswer();
    resposta.sdp = RTCKaraoke.sdpBaixaLatencia(resposta.sdp);
    await pc.setLocalDescription(resposta);
    await RTCKaraoke.esperarIce(pc);
    if (pc !== rtc) return;
    enviar({ tipo: "rtc", sid: d.sid, sdp: pc.localDescription.sdp });
  }

  function usarConexaoDireta() {
    if (!captura) { infoSaida("Este navegador não suporta a conexão direta. Atualize o navegador.", true); return; }
    viaAtual = "ws";
    infoSaida("Conectando a voz à caixa do PC (conexão direta)…");
    wsVoz = new WebSocket(`wss://${location.host}/ws/voz/${n}`);
    wsVoz.binaryType = "arraybuffer";
    wsVoz.onopen = () => { captura.port.postMessage({ ativo: true }); infoSaida("🔊 Voz indo para a caixa do PC (conexão direta)"); };
    wsVoz.onclose = () => {
      captura.port.postMessage({ ativo: false });
      if (cfg.saida === "pc" && viaAtual === "ws") setTimeout(() => { if (cfg.saida === "pc" && viaAtual === "ws") usarConexaoDireta(); }, 1500);
    };
  }

  function enviarPacote(pacote) {
    // se a rede engasgar, descarta pacotes em vez de acumular atraso
    if (wsVoz && wsVoz.readyState === 1 && wsVoz.bufferedAmount < 8000) wsVoz.send(pacote);
  }

  // ------------------------------------------------------------------ escolha da saída
  function infoSaida(txt, ruim = false) {
    const el = $("cel-saida-info");
    el.textContent = txt;
    el.classList.toggle("ruim", ruim);
  }

  async function mudarSaida(nova) {
    const anterior = cfg.saida;
    cfg.saida = nova;
    salvar();
    pintarSaida();
    if (anterior === "pc" && nova !== "pc") pararEnvioPC(true);
    if (!stream) return;
    if ((anterior === "nada") !== (nova === "nada") && cfg.eco) await ligarMic();  // muda o cancelamento de eco
    aplicarVolumes();
    if (nova === "pc" && anterior !== "pc") iniciarEnvioPC();
  }

  function pintarSaida() {
    document.querySelectorAll("#seg-saida button").forEach((b) => b.classList.toggle("sel", b.dataset.saida === cfg.saida));
    $("cel-vol-ret").classList.toggle("oculto", cfg.saida !== "fone");
    $("cel-envio-linha").classList.toggle("oculto", cfg.saida !== "pc");
    $("cel-eco").disabled = cfg.saida !== "nada";
    infoSaida({
      nada: "",
      fone: "Plugue um fone com fio no celular (Bluetooth atrasa).",
      pc: stream ? "Conectando…" : "A voz vai para o PC quando você ligar o microfone.",
    }[cfg.saida]);
  }

  // ------------------------------------------------------------------ controles
  const mostrarGanho = () => { $("cel-ganho-v").textContent = `(${Math.round(cfg.ganho * 100)}%)`; };
  $("cel-sens").value = cfg.sens;
  $("cel-ganho").value = cfg.ganho;
  $("cel-portao").checked = cfg.portao;
  $("cel-eco").checked = cfg.eco;
  $("cel-vol").value = cfg.vol;
  $("cel-envio").value = cfg.envio;
  mostrarGanho();
  $("cel-sens").oninput = (e) => { cfg.sens = +e.target.value; salvar(); };
  $("cel-ganho").oninput = (e) => { cfg.ganho = +e.target.value; salvar(); mostrarGanho(); aplicarVolumes(); };
  $("cel-portao").onchange = (e) => { cfg.portao = e.target.checked; salvar(); };
  $("cel-calibrar").onclick = calibrar;
  $("cel-eco").onchange = (e) => { cfg.eco = e.target.checked; salvar(); if (stream) ligarMic(); };
  $("cel-vol").oninput = (e) => { cfg.vol = +e.target.value; salvar(); aplicarVolumes(); };
  $("cel-envio").onchange = (e) => { cfg.envio = e.target.value; salvar(); if (cfg.saida === "pc") iniciarEnvioPC(); };
  document.querySelectorAll("#seg-saida button").forEach((b) => { b.onclick = () => mudarSaida(b.dataset.saida); });
  pintarSaida();

  // mantém a tela acesa
  async function manterTela() {
    try { if ("wakeLock" in navigator && document.visibilityState === "visible") await navigator.wakeLock.request("screen"); }
    catch { /* não suportado */ }
  }
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible") { manterTela(); if (ctx) ctx.resume(); }
  });

  $("btn-comecar").onclick = async () => {
    try {
      await ligarMic();
    } catch (e) {
      erro("Não consegui acessar o microfone: " + e.message + ". Verifique a permissão do navegador.");
      return;
    }
    $("btn-comecar").classList.add("oculto");
    $("cel-ativo").classList.remove("oculto");
    manterTela();
    clearInterval(timer);
    timer = setInterval(tick, 20);
    pintarSaida();
    if (cfg.saida === "pc") iniciarEnvioPC();
  };

  // ------------------------------------------------------------------ feedback do jogo
  let ultimoEstado = 0, ultimaAval = null;
  function mostrarEstado(d) {
    ultimoEstado = performance.now();
    const centro = $("cel-centro");
    centro.classList.toggle("acertando", !!d.ok);
    centro.classList.toggle("errando", !d.ok && !!d.alvo && d.cantando);
    $("cel-alvo").textContent = d.alvo ? `Cante: ${d.alvo}` : d.vez === false ? "Vez do outro cantor" : "…";
    $("cel-pontos").textContent = d.pontos != null ? `${Math.round(d.pontos).toLocaleString("pt-BR")} pts · x${d.mult || 1}` : "";
    if (d.aval && d.aval_id !== ultimaAval) {
      ultimaAval = d.aval_id;
      const el = $("cel-aval");
      el.textContent = d.aval;
      el.classList.remove("mostrar");
      void el.offsetWidth;
      el.classList.add("mostrar");
    }
  }
  setInterval(() => {
    if (performance.now() - ultimoEstado > 2500) {
      $("cel-alvo").textContent = "Aguardando o jogo começar…";
      $("cel-centro").classList.remove("acertando", "errando");
      $("cel-pontos").textContent = "";
    }
  }, 1000);

  conectar();
})();

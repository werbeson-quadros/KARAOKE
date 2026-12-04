// Ajustes de WebRTC para mandar a voz do celular ao PC com o menor atraso possível.
(function () {
  // Opus com pacotes de 10 ms (o padrão é 20 ms), mono, sem DTX (DTX "engole" o início das notas).
  function sdpBaixaLatencia(sdp) {
    const m = sdp.match(/a=rtpmap:(\d+) opus\/48000/i);
    if (!m) return sdp;
    const pt = m[1];
    const desejado = { minptime: "10", ptime: "10", stereo: "0", "sprop-stereo": "0", useinbandfec: "1", usedtx: "0", maxplaybackrate: "48000", maxaveragebitrate: "96000" };
    const linhas = sdp.split(/\r\n/);
    const iFmtp = linhas.findIndex((l) => l.startsWith(`a=fmtp:${pt} `));
    if (iFmtp >= 0) {
      const params = Object.fromEntries(linhas[iFmtp].slice(`a=fmtp:${pt} `.length).split(";").filter(Boolean).map((kv) => kv.split("=")));
      Object.assign(params, desejado);
      linhas[iFmtp] = `a=fmtp:${pt} ` + Object.entries(params).map(([k, v]) => `${k}=${v}`).join(";");
    } else {
      const iMap = linhas.findIndex((l) => l.startsWith(`a=rtpmap:${pt} `));
      linhas.splice(iMap + 1, 0, `a=fmtp:${pt} ` + Object.entries(desejado).map(([k, v]) => `${k}=${v}`).join(";"));
    }
    const semPtime = linhas.filter((l) => !/^a=(max)?ptime:/.test(l));
    const iAudio = semPtime.findIndex((l) => l.startsWith("m=audio"));
    if (iAudio >= 0) {
      let fim = semPtime.findIndex((l, i) => i > iAudio && l.startsWith("m="));
      if (fim < 0) fim = semPtime.length - (semPtime[semPtime.length - 1] === "" ? 1 : 0);
      semPtime.splice(fim, 0, "a=ptime:10", "a=maxptime:20");
    }
    return semPtime.join("\r\n");
  }

  // Sem servidor STUN: na rede local, os endereços diretos já bastam. Espera juntar todos.
  function esperarIce(pc, limiteMs = 2500) {
    return new Promise((ok) => {
      if (pc.iceGatheringState === "complete") return ok();
      const t = setTimeout(ok, limiteMs);
      pc.addEventListener("icegatheringstatechange", () => {
        if (pc.iceGatheringState === "complete") { clearTimeout(t); ok(); }
      });
    });
  }

  // Pede ao navegador para tocar assim que o áudio chega (buffer anti-oscilação mínimo).
  function receptorSemBuffer(receiver) {
    try { receiver.jitterBufferTarget = 0; } catch { /* */ }
    try { receiver.playoutDelayHint = 0; } catch { /* */ }
  }

  window.RTCKaraoke = { sdpBaixaLatencia, esperarIce, receptorSemBuffer };
})();

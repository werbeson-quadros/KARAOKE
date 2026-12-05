"""
Processamento de uma música para o karaokê.

1. Separa a voz principal do resto da música com o Demucs (htdemucs).
2. Detecta a afinação (f0) da voz isolada com pYIN (librosa).
3. Transforma a curva de afinação em NOTAS (início, duração, altura)
   e agrupa as notas em FRASES, como no modo vocal do Rock Band.
4. (Opcional) Transcreve a letra com faster-whisper, com tempo de cada palavra.

Saída em <pasta da música>/:
    song.json          -> notas, frases, letra, metadados
    instrumental.ogg   -> música sem a voz (o que toca durante o jogo)
    vocals.ogg         -> voz isolada (usada como "voz guia" opcional)
"""
from __future__ import annotations

import json
import os
from contextlib import contextmanager
from functools import lru_cache
from pathlib import Path
from typing import Callable

import numpy as np

Progress = Callable[[float, str], None]

# --------------------------------------------------------------------------
# Parâmetros da extração de melodia
# --------------------------------------------------------------------------
SR_PITCH = 16000          # taxa usada para a detecção de afinação
HOP = 160                 # 10 ms por quadro
FRAME = 2048
FMIN, FMAX = 50.0, 1400.0  # cobre vozes graves e agudas
GAP_MAX_QUADROS = 0        # só une lacunas validadas por recuperar_lacunas
SALTO_SEMITONS = 0.75      # mudança de altura que inicia nota nova
SALTO_QUADROS = 5          # ...se durar pelo menos 50 ms
NOTA_MIN_S = 0.03          # notas mais curtas que isso são descartadas
PAUSA_FRASE_S = 0.6        # pausa que separa duas frases
FRASE_MAX_S = 9.0          # frases maiores são quebradas na maior pausa


# --------------------------------------------------------------------------
# Separação da voz
# --------------------------------------------------------------------------
@contextmanager
def _progresso_demucs(cb: Callable[[float], None]):
    """Intercepta o tqdm interno do Demucs para reportar o progresso real."""
    try:
        import demucs.apply as da
    except Exception:  # pragma: no cover
        yield
        return
    original = getattr(da, "tqdm", None)

    class _Falso:
        @staticmethod
        def tqdm(iteravel, **_kw):
            itens = list(iteravel)
            total = max(1, len(itens))

            def gen():
                for i, item in enumerate(itens):
                    yield item
                    cb((i + 1) / total)
            return gen()

    da.tqdm = _Falso
    try:
        yield
    finally:
        if original is not None:
            da.tqdm = original


def separar_voz(caminho: Path, progresso: Progress):
    import librosa
    import torch
    from demucs.apply import apply_model
    from demucs.pretrained import get_model

    progresso(0.02, "Carregando o modelo de separação (Demucs)…")
    modelo = get_model("htdemucs")
    modelo.eval()
    sr = modelo.samplerate

    progresso(0.04, "Lendo o arquivo de áudio…")
    audio, _ = librosa.load(str(caminho), sr=sr, mono=False)
    if audio.ndim == 1:
        audio = np.stack([audio, audio])
    audio = audio[:2]

    wav = torch.from_numpy(np.ascontiguousarray(audio)).float()
    ref = wav.mean(0)
    media, desvio = ref.mean(), ref.std() + 1e-8
    x = (wav - media) / desvio

    dispositivo = "cuda" if torch.cuda.is_available() else "cpu"
    rotulo = "Separando a voz da música" + (" (GPU)" if dispositivo == "cuda" else " (CPU, pode demorar)")
    progresso(0.06, rotulo + "…")

    with _progresso_demucs(lambda f: progresso(0.06 + 0.62 * f, rotulo + f"… {int(f * 100)}%")):
        with torch.no_grad():
            saida = apply_model(modelo, x[None], device=dispositivo, shifts=1,
                                split=True, overlap=0.25, progress=True)[0]
    saida = saida * desvio + media

    i_voz = modelo.sources.index("vocals")
    voz = saida[i_voz].cpu().numpy()
    instrumental = (saida.sum(0) - saida[i_voz]).cpu().numpy()
    return voz, instrumental, sr


def salvar_audio(destino_base: Path, audio: np.ndarray, sr: int) -> str:
    """Salva em OGG Vorbis (leve, toca no navegador). Cai para WAV se falhar."""
    import soundfile as sf

    dados = np.clip(audio.T, -1.0, 1.0).astype(np.float32)
    ogg = destino_base.with_suffix(".ogg")
    try:
        # escrita em blocos: algumas versões do libsndfile travam com blocos grandes em OGG
        with sf.SoundFile(str(ogg), "w", samplerate=sr, channels=dados.shape[1],
                          format="OGG", subtype="VORBIS") as f:
            for i in range(0, len(dados), 32768):
                f.write(dados[i:i + 32768])
        return ogg.name
    except Exception:
        if ogg.exists():
            ogg.unlink()
        wav = destino_base.with_suffix(".wav")
        sf.write(str(wav), dados, sr, subtype="PCM_16")
        return wav.name


# --------------------------------------------------------------------------
# Melodia -> notas -> frases
# --------------------------------------------------------------------------
def detectar_afinacao(voz: np.ndarray, sr: int):
    import librosa

    mono = voz.mean(0) if voz.ndim == 2 else voz
    y = librosa.resample(mono.astype(np.float32), orig_sr=sr, target_sr=SR_PITCH)
    f0, vflag, vprob = librosa.pyin(y, fmin=FMIN, fmax=FMAX, sr=SR_PITCH,
                                    frame_length=FRAME, hop_length=HOP, fill_na=None)
    rms = librosa.feature.rms(y=y, frame_length=FRAME, hop_length=HOP)[0]
    n = min(len(f0), len(rms))
    f0, vflag, vprob, rms = f0[:n], vflag[:n], vprob[:n], rms[:n]

    # Porta de energia: ignora "vazamento" baixinho que sobra na faixa de voz
    db = 20 * np.log10(rms + 1e-9)
    limiar = max(float(np.percentile(db, 99)) - 48.0, -65.0)
    sonoro = (vflag | (vprob >= 0.08)) & (db > limiar) & np.isfinite(f0) & (f0 > 0)

    midi = np.full(n, np.nan)
    midi[sonoro] = 69 + 12 * np.log2(f0[sonoro] / 440.0)
    midi, sonoro = recuperar_lacunas(midi, sonoro, db > limiar)
    tempos = np.arange(n) * HOP / SR_PITCH
    return tempos, midi, sonoro


def recuperar_lacunas(midi, sonoro, energia):
    """Só preenche falhas até 120 ms, entre alturas próximas e com energia vocal."""
    midi, sonoro = midi.copy(), sonoro.copy()
    bons = np.flatnonzero(sonoro & np.isfinite(midi))
    for a, b in zip(bons, bons[1:]):
        if 1 < b - a <= 13 and abs(midi[b] - midi[a]) <= 2 and np.all(energia[a:b + 1]):
            midi[a:b + 1] = np.linspace(midi[a], midi[b], b - a + 1)
            sonoro[a:b + 1] = True
    return midi, sonoro


def _filtro_mediana(x: np.ndarray, k: int = 5) -> np.ndarray:
    if len(x) < k:
        return x.copy()
    pad = k // 2
    xp = np.pad(x, pad, mode="edge")
    janelas = np.lib.stride_tricks.sliding_window_view(xp, k)
    return np.median(janelas, axis=1)


def segmentar_notas(tempos: np.ndarray, midi: np.ndarray, sonoro: np.ndarray):
    """Converte a curva de afinação em notas discretas."""
    n = len(midi)
    dt = HOP / SR_PITCH

    # Afinação global do cantor (ex.: gravação 20 cents acima do padrão)
    validos = midi[sonoro]
    afin = 0.0
    if len(validos) > 20:
        desvio = validos - np.round(validos)
        afin = float(np.angle(np.mean(np.exp(2j * np.pi * desvio))) / (2 * np.pi))

    # 1) trechos sonoros contínuos (tolerando micro-silêncios)
    trechos = []
    ini, ultimo = None, -10
    for k in range(n):
        if sonoro[k]:
            if ini is None:
                ini = k
            elif k - ultimo > GAP_MAX_QUADROS + 1:
                trechos.append((ini, ultimo + 1))
                ini = k
            ultimo = k
    if ini is not None:
        trechos.append((ini, ultimo + 1))

    # 2) dentro de cada trecho, quebra quando a altura muda de forma sustentada
    brutas = []
    for a, b in trechos:
        seg = midi[a:b].copy()
        idx = np.arange(len(seg))
        ok = np.isfinite(seg)
        if ok.sum() < 2:
            continue
        seg = np.interp(idx, idx[ok], seg[ok])
        suave = _filtro_mediana(seg, 5)

        ini_nota = 0
        ref = float(np.median(suave[:min(6, len(suave))]))
        pendente = 0
        for j in range(1, len(suave)):
            if abs(suave[j] - ref) > SALTO_SEMITONS:
                pendente += 1
                if pendente >= SALTO_QUADROS:
                    corte = j - pendente + 1
                    brutas.append((a + ini_nota, a + corte, suave[ini_nota:corte]))
                    ini_nota = corte
                    ref = float(np.median(suave[corte:j + 1]))
                    pendente = 0
            else:
                pendente = 0
                ref = 0.92 * ref + 0.08 * suave[j]
        brutas.append((a + ini_nota, b, suave[ini_nota:]))

    # 3) conserva a altura medida em cada nota
    notas = []
    for a, b, valores in brutas:
        if len(valores) == 0:
            continue
        dur = (b - a) * dt
        alt = float(np.median(valores))
        alt_q = alt  # Preserva a altura medida, incluindo a afinação da gravação.
        notas.append({"t": a * dt, "d": dur, "p": alt_q})

    # Une apenas alturas iguais, sem absorver ornamentos pela vizinha.
    notas = _limpar_notas(notas)
    for nt in notas:
        nt["t"] = round(nt["t"], 3)
        nt["d"] = round(nt["d"], 3)
        nt["p"] = round(nt["p"], 3)
    return notas, afin


def _limpar_notas(notas):
    if not notas:
        return notas
    # funde notas consecutivas com a mesma altura e quase coladas
    fundidas = [dict(notas[0])]
    for nt in notas[1:]:
        ant = fundidas[-1]
        gap = nt["t"] - (ant["t"] + ant["d"])
        if abs(nt["p"] - ant["p"]) < 0.01 and -1e-6 <= gap < 0.015:
            ant["d"] = nt["t"] + nt["d"] - ant["t"]
        else:
            fundidas.append(dict(nt))
    # Preserva ornamentos curtos na altura correta.
    return [nt for nt in fundidas if nt["d"] >= NOTA_MIN_S]


def agrupar_frases(notas):
    if not notas:
        return []
    grupos = [[0]]
    for i in range(1, len(notas)):
        fim_ant = notas[i - 1]["t"] + notas[i - 1]["d"]
        if notas[i]["t"] - fim_ant > PAUSA_FRASE_S:
            grupos.append([i])
        else:
            grupos[-1].append(i)

    # quebra frases longas demais na maior pausa interna
    def quebrar(g):
        ini = notas[g[0]]["t"]
        fim = notas[g[-1]]["t"] + notas[g[-1]]["d"]
        if fim - ini <= FRASE_MAX_S or len(g) < 4:
            return [g]
        melhor, pos = -1.0, None
        for k in range(1, len(g)):
            gap = notas[g[k]]["t"] - (notas[g[k - 1]]["t"] + notas[g[k - 1]]["d"])
            t_rel = notas[g[k]]["t"] - ini
            if 0.25 * (fim - ini) < t_rel < 0.75 * (fim - ini) and gap > melhor:
                melhor, pos = gap, k
        if pos is None:
            pos = len(g) // 2
        return quebrar(g[:pos]) + quebrar(g[pos:])

    frases = []
    for g in grupos:
        for parte in quebrar(g):
            frases.append({
                "t0": notas[parte[0]]["t"],
                "t1": round(notas[parte[-1]]["t"] + notas[parte[-1]]["d"], 3),
                "notas": parte,
            })
    return frases


# --------------------------------------------------------------------------
# Letra (opcional)
# --------------------------------------------------------------------------
@lru_cache(maxsize=1)
def _modelo_whisper():
    from faster_whisper import WhisperModel
    try:
        import torch
        cuda = torch.cuda.is_available()
    except Exception:
        cuda = False

    nome_modelo = os.environ.get("KARAOKE_WHISPER", "medium")
    cache = Path(__file__).resolve().parent.parent / "modelos" / "whisper"
    return WhisperModel(nome_modelo, device="cuda" if cuda else "cpu",
                        compute_type="float16" if cuda else "int8", download_root=str(cache))


def transcrever_letra(voz: np.ndarray, sr: int, progresso: Progress, idioma: str | None):
    if os.environ.get("KARAOKE_LETRAS", "1") == "0":
        return [], "desativado"
    import librosa
    try:
        modelo = _modelo_whisper()
    except ImportError:
        return [], "faster-whisper não instalado"
    progresso(0.86, "Transcrevendo a letra cantada (Whisper).")
    mono = voz.mean(0) if voz.ndim == 2 else voz
    y = librosa.resample(mono.astype(np.float32), orig_sr=sr, target_sr=16000)
    segmentos, info = modelo.transcribe(
        y, language=idioma or None, word_timestamps=True,
        vad_filter=False, beam_size=5, temperature=0,
        condition_on_previous_text=False, hallucination_silence_threshold=2.0)
    palavras = []
    for s in segmentos:
        for w in (s.words or []):
            txt = w.word.strip()
            if txt:
                palavras.append({"t0": round(float(w.start), 3), "t1": round(float(w.end), 3), "w": txt})
    return palavras, getattr(info, "language", "")


def sincronizar_letra(voz, sr, palavras, info, progresso, idioma=None):
    from letra import alinhar, idioma_da_fonte, limpar
    palavras = limpar(palavras, voz.shape[-1] / sr)
    if not palavras:
        return [], {"metodo": "sem_letra", "aproximados": 0}
    try:
        progresso(0.89, "Carregando modelo para sincronizar a letra com a voz.")
        return alinhar(voz, sr, palavras, _modelo_whisper(), idioma_da_fonte(info, idioma), progresso)
    except Exception as e:
        return palavras, {"metodo": "aproximado", "aproximados": len(palavras),
                          "motivo": f"{type(e).__name__}: {e}", "versao": 1}


# --------------------------------------------------------------------------
# Pipeline completo
# --------------------------------------------------------------------------
def obter_letra(voz, sr, titulo, artista, progresso, idioma=None, externa=None, info=''):
    """Legendas manuais, APIs e por último transcrição da voz isolada.

    Texto automático do YouTube pode servir como guia para a API, mas não é
    usado como letra final quando não existe uma referência compatível.
    """
    from letras_api import corrigir, normalizar
    from letra import idioma_da_fonte
    letra = externa
    if not letra:
        letra, info = transcrever_letra(voz, sr, progresso, idioma)
    progresso(0.87, 'Buscando texto de referência no LRCLIB e lyrics.ovh.')
    letra, referencia = corrigir(titulo, artista, voz.shape[-1] / sr, letra, info)
    if not referencia and 'automatica' in normalizar(info):
        progresso(0.88, 'Legenda automática sem referência; transcrevendo a voz isolada.')
        letra, info = transcrever_letra(voz, sr, progresso, idioma)
        letra, referencia = corrigir(titulo, artista, voz.shape[-1] / sr, letra, info)
    if referencia:
        lingua = idioma_da_fonte(info, idioma)
        info = referencia['fonte'] + (' · ' + lingua if lingua else '')
    elif info and idioma_da_fonte(info) == info:
        info = 'Whisper · ' + info
    return letra, info, referencia


def gerar_letra(destino: Path, progresso: Progress, idioma: str | None = None):
    """Transcreve (ou refaz) só a letra de uma música já processada, usando a voz salva."""
    import librosa

    arq = destino / "song.json"
    dados = json.loads(arq.read_text(encoding="utf-8"))
    progresso(0.05, "Carregando a voz isolada…")
    voz, sr = librosa.load(str(destino / dados["audio"]["voz"]), sr=None, mono=True)
    original = dados.get("letra_original")
    anterior = os.environ.pop("KARAOKE_LETRAS", None)
    try:
        letra, info, referencia = obter_letra(
            voz, sr, dados.get('titulo', ''), dados.get('artista', ''), progresso, idioma,
            original, dados.get('letra_original_info', dados.get('letra_info', '')))
    finally:
        if anterior is not None:
            os.environ["KARAOKE_LETRAS"] = anterior
    if not letra:
        raise RuntimeError(f"Não foi possível gerar a letra ({info}).")
    letra, sincronizacao = sincronizar_letra(voz, sr, letra, info, progresso, idioma)
    if referencia:
        sincronizacao["referencia"] = referencia
    dados["letra"], dados["letra_info"] = letra, info
    dados["letra_sincronizacao"] = sincronizacao
    temporario = arq.with_suffix(".tmp")
    temporario.write_text(json.dumps(dados, ensure_ascii=False), encoding="utf-8")
    temporario.replace(arq)
    progresso(1.0, "Letra pronta!")


def processar(origem: Path, destino: Path, titulo: str, progresso: Progress,
              idioma: str | None = None, artista: str = "", *,
              letra_externa: list[dict] | None = None, info_externa: str = "",
              fonte: dict | None = None):
    import time
    from musica import normalizar

    destino.mkdir(parents=True, exist_ok=True)

    voz, instrumental, sr = separar_voz(origem, progresso)
    duracao = voz.shape[-1] / sr

    progresso(0.70, "Salvando as faixas separadas…")
    arq_inst = salvar_audio(destino / "instrumental", instrumental, sr)
    arq_voz = salvar_audio(destino / "vocals", voz, sr)

    progresso(0.74, "Detectando a melodia da voz principal…")
    tempos, midi, sonoro = detectar_afinacao(voz, sr)
    notas, afin = segmentar_notas(tempos, midi, sonoro)
    frases = agrupar_frases(notas)

    letra = [dict(p, t1=min(p["t1"], round(duracao, 3))) for p in (letra_externa or [])
             if 0 <= p["t0"] < duracao and p["t1"] > p["t0"]]
    letra, info_letra, referencia = obter_letra(
        voz, sr, titulo, artista, progresso, idioma, letra, info_externa)
    letra, sincronizacao = sincronizar_letra(voz, sr, letra, info_letra, progresso, idioma)
    if referencia:
        sincronizacao["referencia"] = referencia

    progresso(0.97, "Finalizando…")
    musica = {
        "versao": 3,
        "melodia_versao": 3,
        "titulo": titulo,
        "artista": artista,
        "criado": time.time(),
        "duracao": round(duracao, 3),
        "afinacao_cents": round(afin * 100, 1),
        "audio": {"instrumental": arq_inst, "voz": arq_voz},
        "notas": notas,
        "frases": frases,
        "letra": letra,
        "letra_info": info_letra,
        "letra_sincronizacao": sincronizacao,
    }
    if letra_externa:
        musica["letra_original"] = letra_externa
        musica["letra_original_info"] = info_externa
    if fonte:
        musica["fonte"] = fonte
    normalizar(musica)  # corrige oitavas, faixa da pista e divide as vozes do dueto
    (destino / "song.json").write_text(json.dumps(musica, ensure_ascii=False), encoding="utf-8")
    progresso(1.0, "Pronto!")
    return musica


def refazer_notas(destino: Path, progresso: Progress):
    """Reextrai da voz salva sem refazer a separação ou modificar a letra."""
    import librosa
    from musica import normalizar
    arq = destino / "song.json"
    dados = json.loads(arq.read_text(encoding="utf-8"))
    voz, sr = librosa.load(str(destino / dados["audio"]["voz"]), sr=None, mono=True)
    progresso(0.15, "Reextraindo a melodia original.")
    tempos, midi, sonoro = detectar_afinacao(voz, sr)
    notas, afin = segmentar_notas(tempos, midi, sonoro)
    if not notas:
        raise RuntimeError("Não foi detectada melodia; a trilha anterior foi preservada.")
    dados["notas"], dados["frases"] = notas, agrupar_frases(notas)
    dados["afinacao_cents"] = round(afin * 100, 1)
    dados["melodia_versao"] = 3
    for campo in ("normalizacao", "vozes", "vozes_auto", "vozes_metodo"):
        dados.pop(campo, None)
    normalizar(dados)
    temporario = arq.with_suffix(".tmp")
    temporario.write_text(json.dumps(dados, ensure_ascii=False), encoding="utf-8")
    temporario.replace(arq)
    progresso(1.0, "Trilha de notas refeita.")

"""Busca e aquisição de áudio/legendas, sem executar trabalho pesado no HTTP."""
from __future__ import annotations

import html
import json
import math
import re
import shutil
import threading
import time
from pathlib import Path

MAX_DURACAO = 20 * 60
_CACHE: dict[str, tuple[float, list]] = {}
_BUSCA = threading.Lock()


def validar_id(video_id: str) -> str:
    if not re.fullmatch(r"[A-Za-z0-9_-]{11}", video_id):
        raise ValueError("Escolha uma música nos resultados da busca.")
    return video_id


def _opcoes():
    return {"quiet": True, "no_warnings": True, "noprogress": True,
            "noplaylist": True, "cachedir": False,
            "socket_timeout": 20, "retries": 2, "extractor_retries": 1,
            "js_runtimes": {"node": {}, "deno": {}}}


def _ydl():
    try:
        from yt_dlp import YoutubeDL
    except ImportError as e:
        raise RuntimeError("Instale as dependências: python -m pip install -r requirements.txt") from e
    return YoutubeDL


def buscar(termo: str) -> list[dict]:
    termo = " ".join(termo.split())[:120]
    if len(termo) < 2:
        return []
    # Serializa buscas para não disparar extratores em paralelo a cada tecla/celular.
    with _BUSCA:
        agora = time.monotonic()
        chave = termo.casefold()
        if chave in _CACHE and agora - _CACHE[chave][0] < 90:
            return _CACHE[chave][1]
        with _ydl()({**_opcoes(), "extract_flat": "in_playlist", "skip_download": True}) as ydl:
            info = ydl.extract_info(f"ytsearch8:{termo}", download=False)
        itens = []
        for item in (info or {}).get("entries", []):
            if not item or not re.fullmatch(r"[A-Za-z0-9_-]{11}", item.get("id", "")):
                continue
            duracao = item.get("duration")
            if item.get("live_status") in ("is_live", "is_upcoming", "post_live"):
                continue
            if duracao and duracao > MAX_DURACAO:
                continue
            itens.append({"id": item["id"], "titulo": item.get("title") or "Sem título",
                          "artista": item.get("channel") or item.get("uploader") or "",
                          "duracao": duracao,
                          "capa": f"https://i.ytimg.com/vi/{item['id']}/mqdefault.jpg"})
        _CACHE[chave] = (agora, itens)
        for antiga in list(_CACHE)[:-64]:
            _CACHE.pop(antiga, None)
        return itens


def palavras_json3(dados: dict) -> list[dict]:
    """Mantém tempos por palavra quando disponíveis; distribui cues de legenda manual.

    Legendas de janela deslizante repetem texto: só conserva o primeiro registro
    de cada palavra no mesmo instante. Tempos de cues não são alinhamento fonético.
    """
    palavras, vistos = [], set()
    eventos = dados.get("events", [])
    for evento in eventos:
        inicio = float(evento.get("tStartMs", 0)) / 1000
        fim = inicio + float(evento.get("dDurationMs", 0)) / 1000
        segs = evento.get("segs", [])
        for i, seg in enumerate(segs):
            texto = html.unescape(re.sub(r"<[^>]*>", "", seg.get("utf8", "")))
            texto = re.sub(r"\[[^\]]*\]", "", texto).replace("♪", "").replace("♫", "").strip()
            if not texto:
                continue
            t0 = inicio + float(seg.get("tOffsetMs", 0)) / 1000
            t1 = fim
            for seguinte in segs[i + 1:]:
                if seguinte.get("utf8", "").strip():
                    t1 = inicio + float(seguinte.get("tOffsetMs", 0)) / 1000
                    break
            if not all(math.isfinite(t) for t in (t0, t1)) or t0 < 0 or t1 <= t0:
                continue
            tokens = texto.split()
            passo = (t1 - t0) / len(tokens)
            for k, token in enumerate(tokens):
                a, b = round(t0 + k * passo, 3), round(t0 + (k + 1) * passo, 3)
                chave = (a, token.casefold())
                if b > a and chave not in vistos:
                    vistos.add(chave)
                    palavras.append({"t0": a, "t1": b, "w": token})
    palavras.sort(key=lambda p: p["t0"])
    # Cues de uma mesma janela podem se sobrepor; o jogo espera ordem temporal.
    for atual, seguinte in zip(palavras, palavras[1:]):
        atual["t1"] = min(atual["t1"], seguinte["t0"])
    return [p for p in palavras if p["t1"] > p["t0"]]


def _legenda(ydl, info: dict, idioma: str | None):
    originais_auto = [l for l in (info.get("automatic_captions") or {}) if l.endswith("-orig")]
    lingua = idioma or info.get("language") or (originais_auto[0][:-5] if originais_auto else "")
    for campo, origem in (("subtitles", "manual"), ("automatic_captions", "automática")):
        faixas = info.get(campo) or {}
        linguas = [l for l in faixas if l != "live_chat" and not l.endswith("-orig")]
        # '-orig' identifica a legenda automática no idioma original, sem tradução.
        originais = [l for l in faixas if l.endswith("-orig")]
        linguas.sort(key=lambda l: (l != lingua, l.split("-")[0] != lingua.split("-")[0], l))
        if campo == "subtitles" and lingua:
            # Uma tradução não corresponde às palavras que o cantor está cantando.
            linguas = [l for l in linguas if l.split("-")[0] == lingua.split("-")[0]]
        if campo == "automatic_captions":
            linguas = originais or [l for l in linguas if lingua and l.split("-")[0] == lingua.split("-")[0]]
        for lingua_legenda in linguas[:3]:
            formatos = faixas[lingua_legenda]
            for faixa in formatos:
                if faixa.get("ext") != "json3" or not faixa.get("url"):
                    continue
                try:
                    with ydl.urlopen(faixa["url"]) as resposta:
                        letra = palavras_json3(json.loads(resposta.read(8 * 1024 * 1024)))
                    if letra:
                        return letra, f"YouTube · {origem} · {lingua_legenda}"
                except Exception:
                    # Uma legenda indisponível nunca deve impedir baixar o áudio.
                    continue
    return [], ""


def baixar(video_id: str, destino: Path, progresso, idioma: str | None = None):
    validar_id(video_id)
    destino.mkdir(parents=True, exist_ok=True)
    ffmpeg = shutil.which("ffmpeg")
    if not ffmpeg:
        import imageio_ffmpeg
        ffmpeg = imageio_ffmpeg.get_ffmpeg_exe()

    def andamento(d):
        if d.get("status") == "downloading":
            total = d.get("total_bytes") or d.get("total_bytes_estimate") or 0
            f = min(d.get("downloaded_bytes", 0) / total, 1) if total else 0
            progresso(0.02 + 0.11 * f, "Baixando o áudio do YouTube.")

    opcoes = {**_opcoes(), "format": "bestaudio", "ffmpeg_location": ffmpeg,
              "outtmpl": str(destino / "audio.%(ext)s"), "progress_hooks": [andamento],
              "postprocessors": [{"key": "FFmpegExtractAudio", "preferredcodec": "wav"}]}
    progresso(0.01, "Obtendo a música e verificando legendas.")
    with _ydl()(opcoes) as ydl:
        url = f"https://www.youtube.com/watch?v={video_id}"
        info = ydl.extract_info(url, download=False)
        if not info or info.get("is_live") or info.get("live_status") in ("is_upcoming", "post_live"):
            raise ValueError("Escolha uma gravação, sem transmissão ao vivo.")
        duracao = info.get("duration")
        if not duracao or duracao > MAX_DURACAO:
            raise ValueError("Escolha uma música de até 20 minutos.")
        ydl.process_info(info)
        audio = destino / "audio.wav"
        if not audio.exists():
            raise RuntimeError("Não foi possível converter o áudio baixado.")
        progresso(0.14, "Lendo a legenda do YouTube.")
        letra, info_letra = _legenda(ydl, info, idioma)
    titulo = info.get("track") or info.get("title") or video_id
    artista = info.get("artist") or info.get("uploader") or ""
    return audio, titulo, artista, letra, info_letra

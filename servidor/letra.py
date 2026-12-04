"""Validação temporal e alinhamento de texto conhecido à voz com Whisper/CT2."""
from __future__ import annotations

import math
import re

import numpy as np


def limpar(palavras, duracao):
    resultado = []
    for p in palavras or []:
        try:
            a, b = float(p["t0"]), float(p["t1"])
            texto = str(p["w"]).strip()
        except (KeyError, TypeError, ValueError):
            continue
        if texto and math.isfinite(a) and math.isfinite(b) and 0 <= a < min(b, duracao):
            resultado.append({"t0": round(a, 3), "t1": round(min(b, duracao), 3), "w": texto})
    resultado.sort(key=lambda p: p["t0"])
    for p, seguinte in zip(resultado, resultado[1:]):
        p["t1"] = min(p["t1"], seguinte["t0"])
    return [p for p in resultado if p["t1"] > p["t0"]]


def blocos(palavras):
    """Janelas curtas, com espaço para o contexto de áudio em cada lado."""
    grupos, grupo = [], []
    for p in palavras:
        if grupo and (p["t0"] - grupo[-1]["t1"] > 0.8 or
                      p["t1"] - grupo[0]["t0"] > 18 or
                      len(" ".join(w["w"] for w in grupo)) + len(p["w"]) > 220):
            grupos.append(grupo)
            grupo = []
        grupo.append(p)
    if grupo:
        grupos.append(grupo)
    return grupos


def idioma_da_fonte(info, idioma=None):
    if idioma:
        return idioma.split("-")[0]
    # Fonte do YouTube: "YouTube · manual · pt-BR"; Whisper: "pt".
    candidato = (info or "").split("·")[-1].strip().removesuffix("-orig")
    return candidato.split("-")[0] if re.fullmatch(r"[a-z]{2,3}(?:-[A-Za-z]+)*", candidato) else None


def alinhar(voz, sr, palavras, modelo, idioma, progresso):
    """Usa atenção cruzada/DTW do Whisper sobre o texto, sem retranscrever a legenda.

    Não distribui palavras igualmente. Cada janela é validada antes de substituir
    os tempos anteriores; falhas são devolvidas como aproximações explícitas.
    """
    import librosa
    from faster_whisper.audio import pad_or_trim
    from faster_whisper.tokenizer import Tokenizer
    from faster_whisper.transcribe import merge_punctuations

    duracao = voz.shape[-1] / sr
    palavras = limpar(palavras, duracao)
    if not palavras:
        return [], {"metodo": "sem_letra", "aproximados": 0}
    mono = voz.mean(0) if voz.ndim == 2 else voz
    audio = librosa.resample(mono.astype(np.float32), orig_sr=sr, target_sr=16000)
    if not idioma:
        # A detecção recebe canto, em vez do silêncio da introdução.
        primeiro = palavras[0]["t0"]
        trecho = audio[int(max(0, primeiro - 0.5) * 16000):int((primeiro + 20) * 16000)]
        features = pad_or_trim(modelo.feature_extractor(trecho))
        idioma = modelo.model.detect_language(modelo.encode(features))[0][0][0].strip("<|>")
    tokenizer = Tokenizer(modelo.hf_tokenizer, modelo.model.is_multilingual, task="transcribe", language=idioma)
    grupos = blocos(palavras)
    saida, aproximados = [], 0
    for i, grupo in enumerate(grupos):
        progresso(0.90 + 0.065 * i / len(grupos), f"Sincronizando palavras com a voz ({i + 1}/{len(grupos)}).")
        inicio = max(0, grupo[0]["t0"] - 1.0)
        fim = min(duracao, grupo[-1]["t1"] + 1.0, inicio + 29)
        trecho = audio[int(inicio * 16000):int(fim * 16000)]
        texto = " ".join(p["w"] for p in grupo)
        tokens = tokenizer.encode(" " + texto)
        try:
            if len(tokens) > 400 or grupo[-1]["t1"] > fim:
                raise ValueError("Janela de texto muito longa")
            features = pad_or_trim(modelo.feature_extractor(trecho))
            alinhamento = modelo.find_alignment(tokenizer, [tokens], modelo.encode(features),
                                                 min(3000, max(1, int(len(trecho) / 160))))[0]
            merge_punctuations(alinhamento, "\"'“¿([{-", "\"'.。,，!！?？:：”)]}、")
            novos = []
            for p in alinhamento:
                palavra = p["word"].strip()
                a, b = float(p["start"]) + inicio, float(p["end"]) + inicio
                if not palavra:
                    continue
                if not math.isfinite(a + b) or b <= a or a < inicio or b > fim + 0.05:
                    raise ValueError("Alinhamento sem duração válida")
                if float(p.get("probability", 0)) < 0.02:
                    raise ValueError("Alinhamento sem confiança suficiente")
                novos.append({"t0": round(a, 3), "t1": round(min(b, duracao), 3), "w": palavra})
            # O tokenizer pode dividir japonês ou pontuação; o texto deve ser preservado.
            normalizar = lambda s: re.sub(r"\s+", "", s)
            if not novos or normalizar("".join(p["w"] for p in novos)) != normalizar(texto):
                raise ValueError("Alinhamento incompleto")
            if saida and novos[0]["t0"] < saida[-1]["t1"]:
                raise ValueError("Janelas sobrepostas")
            saida.extend(novos)
        except (ValueError, RuntimeError, IndexError):
            # Não perde palavras e não apresenta uma aproximação como alinhamento preciso.
            aproximados += len(grupo)
            saida.extend(grupo)
    return limpar(saida, duracao), {"metodo": "whisper_align", "idioma": idioma,
                                   "aproximados": aproximados, "versao": 1}

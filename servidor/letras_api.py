"""Letras de referência LRCLIB e lyrics.ovh, sem enviar áudio às APIs."""
from __future__ import annotations

import json
import re
import unicodedata
from difflib import SequenceMatcher
from urllib.parse import urlencode, quote
from urllib.request import Request, urlopen


def normalizar(texto):
    return ''.join(c for c in unicodedata.normalize('NFKD', texto).casefold()
                   if c.isalnum() and not unicodedata.combining(c))


def metadados(titulo, artista):
    artista = re.sub(r'\s*-\s*Topic$', '', artista, flags=re.I).strip()
    titulo = re.sub(r'[\[(](?:official|oficial|lyrics?|audio|video|vídeo|hd|4k|remaster)[^\])]*[\])]',
                    '', titulo, flags=re.I).strip()
    partes = titulo.split(' - ', 1)
    if len(partes) == 2 and (not artista or normalizar(partes[0]) == normalizar(artista)):
        artista, titulo = partes
    return titulo.strip(), artista.strip()


def buscar(titulo, artista, duracao):
    titulo, artista = metadados(titulo, artista)
    if not titulo or not artista:
        return None
    query = urlencode({'track_name': titulo, 'artist_name': artista})
    req = Request('https://lrclib.net/api/search?' + query, headers={
        'User-Agent': 'KaraokeStage/1.1 (https://github.com/werbeson-quadros/KARAOKE)',
        'Accept': 'application/json'})
    try:
        with urlopen(req, timeout=8) as resposta:
            registros = json.loads(resposta.read(2 * 1024 * 1024))
        if not isinstance(registros, list):
            return None
        candidatos = []
        for r in registros:
            if not isinstance(r, dict) or r.get('instrumental'):
                continue
            if normalizar(r.get('trackName', '')) != normalizar(titulo):
                continue
            if normalizar(r.get('artistName', '')) != normalizar(artista):
                continue
            diferenca = abs(float(r.get('duration') or 0) - duracao)
            if diferenca <= 2 and (r.get('plainLyrics') or r.get('syncedLyrics')):
                candidatos.append((diferenca, not bool(r.get('syncedLyrics')), r))
        return min(candidatos, key=lambda c: c[:2])[2] if candidatos else None
    except (OSError, ValueError, TypeError):
        return None


def palavras_lrc(texto, duracao):
    linhas = []
    for linha in (texto or '').splitlines():
        conteudo = re.sub(r'\[[^\]]*\]', '', linha).strip()
        for minuto, segundo in re.findall(r'\[(\d+):(\d+(?:\.\d+)?)\]', linha):
            t = int(minuto) * 60 + float(segundo)
            if 0 <= t < duracao:
                linhas.append((t, conteudo))
    linhas.sort(key=lambda l: l[0])
    palavras = []
    for i, (t, texto) in enumerate(linhas):
        tokens = texto.split()
        fim = min(linhas[i + 1][0] if i + 1 < len(linhas) else t + 8, t + 18, duracao)
        if not tokens or fim <= t:
            continue
        for k, w in enumerate(tokens):
            palavras.append({'t0': t + (fim - t) * k / len(tokens),
                             't1': t + (fim - t) * (k + 1) / len(tokens), 'w': w})
    return palavras


def ancorar(texto, guia, duracao):
    """Usa palavras coincidentes em ordem, preservando refrões repetidos."""
    import numpy as np
    tokens = ' '.join(l for l in texto.splitlines()
                      if not re.fullmatch(r'\s*\[[^\]]+\]\s*', l)).split()
    guia = [p for p in guia if p['t1'] > p['t0']]
    if not tokens or not guia:
        return []
    a, b = [normalizar(t) for t in tokens], [normalizar(p['w']) for p in guia]
    pares = [(bl.a + k, bl.b + k)
             for bl in SequenceMatcher(None, a, b, autojunk=False).get_matching_blocks()
             for k in range(bl.size) if a[bl.a + k]]
    if len(pares) < 3 or len(pares) / len(tokens) < 0.25:
        return []
    if pares[0][0] > 12 or len(tokens) - 1 - pares[-1][0] > 12:
        return []
    for (i, j), (ii, jj) in zip(pares, pares[1:]):
        if ii - i > 30 or (ii - i > 1 and guia[jj]['t0'] - guia[j]['t1'] > 18):
            return []
    xs, ys = [i for i, _ in pares], [float(guia[j]['t0']) for _, j in pares]
    tempos = np.interp(np.arange(len(tokens)), xs, ys)
    for i in range(xs[0]):
        tempos[i] = max(0, ys[0] - 0.3 * (xs[0] - i))
    for i in range(xs[-1] + 1, len(tokens)):
        tempos[i] = ys[-1] + 0.3 * (i - xs[-1])
    if tempos[-1] >= duracao or any(np.diff(tempos) <= 0):
        return []
    finais = {i: float(guia[j]['t1']) for i, j in pares}
    return [{'t0': float(t), 't1': min(float(tempos[i + 1]) if i + 1 < len(tokens) else duracao,
                                    finais.get(i, float(t) + 0.4)), 'w': tokens[i]}
            for i, t in enumerate(tempos)]


def buscar_ovh(titulo, artista):
    titulo, artista = metadados(titulo, artista)
    if not titulo or not artista:
        return None
    url = 'https://api.lyrics.ovh/v1/' + quote(artista, safe='') + '/' + quote(titulo, safe='')
    req = Request(url, headers={'User-Agent': 'KaraokeStage/1.2', 'Accept': 'application/json'})
    try:
        with urlopen(req, timeout=8) as resposta:
            dados = json.loads(resposta.read(2 * 1024 * 1024))
        texto = dados.get('lyrics') if isinstance(dados, dict) else None
        if isinstance(texto, str) and texto.strip():
            return {'plainLyrics': texto.strip(), 'url': url}
    except (OSError, ValueError, TypeError):
        pass
    return None


def corrigir(titulo, artista, duracao, palavras, info):
    if 'manual' in (info or '').casefold():
        return palavras, None
    registro = buscar(titulo, artista, duracao)
    if registro:
        texto = registro.get('plainLyrics') or ''
        novas = ancorar(texto, palavras, duracao) if texto else []
        metodo = 'ancoras_transcricao'
        if not novas:
            novas = palavras_lrc(registro.get('syncedLyrics'), duracao)
            metodo = 'lrc_linhas'
        if novas:
            return novas, {'fonte': 'LRCLIB', 'id': registro.get('id'), 'guia': metodo,
                           'url': 'https://lrclib.net/api/get/' + str(registro.get('id')),
                           'texto_verificado': False}
    registro = buscar_ovh(titulo, artista)
    if registro:
        # O lyrics.ovh não fornece duração nem versão. Exige correspondência
        # temporal/textual à gravação antes de substituir o texto reconhecido.
        novas = ancorar(registro['plainLyrics'], palavras, duracao)
        if novas:
            return novas, {'fonte': 'lyrics.ovh', 'guia': 'ancoras_transcricao',
                           'url': registro['url'], 'texto_verificado': False}
    return palavras, None

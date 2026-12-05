"""
Pós-processamento leve de uma música (só numpy): roda tanto no processamento
quanto ao abrir músicas antigas da biblioteca, sem precisar refazer a separação.

- preserva o registro original detectado na gravação
- recalcula a faixa de notas exibida na pista
- divide as frases entre a voz 1 e a voz 2 (modo dueto)
"""
from __future__ import annotations

import numpy as np

VERSAO_NORMALIZACAO = 3


def _mediana_ponderada(valores, pesos) -> float:
    v = np.asarray(valores, float)
    w = np.asarray(pesos, float)
    o = np.argsort(v)
    c = np.cumsum(w[o])
    return float(v[o][min(len(v) - 1, np.searchsorted(c, c[-1] / 2))])


def corrigir_oitavas(notas: list[dict], limite: float = 8.5) -> int:
    """Notas muito longe do centro da voz quase sempre são o detector errando a oitava.
    Puxa essas notas 12 semitons para perto do centro. Devolve quantas mudaram."""
    if len(notas) < 8:
        return 0
    centro = _mediana_ponderada([n["p"] for n in notas], [n["d"] for n in notas])
    mudou = 0
    for n in notas:
        p = n["p"]
        while abs(p - centro) > limite:
            novo = p - 12 if p > centro else p + 12
            if abs(novo - centro) >= abs(p - centro):
                break
            p = novo
        if p != n["p"]:
            n["p"] = round(p, 3)
            mudou += 1
    return mudou


def faixa(notas: list[dict]) -> dict:
    if not notas:
        return {"min": 55.0, "max": 67.0}
    ps = [n["p"] for n in notas]
    return {"min": round(min(ps), 2), "max": round(max(ps), 2)}


def atribuir_vozes(notas: list[dict], frases: list[dict]):
    """Divide as frases entre dois cantores.

    1) Se as frases formam dois grupos de altura bem separados (ex.: dueto homem/mulher),
       cada grupo vira uma voz.
    2) Senão, alterna a voz a cada seção (seções separadas por pausas longas).
    A voz 1 é sempre quem canta primeiro. Pode ser editado na biblioteca.
    """
    if not frases:
        return [], "vazio"
    medianas = np.array([
        _mediana_ponderada([notas[i]["p"] for i in f["notas"]], [notas[i]["d"] for i in f["notas"]])
        for f in frases
    ])

    if len(frases) >= 6:
        # procura um "buraco" de altura entre dois grupos de frases de tamanho razoável.
        # Um cantor só varia a melodia de forma contínua; um dueto homem/mulher deixa um vão.
        ordem = np.sort(medianas)
        n = len(ordem)
        melhor_gap, corte = 0.0, None
        for k in range(int(np.ceil(n * 0.2)), int(n * 0.8) + 1):
            if 0 < k < n:
                gap = ordem[k] - ordem[k - 1]
                if gap > melhor_gap:
                    melhor_gap, corte = gap, (ordem[k] + ordem[k - 1]) / 2
        if corte is not None and melhor_gap >= 3.0:
            alto = medianas > corte
            primeiro = bool(alto[0])
            return [1 if bool(a) == primeiro else 2 for a in alto], "registro"

    vozes, voz = [], 1
    for k, f in enumerate(frases):
        if k > 0 and f["t0"] - frases[k - 1]["t1"] > 2.5:
            voz = 2 if voz == 1 else 1
        vozes.append(voz)
    if len(set(vozes)) > 1:
        return vozes, "secoes"
    return [1 if (k // 2) % 2 == 0 else 2 for k in range(len(frases))], "alternado"


def normalizar(dados: dict) -> bool:
    """Atualiza um song.json (de qualquer versão) in-place. Devolve True se mudou algo."""
    mudou = False
    if dados.get("normalizacao", 0) < VERSAO_NORMALIZACAO:
        # Preserva o registro original: saltos amplos podem ser parte da melodia.
        dados["faixa"] = faixa(dados.get("notas", []))
        dados["normalizacao"] = VERSAO_NORMALIZACAO
        mudou = True
    frases = dados.get("frases", [])
    vozes = dados.get("vozes")
    if not isinstance(vozes, list) or len(vozes) != len(frases):
        dados["vozes"], dados["vozes_metodo"] = atribuir_vozes(dados.get("notas", []), frases)
        dados["vozes_auto"] = list(dados["vozes"])
        mudou = True
    if "artista" not in dados:
        dados["artista"] = ""
        mudou = True
    return mudou

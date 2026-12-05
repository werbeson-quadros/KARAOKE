import io
import json
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

import numpy as np
sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'servidor'))
import letras_api
import musica
import processamento as p


class ReferenciaTest(unittest.TestCase):
    def test_manual_nao_consulta_api(self):
        palavras = [{'t0': 0, 't1': 1, 'w': 'Texto'}]
        with patch.object(letras_api, 'buscar') as buscar:
            self.assertEqual(letras_api.corrigir('Titulo', 'Artista', 180, palavras,
                                                'YouTube · manual · pt'), (palavras, None))
            buscar.assert_not_called()

    def test_rejeita_artista_versao_duracao_diferentes(self):
        base = {'id': 1, 'trackName': 'Canção', 'artistName': 'Artista',
                'duration': 180, 'plainLyrics': 'Texto'}
        for mudanca in ({'artistName': 'Outro'}, {'trackName': 'Canção live'},
                        {'duration': 200}, {'instrumental': True}):
            with patch.object(letras_api, 'urlopen', return_value=io.BytesIO(json.dumps([{**base, **mudanca}]).encode())):
                self.assertIsNone(letras_api.buscar('Canção', 'Artista', 180))

    def test_correspondencia_exata(self):
        base = {'id': 1, 'trackName': 'Canção', 'artistName': 'Artista', 'duration': 181, 'plainLyrics': 'Texto'}
        with patch.object(letras_api, 'urlopen', return_value=io.BytesIO(json.dumps([base]).encode())):
            self.assertEqual(letras_api.buscar('Canção', 'Artista', 180)['id'], 1)

    def test_nome_arquivo_fornece_artista(self):
        self.assertEqual(letras_api.metadados('Banda Ludis - Marciano [REMASTER]', ''), ('Marciano', 'Banda Ludis'))

    def test_timeout_nao_interrompe_processamento(self):
        with patch.object(letras_api, 'urlopen', side_effect=TimeoutError()):
            self.assertIsNone(letras_api.buscar('Canção', 'Artista', 180))

    def test_lrc_respeita_pausa(self):
        palavras = letras_api.palavras_lrc('[00:10.00]a b\n[00:12.00]\n[00:30.00]c d', 40)
        self.assertEqual([x['w'] for x in palavras], ['a', 'b', 'c', 'd'])
        self.assertEqual(palavras[1]['t1'], 12)
        self.assertEqual(palavras[2]['t0'], 30)

    def test_ancoras_corrigem_sem_apagar_refrao(self):
        palavras = [{'t0': i, 't1': i + .5, 'w': w}
                    for i, w in enumerate('um erro tres quatro um dois tres quatro'.split())]
        resultado = letras_api.ancorar('um dois tres quatro\num dois tres quatro', palavras, 12)
        self.assertEqual([x['w'] for x in resultado], 'um dois tres quatro um dois tres quatro'.split())
        self.assertEqual(resultado[4]['t0'], 4)

    def test_texto_incompativel_nao_e_espalhado(self):
        self.assertEqual(letras_api.ancorar('esta e outra letra', [{'t0': 1, 't1': 2, 'w': 'xyz'}], 180), [])


class MelodiaTest(unittest.TestCase):
    def test_refazer_notas_preserva_audio_e_letra(self):
        with tempfile.TemporaryDirectory() as pasta:
            destino = Path(pasta)
            arquivo = destino / 'song.json'
            letra = [{'t0': 0, 't1': 1, 'w': 'Texto'}]
            dados = {'audio': {'voz': 'voz.ogg'}, 'letra': letra,
                     'notas': [], 'frases': [], 'vozes': [2], 'normalizacao': 2}
            arquivo.write_text(json.dumps(dados), encoding='utf-8')
            with patch('librosa.load', return_value=(np.ones(100), 100)), \
                 patch.object(p, 'detectar_afinacao', return_value=(np.arange(100) / 100, np.full(100, 60.), np.ones(100, bool))):
                p.refazer_notas(destino, lambda *_: None)
            novo = json.loads(arquivo.read_text(encoding='utf-8'))
            self.assertEqual(novo['letra'], letra)
            self.assertEqual(novo['audio'], dados['audio'])
            self.assertEqual(novo['melodia_versao'], 3)
            self.assertEqual(len(novo['notas']), 1)
            self.assertEqual(len(novo['vozes']), len(novo['frases']))

    def test_falha_de_extracao_preserva_arquivo_anterior(self):
        with tempfile.TemporaryDirectory() as pasta:
            destino = Path(pasta)
            arquivo = destino / 'song.json'
            original = json.dumps({'audio': {'voz': 'voz.ogg'}, 'notas': [{'p': 60}]})
            arquivo.write_text(original, encoding='utf-8')
            with patch('librosa.load', return_value=(np.zeros(100), 100)), \
                 patch.object(p, 'detectar_afinacao', return_value=([], np.array([]), np.array([], bool))):
                with self.assertRaises(RuntimeError):
                    p.refazer_notas(destino, lambda *_: None)
            self.assertEqual(arquivo.read_text(encoding='utf-8'), original)

    def test_recupera_falha_curta_mas_nao_silencio_ou_salto(self):
        midi = np.array([60., np.nan, np.nan, 60.5])
        sonoro = np.isfinite(midi)
        recuperado, ativo = p.recuperar_lacunas(midi, sonoro, np.ones(4, bool))
        self.assertTrue(ativo.all())
        self.assertTrue(np.isfinite(recuperado).all())
        self.assertTrue(np.isnan(midi[1]))
        _, ativo = p.recuperar_lacunas(midi, sonoro, np.array([1, 0, 0, 1], bool))
        self.assertFalse(ativo[1])
        midi[-1] = 72
        _, ativo = p.recuperar_lacunas(midi, sonoro, np.ones(4, bool))
        self.assertFalse(ativo[1])

    def test_nota_curta_mantem_altura(self):
        notas = [{'t': 0, 'd': .5, 'p': 60}, {'t': .5, 'd': .04, 'p': 64}, {'t': .54, 'd': .5, 'p': 62}]
        self.assertEqual(p._limpar_notas(notas), notas)

    def test_preserva_registro_amplo(self):
        notas = [{'t': i, 'd': 1, 'p': altura} for i, altura in enumerate([48, 48, 48, 48, 48, 48, 60, 72])]
        dados = {'notas': notas, 'frases': [], 'artista': ''}
        musica.normalizar(dados)
        self.assertEqual([n['p'] for n in dados['notas']], [48, 48, 48, 48, 48, 48, 60, 72])
        self.assertEqual(dados['faixa']['max'], 72)

    def test_preserva_altura_medida(self):
        midi = np.full(50, 60.23)
        notas, _ = p.segmentar_notas(np.arange(50) * .01, midi, np.ones(50, bool))
        self.assertEqual(notas[0]['p'], 60.23)

    def test_vogal_fraca_e_silencio(self):
        f0 = np.full(10, 440.)
        energia = np.r_[np.full(8, .05), 0., 0.]
        with patch('librosa.pyin', return_value=(f0, np.zeros(10, bool), np.full(10, .1))), \
             patch('librosa.feature.rms', return_value=energia[None, :]):
            _, midi, ativo = p.detectar_afinacao(np.ones(1600), 16000)
        self.assertTrue(ativo[:8].all())
        self.assertFalse(ativo[-2:].any())
        self.assertTrue(np.isnan(midi[-1]))


if __name__ == '__main__':
    unittest.main()
